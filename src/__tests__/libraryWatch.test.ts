import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Un titre arrivé, annoncé quand Jellyfin sait le lire (DECISIONS.md §211) — avec le vrai cache du serveur, et des
 * services simulés dont on déplace le contenu.
 */
const { lib, calls, client, hide } = vi.hoisted(() => {
  const lib = {
    radarr: [] as { id: number; tmdbId: number; title: string; year: number; hasFile: boolean }[],
    sonarr: [] as { id: number; tvdbId: number; title: string; year: number; statistics: { episodeFileCount: number } }[],
    jfMovies: [] as { Id: string; Name: string; ProviderIds: { Tmdb: string }; Tags?: string[] }[],
    jfSeries: [] as { Id: string; Name: string; ProviderIds: { Tvdb: string }; Tags?: string[] }[],
    episodes: 0,
    down: false,
  };
  const calls: string[] = [];
  const answer = <T,>(name: string, value: () => T) => async () => {
    calls.push(name);
    if (lib.down) throw new Error("Jellyfin ne répond pas");
    return structuredClone(value());
  };
  return {
    lib,
    calls,
    hide: { run: async () => {} },
    client: {
      getPlayableCounts: answer("comptes", () => ({ movies: lib.jfMovies.length, episodes: lib.episodes })),
      getAllMoviesAdmin: answer("jf films", () => lib.jfMovies),
      getAllSeriesAdmin: answer("jf séries", () => lib.jfSeries),
      getFirstEpisodesAdmin: answer("jf premiers", () => []),
      getSeasonsAdmin: answer("jf saisons", () => []),
      getRecentEpisodesAdmin: answer("jf récents", () => []),
      getMovies: answer("radarr", () => lib.radarr),
      getSeries: answer("sonarr", () => lib.sonarr),
    },
  };
});
vi.mock("@/lib/db", () => ({ kvCacheDb: { get: () => undefined, set: () => {} } }));
vi.mock("@/lib/clients/jellyfin", () => ({ jellyfin: client }));
vi.mock("@/lib/clients/radarr", () => ({ radarr: { getMovies: client.getMovies } }));
vi.mock("@/lib/clients/sonarr", () => ({ sonarr: { getSeries: client.getSeries } }));
vi.mock("@/lib/clients/jellyseerr", () => ({ jellyseerr: {} }));
vi.mock("@/lib/serviceConfigured", () => ({ serviceConfigured: () => true }));
vi.mock("@/lib/requestHide/run", () => ({
  syncRequestHide: async () => {
    calls.push("masquage");
    await hide.run();
  },
}));
const logged = vi.hoisted(() => [] as unknown[]);
vi.mock("@/lib/logger", () => ({ logError: (...a: unknown[]) => void logged.push(a) }));

import { ANNOUNCE_GAP_MS, createLibraryWatchState, LISTENING_MS, pollLibrary, SETTLE_MAX_MS, WATCH_EVERY_MS } from "@/lib/libraryWatch";
import { currentLibraryVersion, libraryVersionForScreen, resetLibraryVersionForTests } from "@/lib/libraryVersion";
import { invalidateByPrefix, invalidateJellyfinLibrary, stopKeptCacheRefresh } from "@/lib/server-cache";

let state = createLibraryWatchState();
/** Un passage de plus, un écran ouvert ; rend la version. */
async function tick({ watching = true, after = WATCH_EVERY_MS } = {}) {
  await vi.advanceTimersByTimeAsync(after);
  if (watching) libraryVersionForScreen();
  calls.length = 0;
  await pollLibrary(state);
  return currentLibraryVersion();
}
const jfFilm = (n: number) => ({ Id: `jf${n}`, Name: `Film ${n}`, ProviderIds: { Tmdb: String(n) } });
const radarrFilm = (n: number) => ({ id: n, tmdbId: n, title: `Film ${n}`, year: 2020, hasFile: true });
const film = (n: number) => {
  lib.jfMovies.push(jfFilm(n));
  lib.radarr.push(radarrFilm(n));
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-28T12:00:00Z"));
  vi.spyOn(console, "log").mockImplementation(() => {});
  state = createLibraryWatchState();
  resetLibraryVersionForTests();
  invalidateByPrefix("");
  Object.assign(lib, { radarr: [], sonarr: [], jfMovies: [], jfSeries: [], episodes: 0, down: false });
  hide.run = async () => {};
  logged.length = 0;
  film(1);
  film(2);
});
afterEach(() => {
  stopKeptCacheRefresh();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("un titre arrivé", () => {
  it("personne devant : rien n'est demandé à Jellyfin", async () => {
    await tick({ watching: false });
    expect(calls).toEqual([]);
    await tick();
    expect(calls).toContain("comptes");
    await tick({ watching: false, after: LISTENING_MS });
    expect(calls).toEqual([]);
  });

  it("importé par Radarr mais pas encore lu par Jellyfin : aucune annonce ; lu : une annonce", async () => {
    const before = await tick();
    expect(before).toBeTruthy();
    // La fin de l'import : Radarr l'a, et sa liste est même relue entre-temps ; Jellyfin attend sa minute.
    lib.radarr.push(radarrFilm(3));
    expect(await tick()).toBe(before);
    expect(calls).toEqual(["comptes"]);
    expect(await tick({ after: 2 * 60_000 })).toBe(before);
    expect(calls).toContain("radarr");
    lib.jfMovies.push(jfFilm(3));
    // Vu, puis posé au passage suivant.
    expect(await tick()).toBe(before);
    const after = await tick();
    expect(after).not.toBe(before);
    expect(calls).toEqual(expect.arrayContaining(["radarr", "jf films"]));
    // Un film ne fait pas relire les séries.
    expect(calls).not.toContain("jf séries");
    // Et plus rien ensuite.
    expect(await tick()).toBe(after);
    expect(calls).toEqual(["comptes"]);
  });

  it("une saison qui arrive épisode par épisode : les listes relues et annoncées une fois la minute au plus", async () => {
    lib.jfSeries.push({ Id: "s1", Name: "Série", ProviderIds: { Tvdb: "9" } });
    lib.sonarr.push({ id: 9, tvdbId: 9, title: "Série", year: 2020, statistics: { episodeFileCount: 1 } });
    lib.episodes = 1;
    await tick();
    const versions = new Set<string | null>();
    let rereads = 0;
    for (let i = 0; i < 20; i += 1) {
      lib.episodes += 1;
      versions.add(await tick());
      if (calls.includes("jf récents")) rereads += 1;
    }
    // Vingt épisodes en cinq minutes, jamais posés : borné par `SETTLE_MAX_MS` et `ANNOUNCE_GAP_MS`.
    const minutes = (20 * WATCH_EVERY_MS) / Math.min(SETTLE_MAX_MS, ANNOUNCE_GAP_MS);
    expect(rereads).toBeLessThanOrEqual(minutes);
    expect(rereads).toBeGreaterThanOrEqual(1);
    expect(versions.size).toBeLessThanOrEqual(minutes + 1);
    // Le dernier état finit toujours par être annoncé.
    lib.episodes += 1;
    const last = await tick();
    await tick();
    await tick({ after: ANNOUNCE_GAP_MS });
    expect(currentLibraryVersion()).not.toBe(last);
    expect(state.settled?.episodes).toBe(lib.episodes);
  });

  it("un film remplacé par un autre, le compte inchangé : vu à la relecture ordinaire des listes", async () => {
    const before = await tick();
    lib.jfMovies[0] = { ...jfFilm(1), Id: "autre" };
    expect(await tick()).toBe(before);
    expect(await tick({ after: 2 * 60_000 })).not.toBe(before);
  });

  it("un film que Radarr revendique après coup : annoncé, sa fiche change d'identifiant", async () => {
    lib.jfMovies.push(jfFilm(3));
    const before = await tick();
    lib.radarr.push(radarrFilm(3));
    expect(await tick({ after: 2 * 60_000 })).not.toBe(before);
  });

  it("l'ordre d'une réponse n'est pas un changement ; un tag en est un", async () => {
    const before = await tick();
    lib.jfMovies.reverse();
    expect(await tick({ after: 2 * 60_000 })).toBe(before);
    lib.jfMovies[0].Tags = ["prive"];
    expect(await tick({ after: 2 * 60_000 })).not.toBe(before);
  });

  it("les tags sont posés avant l'annonce : la version annoncée les compte déjà", async () => {
    await tick();
    film(3);
    hide.run = async () => {
      lib.jfMovies[2].Tags = ["masqué"];
      invalidateJellyfinLibrary();
    };
    await tick();
    const announced = await tick();
    expect(calls).toContain("masquage");
    expect(await tick({ after: 2 * 60_000 })).toBe(announced);
  });

  it("Jellyfin en panne : la version tient, l'erreur s'écrit une fois, et le titre est annoncé au retour", async () => {
    const before = await tick();
    lib.down = true;
    film(3);
    expect(await tick()).toBe(before);
    expect(await tick()).toBe(before);
    expect(logged).toHaveLength(1);
    lib.down = false;
    await tick();
    expect(await tick()).not.toBe(before);
  });

  it("le premier relevé apprend, il n'annonce rien ; un serveur redémarré rend la même version", async () => {
    const before = await tick();
    expect(calls).not.toContain("masquage");
    state = createLibraryWatchState();
    resetLibraryVersionForTests();
    expect(await tick()).toBe(before);
  });
});
