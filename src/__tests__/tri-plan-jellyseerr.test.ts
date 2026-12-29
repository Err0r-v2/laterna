import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Le média Jellyseerr d'une suppression par le tri (DECISIONS.md §198) : un titre sans demande doit
 * quand même être nettoyé chez Jellyseerr, sinon il y reste « disponible » (29/12/2026).
 */
const m = vi.hoisted(() => ({ getMovieMedia: vi.fn(), getTvMedia: vi.fn(), getMovie: vi.fn(), getSeriesById: vi.fn(), logError: vi.fn() }));
vi.mock("@/lib/clients/jellyseerr", () => ({ jellyseerr: { getMovieMedia: m.getMovieMedia, getTvMedia: m.getTvMedia } }));
vi.mock("@/lib/clients/radarr", () => ({ radarr: { getMovie: m.getMovie, getMovieHistory: async () => [] } }));
vi.mock("@/lib/clients/sonarr", () => ({ sonarr: { getSeriesById: m.getSeriesById, getSeriesHistory: async () => [] } }));
vi.mock("@/lib/clients/qbittorrent", () => ({ qbittorrent: { getTorrents: async () => [] } }));
vi.mock("@/lib/logger", () => ({ logError: m.logError }));
// Un disque vide : seul l'identifiant Jellyseerr compte ici.
vi.mock("node:fs/promises", () => ({ default: { readdir: async () => [], stat: async () => ({}) } }));

import { planRemoval } from "@/lib/tri/plan";

const none = { jellyseerrMediaId: null, requests: 0 };

beforeEach(() => {
  for (const f of Object.values(m)) f.mockReset();
  m.getMovie.mockResolvedValue({ title: "Film", path: "/media/movies/Film (2020)", tmdbId: 11 });
  m.getSeriesById.mockResolvedValue({ title: "Série", path: "/media/tv/Série", tmdbId: 22 });
  m.getMovieMedia.mockResolvedValue({ mediaInfo: { id: 111, status: 5 } });
  m.getTvMedia.mockResolvedValue({ mediaInfo: { id: 222, status: 5 } });
});

describe("planRemoval : le média Jellyseerr", () => {
  it("un film sans demande : trouvé par son identifiant TMDB", async () => {
    expect((await planRemoval("movie", 1, none)).jellyseerrMediaId).toBe(111);
    expect(m.getMovieMedia).toHaveBeenCalledWith(11);
  });

  it("une série sans demande : la même chose", async () => {
    expect((await planRemoval("series", 2, none)).jellyseerrMediaId).toBe(222);
    expect(m.getTvMedia).toHaveBeenCalledWith(22);
  });

  it("un titre demandé garde le média de sa demande, sans question de plus", async () => {
    const plan = await planRemoval("movie", 1, { jellyseerrMediaId: 90, requests: 2 });
    expect(plan).toMatchObject({ jellyseerrMediaId: 90, requests: 2 });
    expect(m.getMovieMedia).not.toHaveBeenCalled();
  });

  it("un titre inconnu de Jellyseerr, ou sans identifiant TMDB : aucune étape", async () => {
    m.getMovieMedia.mockResolvedValue({});
    expect((await planRemoval("movie", 1, none)).jellyseerrMediaId).toBeNull();
    m.getSeriesById.mockResolvedValue({ title: "Série", path: "/media/tv/Série" });
    expect((await planRemoval("series", 2, none)).jellyseerrMediaId).toBeNull();
    expect(m.getTvMedia).not.toHaveBeenCalled();
  });

  it("Jellyseerr en panne : la suppression reste possible, l'échec est noté, l'empreinte ne change pas", async () => {
    const ok = await planRemoval("movie", 1, none);
    m.getMovieMedia.mockRejectedValue(new Error("down"));
    const ko = await planRemoval("movie", 1, none);
    expect(ko.jellyseerrMediaId).toBeNull();
    expect(ko.fingerprint).toBe(ok.fingerprint);
    expect(m.logError).toHaveBeenCalledOnce();
  });
});
