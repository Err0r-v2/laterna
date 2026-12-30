import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";

/**
 * Le Top 10 des tendances du jour (28/12/2026, DECISIONS.md §TV-214) : les films encore en salle n'y
 * figurent pas, et seul un compte qui l'a choisi le reçoit.
 */
const { tmdb, prefs, hidden } = vi.hoisted(() => ({
  tmdb: {
    isEnabled: () => true,
    trendingMovies: vi.fn(async () => ({ results: [] })),
    trendingTv: vi.fn(async () => ({ results: [] })),
    trendingMoviesToday: vi.fn(),
    trendingTvToday: vi.fn(),
    movieReleaseDates: vi.fn(),
  },
  prefs: { getTrendingTop10: vi.fn((_userId: string) => true) },
  hidden: { keys: new Set<string>() },
}));
vi.mock("@/lib/clients/tmdb", () => ({ createTmdbClient: () => tmdb, TMDB_IMAGE_BASE: "https://img" }));
vi.mock("@/lib/clients/jellyfin", () => ({ jellyfin: { getRecentlyPlayed: async () => ({ Items: [] }) } }));
vi.mock("@/lib/db", () => ({ userPrefsDb: prefs }));
vi.mock("@/lib/server-cache", () => ({
  withCache: async (_key: string, _ttl: number, fn: () => unknown) => fn(),
  TTL: { MEDIUM: 1, LONG: 1 },
  getProviderIdCI: () => undefined,
}));
vi.mock("@/lib/playerLibrary", () => ({ playableLibrary: async () => ({ movies: new Map([[3, { id: 33 }]]), series: new Map() }) }));
vi.mock("@/lib/blockedTags", () => ({ hiddenTmdbKeysFor: async () => hidden.keys }));
vi.mock("@/lib/i18n", () => ({ getTmdbLocale: () => "fr-FR", LOCALE_COOKIE: "locale" }));
vi.mock("@/lib/auth", () => ({ SESSION_COOKIE: "session" }));
vi.mock("@/lib/session", () => ({ verifySessionFull: async () => ({ jfId: "u1", role: "user" }) }));
vi.mock("@/lib/api-helpers", () => ({ withErrorHandling: async (fn: () => Promise<unknown>) => Response.json(await fn()) }));

import { GET } from "@/app/api/player/discover/route";
import { releasedAtHome, trendingMoviesAtHome } from "@/lib/trendingTop10";

const film = (id: number) => ({ id, title: `F${id}`, release_date: "2026-01-01", poster_path: `/p${id}.jpg` });
const show = (id: number, first_air_date: string) => ({ id, name: `S${id}`, first_air_date, poster_path: "/s.jpg" });
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => film(from + i));
const release = (type: number, date: string, country = "US") => ({ results: [{ iso_3166_1: country, release_dates: [{ type, release_date: date }] }] });
const PAST = "2020-01-01T00:00:00.000Z";
const FUTURE = "2999-01-01T00:00:00.000Z";

const top10 = async (query = "") => {
  const response = await GET({ cookies: { get: () => ({ value: "x" }) }, nextUrl: new URL(`http://x/api/player/discover${query}`) } as unknown as NextRequest);
  return ((await response.json()) as { top10: { movies: { tmdbId: number; libraryId: number | null }[]; series: { tmdbId: number }[] } | null }).top10;
};

beforeEach(() => {
  vi.clearAllMocks();
  prefs.getTrendingTop10.mockReturnValue(true);
  hidden.keys = new Set();
  tmdb.trendingMoviesToday.mockImplementation(async (page: number) => ({ results: page === 1 ? range(1, 20) : page === 2 ? range(20, 39) : [] }));
  tmdb.trendingTvToday.mockResolvedValue({ results: [show(1, "2020-01-01"), show(2, "2999-01-01"), show(3, "")] });
  tmdb.movieReleaseDates.mockResolvedValue(release(4, PAST));
});

describe("releasedAtHome", () => {
  const now = Date.parse("2026-12-28T12:00:00Z");
  it.each([
    ["numérique, à l'étranger", release(4, PAST, "GB"), true],
    ["disque", release(5, PAST), true],
    ["en salle seulement", release(3, PAST), false],
    ["numérique annoncé, pas encore sorti", release(4, FUTURE), false],
    ["aucune date", { results: [] }, false],
  ])("%s", (_name, dates, expected) => expect(releasedAtHome(dates, now)).toBe(expected));
});

describe("/api/player/discover — top10", () => {
  it("saute les films en salle sans trouer le classement, et dit ce qu'on a déjà", async () => {
    tmdb.movieReleaseDates.mockImplementation(async (id: number) => (id === 1 || id === 4 ? release(3, PAST) : release(4, PAST)));
    const out = await top10();
    expect(out?.movies.map((m) => m.tmdbId)).toEqual([2, 3, 5, 6, 7, 8, 9, 10, 11, 12]);
    expect(out?.movies.slice(0, 2).map((m) => m.libraryId)).toEqual([null, 33]);
    expect(out?.series.map((s) => s.tmdbId)).toEqual([1]);
  });

  it("lit la page suivante quand trop de films sont en salle, sans doublon", async () => {
    tmdb.movieReleaseDates.mockImplementation(async (id: number) => (id < 16 ? release(3, PAST) : release(5, PAST)));
    expect((await top10())?.movies.map((m) => m.tmdbId)).toEqual([16, 17, 18, 19, 20, 21, 22, 23, 24, 25]);
  });

  it("un titre aux tags bloqués laisse sa place au suivant", async () => {
    hidden.keys = new Set(["movie:1"]);
    expect((await top10())?.movies.map((m) => m.tmdbId)).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  });

  it.each(["", "?top10=1"])("le compte ne l'a pas choisi (%j) : `null`, et ces tendances ne sont pas demandées à TMDB", async (query) => {
    prefs.getTrendingTop10.mockReturnValue(false);
    expect(await top10(query)).toBeNull();
    expect(prefs.getTrendingTop10).toHaveBeenCalledWith("u1");
    expect(tmdb.trendingMoviesToday).not.toHaveBeenCalled();
    expect(tmdb.trendingTvToday).not.toHaveBeenCalled();
    // La TV ne demande que le classement : rien du tout ne part.
    expect(tmdb.trendingMovies).toHaveBeenCalledTimes(query ? 0 : 1);
  });

  it("la TV reçoit le même classement", async () => {
    expect((await top10("?top10=1"))?.movies).toHaveLength(10);
  });

  it("TMDB en panne : `null`, l'accueil retombe sur la bibliothèque", async () => {
    tmdb.trendingMoviesToday.mockRejectedValue(new Error("TMDB 500"));
    tmdb.trendingTvToday.mockRejectedValue(new Error("TMDB 500"));
    expect(await top10()).toBeNull();
  });

  it("des dates de sortie illisibles ne passent pas pour un classement vide", async () => {
    tmdb.movieReleaseDates.mockRejectedValue(new Error("TMDB 429"));
    await expect(trendingMoviesAtHome(tmdb, "fr-FR")).rejects.toThrow("429");
  });
});
