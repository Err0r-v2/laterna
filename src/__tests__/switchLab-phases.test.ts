// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LabPlan, Variant } from "@/lib/switchLab/plan";

// La page rechargée d'un essai du labo de bascule (DECISIONS.md §207) : le saut exact toujours, et rien chez Jellyfin après.

vi.mock("@/lib/codecSupport", () => ({ detectCodecSupport: async () => ({}) }));
vi.mock("@/lib/webcodecs/remuxPlayback", () => ({ probePlaybackPath: vi.fn() }));

const item = "b".repeat(32);
const url = `/api/jellyfin/stream/${item}/master.m3u8?PlaySessionId=ps1&DeviceId=dev1`;
let calls: { url: string; body: Record<string, unknown> }[] = [];

const plan = (over: Partial<LabPlan> = {}): LabPlan => ({
  runId: "r", itemId: item, title: "Un film", at: 757.4, mbps: 2.5, prewarm: false, queue: ["now"], phase: "server", nativeS: 12, decidedAt: Date.now(), savedAt: Date.now(), ...over,
});

function fakeVideo() {
  const video = document.createElement("video");
  let at = 0;
  const seeks: number[] = [];
  Object.defineProperty(video, "currentTime", {
    get: () => at,
    set: (v: number) => {
      seeks.push(v);
      at = v;
      setTimeout(() => {
        video.dispatchEvent(new Event("seeked"));
        at = v + 1;
        video.dispatchEvent(new Event("timeupdate"));
      }, 50);
    },
  });
  video.load = () => {
    if (!video.getAttribute("src")) return;
    at = 755;
    setTimeout(() => video.dispatchEvent(new Event("loadeddata")), 200);
  };
  video.play = async () => {};
  video.pause = () => {};
  return { video, seeks };
}

beforeEach(() => {
  vi.useFakeTimers();
  calls = [];
  vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => {
    calls.push({ url: String(input), body: init?.body ? JSON.parse(String(init.body)) : {} });
    if (String(input).startsWith("/api/jellyfin/playback/start")) return Response.json({ playSessionId: "ps1", mediaSourceId: "ms1", manifestUrl: url });
    if (String(input).startsWith("/api/lab/switch?")) return Response.json({ requests: [{ t: 1, kind: "segment", n: 0 }, { t: 2, kind: "segment", n: 247 }] });
    return new Response(null, { status: 204 });
  }));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function play(variant: Variant, over: Partial<LabPlan> = {}) {
  const { playServer } = await import("@/components/switchLab/phases");
  const { video, seeks } = fakeVideo();
  let src = "";
  const load = video.load;
  video.load = () => {
    src = video.getAttribute("src") || src;
    load();
  };
  const done = playServer(video, plan({ queue: [variant], ...over }), variant, { onStream: () => {}, onTap: () => {} }, new AbortController().signal);
  await vi.advanceTimersByTimeAsync(60_000);
  return { result: await done, seeks, src };
}

describe("la version allégée d'un essai", () => {
  it.each(["now", "a", "b", "ab"] as const)("%s : le saut exact est toujours fait, une fois", async (variant) => {
    const { result, seeks } = await play(variant);
    expect(seeks).toEqual([757.4]);
    expect(result).toMatchObject({ clockGapS: 0, firstPictureGapS: -2.4, segments: [0, 247], fromZero: true });
    expect(result.error).toBeUndefined();
  });

  it("A remplace le `#t=` par la balise ; B seul retire l'attente", async () => {
    const now = await play("now");
    const a = await play("a");
    const b = await play("b");
    expect(now.src).toMatch(/#t=757/);
    expect(a.src).not.toContain("#t=");
    expect(b.src).toMatch(/#t=757/);
    expect(calls.filter((c) => c.url === "/api/lab/switch" && "startAt" in c.body).map((c) => c.body.startAt)).toEqual([null, 757.4, null]);
    expect(now.result.sourceMs).toBeGreaterThanOrEqual(3000);
    expect(b.result.sourceMs).toBeLessThan(1000);
  });

  it("rien n'est annoncé à Jellyfin, et le transcodage est arrêté", async () => {
    await play("ab");
    expect(calls.find((c) => c.url.endsWith("/playback/start"))?.body.prewarm).toBe(true);
    expect(calls.filter((c) => c.url.startsWith("/api/jellyfin/playback/")).map((c) => c.url)).toEqual(["/api/jellyfin/playback/start", "/api/jellyfin/playback/stop"]);
    expect(calls.find((c) => c.url.endsWith("/playback/stop"))?.body).toMatchObject({ prewarm: true, itemId: item, playSessionId: "ps1", mediaSourceId: "ms1", deviceId: "dev1" });
  });

  it("une erreur de Safari est dite, et le transcodage arrêté quand même", async () => {
    const { playServer } = await import("@/components/switchLab/phases");
    const { video } = fakeVideo();
    video.load = () => void setTimeout(() => video.dispatchEvent(new Event("error")), 100);
    const done = playServer(video, plan(), "b", { onStream: () => {}, onTap: () => {} }, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(60_000);
    expect((await done).error).toMatch(/^media/);
    expect(calls.some((c) => c.url.endsWith("/playback/stop"))).toBe(true);
  });
});
