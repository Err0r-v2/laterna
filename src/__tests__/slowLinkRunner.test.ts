import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// L'exécution commune de la connexion lente (DECISIONS.md §79) : ce qu'elle fait d'un préchauffage quand
// le spectateur saute ailleurs pendant qu'un saut attend son image.

const handedStops: number[] = [];
const started: { startSeconds: number; state: string; data?: unknown }[] = [];
vi.mock("@/lib/lighterPrewarm", async (original) => {
  const real = await original<typeof import("@/lib/lighterPrewarm")>();
  return {
    ...real,
    startPrewarm: (options: { itemId: string; step: { targetBps: number; tier: number }; startSeconds: number }) => {
      const prewarm = { ...options, state: "ready", startedAt: 0, readyAt: 1, data: null, segment: null, variant: null, ready: Promise.resolve(true), abort: new AbortController() };
      started.push(prewarm);
      return prewarm;
    },
    handOverPrewarm: (prewarm: { step: unknown; data: { audioStreamIndex: number } }) => ({ step: prewarm.step, startSeconds: 0, audioStreamIndex: prewarm.data.audioStreamIndex, manifestUrl: "/m", stop: () => void handedStops.push(1) }),
    cancelPrewarm: (prewarm: { state: string }) => {
      prewarm.state = "cancelled";
    },
  };
});

import { SlowLinkRunner, type SlowLinkHost } from "@/lib/slowLinkRunner";
import { SlowLog } from "@/lib/slowLinkPolicy";

/** Un hôte à 0,3 Mbit/s pour 4 demandés : très lent, prouvé — la bascule dès 10 s. */
function host(position: { at: number }) {
  const switches: { resumeAt: number; held: unknown }[] = [];
  const log = new SlowLog();
  const value: SlowLinkHost = {
    itemId: "film",
    log: () => log,
    audioStreamIndex: () => 1,
    over: () => false,
    switchTo: (_step, resumeAt, _cause, held) => void switches.push({ resumeAt, held }),
    screen: () => {},
    giveUp: () => {},
    playbackDecision: () => {},
    seekBlocked: () => false,
    paused: () => false,
    seekMeasure: (elapsedMs) => ({ bytes: Math.round((300_000 / 8) * (elapsedMs / 1000)), receivingMs: elapsedMs }),
    needBps: () => 4_000_000,
    unstable: () => false,
    auto: () => true,
    currentStep: () => null,
    position: () => position.at,
    seekSignal: () => {},
  };
  return { value, switches };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
  started.length = 0;
});
afterEach(() => vi.useRealTimers());

describe("un saut resté sans image, puis un autre saut ailleurs", () => {
  it("la bascule part de la position demandée en dernier, jamais de celle d'un préchauffage précédent", async () => {
    // Saut à 1000 s, 10 s sans image : préchauffage à 1000 s. Le spectateur, impatient, saute à 3000 s.
    // Dix secondes plus tard, la bascule reprenait le préchauffage prêt — et le renvoyait à 1000 s,
    // trente-trois minutes en arrière de ce qu'il venait de demander (13/10/2026).
    const position = { at: 1000 };
    const { value, switches } = host(position);
    const runner = new SlowLinkRunner();
    runner.attach(value);
    runner.seekStarted();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(started.map((p) => p.startSeconds)).toEqual([1000]);
    expect(switches).toHaveLength(0);
    position.at = 3000;
    // Natif : chaque `seeking` relance le compte ; serveur : compté depuis le premier de la série.
    runner.seekStarted();
    await vi.advanceTimersByTimeAsync(12_000);
    expect(switches).toHaveLength(1);
    expect(switches[0].resumeAt).toBe(3000);
    // Le préchauffage de 1000 s est refermé ; celui qui sert est à 3000 s.
    expect(started[0].state).toBe("cancelled");
    expect(started.at(-1)?.startSeconds).toBe(3000);
    runner.dispose();
  });

  it("le serveur (compte non relancé) : un second saut juste avant la bascule ne la fait pas partir de l'ancien", async () => {
    const position = { at: 1000 };
    const { value, switches } = host(position);
    const runner = new SlowLinkRunner();
    runner.attach(value);
    runner.seekStarted();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(started).toHaveLength(1);
    position.at = 3000;
    await vi.advanceTimersByTimeAsync(3_000);
    expect(switches.every((s) => s.resumeAt === 3000)).toBe(true);
    expect(switches).toHaveLength(1);
    runner.dispose();
  });

  it("le même saut, sans autre geste : le préchauffage est repris tel quel, à sa position", async () => {
    const position = { at: 1000 };
    const { value, switches } = host(position);
    const runner = new SlowLinkRunner();
    runner.attach(value);
    runner.seekStarted();
    await vi.advanceTimersByTimeAsync(11_000);
    expect(started).toHaveLength(1);
    expect(switches).toHaveLength(1);
    expect(switches[0]).toMatchObject({ resumeAt: 1000, held: started[0] });
    runner.dispose();
  });
});

/** Un hôte de saccades : la règle vient de jouer, la décision est celle des deux vrais lecteurs. */
async function stuttering(options: { recvBps: number; needBps: number }) {
  const { decidePlayback } = await import("@/lib/slowLinkPolicy");
  const live = { ...options, paused: false, auto: true };
  const switches: { targetBps: number; resumeAt: number }[] = [];
  const runner = new SlowLinkRunner();
  const log = new SlowLog();
  const base = host({ at: 600 }).value;
  const decide = (triggered = false, early = false) => {
    const reading = { recvBps: live.recvBps, needBps: live.needBps };
    runner.execute(
      decidePlayback({ triggered: runner.armPlayback(triggered), early, auto: live.auto, prewarm: runner.status("lecture"), currentStep: null, ...reading }),
      "lecture",
      600,
      reading
    );
  };
  runner.attach({
    ...base,
    log: () => log,
    paused: () => live.paused,
    auto: () => live.auto,
    playbackDecision: () => decide(),
    switchTo: (step, resumeAt) => void switches.push({ targetBps: step.targetBps, resumeAt }),
  });
  return { runner, live, switches, decide, log };
}
const settle = () => vi.advanceTimersByTimeAsync(0);

describe("la bascule de saccades pendant une pause (24/12/2026)", () => {
  it("attend la reprise : un film arrêté par le spectateur ne repart pas tout seul en version allégée", async () => {
    const s = await stuttering({ recvBps: 1_000_000, needBps: 8_000_000 });
    s.live.paused = true;
    s.decide(true);
    await settle();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(started).toHaveLength(1);
    expect(s.switches).toHaveLength(0);
    expect(started[0].state).toBe("ready");
    s.live.paused = false;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(s.switches).toHaveLength(1);
    s.runner.dispose();
  });

  it("la pause dure : le transcodage préchauffé est refermé, et rien ne bascule à la reprise", async () => {
    const s = await stuttering({ recvBps: 1_000_000, needBps: 8_000_000 });
    s.live.paused = true;
    s.decide(true);
    await settle();
    await vi.advanceTimersByTimeAsync(61_000);
    expect(started[0].state).toBe("cancelled");
    s.live.paused = false;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(s.switches).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
    s.runner.dispose();
  });

  it("en lecture, la bascule suit le préchauffage aussitôt, comme avant", async () => {
    const s = await stuttering({ recvBps: 1_000_000, needBps: 8_000_000 });
    s.decide(true);
    await settle();
    expect(s.switches).toHaveLength(1);
  });
});

describe("le palier de la bascule (24/12/2026)", () => {
  it("un débit qui a un peu bougé garde le palier préchauffé, sinon tout serait renégocié", async () => {
    const s = await stuttering({ recvBps: 6_000_000, needBps: 16_000_000 });
    s.decide(false, true);
    await settle();
    expect(started[0]).toMatchObject({ step: { targetBps: 3_000_000 } });
    s.live.recvBps = 6_400_000;
    s.decide(true);
    expect(s.switches).toEqual([{ targetBps: 3_000_000, resumeAt: 600 }]);
  });

  it("un débit nettement tombé prend le palier recalculé, plus bas", async () => {
    const s = await stuttering({ recvBps: 9_000_000, needBps: 16_000_000 });
    s.decide(false, true);
    await settle();
    s.live.recvBps = 4_000_000;
    s.decide(true);
    expect(s.switches).toEqual([{ targetBps: 2_000_000, resumeAt: 600 }]);
  });
});

describe("la règle armée ne survit ni à un refus ni à un changement de titre (24/12/2026)", () => {
  it("armée en « Originale », puis « Automatique » : le 2e blocage préchauffe sans basculer", async () => {
    const s = await stuttering({ recvBps: 1_000_000, needBps: 8_000_000 });
    s.live.auto = false;
    s.decide(true);
    s.live.auto = true;
    s.decide(false, true);
    await settle();
    expect(started).toHaveLength(1);
    expect(s.switches).toHaveLength(0);
    s.runner.dispose();
  });

  it("titre suivant : le préchauffage de l'ancien est refermé et ne bascule pas le nouveau", async () => {
    const s = await stuttering({ recvBps: 1_000_000, needBps: 8_000_000 });
    s.live.paused = true;
    s.decide(true);
    await settle();
    s.runner.titleChanged();
    s.live.paused = false;
    s.decide();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(started[0].state).toBe("cancelled");
    expect(s.switches).toHaveLength(0);
    expect(s.log.fields().slowLink).toContain("préchauffage annulé (titre suivant)");
  });
});

// Le film d'origine continue tant que la version allégée n'est pas prête (DECISIONS.md §209).
describe("une préparation tenue par le serveur, en échec", () => {
  const STEP = { targetBps: 1_500_000, tier: 1 };
  const reading = { recvBps: 300_000, needBps: 4_000_000 };
  function armed(state = "failed", stalledFor = 0) {
    const position = { at: 1000 };
    const { value, switches } = host(position);
    const clock = { at: 1000 };
    const runner = new SlowLinkRunner();
    value.clock = () => clock.at;
    const stalledSince = Date.now() - stalledFor;
    value.stalledSince = () => (stalledFor > 0 ? stalledSince : null);
    // Comme `decidePlayback` : on ne bascule que sur une préparation prête ou en échec.
    value.playbackDecision = () => {
      if (["ready", "failed"].includes(runner.status("lecture"))) runner.execute({ kind: "switch", step: STEP }, "lecture", clock.at, reading);
    };
    runner.attach(value);
    runner.armPlayback(true);
    runner.execute({ kind: "prewarm", step: STEP }, "lecture", 1000, reading);
    Object.assign(started[0], { key: "cle-1234", state, data: {} });
    // La surveillance ne part que pour une préparation par le serveur : relancée une fois la clé posée.
    (runner as unknown as { watchRaw(): void }).watchRaw();
    return { runner, switches, clock, host: value };
  }

  it("le film avance : aucune bascule, et la préparation repart de rien après une minute", async () => {
    const { runner, switches, clock } = armed();
    for (let i = 0; i < 59; i++) {
      clock.at += 1;
      await vi.advanceTimersByTimeAsync(1_000);
    }
    expect(switches).toHaveLength(0);
    expect(runner.held).not.toBeNull();
    clock.at += 1;
    await vi.advanceTimersByTimeAsync(1_000);
    clock.at += 1;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(runner.held).toBeNull();
    expect(switches).toHaveLength(0);
  });

  it("le film est figé depuis dix secondes : la bascule part quand même", async () => {
    const { switches } = armed();
    await vi.advanceTimersByTimeAsync(9_000);
    expect(switches).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(switches).toHaveLength(1);
  });

  it("préparation encore en cours après trente secondes, film figé : la page rechargée la rejoindra", async () => {
    const { runner, switches } = armed("running");
    await vi.advanceTimersByTimeAsync(29_000);
    expect(runner.status("lecture")).toBe("running");
    expect(switches).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(switches).toHaveLength(1);
  });

  it("figé se compte depuis le début du blocage, pas depuis la préparation", async () => {
    const { runner, switches, host: value } = armed("failed", 5_000);
    expect(runner.status("lecture")).toBe("failed");
    await vi.advanceTimersByTimeAsync(3_000);
    expect(switches).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(switches).toHaveLength(1);
    expect(value.stalledSince).toBeDefined();
  });

  it("aucune réponse du serveur et film figé dix secondes : la page se recharge sans attendre davantage", async () => {
    const { switches } = armed("running");
    started[0].data = null;
    await vi.advanceTimersByTimeAsync(9_000);
    expect(switches).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(switches).toHaveLength(1);
  });
});

// Un vrai essai en 4G (27/12/2026) : préparée à l'ouverture, jetée à la première image, regrettée cinq secondes plus tard.
describe("la préparation d'ouverture, à la première image", () => {
  const STEP = { targetBps: 5_500_000, tier: 1 };
  const reading = { recvBps: 11_000_000, needBps: 64_000_000 };
  function opened(key: string | undefined) {
    const { value, switches } = host({ at: 3 });
    const runner = new SlowLinkRunner();
    runner.attach(value);
    runner.execute({ kind: "prewarm", step: STEP }, "ouverture", 0, reading);
    Object.assign(started[0], { key });
    runner.openingPicture();
    return { runner, switches };
  }

  it("par le serveur : gardée, et la première saccade bascule aussitôt sur elle", () => {
    const { runner, switches } = opened("cle-1234");
    expect(runner.status("lecture")).toBe("ready");
    runner.armPlayback(true);
    runner.execute({ kind: "switch", step: { targetBps: 2_900_000, tier: 1 } }, "lecture", 2.8, reading);
    expect(switches).toMatchObject([{ resumeAt: 2.8, held: { step: STEP } }]);
  });
  it("sans saccade : rendue au bout d'une minute", async () => {
    const { runner } = opened("cle-1234");
    await vi.advanceTimersByTimeAsync(61_000);
    expect(runner.held).toBeNull();
  });
  it("par la page (hls.js) : arrêtée, comme avant", () => {
    expect(opened(undefined).runner.held).toBeNull();
  });
});

describe("la bascule quand le film s'est rétabli (27/12/2026)", () => {
  const STEP = { targetBps: 5_000_000, tier: 1 };
  const reading = { recvBps: 10_000_000, needBps: 20_000_000 };
  function comfortable() {
    const { value, switches } = host({ at: 100 });
    const film = { ahead: 9 };
    const runner = new SlowLinkRunner();
    value.ahead = () => film.ahead;
    value.playbackDecision = () => runner.execute({ kind: "switch", step: STEP }, "lecture", 100, reading);
    runner.attach(value);
    runner.armPlayback(true);
    runner.execute({ kind: "prewarm", step: STEP }, "lecture", 100, reading);
    return { runner, switches, film };
  }

  it("huit secondes d'avance ou plus : elle attend, et part quand l'avance retombe sous quatre", async () => {
    const { switches, film } = comfortable();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(switches).toHaveLength(0);
    film.ahead = 3;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(switches).toHaveLength(1);
  });
  it("une minute confortable : la préparation est rendue, plus rien ne bascule", async () => {
    const { runner, switches, film } = comfortable();
    await vi.advanceTimersByTimeAsync(61_000);
    expect(runner.held).toBeNull();
    film.ahead = 0;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(switches).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("l'ouverture dont l'image ne vient pas", () => {
  const STEP = { targetBps: 5_500_000, tier: 1 };
  const reading = { recvBps: 5_000_000, needBps: 64_000_000 };
  function opening(data: unknown) {
    const { value, switches } = host({ at: 0 });
    const runner = new SlowLinkRunner();
    runner.attach(value);
    runner.execute({ kind: "prewarm", step: STEP }, "ouverture", 0, reading);
    Object.assign(started[0], { key: "cle-1234", state: "running", data });
    return { runner, switches };
  }
  it("aucune réponse du serveur en huit secondes : tenue pour perdue ; une réponse, trente", async () => {
    const silent = opening(null).runner;
    expect(silent.status("ouverture")).toBe("running");
    await vi.advanceTimersByTimeAsync(8_000);
    expect(silent.status("ouverture")).toBe("failed");
    started.length = 0;
    const heard = opening({}).runner;
    await vi.advanceTimersByTimeAsync(20_000);
    expect(heard.status("ouverture")).toBe("running");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(heard.status("ouverture")).toBe("failed");
  });
  it("donnée à la bascule fluide (§210) si elle porte la piste qui joue ; sinon à rendre ; sans réponse encore, elle attend", () => {
    const give = vi.fn(() => true);
    expect(opening(null).runner.handOver(1, give)).toBe("wait");
    started.length = 0;
    expect(opening({ audioStreamIndex: 2 }).runner.handOver(1, give)).toBe("no");
    started.length = 0;
    expect(opening({ audioStreamIndex: 1 }).runner.handOver(undefined, give)).toBe("no");
    expect(give).not.toHaveBeenCalled();
    started.length = 0;
    const { runner } = opening({ audioStreamIndex: 1 });
    expect([runner.handOver(1, give), give.mock.calls.length, runner.held, handedStops.length]).toEqual(["given", 1, null, 0]);
    started.length = 0;
    // La bascule n'en veut pas : personne d'autre ne l'arrêterait.
    expect([opening({ audioStreamIndex: 1 }).runner.handOver(1, () => false), handedStops.length]).toEqual(["no", 1]);
  });
  it("le film déplacé avant son départ : la préparation de l'ancien endroit est rendue", () => {
    const { runner } = opening({});
    runner.openingAt(0.3);
    expect(runner.held).not.toBeNull();
    runner.openingAt(900);
    expect(runner.held).toBeNull();
  });
});
