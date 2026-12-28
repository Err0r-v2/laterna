// La bascule fluide d'une version allégée à l'autre (DECISIONS.md §210), le vrai `FluidSwitch` sur un lien calculé : descendre,
// remonter, et refaire la source là où un tampon ne change pas de codec (WebKit, simulé par `needsRebuild`).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FluidSwitch, LightUnfit, SoundTooHeavy, type FluidHost } from "@/lib/fluidSwitch";
import { negotiateLight } from "@/lib/fluidNegotiation";
import type { LightSession } from "@/lib/webcodecs/lightSession";
import type { RemuxPlayback } from "@/lib/webcodecs/remuxPlayback";
import { SlowLog } from "@/lib/slowLinkPolicy";

vi.mock("@/lib/codecSupport", () => ({ detectCodecSupport: async () => ({ video: {}, audio: {} }) }));
vi.mock("@/lib/webkitEngine", () => ({ isWebKit: () => true }));

interface Load {
  left: number;
  since: number;
  done: () => void;
}
/** Une version ouverte : son adresse dit son débit et son son (« 1500000:aac »). */
class Session {
  readonly mediaBps: number;
  readonly codec: string;
  readonly segments = Array.from({ length: 2000 }, (_, i) => ({ at: i * 3, duration: 3 }));
  readonly video = { mime: "video/mp4", codec: "avc1" };
  readonly audio: { mime: string; codec: string };
  /** Le segment en route pour la lecture, et ceux du raccord. */
  next: Load | null = null;
  joins: Load[] = [];
  best = 0;
  loaded = false;
  constructor(readonly url: string) {
    this.mediaBps = Number(url.split(":")[0]);
    this.codec = url.split(":")[1];
    this.audio = { mime: `audio/mp4; codecs="${this.codec}"`, codec: this.codec };
  }
  get bestBps() {
    return this.best || null;
  }
  get silentMs() {
    return this.next ? Math.max(1, Date.now() - this.next.since) : 0;
  }
  bytes = () => new Promise<void>((done) => this.joins.push({ left: this.mediaBps * 3, since: Date.now(), done }));
  abandon = () => void (this.joins = []);
  close = () => {};
}
const opened: Session[] = [];
/** Ce que la négociation et la liste demandent au lien ; vide, elles ne coûtent que du temps. */
let small: ((bits: number) => Promise<void>) | null = null;
vi.mock("@/lib/webcodecs/lightSession", () => ({
  LightSession: {
    open: async (url: string) => {
      await small?.(0.8e6);
      await new Promise((resolve) => setTimeout(resolve, 3000));
      const session = new Session(url);
      opened.push(session);
      return session;
    },
  },
}));

const NEED = 20e6;
const DT = 0.1;

/** Un morceau du fichier : 1 Mio, compté une fois arrivé — sur un lien lent, rien ne se mesure pendant dix secondes. */
const CHUNK_BITS = 8.4e6;

/** `opening` : l'avance d'un film qui vient de s'ouvrir, l'original lu par six morceaux à la fois, et la demande qui passe par ce lien. */
function world({ webkit = false, negotiate, opening }: { webkit?: boolean; negotiate?: FluidHost["negotiate"]; opening?: number } = {}) {
  let [mbps, lead] = [60, opening ?? 30];
  let [held, frozen] = [false, 0];
  let chunks: Load[] = [];
  let asks: Load[] = [];
  let arrivedAt = Date.now();
  const spans: { from: number; to: number; bits: number }[] = [];
  small = opening === undefined ? null : (bits) => new Promise((done) => asks.push({ left: bits, since: Date.now(), done }));
  let playing: Session | null = null;
  let buffer = "ec-3";
  let got: { at: number; bits: number }[] = [];
  let staged: { seconds: number; enough: (s: number, b: number) => boolean; done: (ok: boolean) => void } | null = null;
  const passages: { at: number; how: string; to: string; lead: number }[] = [];
  const asked: { bps: number; sound: string | null; copied: boolean | null }[] = [];
  const reports: Record<string, unknown>[] = [];
  const notes = new SlowLog();
  const video = { currentTime: 1000, duration: 7200, paused: false, seeking: false };
  const rebuildFails = { on: false };
  const go = (how: string, session: Session | null, reload = false) => {
    passages.push({ at: Date.now() / 1000, how, to: session ? `${session.mediaBps / 1e6}` : "original", lead });
    playing = session;
    if (session) session.next = null;
    if (reload) lead = 0;
    // Le segment attendu avant de passer est gardé par la séance : il n'est pas chargé deux fois.
    if (session?.loaded) lead += 3;
    fluid.joins += 1;
    return true;
  };
  const codecOf = (session: Session | null) => session?.codec ?? "ec-3";
  const fluid = {
    get leadS() {
      return lead;
    },
    joinTargetS: 0,
    sound: { mime: 'audio/mp4; codecs="ec-3"', copied: true },
    joins: 0,
    lastJoin: null,
    get onScreen() {
      return playing;
    },
    gone: false,
    get awaitedMs() {
      return opening === undefined ? 1 : chunks.length ? Date.now() - arrivedAt : 0;
    },
    get stageAhead() {
      return staged !== null;
    },
    yieldLink: (yielded: boolean, now?: boolean) => {
      held = yielded;
      if (now) chunks = chunks.slice(0, 1);
    },
    joinIndex: () => (lead > 1.5 ? 0 : null),
    warmReload: () => {},
    needsRebuild: (session: LightSession | null) => webkit && codecOf(session as unknown as Session | null) !== buffer,
    rebuild: async (session: LightSession | null) => {
      if (rebuildFails.on) throw new Error("source refusée");
      buffer = codecOf(session as unknown as Session | null);
      return go("refaite", session as unknown as Session | null);
    },
    toLight: async (session: LightSession, reload: boolean) => go(reload ? "rechargée" : "raccord", session as unknown as Session, reload),
    stage: (enough: (s: number, b: number) => boolean) => new Promise<boolean>((done) => (staged = { seconds: 0, enough, done })),
    cancelStage: () => {
      staged?.done(false);
      staged = null;
    },
    toOriginal: async () => {
      staged = null;
      return go("raccord", null);
    },
  };
  const host: FluidHost = {
    negotiate: async (step, at, sound, signal) => {
      asked.push({ bps: step.targetBps, sound: sound?.codec ?? null, copied: sound?.copied ?? null });
      await small?.(20_000);
      if (negotiate) return negotiate(step, at, sound, signal);
      return { manifestUrl: `${step.targetBps}:${sound?.codec === "eac3" ? "ec-3" : "mp4a"}`, stop: () => {} };
    },
    playback: () => ({ fluid }) as unknown as RemuxPlayback,
    video: () => video as unknown as HTMLVideoElement,
    needBps: () => NEED,
    measure: (ms) => {
      if (opening !== undefined) {
        const from = Date.now() - ms;
        const seen = spans.filter((x) => x.to > from);
        const over = (x: (typeof spans)[number]) => x.to - Math.max(x.from, from);
        let [receivingMs, end] = [0, from];
        for (const x of [...seen].sort((a, b) => a.from - b.from)) {
          receivingMs += Math.max(0, x.to - Math.max(x.from, end));
          end = Math.max(end, x.to);
        }
        return { bytes: seen.reduce((n, x) => n + ((x.bits / 8) * over(x)) / Math.max(1, x.to - x.from), 0), receivingMs } as never;
      }
      const last = got.filter((g) => Date.now() - g.at <= ms);
      return { bytes: last.reduce((n, g) => n + g.bits / 8, 0), receivingMs: last.length * DT * 1000 } as never;
    },
    allowed: () => true,
    blocked: () => false,
    unstable: () => false,
    log: () => notes,
    trace: () => {},
    report: (fields) => void reports.push(fields),
    changed: () => {},
  };
  const fluidSwitch = new FluidSwitch(host);
  fluidSwitch.start();
  const load = (l: Load, bits: number) => {
    l.left -= bits;
    if (l.left <= 0) l.done();
    return l.left <= 0;
  };
  /** Un dixième de seconde : tout ce qui se charge se partage le lien. */
  const step = async () => {
    const light = playing;
    if (light && !light.next && lead < 27) light.next = { left: light.mediaBps * 3, since: Date.now(), done: () => {} };
    const joins = opened.flatMap((s) => s.joins.map((j) => [s, j] as const));
    const original = !light && lead < 30;
    if (opening !== undefined) {
      if (light) chunks = [];
      else while (original && chunks.length < (held ? 1 : 6)) {
        if (chunks.length === 0) arrivedAt = Date.now();
        chunks.push({ left: CHUNK_BITS, since: Date.now(), done: () => {} });
      }
    }
    const reading = opening === undefined ? Number(original) : chunks.length;
    const flows = joins.length + Number(!!light?.next) + reading + asks.length + Number(!!staged);
    const each = (mbps * 1e6 * DT) / Math.max(1, flows);
    if (flows) got = [...got, { at: Date.now(), bits: each * flows }].slice(-200);
    const seen = (l: Load, bits: number) => spans.push({ from: l.since, to: Date.now(), bits });
    for (const chunk of [...chunks])
      if (load(chunk, each)) {
        chunks = chunks.filter((c) => c !== chunk);
        arrivedAt = Date.now();
        seen(chunk, CHUNK_BITS);
        lead += CHUNK_BITS / NEED;
      }
    for (const ask of [...asks])
      if (load(ask, each)) {
        asks = asks.filter((a) => a !== ask);
        seen(ask, 0.8e6);
      }
    for (const [session, join] of joins) if (load(join, each)) {
      session.loaded = true;
      session.joins = session.joins.filter((j) => j !== join);
    }
    if (light?.next && load(light.next, each)) {
      light.best = Math.max(light.best, (light.mediaBps * 3000) / Math.max(100, Date.now() - light.next.since));
      light.next = null;
      lead += 3;
    }
    if (original && opening === undefined) lead += each / NEED;
    if (staged) {
      staged.seconds += each / NEED;
      if (staged.enough(staged.seconds, 0)) staged.done(true);
    }
    // Ce qui manque à ce pas : un filet d'octets ne fait pas jouer le film.
    frozen += Math.max(0, DT - lead);
    lead = Math.max(0, lead - DT);
    video.currentTime += lead > 0 ? DT : 0;
    await vi.advanceTimersByTimeAsync(DT * 1000);
  };
  return {
    fluidSwitch,
    asked,
    passages,
    reports,
    notes,
    video,
    rebuildFails,
    frozen: () => frozen,
    empty: () => void (lead = 0),
    to: () => passages.map((p) => p.to),
    run: async (seconds: number, link: number) => {
      mbps = link;
      for (let i = 0; i < seconds / DT; i++) await step();
    },
    until: async (seen: () => boolean, link: number, limit = 200) => {
      mbps = link;
      for (let i = 0; i < limit / DT && !seen(); i++) await step();
      expect(seen()).toBe(true);
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  opened.length = 0;
  vi.stubGlobal("MediaSource", { isTypeSupported: () => true });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("d'une version allégée à l'autre", () => {
  it("un lien tombé à 0,8 : 1,5 d'abord, puis le palier qu'il porte, et plus rien ne bouge", async () => {
    const w = world();
    await w.run(200, 0.8);
    expect(w.to()).toEqual(["1.5", "0.6"]);
    expect(w.fluidSwitch.counts).toMatchObject({ down: 2, raised: 0, rebuilt: 0 });
    expect(w.reports.at(-1)).toMatchObject({ to: "light", lighterMbps: 0.6, fromMbps: 1.5 });
    w.fluidSwitch.close();
  });

  it("après une chute, le palier se choisit sur le dernier segment, pas sur le meilleur", async () => {
    const w = world();
    await w.until(() => w.fluidSwitch.state === "light", 3);
    expect(w.to()).toEqual(["1.5"]);
    await w.run(12, 2.8);
    const before = w.asked.length;
    await w.until(() => w.asked.length > before, 0.4);
    expect(w.asked[before].bps).toBe(350_000);
    w.fluidSwitch.close();
  });

  it("le lien se remet : palier par palier, puis l'original ; le journal distingue les montées", async () => {
    const w = world();
    await w.until(() => w.fluidSwitch.step?.targetBps === 350_000, 0.4);
    await w.run(90, 2.6);
    expect(w.fluidSwitch.step?.targetBps).toBe(1_500_000);
    expect(w.fluidSwitch.counts.raised).toBeGreaterThan(0);
    expect(w.fluidSwitch.fields().fluid).toContain(`p${w.fluidSwitch.counts.raised} k0`);
    expect(w.notes.fields().slowLink).toContain("source montée 1.5 Mb/s après");
    await w.until(() => w.fluidSwitch.state === "original", 80);
    expect(w.passages.filter((p) => p.how === "rechargée")).toEqual([]);
    w.fluidSwitch.close();
  });

  it("le lien retombe pendant une montée : elle est rendue, rien n'est compté contre la bascule", async () => {
    const w = world();
    await w.until(() => w.fluidSwitch.step?.targetBps === 350_000, 0.4);
    const before = w.passages.length;
    await w.until(() => w.fluidSwitch.live().next?.kind === "preparing", 2.6);
    await w.run(40, 0.36);
    expect(w.passages).toHaveLength(before);
    expect(w.fluidSwitch.usable).toBe(true);
    w.fluidSwitch.close();
  });

  it("des montées refusées par le serveur n'arrêtent pas la bascule", async () => {
    let low = false;
    const w = world({
      negotiate: async (step) => {
        if (low && step.targetBps > 350_000) throw new LightUnfit("refusée");
        low ||= step.targetBps === 350_000;
        return { manifestUrl: `${step.targetBps}:mp4a`, stop: () => {} };
      },
    });
    await w.until(() => w.fluidSwitch.step?.targetBps === 350_000, 0.4);
    const before = w.asked.length;
    await w.run(200, 2.6);
    expect(w.asked.length - before).toBeGreaterThan(1);
    // L'attente double : pas une demande toutes les vingt secondes.
    expect(w.asked.length - before).toBeLessThan(5);
    expect(w.fluidSwitch.usable).toBe(true);
    expect(w.fluidSwitch.step?.targetBps).toBe(350_000);
    w.fluidSwitch.close();
  });

  it("un blocage pendant une montée la rend, au lieu de recharger la position sur une version plus lourde", async () => {
    const w = world();
    await w.until(() => w.fluidSwitch.step?.targetBps === 350_000, 0.4);
    await w.until(() => w.fluidSwitch.live().next?.kind === "preparing", 2.6);
    const before = w.passages.length;
    expect(w.fluidSwitch.urgent()).toBe(true);
    expect(w.fluidSwitch.live().next).toBeNull();
    await w.run(5, 2.6);
    expect(w.passages).toHaveLength(before);
    w.fluidSwitch.close();
  });

  it("le lien tombe pendant la préparation : 1,5 d'abord ; moins seulement quand le segment à 1,5 ne passe pas", async () => {
    const w = world();
    await w.until(() => w.fluidSwitch.live().next?.kind === "preparing", 10);
    expect(w.asked.map((a) => a.bps)).toEqual([5_000_000]);
    await w.until(() => w.passages.length > 0, 0.3);
    expect(w.asked.map((a) => a.bps)).toEqual([5_000_000, 1_500_000, 350_000]);
    expect(w.to()).toEqual(["0.35"]);
    w.fluidSwitch.close();
  });

  it("à l'arrêt, une version prête que le lien ne porte plus n'est pas rechargée : celle qui passe est demandée", async () => {
    const w = world();
    await w.until(() => w.fluidSwitch.live().next?.kind === "ready", 10);
    await w.run(4, 1);
    if (w.passages.length === 0) w.fluidSwitch.urgent();
    await w.until(() => w.passages.length > 0, 1);
    expect(w.to()).toEqual(["1.5"]);
    w.fluidSwitch.close();
  });

  it("un saut fait repartir l'encodeur : son attente n'est pas un lien lent", async () => {
    const w = world();
    await w.until(() => w.fluidSwitch.state === "light", 4);
    await w.run(10, 4);
    const before = w.asked.length;
    w.video.currentTime += 600;
    // Rien n'arrive pendant neuf secondes, puis tout revient.
    await w.run(9, 0.0001);
    await w.run(10, 8);
    expect(w.asked.slice(before).filter((a) => a.bps < 1_500_000)).toEqual([]);
    w.fluidSwitch.close();
  });
});

describe("une version trop lourde sur un lien effondré", () => {
  it("elle joue : la suivante descend encore pendant sa préparation, dès que le lien se mesure", async () => {
    const w = world();
    await w.until(() => w.fluidSwitch.state === "light", 12);
    expect(w.to()).toEqual(["6"]);
    await w.run(90, 0.5);
    // 1,5 demandé sur ce que le segment en route laissait croire, puis repris plus bas sans avoir joué.
    expect(w.asked.map((a) => a.bps).slice(1, 3)).toEqual([1_500_000, 600_000]);
    expect(w.to()).toEqual(["6", "0.6", "0.35"]);
    expect(w.frozen()).toBeLessThan(10);
    w.fluidSwitch.close();
  });

  it("prête, le film arrêté : elle cède sans avoir joué si son premier segment ne passe pas", async () => {
    const w = world();
    await w.until(() => w.fluidSwitch.live().next?.kind === "ready", 12);
    expect(w.asked[0].bps).toBe(6_000_000);
    w.empty();
    await w.run(30, 0.4);
    expect(w.to()).not.toContain("6");
    expect(w.passages.length).toBeGreaterThan(0);
    w.fluidSwitch.close();
  });
});

describe("une chute juste après l'ouverture : peu d'avance, six morceaux de l'original en route", () => {
  const fall = async (link: number, seconds = 90) => {
    const w = world({ opening: 5 });
    await w.run(4, 30);
    await w.run(seconds, link);
    w.fluidSwitch.close();
    return w;
  };

  it.each([
    [0.8, 10],
    [0.5, 11],
  ])("à %s Mb/s, moins de %s secondes figées, et le palier que le lien porte", async (link, limit) => {
    const w = await fall(link);
    expect(w.frozen()).toBeLessThan(limit);
    expect(w.passages.length).toBeGreaterThan(0);
    expect(w.asked.at(-1)!.bps).toBeLessThanOrEqual(600_000);
  });

  it("un lien qui porte le film ne bascule jamais, même mesuré bas pendant l'ouverture", async () => {
    for (const link of [26, 45, 60]) {
      const w = world({ opening: 0 });
      await w.run(60, link);
      expect(w.passages).toEqual([]);
      w.fluidSwitch.close();
    }
  });

  it("une panne le film arrêté ne coûte ni une minute, ni la main", async () => {
    let failing = true;
    const w = world({
      opening: 3,
      negotiate: async (step) => {
        if (failing) throw new TypeError("Failed to fetch");
        return { manifestUrl: `${step.targetBps}:ec-3`, stop: () => {} };
      },
    });
    await w.run(20, 0.8);
    failing = false;
    expect(w.fluidSwitch.usable).toBe(true);
    await w.until(() => w.passages.length > 0, 0.8, 15);
    w.fluidSwitch.close();
  });
});

describe("là où un tampon ne change pas de codec de son (WebKit, E-AC-3 copié)", () => {
  it("sous 1,5, l'AAC est demandé d'emblée ; la source est refaite une fois, l'avance presque vide, et l'AAC reste en remontant", async () => {
    const w = world({ webkit: true });
    await w.until(() => (w.fluidSwitch.step?.targetBps ?? Infinity) < 1_500_000, 0.8);
    expect(w.asked[0]).toEqual({ bps: 1_500_000, sound: "eac3", copied: true });
    expect(w.asked.slice(1).every((a) => a.sound === "aac" && a.copied === false)).toBe(true);
    const rebuilt = w.passages.filter((p) => p.how === "refaite");
    expect(rebuilt).toHaveLength(1);
    expect(rebuilt[0].lead).toBeLessThanOrEqual(2);
    expect(w.fluidSwitch.usable).toBe(true);
    expect(w.reports.at(-1)).toMatchObject({ rebuilt: true, reloaded: false });

    await w.run(80, 2.6);
    expect(w.fluidSwitch.step?.targetBps).toBe(1_500_000);
    expect(w.asked.at(-1)).toEqual({ bps: 1_500_000, sound: "aac", copied: false });
    expect(w.passages.filter((p) => p.how === "refaite")).toHaveLength(1);

    // Le retour : la source est refaite sur l'original, une fois l'essai réussi.
    await w.until(() => w.fluidSwitch.state === "original", 80);
    expect(w.passages.at(-1)).toMatchObject({ how: "refaite", to: "original" });
    expect(w.fluidSwitch.counts).toMatchObject({ rebuilt: 2, up: 1 });
    w.fluidSwitch.close();
  });

  it("le son d'origine trop lourd à 1,5 : l'AAC est demandé aussitôt, sans compter d'échec", async () => {
    const w = world({
      webkit: true,
      negotiate: async (step, _at, sound) => {
        if (sound?.copied) throw new SoundTooHeavy("son trop lourd pour ce palier");
        return { manifestUrl: `${step.targetBps}:mp4a`, stop: () => {} };
      },
    });
    await w.until(() => w.fluidSwitch.state === "light", 3);
    expect(w.asked.slice(0, 2).map((a) => [a.bps, a.sound])).toEqual([
      [w.asked[0].bps, "eac3"],
      [w.asked[0].bps, "aac"],
    ]);
    expect(w.passages.map((p) => p.how)).toEqual(["refaite"]);
    // La coupure se voit : l'original joue d'abord presque tout ce qu'il a d'avance.
    expect(w.passages[0].lead).toBeLessThanOrEqual(2);
    expect(w.fluidSwitch.usable).toBe(true);
    w.fluidSwitch.close();
  });

  it("la source ne peut pas être refaite : l'autre bascule a la main, et rien n'est redemandé", async () => {
    const w = world({ webkit: true });
    w.rebuildFails.on = true;
    await w.run(200, 0.8);
    expect(w.fluidSwitch.usable).toBe(false);
    expect(w.asked.filter((a) => a.bps < 1_500_000)).toHaveLength(1);
    expect(w.to()).toEqual(["1.5"]);
    w.fluidSwitch.close();
  });
});

describe("la demande au serveur", () => {
  it("l'AAC ne promet pas le son d'origine ; un refus du son se distingue des autres", async () => {
    const bodies: Record<string, unknown>[] = [];
    let status = 409;
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      return new Response("{}", { status });
    });
    const ask = (codec: string, copied: boolean) => negotiateLight("film", 1, { targetBps: 1_000_000, tier: 2 }, 10, { codec, copied }, new AbortController().signal);
    await expect(ask("eac3", true)).rejects.toBeInstanceOf(SoundTooHeavy);
    status = 500;
    await expect(ask("aac", false)).rejects.not.toBeInstanceOf(LightUnfit);
    expect(bodies[0]).toMatchObject({ keepAudio: true, soundFixed: true });
    expect(bodies[1]).not.toHaveProperty("keepAudio");
    expect(bodies[1]).not.toHaveProperty("soundFixed");
  });
});
