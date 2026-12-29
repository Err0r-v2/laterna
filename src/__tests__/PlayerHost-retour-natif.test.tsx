// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, cleanup, act, fireEvent } from "@testing-library/react";

// Le lien revenu pendant une version allégée du lecteur serveur (DECISIONS.md §78, `linkClimb.ts`) : le film retourne
// de lui-même au lecteur natif. Le vrai aiguillage de PlayerHost, hls.js et Safari simulés.

vi.mock("@/components/TranslationProvider", () => ({
  useT: () => (key: string) => key,
  useLocale: () => ({ locale: "fr", setLocale: () => {} }),
}));
vi.mock("@/lib/useViewportResizing", () => ({ useViewportResizing: () => false }));
vi.mock("@/lib/useWakeLock", () => ({ useWakeLock: () => {} }));
vi.mock("@/lib/playerBench/bridge", () => ({ publishHandedOver: () => {} }));
vi.mock("@/components/MiniPlayer", () => ({
  MiniPlayerChrome: () => null,
  useMiniPlayerDrag: () => ({ pos: { x: 0, y: 0 }, size: { width: 1, height: 1 }, isDragging: false, handlers: {} }),
}));
vi.mock("@/components/PlaybackInfoPanel", () => ({ PlaybackInfoPanel: () => null }));
type Native = { session: Record<string, unknown>; onFallback: (reason: string, takeover?: Record<string, unknown>, sessionId?: string) => void };
let native: Native | null = null;
vi.mock("@/components/ExperimentalPlayerHost", () => ({
  ExperimentalPlayerHost: (props: Native) => {
    native = props;
    return <div data-testid="natif" />;
  },
}));
vi.mock("@/components/PlayerControls", () => ({ VOLUME_STORAGE_KEY: "volume", PlayerControls: () => null }));
const playback = { session: null as null | Record<string, unknown>, mode: "full", close: vi.fn(), advance: vi.fn(), minimize: vi.fn(), expand: vi.fn() };
vi.mock("@/components/PlaybackProvider", () => ({ usePlayback: () => playback, PLAYER_RELOAD_INTENT_KEY: "reload-intent" }));
vi.mock("@/lib/useAccountPreferences", () => ({ useAccountPreferencesLoader: () => {} }));
vi.mock("@/lib/usePlayerEnabled", () => ({ usePlayerServerFallback: () => true }));
const reported: { kind: string; fields: Record<string, unknown> }[] = [];
vi.mock("@/lib/reportPlayback", () => ({ reportPlayback: (kind: string, fields: Record<string, unknown>) => void reported.push({ kind, fields }) }));
vi.mock("@/lib/swr", () => ({ refreshAfterPlayback: async () => {} }));
/** Le début de l'original, lu d'avance : prêt aussitôt, sauf quand un test le retient. */
const warm = vi.hoisted(() => ({ hold: false, signals: [] as AbortSignal[], handed: [] as (number | null)[] }));
vi.mock("@/lib/nativeWarmup", () => ({
  NATIVE_ZONE_S: 8,
  prepareNative: (_id: string, aim: () => number, signal: AbortSignal) => {
    warm.signals.push(signal);
    aim();
    return warm.hold ? new Promise(() => {}) : Promise.resolve({ hand: (index: number | null) => (warm.handed.push(index), 12) });
  },
}));
vi.mock("@/lib/codecSupport", () => ({ detectCodecSupport: async () => ({}) }));
let nativeHls = false;
vi.mock("@/lib/webkitEngine", () => ({ playsHlsNatively: () => nativeHls }));
vi.mock("@/lib/resumePosition", () => ({ resolveResumeAt: async (_id: string, at: number | undefined) => at ?? 0 }));
vi.mock("@/lib/castRoute", () => ({ castRouteActive: () => false }));
vi.mock("@/lib/usePlaybackSession", () => ({
  usePlaybackSession: () => ({ stop: async () => {}, reportNow: () => {}, resume: () => {} }),
  stopOrphanSession: async () => {},
}));
const reloads = vi.fn();
vi.mock("@/lib/serverReload", async (original) => ({ ...(await original<typeof import("@/lib/serverReload")>()), reloadPage: () => reloads() }));
const destroyed = vi.fn();
vi.mock("hls.js", () => {
  class Hls {
    static isSupported = () => true;
    static Events = {};
    static ErrorTypes = {};
    on() {}
    loadSource() {}
    attachMedia() {}
    destroy() {
      destroyed();
    }
  }
  return { default: Hls };
});

import { PlayerHost } from "@/components/PlayerHost";
import { __forgetLinkClimb } from "@/lib/linkClimb";
import { carriedLighter, forgetLighterCarry, writePlaybackQuality } from "@/lib/playbackQuality";
import { forgetPrewarm } from "@/lib/lighterPrewarm";

const STEP = { targetBps: 600_000, tier: 3 };
const starts: Record<string, unknown>[] = [];
let probes: string[] = [];
let linkBps = 60_000_000;

function streamed(signal: AbortSignal, limit: number) {
  let sent = 0;
  return {
    getReader: () => ({
      read: () =>
        new Promise((resolve, reject) => {
          if (signal.aborted) return reject(new Error("abandon"));
          setTimeout(() => {
            const size = Math.min(limit - sent, linkBps / 80);
            sent += size;
            resolve(size > 0 ? { done: false, value: { byteLength: size } } : { done: true });
          }, 100);
        }),
      cancel: async () => {},
    }),
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(async () => {});
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
  starts.length = 0;
  probes = [];
  playingNow = false;
  warm.hold = false;
  warm.signals = [];
  warm.handed = [];
  linkBps = 60_000_000;
  reported.length = 0;
  reloads.mockClear();
  destroyed.mockClear();
  native = null;
  nativeHls = false;
  __forgetLinkClimb();
  forgetLighterCarry();
  forgetPrewarm();
  writePlaybackQuality("auto");
  playback.session = { itemId: "film", openId: 1, resumeAt: 0, title: "Film" };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url === "/api/jellyfin/playback/start") {
        starts.push(JSON.parse(String(init?.body ?? "{}")));
        const id = `seance-${starts.length}`;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            playSessionId: id,
            mediaSourceId: "source",
            isDirectPlay: false,
            sourceBitrateBps: 16_000_000,
            manifestUrl: `/api/jellyfin/stream/film/master.m3u8?DeviceId=a&MediaSourceId=source&PlaySessionId=${id}`,
            audioTracks: [{ index: 1, language: "fre", isDefault: true }, { index: 2, language: "eng", isDefault: false }],
            subtitleTracks: [{ index: 7, language: "fre", title: null, isDefault: false, url: "/st" }],
            title: "Film",
            playbackInfo: { playMethod: "Transcode", transcodeReasons: [], container: "mkv,webm", requestedVideoCodecs: [], video: { codec: "h264", bitRate: 500_000 }, audio: { codec: "aac", channels: 2, bitRate: 96_000 } },
          }),
        };
      }
      if (String(url).includes("static=true")) {
        probes.push(url);
        const [from, to] = (init!.headers as Record<string, string>).Range.slice(6).split("-").map(Number);
        return { ok: true, status: 206, body: streamed(init!.signal as AbortSignal, to - from + 1) };
      }
      return { ok: true, status: 200, json: async () => ({}), text: async () => "" };
    })
  );
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** Le film avance avec l'horloge tant qu'il joue : le retour se fait à une position, plus à un instant. */
const seconds = async (n: number) => {
  for (let i = 0; i < n; i++) {
    const video = document.querySelector("video");
    if (video && playingNow && !video.paused) {
      video.currentTime += 1;
      await act(async () => void fireEvent(video, new Event("timeupdate")));
    }
    await act(async () => void (await vi.advanceTimersByTimeAsync(1000)));
  }
};
let playingNow = false;
const onNative = () => document.querySelector("[data-testid=natif]") !== null;

/** Le natif cède, puis le lecteur serveur joue à `at`, avec trente secondes d'avance. */
async function handedOver(takeover: Record<string, unknown> | undefined, reason = "connexion trop lente", at = 1234.5) {
  playingNow = false;
  await act(async () => native!.onFallback(reason, takeover, "journal-1"));
  await seconds(4);
  await playing(at);
}
async function playing(at: number) {
  const video = document.querySelector("video")!;
  Object.defineProperty(video, "paused", { value: false, configurable: true });
  Object.defineProperty(video, "readyState", { value: 4, configurable: true });
  Object.defineProperty(video, "duration", { value: 7200, configurable: true });
  Object.defineProperty(video, "seeking", { value: false, configurable: true });
  Object.defineProperty(video, "buffered", { value: { length: 1, start: () => 0, end: () => at + 30 }, configurable: true });
  await act(async () => void fireEvent(video, new Event("loadeddata")));
  Object.defineProperty(video, "currentTime", { value: at, writable: true, configurable: true });
  await act(async () => void fireEvent(video, new Event("playing")));
  await act(async () => void fireEvent(video, new Event("timeupdate")));
  Object.defineProperty(video, "buffered", { value: { length: 1, start: () => 0, end: () => video.currentTime + 30 }, configurable: true });
  playingNow = true;
}
const lighter = (over: Record<string, unknown> = {}) => ({ resumeAt: 1200, audioStreamIndex: 2, subtitleStreamIndex: 7, lighter: STEP, owner: playback.session, ...over });

describe("le lien porte de nouveau l'original", () => {
  it.each([["hls.js", false], ["Safari", true]])("%s : retour au natif, même seconde, mêmes pistes, sans recharger ni renégocier", async (_name, safari) => {
    // Sans relais allégé, la page Safari ne se recharge pas : c'est la lecture dans la page qu'on suit ici.
    playback.session = { itemId: "film", openId: 1, resumeAt: 0, title: "Film", reloadAttempt: 1 };
    nativeHls = safari;
    render(<PlayerHost />);
    await handedOver(lighter());
    expect(onNative()).toBe(false);
    expect(starts).toHaveLength(1);
    await seconds(55);
    expect(probes).toHaveLength(0);
    let at = 0;
    for (let t = 0; t < 40 && !onNative(); t++) {
      at = document.querySelector("video")!.currentTime + 1;
      await seconds(1);
    }
    expect(probes).toEqual(Array(2).fill("/api/jellyfin/stream/film/stream.mkv?static=true&mediaSourceId=source"));
    expect(onNative()).toBe(true);
    expect(native!.session).toMatchObject({ itemId: "film", openId: 1, resumeAt: at, initialAudioStreamIndex: 2, nativeAudioTrack: 12, reloadCarry: { subtitleStreamIndex: 7 } });
    expect(native!.session.lighter).toBeUndefined();
    // La préparation est remise au natif, pour la piste écoutée : ni refermée, ni refaite.
    expect(warm.handed).toEqual([2]);
    expect(warm.signals.map((signal) => signal.aborted)).toEqual([false]);
    expect(reloads).not.toHaveBeenCalled();
    expect(starts).toHaveLength(1);
    // Un seul bilan, qui raconte les sondes et le retour ; et la lecture suivante ne repart pas en allégée.
    const stops = reported.filter((r) => r.kind === "stop");
    expect(stops).toHaveLength(1);
    expect(stops[0].fields).toMatchObject({ why: "unmount", at: Math.round(at), lighterCleared: true });
    expect(stops[0].fields.slowLink).toContain(`retour au lecteur natif à ${Math.round(at)} s`);
    expect((stops[0].fields.diag as Record<string, unknown>).climbProbes).toMatch(/^2 : /);
    expect(carriedLighter()).toBeNull();
  });

  it("Safari, après un retour : une rechute peut de nouveau recharger la page", async () => {
    playback.session = { itemId: "film", openId: 1, resumeAt: 0, title: "Film", reloadAttempt: 1 };
    nativeHls = true;
    render(<PlayerHost />);
    await handedOver(lighter());
    await seconds(95);
    expect(onNative()).toBe(true);
    await act(async () => native!.onFallback("connexion trop lente", lighter({ owner: undefined })));
    expect(reloads).toHaveBeenCalledTimes(1);
  });

  it("une rechute après le retour revient au lecteur serveur, et attend deux fois plus", async () => {
    render(<PlayerHost />);
    await handedOver(lighter());
    await seconds(95);
    expect(onNative()).toBe(true);
    await handedOver({ resumeAt: 1300, audioStreamIndex: 1, subtitleStreamIndex: null, lighter: STEP }, "connexion trop lente", 1310);
    expect(onNative()).toBe(false);
    expect(starts[1]).toMatchObject({ lighter: true, audioStreamIndex: 1 });
    probes = [];
    await seconds(100);
    expect(probes).toHaveLength(0);
    await seconds(60);
    expect(onNative()).toBe(true);
    // Les sous-titres éteints entre-temps le restent.
    expect(native!.session.reloadCarry).toEqual({ subtitleStreamIndex: null });
  });

  it("le palier hérité de la lecture d'avant : même retour, et un refus du natif ensuite ouvre la pleine qualité", async () => {
    playback.session = { itemId: "film", openId: 1, resumeAt: 0, title: "Film", lighter: STEP };
    render(<PlayerHost />);
    await seconds(1);
    await playing(300);
    await seconds(100);
    expect(onNative()).toBe(true);
    await act(async () => native!.onFallback("codec refusé"));
    await seconds(4);
    expect(onNative()).toBe(false);
    expect(starts.at(-1)!.lighter).toBeUndefined();
  });
});

describe("jamais de retour", () => {
  it("fermé pendant la préparation : elle est refermée avec lui", async () => {
    warm.hold = true;
    render(<PlayerHost />);
    await handedOver(lighter());
    await seconds(80);
    expect(warm.signals.map((signal) => signal.aborted)).toEqual([false]);
    cleanup();
    expect(warm.signals[0].aborted).toBe(true);
  });

  const stays = async (setup: () => Promise<void> | void) => {
    render(<PlayerHost />);
    await handedOver(lighter());
    await setup();
    await seconds(200);
    expect(onNative()).toBe(false);
  };

  it("en « Originale », choisie pendant la séance", () => stays(() => act(async () => writePlaybackQuality("original"))));
  it("page cachée", () => stays(() => void vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden")));
  it("vidéo dans une fenêtre à part", () => stays(() => void Object.defineProperty(document.querySelector("video")!, "webkitPresentationMode", { value: "picture-in-picture" })));
  it("en pause", () => stays(() => void Object.defineProperty(document.querySelector("video")!, "paused", { value: true, configurable: true })));
  it("lien resté faible", () => stays(() => void (linkBps = 3_000_000)));
  it("AirPlay lancé pendant la séance", () =>
    stays(() => {
      const video = document.querySelector("video")!;
      Object.defineProperty(video, "webkitCurrentPlaybackTargetIsWireless", { value: true, configurable: true });
      return act(async () => void fireEvent(video, new Event("webkitcurrentplaybacktargetiswirelesschanged")));
    }));
  it("Safari sans geste dans la page : il refuserait de relancer le film", async () => {
    Object.defineProperty(navigator, "userActivation", { value: { hasBeenActive: false }, configurable: true });
    try {
      await stays(() => {});
    } finally {
      delete (navigator as unknown as Record<string, unknown>).userActivation;
    }
  });

  it("le natif a refusé le fichier : ni sonde, ni retour", async () => {
    render(<PlayerHost />);
    await handedOver({ resumeAt: 1200 }, "codec refusé");
    await seconds(200);
    expect(probes).toHaveLength(0);
    expect(onNative()).toBe(false);
  });

  it("une diffusion vers la télé", async () => {
    render(<PlayerHost />);
    await handedOver(lighter({ cast: true }));
    await seconds(200);
    expect(probes).toHaveLength(0);
    expect(onNative()).toBe(false);
  });
});
