import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";
import { labRunOf, resetLabRuns } from "@/lib/switchLab/relay";

// Le labo de bascule côté serveur (DECISIONS.md §207) : réservé à l'administrateur, et sans effet sur une lecture ordinaire.

vi.mock("@/lib/auth", () => ({ SESSION_COOKIE: "cine_session" }));
vi.mock("@/lib/itemVisibility", () => ({ assertVisible: async () => null }));
const verify = vi.fn();
vi.mock("@/lib/session", () => ({ verifySessionFull: (...a: unknown[]) => verify(...a) }));
vi.mock("@/lib/config", () => ({ config: { player: { enabled: true }, jellyfin: { url: "http://jf.test", apiKey: "key" } } }));
vi.mock("@/lib/logger", () => ({ logError: vi.fn() }));
vi.mock("@/lib/share/guard", () => ({ shareStreamAdmission: () => null }));

const item = "b".repeat(32);
const sid = "c".repeat(32);
const MASTER = "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nmain.m3u8\n";

function req(url: string, body?: unknown): NextRequest {
  const nextUrl = new URL(url, "http://app");
  return {
    cookies: { get: (name: string) => (name === "cine_session" ? { value: "t" } : undefined) },
    headers: { get: () => null },
    nextUrl,
    json: async () => body,
    signal: new AbortController().signal,
  } as unknown as NextRequest;
}
const lab = () => import("@/app/api/lab/switch/route");
const arm = async (startAt: number | null) => (await lab()).POST(req("/api/lab/switch", { playSessionId: sid, itemId: item, startAt }));
async function stream(name: string, session = sid) {
  const { GET } = await import("@/app/api/jellyfin/stream/[itemId]/[...path]/route");
  return GET(req(`/api/jellyfin/stream/${item}/${name}?PlaySessionId=${session}`), { params: Promise.resolve({ itemId: item, path: name.split("/") }) });
}

beforeEach(async () => {
  resetLabRuns();
  verify.mockResolvedValue({ jfId: "jf-1", role: "admin" });
  vi.stubGlobal("fetch", vi.fn(async () => new Response(MASTER, { headers: { "content-type": "application/vnd.apple.mpegurl" } })));
  (await import("@/lib/transcodeBudget")).resetTranscodeBudget();
});

describe("/api/lab/switch", () => {
  it("refuse un compte ordinaire, en lecture comme en écriture", async () => {
    verify.mockResolvedValue({ jfId: "jf-2", role: "user" });
    expect((await arm(60)).status).toBe(403);
    expect((await (await lab()).GET(req(`/api/lab/switch?playSessionId=${sid}&itemId=${item}`))).status).toBe(403);
    expect(labRunOf(sid, item)).toBeNull();
  });

  it("refuse une position ou un titre qui n'en sont pas", async () => {
    const { POST } = await lab();
    for (const body of [null, {}, { playSessionId: sid }, { playSessionId: sid, itemId: "../x" }, { playSessionId: sid, itemId: item, startAt: -1 }, { playSessionId: sid, itemId: item, startAt: "9" }]) {
      expect((await POST(req("/api/lab/switch", body))).status).toBe(400);
    }
  });
});

describe("le relais de flux pendant un essai", () => {
  it("une lecture ordinaire reçoit la même liste, qu'un essai soit en cours ailleurs ou non", async () => {
    const before = await (await stream("master.m3u8", "d".repeat(32))).text();
    expect(before).not.toContain("EXT-X-START");
    await arm(757.4);
    expect(await (await stream("master.m3u8", "d".repeat(32))).text()).toBe(before);
  });

  it("l'essai A reçoit la balise dans la liste maître seulement, et ses demandes se relisent", async () => {
    await arm(757.4);
    expect(await (await stream("master.m3u8")).text()).toContain("#EXTM3U\n#EXT-X-START:TIME-OFFSET=757.4,PRECISE=YES\n");
    expect(await (await stream("main.m3u8")).text()).not.toContain("EXT-X-START");
    await stream("hls1/main/252.mp4");
    const { requests } = await (await (await lab()).GET(req(`/api/lab/switch?playSessionId=${sid}&itemId=${item}`))).json();
    expect(requests.map((r: { kind: string; n?: number; status?: number }) => [r.kind, r.n, r.status])).toEqual([["master", undefined, 200], ["variant", undefined, 200], ["segment", 252, 200]]);
  });

  it("l'essai d'aujourd'hui est relevé sans que la liste change ; refermé, plus rien", async () => {
    await arm(null);
    expect(await (await stream("master.m3u8")).text()).not.toContain("EXT-X-START");
    expect(labRunOf(sid, item)?.requests).toHaveLength(1);
    await (await lab()).POST(req("/api/lab/switch", { playSessionId: sid, done: true }));
    expect(labRunOf(sid, item)).toBeNull();
  });
});
