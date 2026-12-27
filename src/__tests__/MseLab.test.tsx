// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

// La page du labo « même lecteur, autre source » : un seul bouton, et rien qui encode encore une fois l'essai fini.

const item = "b".repeat(32);
vi.mock("swr", () => ({ default: () => ({ data: { items: [{ jellyfinItemId: item, title: "Un film", runtimeMinutes: 100 }], rows: {}, spotlight: [] } }) }));
vi.mock("@/components/TranslationProvider", () => ({ useT: () => (key: string) => key }));
vi.mock("@/lib/codecSupport", () => ({ detectCodecSupport: async () => ({ video: {}, audio: {} }) }));
vi.mock("@/lib/directInfo", () => ({ fetchDirectInfo: async () => ({ streamUrl: "/f", sizeBytes: 1000, audio: [{ index: 1 }, { index: 2 }] }) }));
vi.mock("@/lib/webcodecs/remuxPlayback", () => ({
  probePlaybackPath: async () => ({ chosen: { plan: { durationSeconds: 1 }, remuxer: { audioTracks: () => [{ number: 5 }, { number: 9 }] } }, audioTrackNumber: 9, start: async () => ({ presentationDelay: 0, destroy: () => {} }), discard: () => {} }),
}));

let calls: { url: string; body: Record<string, unknown> }[] = [];
let answerStart: () => void = () => {};

beforeEach(() => {
  calls = [];
  HTMLMediaElement.prototype.play = vi.fn(async () => {});
  HTMLMediaElement.prototype.load = vi.fn();
  const started = new Promise<void>((resolve) => (answerStart = resolve));
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : {} });
    if (url === "/api/jellyfin/playback/start") {
      await started;
      return Response.json({ manifestUrl: `/api/jellyfin/stream/${item}/master.m3u8?DeviceId=dev1`, playSessionId: "ps1", mediaSourceId: "ms1" });
    }
    return Response.json({});
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("le labo « même lecteur, autre source »", () => {
  it("arrêté pendant la négociation, referme quand même l'encodage qui vient de naître", async () => {
    const { MseLab } = await import("@/components/mseLab/MseLab");
    render(<MseLab playMs={10} />);
    fireEvent.click(screen.getByText("mseLab.run"));
    await waitFor(() => expect(calls.some((c) => c.url === "/api/jellyfin/playback/start")).toBe(true));
    // Jamais annoncée à Jellyfin : ni position, ni « vu ».
    expect(calls.find((c) => c.url === "/api/jellyfin/playback/start")?.body).toMatchObject({ prewarm: true, lighter: true, audioStreamIndex: 2 });
    fireEvent.click(screen.getByText("switchLab.stop"));
    await screen.findByText("mseLab.run");
    answerStart();
    await waitFor(() => expect(calls.find((c) => c.url === "/api/jellyfin/playback/stop")?.body).toMatchObject({ playSessionId: "ps1", deviceId: "dev1", prewarm: true }));
    // Le relevé part seul, une ligne pour la façon commencée.
    expect(calls.filter((c) => c.url === "/api/player/bench").map((c) => (c.body.facts as { essai: string; mode: string }).mode)).toEqual(["fresh"]);
    expect(screen.getByText("switchLab.failed")).toBeTruthy();
  });

  // WebKit laissait `play()` en suspens (27/12/2026) : l'essai ne finissait jamais, écran figé sans explication.
  it("un navigateur qui ne répond jamais : l'essai finit quand même, et dit pourquoi", async () => {
    vi.useFakeTimers();
    try {
      HTMLMediaElement.prototype.play = vi.fn(() => new Promise<void>(() => {}));
      const { MseLabRun } = await import("@/components/mseLab/labRun");
      const lab = new MseLabRun(document.createElement("video"), document.createElement("canvas"), { itemId: item, title: "Un film", at: 60 }, { onMode: () => {}, onResult: () => {} }, 10);
      let results: { mode: string; error?: string }[] | null = null;
      void lab.run().then((all) => (results = all));
      await vi.advanceTimersByTimeAsync(180_000);
      expect(results).toMatchObject([{ mode: "fresh", error: "timeout" }, { mode: "picture" }, { mode: "sound" }]);
    } finally {
      vi.useRealTimers();
    }
  });
});
