// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// Le retour au lecteur natif et la montée de palier du lecteur serveur (DECISIONS.md §78, `linkClimb.ts`).

/** Les préparations demandées, et l'état qu'un test leur donne. */
const prewarms: { step: { targetBps: number }; startSeconds: number; state: string }[] = [];
const cancelled = vi.fn();
vi.mock("@/lib/lighterPrewarm", () => ({
  startPrewarm: (options: { step: { targetBps: number }; startSeconds: number }) => {
    const prewarm = { ...options, state: "running" };
    prewarms.push(prewarm);
    return prewarm;
  },
  cancelPrewarm: (prewarm: { state: string }) => {
    prewarm.state = "cancelled";
    cancelled(prewarm);
  },
  prewarmGone: (prewarm: { state: string }) => prewarm.state === "used" || prewarm.state === "cancelled",
}));

import {
  CLIMB_WAIT_MS,
  LinkClimb,
  PROOF_GAP_MS,
  __forgetLinkClimb,
  nativeLeftForLink,
  probeLink,
  sessionBackToNative,
  type ClimbHost,
} from "@/lib/linkClimb";
import { SLOW_LINK_LIGHTER_REASON } from "@/lib/slowLink";

const MB = 1_000_000;
/** Le lien, en bits par seconde ; `null` : la réponse est un refus. */
let link: number | null = 50 * MB;
let ranges: string[] = [];
let aborted = 0;

/** Un corps servi par morceaux de 100 ms, au débit du lien du moment. */
function body(limit: number, signal: AbortSignal) {
  let sent = 0;
  return {
    getReader: () => ({
      read: () =>
        new Promise<{ done: boolean; value?: Uint8Array }>((resolve, reject) => {
          const fail = () => (clearTimeout(timer), reject(new DOMException("abandon", "AbortError")));
          if (signal.aborted) return reject(new DOMException("abandon", "AbortError"));
          const size = Math.min(limit - sent, Math.round((link ?? 0) / 80));
          const timer = setTimeout(() => {
            signal.removeEventListener("abort", fail);
            sent += size;
            resolve(size > 0 ? { done: false, value: { byteLength: size } as Uint8Array } : { done: true });
          }, 100);
          signal.addEventListener("abort", fail, { once: true });
        }),
      cancel: async () => {},
    }),
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_800_000_000_000);
  link = 50 * MB;
  ranges = [];
  aborted = 0;
  prewarms.length = 0;
  cancelled.mockClear();
  __forgetLinkClimb();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init: RequestInit) => {
      const range = (init.headers as Record<string, string>).Range;
      ranges.push(range);
      init.signal!.addEventListener("abort", () => void (aborted += 1));
      const [from, to] = range.slice(6).split("-").map(Number);
      return { ok: link !== null, status: link === null ? 503 : 206, body: body(to - from + 1, init.signal!) };
    })
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function player(over: Partial<ClimbHost> = {}) {
  const state = { ready: true, ahead: 25, position: 600, step: { targetBps: 1_500_000, tier: 1 } as { targetBps: number; tier: number } | null };
  const notes: string[] = [];
  const returned: number[] = [];
  /** Chaque préparation du natif : sa position visée, de quoi la dire prête, son abandon. */
  const readying: { at: number; done: (ok?: boolean) => void; signal: AbortSignal }[] = [];
  const auto = { ready: true };
  const climbs: { targetBps: number; at: number }[] = [];
  const host: ClimbHost = {
    itemId: "film",
    ready: () => state.ready,
    position: () => state.position,
    remaining: () => 7200 - state.position,
    ahead: () => state.ahead,
    currentStep: () => state.step,
    sourceBps: () => 16 * MB,
    sourceUrl: () => "/fichier",
    mayReturn: () => true,
    mayStep: () => false,
    audioStreamIndex: () => 1,
    note: (what) => void notes.push(what),
    prepareReturn: (aim, signal) =>
      new Promise((resolve) => {
        const done = (ok = true) => resolve(ok ? { hand: () => 1 } : null);
        readying.push({ at: aim(), done, signal });
        if (auto.ready) done();
      }),
    returnToNative: () => void returned.push(state.position),
    climbTo: (step, at) => {
      climbs.push({ targetBps: step.targetBps, at });
      state.step = step;
    },
    ...over,
  };
  const climb = new LinkClimb();
  /** Le film avance d'une seconde par seconde, sauf en attente. */
  const run = async (seconds: number) => {
    for (let t = 0; t < seconds; t++) {
      climb.tick(host);
      await vi.advanceTimersByTimeAsync(1000);
      if (state.ready) state.position += 1;
    }
  };
  /** Jusqu'à la préparation d'un palier ; rend les secondes écoulées. */
  const untilPrepared = async (most = 600) => {
    for (let t = 0; t < most; t++) {
      if (prewarms.length > 0) return t;
      await run(1);
    }
    return most;
  };
  return { state, notes, returned, readying, auto, climbs, host, climb, run, untilPrepared };
}

const WAIT_S = CLIMB_WAIT_MS / 1000;

describe("le retour au lecteur natif", () => {
  it("rien avant une minute, puis deux mesures, et pas une seule", async () => {
    const p = player();
    await p.run(WAIT_S - 1);
    expect(ranges).toHaveLength(0);
    await p.run(6);
    expect(ranges).toHaveLength(1);
    expect(p.returned).toHaveLength(0);
    await p.run(PROOF_GAP_MS / 1000 + 15);
    expect(ranges).toHaveLength(2);
    expect(p.returned).toHaveLength(1);
    expect(p.notes[0]).toMatch(/^retour préparé \(\d+\/16\)$/);
    expect(p.notes[1]).toMatch(/^retour au lecteur natif à \d+ s$/);
    expect(p.climb.summary()).toMatch(/^2 : /);
  });

  it("la seconde mesure retombe : pas de retour", async () => {
    const p = player();
    await p.run(WAIT_S + 5);
    link = 5 * MB;
    await p.run(20);
    expect(ranges.length).toBeGreaterThanOrEqual(2);
    expect(p.returned).toHaveLength(0);
  });

  it("1,3 fois le débit de l'original : à 18 pour 16, non", async () => {
    link = 18 * MB;
    const p = player();
    await p.run(300);
    expect(p.returned).toHaveLength(0);
  });

  it("jamais en pause, avance courte, ou près de la fin", async () => {
    for (const set of [{ ready: false }, { ahead: 8 }, { position: 7100 }]) {
      const p = player();
      Object.assign(p.state, set);
      await p.run(200);
      expect(ranges).toHaveLength(0);
    }
  });

  it("jamais si le natif ne peut pas reprendre ce film, et aucun octet n'est pris", async () => {
    const p = player({ mayReturn: () => false });
    await p.run(600);
    expect(ranges).toHaveLength(0);
    expect(p.returned).toHaveLength(0);
  });

  it("la sonde rend le lien dès que l'avance fond", async () => {
    link = 10 * MB;
    const p = player();
    await p.run(WAIT_S);
    p.climb.tick(p.host);
    await vi.advanceTimersByTimeAsync(300);
    p.state.ahead = 4;
    p.climb.tick(p.host);
    expect(aborted).toBe(1);
    expect(p.climb.summary()).toBeNull();
  });

  it("un lien resté faible est sondé de moins en moins souvent", async () => {
    link = 2 * MB;
    const p = player();
    await p.run(1800);
    expect(ranges.length).toBeGreaterThanOrEqual(4);
    expect(ranges.length).toBeLessThanOrEqual(6);
  });

  it("une rechute après un retour double l'attente, même dans la page rechargée ; un autre film n'en paie rien", async () => {
    const first = player();
    await first.run(WAIT_S + 30);
    expect(first.returned).toHaveLength(1);
    __forgetLinkClimb(false);
    ranges = [];
    const second = player();
    await second.run(WAIT_S + 20);
    expect(ranges).toHaveLength(0);
    await second.run(WAIT_S + 10);
    expect(second.returned).toHaveLength(1);
    ranges = [];
    const other = player({ itemId: "autre" });
    await other.run(WAIT_S + 5);
    expect(ranges).toHaveLength(1);
  });
});

describe("le natif préparé avant le passage", () => {
  const preparing = async (over: Partial<ClimbHost> = {}, linkMbps = 50) => {
    link = linkMbps * MB;
    const p = player(over);
    p.auto.ready = false;
    for (let t = 0; t < 120 && p.readying.length === 0; t++) await p.run(1);
    expect(p.readying).toHaveLength(1);
    return p;
  };

  it("le film passe à la position préparée, pas avant, et seulement une fois prête", async () => {
    const p = await preparing();
    const { at, done } = p.readying[0];
    done();
    while (p.state.position < at - 1) await p.run(1);
    expect(p.returned).toHaveLength(0);
    await p.run(2);
    expect(p.returned).toEqual([at]);
  });

  it("l'avance se règle sur le lien : un lien juste suffisant en demande plus", async () => {
    const fast = await preparing();
    const near = fast.readying[0].at - fast.state.position;
    __forgetLinkClimb();
    const slow = await preparing({}, 22);
    const far = slow.readying[0].at - slow.state.position;
    expect(near).toBeLessThanOrEqual(10);
    expect(far).toBeGreaterThan(near + 4);
    expect(far).toBeLessThanOrEqual(25);
  });

  it.each<[string, (p: ReturnType<typeof player>) => void]>([
    ["une pause", (p) => void (p.state.ready = false)],
    ["un saut", (p) => void (p.state.position += 300)],
    ["l'avance qui fond, lien retombé", (p) => void (p.state.ahead = 4)],
    ["la fermeture", (p) => p.climb.reset()],
    ["une nouvelle bascule", (p) => p.climb.descended()],
  ])("%s : la préparation est refermée, le film reste où il est", async (_name, act) => {
    const p = await preparing();
    act(p);
    await p.run(1);
    expect(p.readying[0].signal.aborted).toBe(true);
    // Une réponse arrivée après coup ne fait rien passer, et n'accuse pas la lecture.
    p.readying[0].done(false);
    await p.run(20);
    expect(p.notes).not.toContain("retour abandonné (lecture impossible)");
    expect(p.returned).toHaveLength(0);
  });

  it("jamais prête, ou en échec : abandonnée, et l'essai suivant s'éloigne", async () => {
    for (const fails of [true, false]) {
      __forgetLinkClimb();
      const p = await preparing();
      if (fails) p.readying[0].done(false);
      await p.run(20);
      expect(p.returned).toHaveLength(0);
      expect(p.readying[0].signal.aborted).toBe(true);
      expect(p.notes.at(-1)).toBe(fails ? "retour abandonné (lecture impossible)" : "retour abandonné (pas prêt à temps)");
      const before = ranges.length;
      await p.run(30);
      expect(ranges).toHaveLength(before);
    }
  });
});

describe("la montée de palier (hls.js)", () => {
  const weak = { mayReturn: () => true, mayStep: () => true, sourceBps: () => 40 * MB };

  it("l'original ne passe pas, un palier bien meilleur si : trois minutes au moins, préparé plus loin, pris à cet endroit", async () => {
    link = 10 * MB;
    const p = player(weak);
    expect(await p.untilPrepared()).toBeGreaterThanOrEqual(180);
    expect(prewarms).toHaveLength(1);
    expect(p.climbs).toHaveLength(0);
    prewarms[0].state = "ready";
    await p.run(20);
    expect(p.climbs).toHaveLength(1);
    expect(p.climbs[0].at).toBe(prewarms[0].startSeconds);
    expect(p.climbs[0].targetBps).toBeGreaterThanOrEqual(4 * MB);
    expect(p.returned).toHaveLength(0);
    // Et pas un second avant trois minutes, même si le lien porte plus.
    link = 45 * MB;
    await p.run(160);
    expect(prewarms).toHaveLength(1);
  });

  it("Safari ne change pas de palier : il devrait recharger la page", async () => {
    link = 10 * MB;
    const p = player({ ...weak, mayStep: () => false });
    await p.run(900);
    expect(prewarms).toHaveLength(0);
  });

  it("une préparation interrompue par une pause est refermée chez Jellyfin", async () => {
    link = 10 * MB;
    const p = player(weak);
    await p.untilPrepared();
    expect(prewarms).toHaveLength(1);
    p.state.ready = false;
    p.climb.tick(p.host);
    expect(cancelled).toHaveBeenCalledTimes(1);
    expect(p.notes.at(-1)).toBe("montée abandonnée (lecture interrompue)");
  });

  it("une rechute après une montée double l'attente", async () => {
    link = 10 * MB;
    const p = player(weak);
    await p.untilPrepared();
    prewarms[0].state = "ready";
    await p.run(20);
    expect(p.climbs).toHaveLength(1);
    p.climb.descended();
    p.state.step = { targetBps: 1_500_000, tier: 2 };
    ranges = [];
    await p.run(WAIT_S + 30);
    expect(ranges).toHaveLength(0);
    await p.run(60);
    expect(ranges.length).toBeGreaterThan(0);
    // Trois fois l'attente doublée : six minutes.
    expect(prewarms).toHaveLength(1);
  });
});

describe("la sonde", () => {
  const probe = (over: Partial<Parameters<typeof probeLink>[1]> = {}) =>
    probeLink("/fichier", { from: 0, sourceBps: 16 * MB, uselessBelow: 1, signal: new AbortController().signal, ...over });

  it("lit le débit à quelques pour cent près, et jamais plus de 32 Mo", async () => {
    const reading = probe({ from: 1000 });
    await vi.advanceTimersByTimeAsync(5000);
    expect((await reading)! / MB).toBeCloseTo(50, -1);
    expect(ranges[0]).toBe("bytes=1000-9000999");
    const heavy = probe({ sourceBps: 200 * MB });
    await vi.advanceTimersByTimeAsync(7000);
    await heavy;
    expect(ranges[1]).toBe(`bytes=0-${32 * 1024 * 1024 - 1}`);
  });

  it("s'arrête au bout d'une seconde quand la réponse est connue", async () => {
    link = 2 * MB;
    let done = false;
    const reading = probe({ uselessBelow: 10 * MB }).then((bps) => ((done = true), bps));
    await vi.advanceTimersByTimeAsync(1300);
    expect(done).toBe(true);
    expect((await reading)!).toBeLessThan(3 * MB);
  });

  it("un refus, ou presque rien reçu : aucune mesure", async () => {
    link = null;
    expect(await probe()).toBeNull();
    link = 20_000;
    const reading = probe();
    await vi.advanceTimersByTimeAsync(7000);
    expect(await reading).toBeNull();
  });
});

describe("à qui le retour est permis", () => {
  const lighter = { resumeAt: 1, lighter: { targetBps: 1_500_000, tier: 1 } };
  it("seulement quand le natif a cédé pour le lien", () => {
    const free = { refused: false, takeover: null, carriedReason: undefined };
    expect(nativeLeftForLink({ ...free, takeover: lighter })).toBe(true);
    expect(nativeLeftForLink(free)).toBe(true);
    expect(nativeLeftForLink({ ...free, carriedReason: SLOW_LINK_LIGHTER_REASON })).toBe(true);
    expect(nativeLeftForLink({ ...free, carriedReason: "piste changée pendant une version allégée" })).toBe(true);
    expect(nativeLeftForLink({ ...free, takeover: lighter, refused: true })).toBe(false);
    expect(nativeLeftForLink({ ...free, takeover: { resumeAt: 1 } })).toBe(false);
    expect(nativeLeftForLink({ ...free, takeover: { ...lighter, cast: true } })).toBe(false);
    expect(nativeLeftForLink({ ...free, takeover: { ...lighter, videoH264Only: true } })).toBe(false);
    expect(nativeLeftForLink({ ...free, carriedReason: "la piste A_TRUEHD ne peut pas être portée ici" })).toBe(false);
  });

  it("la séance rendue garde la seconde, les pistes et le film, et rien du lecteur serveur", () => {
    const session = { itemId: "film", title: "Film", openId: 3, resumeAt: 10, scene: true, lighter: lighter.lighter, reloadedOnServer: "film", fromReload: true, reloadAttempt: 1, reloadCarry: { reason: "x", direct: { decidedAt: 1, opening: false } } };
    expect(sessionBackToNative(session, 0, { audioStreamIndex: 2, subtitleStreamIndex: null })).toEqual({
      itemId: "film", title: "Film", openId: 3, scene: true, resumeAt: 0, initialAudioStreamIndex: 2, reloadCarry: { subtitleStreamIndex: null },
    });
  });
});
