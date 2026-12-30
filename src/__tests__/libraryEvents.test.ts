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
    const before = libraryForScreen("user").library;
    expect((await post("Bearer secret")).status).toBe(200);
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
