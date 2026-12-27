// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

// La page du labo « même lecteur, autre source » : un seul bouton, et rien qui encode encore une fois l'essai fini.

const item = "b".repeat(32);
vi.mock("swr", () => ({ default: () => ({ data: { items: [{ jellyfinItemId: item, title: "Un film", runtimeMinutes: 100 }], rows: {}, spotlight: [] } }) }));
vi.mock("@/components/TranslationProvider", () => ({ useT: () => (key: string) => key }));
vi.mock("@/lib/codecSupport", () => ({ detectCodecSupport: async () => ({ video: {}, audio: {} }) }));
vi.mock("@/lib/directInfo", () => ({ fetchDirectInfo: async () => ({ streamUrl: "/f", sizeBytes: 1000 }) }));
vi.mock("@/lib/webcodecs/remuxPlayback", () => ({
  probePlaybackPath: async () => ({ chosen: { plan: { durationSeconds: 1 } }, start: async () => ({ presentationDelay: 0, destroy: () => {} }), discard: () => {} }),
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
    expect(calls.find((c) => c.url === "/api/jellyfin/playback/start")?.body).toMatchObject({ prewarm: true, lighter: true });
    fireEvent.click(screen.getByText("switchLab.stop"));
    await screen.findByText("mseLab.run");
    answerStart();
    await waitFor(() => expect(calls.find((c) => c.url === "/api/jellyfin/playback/stop")?.body).toMatchObject({ playSessionId: "ps1", deviceId: "dev1", prewarm: true }));
    // Le relevé part seul, une ligne pour la façon commencée.
    expect(calls.filter((c) => c.url === "/api/player/bench").map((c) => (c.body.facts as { essai: string; mode: string }).mode)).toEqual(["fresh"]);
    expect(screen.getByText("switchLab.failed")).toBeTruthy();
  });
});
