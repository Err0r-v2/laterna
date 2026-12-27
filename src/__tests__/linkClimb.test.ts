import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// La remontée en qualité pendant le film (27/12/2026) : ce qu'un lien revenu permet, la sonde, et le passage.

const prewarms: Record<string, unknown>[] = [];
const cancelled: unknown[] = [];
vi.mock("@/lib/lighterPrewarm", () => ({
  startPrewarm: (options: Record<string, unknown>) => {
    const prewarm = { ...options, state: "running", data: null };
    prewarms.push(prewarm);
    return prewarm;
  },
  cancelPrewarm: (prewarm: Record<string, unknown>) => {
    prewarm.state = "cancelled";
    cancelled.push(prewarm);
  },
  prewarmGone: (prewarm: { state: string }) => prewarm.state === "cancelled" || prewarm.state === "used",
}));

import { CLIMB_CALM_MS, CLIMB_LEAD_S, CLIMB_RETRY_MS, CLIMB_WAIT_MAX_MS, CLIMB_WAIT_MS, LinkClimb, climbTarget, probeLink, type ClimbHost } from "@/lib/linkClimb";
import type { LighterStep } from "@/lib/slowLinkPolicy";

const at = (targetBps: number, tier = 3): LighterStep => ({ targetBps, tier });

describe("climbTarget", () => {
  it("l'original dès 1,3 fois son débit", () => {
    expect(climbTarget(30_000_000, 21_000_000, at(1_500_000))).toEqual({ kind: "original" });
    expect(climbTarget(27_000_000, 21_000_000, at(1_500_000))).toEqual({ kind: "step", step: { targetBps: 13_500_000, tier: 2 } });
  });

  it("sinon la moitié du lien, ou un palier fixe sous 1,5 Mbit/s", () => {
    expect(climbTarget(5_000_000, 21_000_000, at(350_000))).toEqual({ kind: "step", step: { targetBps: 2_500_000, tier: 2 } });
    expect(climbTarget(1_400_000, 21_000_000, at(350_000))).toEqual({ kind: "step", step: { targetBps: 1_000_000, tier: 2 } });
    expect(climbTarget(900_000, 21_000_000, at(350_000))).toEqual({ kind: "step", step: { targetBps: 600_000, tier: 2 } });
  });

  it("rien pour un gain trop mince, un lien inconnu ou toujours lent", () => {
    expect(climbTarget(6_000_000, 21_000_000, at(2_500_000))).toBeNull();
    expect(climbTarget(null, 21_000_000, at(350_000))).toBeNull();
    expect(climbTarget(400_000, 21_000_000, at(350_000))).toBeNull();
  });

  it("original interdit ou de débit inconnu : un palier, jamais au-dessus de la source ni de 20 Mbit/s", () => {
    expect(climbTarget(100_000_000, 10_000_000, at(1_500_000), false)).toEqual({ kind: "step", step: { targetBps: 9_000_000, tier: 2 } });
    expect(climbTarget(100_000_000, null, at(1_500_000))).toEqual({ kind: "step", step: { targetBps: 20_000_000, tier: 2 } });
    expect(climbTarget(100_000_000, 1_600_000, at(1_000_000), false)).toBeNull();
  });
});

/** Un fichier livré par morceaux de 100 ms à ce débit. */
function serve(bps: number) {
  const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
    const total = Number(/bytes=0-(\d+)/.exec((init.headers as Record<string, string>).Range)![1]) + 1;
    let sent = 0;
    return {
      ok: true,
      body: {
        getReader: () => ({
          read: () =>
            new Promise((resolve, reject) => {
              init.signal!.addEventListener("abort", () => reject(new Error("abandon")));
              if (sent >= total) return resolve({ done: true, value: undefined });
              const size = Math.min(total - sent, Math.round(bps / 80));
              sent += size;
              setTimeout(() => resolve({ done: false, value: { byteLength: size } }), 100);
            }),
          cancel: async () => {},
        }),
      },
    };
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date", "performance"] });
  prewarms.length = 0;
  cancelled.length = 0;
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("probeLink", () => {
  it("mesure le débit, sans dépasser trois secondes ni sa part du fichier", async () => {
    const fetchMock = serve(8_000_000);
    const slow = probeLink("/film", 20_000_000, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(3_200);
    expect(await slow).toBeCloseTo(8_000_000, -5);
    expect(fetchMock.mock.calls[0][1].headers).toEqual({ Range: `bytes=0-${11_250_000 - 1}` });
    serve(100_000_000);
    const fast = probeLink("/film", 20_000_000, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await fast).toBeGreaterThan(80_000_000);
  });

  it("rien de sûr : abandon, refus, ou un lien muet", async () => {
    serve(8_000_000);
    const abort = new AbortController();
    const stopped = probeLink("/film", 20_000_000, abort.signal);
    await vi.advanceTimersByTimeAsync(500);
    abort.abort();
    expect(await stopped).toBeNull();
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, body: null })));
    expect(await probeLink("/film", null, new AbortController().signal)).toBeNull();
    serve(100_000);
    const mute = probeLink("/film", 20_000_000, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(8_000);
    expect(await mute).toBeNull();
  });
});

/** L'attente, puis la sonde. */
const FIRST_TRY_S = CLIMB_WAIT_MS / 1000 + 3;

describe("LinkClimb", () => {
  let state: { ready: boolean; position: number; buffer: number; remaining: number; step: LighterStep | null; capacity: number | null };
  let climbs: { target: unknown; at: number }[];
  let host: ClimbHost;
  let climb: LinkClimb;

  beforeEach(() => {
    state = { ready: true, position: 100, buffer: 30, remaining: 3000, step: at(350_000), capacity: 40_000_000 };
    climbs = [];
    climb = new LinkClimb();
    host = {
      itemId: "film",
      ready: () => state.ready,
      position: () => state.position,
      remaining: () => state.remaining,
      bufferAhead: () => state.buffer,
      currentStep: () => state.step,
      sourceBps: () => 20_000_000,
      capacityBps: () => state.capacity,
      maxBitrate: () => 100_000_000,
      audioStreamIndex: () => 2,
      probeUrl: () => "/film",
      note: () => {},
      climb: (target, position) => climbs.push({ target, at: position }),
    };
  });

  /** Le film avance d'une seconde par seconde. */
  async function run(seconds: number) {
    for (let i = 0; i < seconds; i++) {
      climb.tick(host, Date.now());
      await vi.advanceTimersByTimeAsync(1_000);
      state.position += 1;
    }
  }
  const warm = (playMethod = "DirectStream", isDirectPlay = false) => Object.assign(prewarms.at(-1)!, { state: "ready", data: { isDirectPlay, playbackInfo: { playMethod } } });

  it("une minute, une sonde, l'original préparé plus loin, puis le passage à cet endroit", async () => {
    const fetchMock = serve(60_000_000);
    await run(CLIMB_WAIT_MS / 1000);
    expect(fetchMock).not.toHaveBeenCalled();
    await run(3);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(prewarms).toHaveLength(1);
    expect(prewarms[0]).toMatchObject({ itemId: "film", step: null, audioStreamIndex: 2, maxBitrate: 100_000_000 });
    const start = prewarms[0].startSeconds as number;
    warm();
    await run(5);
    expect(climbs).toHaveLength(0);
    await run(CLIMB_LEAD_S);
    expect(climbs).toEqual([{ target: { kind: "original" }, at: start }]);
    expect(cancelled).toHaveLength(0);
  });

  it.each([["Transcode", false], ["DirectPlay", true]])("un original en %s est refermé : un palier le remplace", async (method, direct) => {
    serve(60_000_000);
    await run(FIRST_TRY_S);
    warm(method, direct);
    await run(4);
    expect(cancelled).toHaveLength(1);
    expect(prewarms[1]).toMatchObject({ step: { targetBps: 18_000_000 } });
    warm("Transcode");
    await run(CLIMB_LEAD_S + 1);
    expect(climbs).toHaveLength(1);
    expect(climbs[0].target).toMatchObject({ kind: "step" });
  });

  it("aucune sonde tant que le lien reste lent, le tampon court, la lecture arrêtée ou la fin proche", async () => {
    const fetchMock = serve(60_000_000);
    for (const change of [{ capacity: 400_000 }, { capacity: null }, { buffer: 5 }, { ready: false }, { remaining: 60 }]) {
      const before = { ...state };
      Object.assign(state, change);
      await run(FIRST_TRY_S + 10);
      Object.assign(state, before);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("un tampon qui fond toutes les vingt secondes, même sur un lien rapide par moments : jamais de remontée", async () => {
    const fetchMock = serve(60_000_000);
    for (let i = 0; i < 30; i++) {
      state.buffer = 4;
      await run(2);
      state.buffer = 30;
      await run(18);
    }
    expect(fetchMock).not.toHaveBeenCalled();
    await run(CLIMB_CALM_MS / 1000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("une sonde décevante : rien de préparé, et une minute avant la suivante", async () => {
    const fetchMock = serve(500_000);
    await run(FIRST_TRY_S + 5);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(prewarms).toHaveLength(0);
    await run(CLIMB_RETRY_MS / 1000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("un saut ailleurs, une pause ou un préchauffage en retard : refermé, aucun passage", async () => {
    serve(60_000_000);
    await run(FIRST_TRY_S);
    state.position += 600;
    await run(1);
    expect(cancelled).toHaveLength(1);
    await run(CLIMB_RETRY_MS / 1000 + 2);
    expect(prewarms).toHaveLength(2);
    state.ready = false;
    await run(1);
    expect(cancelled).toHaveLength(2);
    state.ready = true;
    await run(CLIMB_RETRY_MS / 1000 + 2 + CLIMB_LEAD_S + 3);
    expect(prewarms).toHaveLength(3);
    expect(cancelled).toHaveLength(3);
    expect(climbs).toHaveLength(0);
  });

  it("une rechute après chaque remontée double l'attente, jusqu'à une demi-heure ; un autre titre repart d'une minute", async () => {
    const fetchMock = serve(60_000_000);
    let wait = CLIMB_WAIT_MS;
    for (let round = 0; round < 7; round++) {
      climb.descended(Date.now());
      if (round > 0) wait = Math.min(CLIMB_WAIT_MAX_MS, wait * 2);
      const calls = fetchMock.mock.calls.length;
      await run(wait / 1000 - 1);
      expect(fetchMock).toHaveBeenCalledTimes(calls);
      await run(4);
      expect(fetchMock).toHaveBeenCalledTimes(calls + 1);
      warm();
      await run(CLIMB_LEAD_S + 1);
      expect(climbs).toHaveLength(round + 1);
    }
    climb.reset();
    const calls = fetchMock.mock.calls.length;
    await run(FIRST_TRY_S);
    expect(fetchMock).toHaveBeenCalledTimes(calls + 1);
  });
});
