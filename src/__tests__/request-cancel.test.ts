import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * Annuler une demande (DECISIONS.md §49) : chacun retire la sienne ; restée sans suite, elle sort
 * aussi de Radarr ou Sonarr ; en cours, déjà là, demandée par un autre ou ajoutée avant elle, seule
 * la demande disparaît.
 */
const { jellyseerr, radarr, sonarr, invalidateLibrary } = vi.hoisted(() => ({
  jellyseerr: {
    getRequest: vi.fn(),
    deleteRequest: vi.fn(async (_id: number) => undefined),
    deleteMedia: vi.fn(async (_id: number) => undefined),
    getMovieMedia: vi.fn(),
    getTvMedia: vi.fn(),
  },
  radarr: { getMovie: vi.fn(), getQueueForMovie: vi.fn(), deleteMovie: vi.fn(async (_id: number) => undefined) },
  sonarr: { getEpisodes: vi.fn(async () => [] as unknown[]), updateSeries: vi.fn(async (_id: number, _s: unknown) => undefined), getSeriesById: vi.fn(), getQueueForSeries: vi.fn(), deleteSeries: vi.fn(async (_id: number) => undefined) },
  invalidateLibrary: vi.fn(),
}));
vi.mock("@/lib/clients/jellyseerr", () => ({ jellyseerr }));
vi.mock("@/lib/clients/radarr", () => ({ radarr }));
vi.mock("@/lib/clients/sonarr", () => ({ sonarr }));
vi.mock("@/lib/server-cache", () => ({ invalidateLibrary: () => invalidateLibrary() }));
vi.mock("@/lib/logger", () => ({ logError: vi.fn() }));

import { cancelRequest } from "@/lib/requestCancel";

const SERIES = 1399;
const REQUESTED_AT = "2026-10-01T10:00:00.000Z";
const movieRequest = (over: Record<string, unknown> = {}) => ({
  id: 7,
  type: "movie",
  createdAt: REQUESTED_AT,
  requestedBy: { id: 23 },
  media: { id: 90, tmdbId: 603, mediaType: "movie", externalServiceId: 55 },
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  jellyseerr.getRequest.mockResolvedValue(movieRequest());
  jellyseerr.getMovieMedia.mockResolvedValue({ mediaInfo: { id: 90, status: 3, requests: [{ id: 7 }] } });
  jellyseerr.getTvMedia.mockResolvedValue({ mediaInfo: { id: 91, status: 3, requests: [{ id: 8 }] } });
  radarr.getMovie.mockResolvedValue({ id: 55, tmdbId: 603, hasFile: false, added: "2026-10-01T10:00:02.000Z" });
  radarr.getQueueForMovie.mockResolvedValue([]);
  sonarr.getSeriesById.mockResolvedValue({ id: 66, tmdbId: SERIES, statistics: { episodeFileCount: 0 }, added: "2026-10-01T10:00:02.000Z" });
  sonarr.getQueueForSeries.mockResolvedValue([]);
});

describe("annuler une demande", () => {
  it("refuse la demande de quelqu'un d'autre, sans rien toucher", async () => {
    expect(await cancelRequest(7, { userId: 99, admin: false })).toEqual({ ok: false, status: 404 });
    expect(await cancelRequest(7, { userId: null, admin: false })).toEqual({ ok: false, status: 404 });
    expect(jellyseerr.deleteRequest).not.toHaveBeenCalled();
  });

  it("restée sans suite : la retire, et sort le film de Radarr (sans fichier) et de Jellyseerr", async () => {
    expect(await cancelRequest(7, { userId: 23, admin: false })).toEqual({ ok: true, removedFromLibrary: true });
    // Avec la clé d'API, après vérification : Jellyseerr refuse à un compte ordinaire une demande approuvée.
    expect(jellyseerr.deleteRequest).toHaveBeenCalledWith(7);
    expect(radarr.deleteMovie).toHaveBeenCalledWith(55);
    expect(jellyseerr.deleteMedia).toHaveBeenCalledWith(90);
    expect(invalidateLibrary).toHaveBeenCalled();
  });

  it("déjà là : seule la demande disparaît", async () => {
    radarr.getMovie.mockResolvedValue({ id: 55, tmdbId: 603, hasFile: true, added: "2026-10-01T10:00:02.000Z" });
    expect(await cancelRequest(7, { userId: 23, admin: false })).toEqual({ ok: true, removedFromLibrary: false });
    expect(jellyseerr.deleteRequest).toHaveBeenCalledWith(7);
    expect(radarr.deleteMovie).not.toHaveBeenCalled();
    expect(jellyseerr.deleteMedia).not.toHaveBeenCalled();
  });

  it("en téléchargement : seule la demande disparaît", async () => {
    radarr.getQueueForMovie.mockResolvedValue([{ movieId: 55 }]);
    await cancelRequest(7, { userId: 23, admin: false });
    expect(radarr.deleteMovie).not.toHaveBeenCalled();
  });

  it("demandée aussi par quelqu'un d'autre : le film reste dans Radarr", async () => {
    jellyseerr.getMovieMedia.mockResolvedValue({ mediaInfo: { id: 90, status: 3, requests: [{ id: 7 }, { id: 12 }] } });
    await cancelRequest(7, { userId: 23, admin: false });
    expect(jellyseerr.deleteRequest).toHaveBeenCalledWith(7);
    expect(radarr.deleteMovie).not.toHaveBeenCalled();
  });

  it("déjà dans Radarr avant la demande (ajouté à la main) : il y reste", async () => {
    radarr.getMovie.mockResolvedValue({ id: 55, tmdbId: 603, hasFile: false, added: "2026-09-01T00:00:00.000Z" });
    await cancelRequest(7, { userId: 23, admin: false });
    expect(radarr.deleteMovie).not.toHaveBeenCalled();
  });

  it("une série sans aucun épisode : retirée de Sonarr ; avec un épisode, elle reste", async () => {
    jellyseerr.getRequest.mockResolvedValue(movieRequest({ id: 8, type: "tv", media: { id: 91, tmdbId: 1399, mediaType: "tv", externalServiceId: 66 } }));
    expect(await cancelRequest(8, { userId: 23, admin: false })).toEqual({ ok: true, removedFromLibrary: true });
    expect(sonarr.deleteSeries).toHaveBeenCalledWith(66);
    expect(jellyseerr.deleteMedia).toHaveBeenCalledWith(91);

    vi.clearAllMocks();
    sonarr.getSeriesById.mockResolvedValue({ id: 66, tmdbId: SERIES, statistics: { episodeFileCount: 3 }, added: "2026-10-01T10:00:02.000Z" });
    sonarr.getQueueForSeries.mockResolvedValue([]);
    await cancelRequest(8, { userId: 23, admin: false });
    expect(sonarr.deleteSeries).not.toHaveBeenCalled();
  });

  it("une vérification qui échoue n'empêche pas l'annulation, et ne touche pas à Radarr", async () => {
    radarr.getMovie.mockRejectedValue(new Error("Radarr injoignable"));
    expect(await cancelRequest(7, { userId: 23, admin: false })).toEqual({ ok: true, removedFromLibrary: false });
    expect(jellyseerr.deleteRequest).toHaveBeenCalledWith(7);
    expect(radarr.deleteMovie).not.toHaveBeenCalled();
  });

  it("l'administrateur peut retirer celle d'un autre, avec la même règle", async () => {
    expect(await cancelRequest(7, { userId: 1, admin: true })).toEqual({ ok: true, removedFromLibrary: true });
  });

  // Le 06/10/2026 : une série en plein téléchargement, mais au-delà des 50 premiers éléments de la
  // file générale (remplie par une autre série), a été retirée de Sonarr. La file se lit par titre.
  it("une série en téléchargement reste dans Sonarr, quelle que soit la longueur de la file", async () => {
    jellyseerr.getRequest.mockResolvedValue(movieRequest({ id: 8, type: "tv", media: { id: 91, tmdbId: 154521, mediaType: "tv", externalServiceId: 66 } }));
    sonarr.getSeriesById.mockResolvedValue({ id: 66, tmdbId: 154521, statistics: { episodeFileCount: 0 }, added: "2026-10-01T10:00:02.000Z" });
    sonarr.getQueueForSeries.mockResolvedValue([{ seriesId: 66 }]);
    expect(await cancelRequest(8, { userId: 23, admin: false })).toEqual({ ok: true, removedFromLibrary: false });
    expect(sonarr.getQueueForSeries).toHaveBeenCalledWith(66);
    expect(sonarr.deleteSeries).not.toHaveBeenCalled();
  });
});

describe("annuler des saisons d'une série qui reste (§215)", () => {
  const ep = (id: number, seasonNumber: number, hasFile = false) => ({ id, seasonNumber, hasFile });
  const ask = (id: number, seasons: number[], over = {}) => ({ id, status: 2, seasons: seasons.map((seasonNumber) => ({ seasonNumber })), ...over });
  const stopped = () => (sonarr.updateSeries.mock.calls[0]?.[1] as { seasons: { seasonNumber: number; monitored: boolean }[] } | undefined)?.seasons.filter((s) => !s.monitored).map((s) => s.seasonNumber);

  beforeEach(() => {
    jellyseerr.getRequest.mockResolvedValue({ ...ask(8, [2, 3]), type: "tv", createdAt: REQUESTED_AT, requestedBy: { id: 23 }, media: { id: 91, tmdbId: 1399, mediaType: "tv", externalServiceId: 66 } });
    sonarr.getSeriesById.mockResolvedValue({ id: 66, tmdbId: SERIES, monitored: true, statistics: { episodeFileCount: 1 }, added: "2026-01-01T00:00:00.000Z", seasons: [1, 2, 3].map((seasonNumber) => ({ seasonNumber, monitored: true })) });
    sonarr.getEpisodes.mockResolvedValue([ep(1, 1, true), ep(2, 2), ep(3, 3)]);
  });

  it("restées sans suite : elles ne sont plus cherchées, les autres si", async () => {
    expect(await cancelRequest(8, { userId: 23, admin: false })).toEqual({ ok: true, removedFromLibrary: false });
    expect(stopped()).toEqual([2, 3]);
    expect(sonarr.deleteSeries).not.toHaveBeenCalled();
  });

  it("une saison attendue par quelqu'un d'autre reste suivie", async () => {
    jellyseerr.getTvMedia.mockResolvedValue({ mediaInfo: { id: 91, status: 3, requests: [ask(8, [2, 3]), ask(9, [3])] } });
    await cancelRequest(8, { userId: 23, admin: false });
    expect(stopped()).toEqual([2]);
  });

  it("un épisode arrivé ou en route : le suivi ne change pas", async () => {
    sonarr.getEpisodes.mockResolvedValue([ep(2, 2, true), ep(3, 3)]);
    await cancelRequest(8, { userId: 23, admin: false });
    sonarr.getEpisodes.mockResolvedValue([ep(2, 2), ep(3, 3)]);
    sonarr.getQueueForSeries.mockResolvedValue([{ episodeId: 3 }]);
    await cancelRequest(8, { userId: 23, admin: false });
    expect(sonarr.updateSeries).not.toHaveBeenCalled();
    expect(jellyseerr.deleteRequest).toHaveBeenCalledTimes(2);
  });

  // Le numéro que garde Jellyseerr peut désigner un autre titre après une réinstallation de Sonarr ou de Radarr.
  it("le numéro désigne un autre titre : rien n'y est décoché ni retiré", async () => {
    sonarr.getSeriesById.mockResolvedValue({ id: 66, tmdbId: 5, tvdbId: 6, monitored: true, statistics: { episodeFileCount: 0 }, added: "2026-10-01T10:00:02.000Z", seasons: [{ seasonNumber: 2, monitored: true }] });
    expect(await cancelRequest(8, { userId: 23, admin: false })).toEqual({ ok: true, removedFromLibrary: false });
    expect(sonarr.updateSeries).not.toHaveBeenCalled();
    expect(sonarr.deleteSeries).not.toHaveBeenCalled();
    jellyseerr.getRequest.mockResolvedValue(movieRequest());
    radarr.getMovie.mockResolvedValue({ id: 55, tmdbId: 5, hasFile: false, added: "2026-10-01T10:00:02.000Z" });
    expect(await cancelRequest(7, { userId: 23, admin: false })).toEqual({ ok: true, removedFromLibrary: false });
    expect(radarr.deleteMovie).not.toHaveBeenCalled();
  });
});
