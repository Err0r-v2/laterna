import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// « La version allégée existe-t-elle ici ? » (DECISIONS.md §209) : une seule séance ffmpeg, toujours lancée huit
// segments avant la position, tenue en vie, arrêtée si personne ne revient.

const stopTranscode = vi.fn(async () => {});
vi.mock("@/lib/clients/jellyfin", () => ({ jellyfin: { stopTranscode: (...a: unknown[]) => stopTranscode(...(a as [])) } }));
vi.mock("@/lib/config", () => ({ config: { jellyfin: { url: "http://jellyfin", apiKey: "cle" } } }));

import { ABANDON_MS, ensureLighter, forgetLighter, knowsLighter, lighterRequests, lighterStartFor, noteLighterStream, resetLighterReadiness, type LighterTarget } from "@/lib/lighterReadiness";
import { cancelStart, startCancelled, forgetStart, joinStart, readyRequestOf, resetLighterStarts } from "@/lib/lighterStarts";
import { admitTranscode, forgetTranscode, sessionTranscodes } from "@/lib/transcodeBudget";

const ITEM = "0123456789abcdef0123456789abcdef";
const target = (id = "ps1", account = "victor"): LighterTarget => ({
  account, itemId: ITEM, playSessionId: id, deviceId: "appareil", mediaSourceId: ITEM,
  manifestUrl: `/api/jellyfin/stream/${ITEM}/master.m3u8?DeviceId=appareil&MediaSourceId=${ITEM}&PlaySessionId=${id}`,
});
const asked: string[] = [];
let answer: (n: number) => Response | Promise<Response>;
const segments = () => asked.filter((u) => u.includes("/hls1/")).map((u) => Number(/main\/(\d+)/.exec(u)![1]));

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  asked.length = 0;
  stopTranscode.mockClear();
  answer = () => new Response(new Uint8Array(10));
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    asked.push(url);
    if (url.includes("master.m3u8")) return new Response("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nmain.m3u8?x=1\n");
    if (url.includes("main.m3u8")) return new Response("#EXTM3U\n" + Array.from({ length: 100 }, (_, i) => `#EXTINF:3,\nhls1/main/${i}.mp4`).join("\n"));
    return answer(Number(/main\/(\d+)/.exec(url)![1]));
  }));
});
afterEach(() => {
  resetLighterReadiness();
  resetLighterStarts();
  for (const a of ["victor", "plein"]) for (let i = 0; i < 9; i++) forgetTranscode(a, `ps${i}`);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("produire autour de la position", () => {
  it("le plus ancien d'abord (huit segments avant), puis celui de la position", async () => {
    expect(await ensureLighter(target(), 90)).toMatchObject({ state: "ready", segment: 30, first: 22 });
    expect(segments()).toEqual([22, 30]);
  });
  it("jamais avant le début du film", async () => {
    await ensureLighter(target(), 6);
    expect(segments()).toEqual([0, 2]);
  });
  it("deux demandes en même temps : un seul ffmpeg", async () => {
    await Promise.all([ensureLighter(target(), 90), ensureLighter(target(), 90)]);
    expect(segments()).toEqual([22, 30]);
  });
  it("le film a avancé : pas de nouveau départ ; un saut loin en arrière en demande un", async () => {
    await ensureLighter(target(), 90);
    asked.length = 0;
    await ensureLighter(target(), 105);
    expect(segments()).toEqual([35]);
    asked.length = 0;
    await ensureLighter(target(), 45);
    expect(segments()).toEqual([7, 15]);
  });
  it("Jellyfin lent : « en cours » au bout du délai, puis la même production est rejointe", async () => {
    let release = () => {};
    answer = () => new Promise((resolve) => (release = () => resolve(new Response(new Uint8Array(1)))));
    const first = ensureLighter(target(), 6, { limitMs: 1_000 });
    await vi.advanceTimersByTimeAsync(1_100);
    expect(await first).toMatchObject({ state: "running" });
    answer = () => new Response(new Uint8Array(1));
    const second = ensureLighter(target(), 6);
    release();
    expect(await second).toMatchObject({ state: "ready" });
    expect(segments()).toEqual([0, 2]);
  });
  it("un échec est dit, jamais levé", async () => {
    answer = () => new Response(null, { status: 500 });
    expect(await ensureLighter(target(), 90)).toMatchObject({ state: "failed", cause: "jellyfin 500" });
  });
});

describe("la séance", () => {
  it("prend sa place parmi les cinq du compte, et dit « limite » quand elles sont prises", async () => {
    await ensureLighter(target(), 90);
    expect(sessionTranscodes("victor", "ps1")).toHaveLength(1);
    for (let i = 0; i < 5; i++) admitTranscode("plein", { itemId: "autre", mediaSourceId: "x", deviceId: "d", playSessionId: `ps${i}` });
    expect(await ensureLighter(target("ps8", "plein"), 90)).toMatchObject({ state: "failed", cause: "limite" });
  });
  it("sans nouvelles de la page : arrêtée chez Jellyfin, place rendue", async () => {
    await ensureLighter(target(), 90);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(knowsLighter("victor", "ps1")).toBe(true);
    await vi.advanceTimersByTimeAsync(ABANDON_MS);
    expect(stopTranscode).toHaveBeenCalledWith("appareil", "ps1");
    expect(knowsLighter("victor", "ps1")).toBe(false);
    expect(sessionTranscodes("victor", "ps1")).toHaveLength(0);
  });
  it("prise par la page rechargée : plus jamais abandonnée ici", async () => {
    await ensureLighter(target(), 90, { reloaded: true });
    await vi.advanceTimersByTimeAsync(ABANDON_MS * 2);
    expect(stopTranscode).not.toHaveBeenCalled();
    forgetLighter("victor", "ps1");
    expect(knowsLighter("victor", "ps1")).toBe(false);
  });
});

describe("rien ne reste derrière", () => {
  it("arrêtée entre deux segments : la production s'arrête là, aucun ffmpeg relancé", async () => {
    let release = () => {};
    answer = () => new Promise((resolve) => (release = () => resolve(new Response(new Uint8Array(1)))));
    const pending = ensureLighter(target(), 90);
    await vi.advanceTimersByTimeAsync(50);
    forgetLighter("victor", "ps1");
    release();
    expect(await pending).toMatchObject({ state: "failed" });
    expect(segments()).toEqual([22]);
  });
  it("« en cours » au rechargement : la balise est déjà armée, et la séance n'est plus abandonnée", async () => {
    answer = () => new Promise(() => {});
    const first = ensureLighter(target(), 6, { limitMs: 100 });
    const reloaded = ensureLighter(target(), 60, { limitMs: 100, reloaded: true });
    await vi.advanceTimersByTimeAsync(200);
    expect(await first).toMatchObject({ state: "running" });
    expect(await reloaded).toMatchObject({ state: "running" });
    expect(lighterStartFor("victor", "ps1")).toBe(60);
  });
  it("lue sans rechargement : une requête du relais suffit à en faire une lecture", async () => {
    await ensureLighter(target(), 90);
    noteLighterStream("victor", "ps1", "master", "master.m3u8");
    await vi.advanceTimersByTimeAsync(ABANDON_MS * 2);
    expect(stopTranscode).not.toHaveBeenCalled();
  });
  it("abandonnée par sa seule clé, pendant la négociation : dite, et jamais rejointe", async () => {
    let finish = () => {};
    const start = vi.fn(() => new Promise<{ status: number; data: Record<string, unknown> }>((resolve) => (finish = () => resolve({ status: 200, data: { playSessionId: "ps3" } }))));
    const joined = joinStart("victor", "cle-9999", start);
    const cancelled = cancelStart("victor", "cle-9999");
    finish();
    expect(await cancelled).toEqual({ playSessionId: "ps3" });
    await joined;
    expect(startCancelled("victor", "cle-9999")).toBe(true);
    void joinStart("victor", "cle-9999", start);
    expect(start).toHaveBeenCalledTimes(2);
    expect(await cancelStart("autre", "cle-9999")).toBeNull();
  });
});

describe("la balise de départ et le relevé", () => {
  it("seulement après le rechargement, vingt secondes, pour ce compte, jamais au-delà de la fin", async () => {
    await ensureLighter(target(), 90);
    expect(lighterStartFor("victor", "ps1")).toBeNull();
    await ensureLighter(target(), 90, { reloaded: true });
    expect(lighterStartFor("victor", "ps1")).toBe(90);
    expect(lighterStartFor("autre", "ps1")).toBeNull();
    expect(lighterStartFor("victor", "ps1", Date.now() + 21_000)).toBeNull();
    await ensureLighter(target(), 299, { reloaded: true });
    expect(lighterStartFor("victor", "ps1")).toBe(290);
  });
  it("dit si le corps est allé au bout ou a été coupé", async () => {
    await ensureLighter(target(), 90, { reloaded: true });
    const body = (n: number) => new Response(new Uint8Array(n)).body!;
    await new Response(noteLighterStream("victor", "ps1", "segment", "-1.mp4")!.watch(body(5), 200)).arrayBuffer();
    const cut = noteLighterStream("victor", "ps1", "segment", "30.mp4")!.watch(body(7), 200).getReader();
    await cut.read();
    await cut.cancel();
    expect(lighterRequests("victor", "ps1")).toMatchObject([{ kind: "init", status: 200, bytes: 5, whole: true }, { kind: "segment", n: 30, bytes: 7, whole: false }]);
    expect(noteLighterStream("victor", "autre", "segment", "1.mp4")).toBeNull();
  });
});

describe("la négociation rejouable", () => {
  it("la même clé rejoint la même ; oubliée, abandonnée ou en échec, elle se refait", async () => {
    let count = 0;
    const start = vi.fn(async () => ({ status: 200, data: { playSessionId: `ps${++count}` } }));
    const both = await Promise.all([joinStart("victor", "cle-1234", start), joinStart("victor", "cle-1234", start)]);
    expect(both[0].data).toEqual(both[1].data);
    expect(start).toHaveBeenCalledTimes(1);
    await ensureLighter(target("ps1"), 90);
    await vi.advanceTimersByTimeAsync(10);
    await joinStart("victor", "cle-1234", start);
    expect(start).toHaveBeenCalledTimes(1);
    await joinStart("autre", "cle-1234", start);
    expect(start).toHaveBeenCalledTimes(2);
    forgetLighter("victor", "ps1");
    await joinStart("victor", "cle-1234", start);
    expect(start).toHaveBeenCalledTimes(3);
    forgetStart("victor", "cle-1234");
    await joinStart("victor", "cle-1234", start);
    expect(start).toHaveBeenCalledTimes(4);
  });
  it("une demande mal formée n'en est pas une", () => {
    expect(readyRequestOf({ ready: { key: "x", seconds: 1 } })).toBeNull();
    expect(readyRequestOf({ ready: { key: "cle-1234", seconds: -1 } })).toBeNull();
    expect(readyRequestOf({})).toBeNull();
    expect(readyRequestOf({ ready: { key: "cle-1234", seconds: 4, waitMs: 9e9 } })).toMatchObject({ seconds: 4, waitMs: 25_000, reloaded: false });
  });
});
