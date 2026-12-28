// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Le lecteur natif préparé pendant que le lecteur serveur joue (`nativeWarmup.ts`, DECISIONS §78). La vraie source
 * d'octets, sur un faux réseau : ce qui compte est que l'ouverture suivante ne redemande rien.
 */
const MIB = 1 << 20;
const URL_ = "/flux.mkv";
const file = {
  // Une image clé toutes les deux secondes, un mégaoctet par seconde.
  cues: Array.from({ length: 300 }, (_, i) => ({ timeUs: i * 2e6, track: 1, clusterOffset: i * 2 * MIB })),
  segmentEnd: 600 * MIB,
  tracks: [{ type: "video", number: 1 }, { type: "audio", number: 2 }, { type: "audio", number: 5 }],
};
const h = vi.hoisted(() => ({ header: vi.fn(), version: "v1" as string | undefined }));
vi.mock("@/lib/webcodecs/mediaFile", () => ({ mediaHeaderKey: (url: string, v?: string) => (v ? `${url}#${v}` : url), openMediaFile: (...a: unknown[]) => h.header(...a) }));
vi.mock("@/lib/directInfo", () => ({
  fetchDirectInfo: async () => ({ streamUrl: URL_, sizeBytes: 600 * MIB, fileVersion: h.version, audio: [{ index: 1 }, { index: 2 }] }),
}));

import { prepareNative } from "@/lib/nativeWarmup";
import { HttpByteSource, holdsPrepared } from "@/lib/webcodecs/byteSource";

let asked: number[] = [];
let live = 0;
let most = 0;
let aborted = 0;
beforeEach(() => {
  asked = [];
  live = most = aborted = 0;
  h.version = "v1";
  h.header.mockReset().mockResolvedValue(file);
  vi.stubGlobal(
    "fetch",
    vi.fn((_url: string, init: RequestInit) => {
      const [from, to] = new Headers(init.headers).get("Range")!.slice(6).split("-").map(Number);
      asked.push(from / MIB);
      most = Math.max(most, ++live);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          live--;
          resolve(new Response(new Uint8Array(to - from + 1), { status: 206, headers: { "Content-Range": `bytes ${from}-${to}/${600 * MIB}` } }));
        }, 1);
        init.signal?.addEventListener("abort", () => {
          clearTimeout(timer);
          live--;
          aborted++;
          reject(new DOMException("abandon", "AbortError"));
        });
      });
    })
  );
});
afterEach(() => vi.unstubAllGlobals());

describe("le natif préparé d'avance", () => {
  it("l'ouverture qui suit ne redemande ni l'image clé, ni le son d'avant, ni les secondes d'après", async () => {
    const ready = await prepareNative("film", () => 100, new AbortController().signal);
    expect(ready!.hand(2)).toBe(5);
    asked = [];
    const opened = await HttpByteSource.open(URL_, 600 * MIB, null, `${URL_}#v1`);
    opened.withoutReadahead();
    // Le passage tombe à une seconde près : l'ouverture part de l'image clé d'avant.
    for (let at = 97; at < 108; at++) await opened.read(at * MIB, 1000);
    expect(asked).toEqual([]);
    opened.close(false);
  });

  it("la position se lit une fois l'index connu, et deux morceaux partent à la fois au plus", async () => {
    let at = 100;
    h.header.mockImplementation(async () => {
      await new Promise((r) => setTimeout(r, 5));
      at = 200;
      most = live = 0;
      return file;
    });
    const ready = await prepareNative("film", () => at, new AbortController().signal);
    expect(asked).toContain(200);
    expect(asked).not.toContain(100);
    expect(most).toBe(2);
    ready!.hand(null);
  });

  it("abandonnée : les requêtes en vol meurent et rien n'est gardé", async () => {
    await HttpByteSource.open(URL_, 600 * MIB, null, `${URL_}#v1`).then((s) => s.close(false));
    aborted = 0;
    const stop = new AbortController();
    const pending = prepareNative("film", () => (setTimeout(() => stop.abort(), 0), 100), stop.signal);
    expect(await pending).toBeNull();
    expect(aborted).toBeGreaterThan(0);
    expect(holdsPrepared(`${URL_}#v1`)).toBe(false);
  });

  it("prête, puis abandonnée avant le passage : refermée sans rien laisser", async () => {
    const closed = vi.spyOn(HttpByteSource.prototype, "close");
    const stop = new AbortController();
    expect(await prepareNative("film", () => 100, stop.signal)).not.toBeNull();
    expect(closed).not.toHaveBeenCalled();
    stop.abort();
    expect(closed).toHaveBeenCalledWith(false);
    expect(holdsPrepared(`${URL_}#v1`)).toBe(false);
    closed.mockRestore();
  });

  it("un en-tête illisible : rien, et la source est refermée ; sans version connue, rien n'est gardé", async () => {
    h.header.mockRejectedValueOnce(new Error("illisible"));
    expect(await prepareNative("film", () => 100, new AbortController().signal)).toBeNull();
    h.version = undefined;
    const ready = await prepareNative("film", () => 100, new AbortController().signal);
    expect(ready!.hand(1)).toBe(2);
    expect(holdsPrepared(URL_)).toBe(false);
  });
});
