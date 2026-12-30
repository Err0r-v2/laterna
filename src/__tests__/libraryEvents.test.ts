import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";

const { calls, note } = vi.hoisted(() => {
  const calls: string[] = [];
  return { calls, note: (name: string) => async () => void calls.push(name) };
});
vi.mock("@/lib/server-cache", () => ({
  invalidateLibrary: () => calls.push("oublie"),
  invalidateByPrefix: (p: string) => calls.push(`oublie ${p}`),
  cachedMovies: note("films"),
  cachedSeries: note("séries"),
  cachedJellyfinMoviesAdmin: async () => { throw new Error("jellyfin absent"); },
  cachedJellyfinSeriesAdmin: note("jf séries"),
  cachedJellyfinSeasons: note("jf saisons"),
  cachedJellyfinFirstEpisodes: note("jf épisodes"),
}));

import { GET } from "@/app/api/library/events/route";
import { onLibraryVersion } from "@/lib/libraryEvents";
import { POST } from "@/app/api/hooks/library/route";
import { currentLibraryVersion, libraryForScreen, resetLibraryVersionForTests, setLibraryVersion } from "@/lib/libraryVersion";

const post = (authorization?: string) =>
  POST({ headers: new Headers(authorization ? { authorization } : {}) } as unknown as NextRequest);

beforeEach(() => {
  resetLibraryVersionForTests();
  calls.length = 0;
  vi.stubEnv("LIBRARY_HOOK_TOKEN", "secret");
});
afterEach(() => vi.unstubAllEnvs());

describe("POST /api/hooks/library", () => {
  it("n'existe pas sans jeton configuré, et refuse un mauvais jeton", async () => {
    expect((await post()).status).toBe(401);
    expect((await post("Bearer autre")).status).toBe(401);
    vi.stubEnv("LIBRARY_HOOK_TOKEN", "");
    expect((await post("Bearer ")).status).toBe(404);
    expect(calls).toEqual([]);
  });

  it("relit les listes avant de prévenir, même quand une source manque", async () => {
    const stop = onLibraryVersion(() => calls.push("prévenu"));
    const before = libraryForScreen("user").library;
    expect((await post("Bearer secret")).status).toBe(200);
    stop();
    expect(calls.at(-1)).toBe("prévenu");
    expect(calls[0]).toBe("oublie");
    expect(calls).toContain("oublie js:");
    expect(calls).toContain("films");
    const imported = libraryForScreen("user").library;
    expect(imported).not.toBe(before);
    expect(libraryForScreen("share")).toEqual({});
    expect(currentLibraryVersion()).toBeNull();
    setLibraryVersion("indexée");
    expect(libraryForScreen("user").library).not.toBe(imported);
    expect(currentLibraryVersion()).toBe("indexée");
    vi.stubEnv("LIBRARY_HOOK_TOKEN", "");
    expect(libraryForScreen("user")).toEqual({ library: "indexée" });
  });
});

describe("GET /api/library/events", () => {
  it("donne la version à la connexion, puis à chaque import, et se ferme avec le client", async () => {
    const client = new AbortController();
    const res = await GET({ signal: client.signal } as unknown as NextRequest);
    const reader = res.body!.getReader();
    const read = async () => new TextDecoder().decode((await reader.read()).value);
    const first = await read();
    expect(first).toMatch(/^event: library\ndata: \S+\n\n$/);
    await post("Bearer secret");
    expect(await read()).not.toBe(first);
    client.abort();
    expect((await reader.read()).done).toBe(true);
    await post("Bearer secret");
  });
});
