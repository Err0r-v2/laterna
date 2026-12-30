import { beforeEach, describe, expect, it, vi } from "vitest";

/** Demander des saisons, chacune par son chemin (DECISIONS.md §215). */
const m = vi.hoisted(() => ({
  order: [] as string[],
  jellyseerr: { getTvMedia: vi.fn(), createRequest: vi.fn(), retryRequest: vi.fn(), getUser: vi.fn(), getQuota: vi.fn(), getRequest: vi.fn(), deleteRequest: vi.fn() },
  sonarr: { getSeriesById: vi.fn(), getEpisodes: vi.fn(), getQueueForSeries: vi.fn(), updateSeries: vi.fn(), monitorEpisodes: vi.fn(), triggerSearch: vi.fn(), triggerEpisodeSearch: vi.fn() },
  library: [] as { id: number; tmdbId: number }[],
}));
vi.mock("@/lib/clients/jellyseerr", () => ({ jellyseerr: m.jellyseerr }));
vi.mock("@/lib/clients/sonarr", () => ({ sonarr: m.sonarr }));
vi.mock("@/lib/serviceConfigured", () => ({ serviceConfigured: () => true }));
vi.mock("@/lib/server-cache", () => ({ cachedSeries: async () => m.library, invalidateLibrary: vi.fn(), invalidateByPrefix: vi.fn() }));
vi.mock("@/lib/logger", () => ({ logError: vi.fn() }));

import { requestSeries, unfollowSeasons } from "@/lib/seriesRequest";
import { HttpError } from "@/lib/http";

const PAST = "2025-01-01T00:00:00Z";
const user = { identity: { userId: 23 }, admin: false };
type Season = { seasonNumber: number; monitored: boolean };
let series: { id: number; monitored: boolean; seasons: Season[] };
const ep = (id: number, seasonNumber: number, monitored = false, hasFile = false) => ({ id, seasonNumber, monitored, hasFile, airDateUtc: PAST });
function setup(o: { monitored?: boolean; seasons: Record<number, boolean>; episodes: ReturnType<typeof ep>[]; media?: object }) {
  m.library = [{ id: 66, tmdbId: 7 }];
  series = { id: 66, monitored: o.monitored ?? true, seasons: Object.entries(o.seasons).map(([n, monitored]) => ({ seasonNumber: Number(n), monitored })) };
  m.sonarr.getEpisodes.mockResolvedValue(o.episodes);
  m.jellyseerr.getTvMedia.mockResolvedValue({ seasons: Object.keys(o.seasons).map((n) => ({ seasonNumber: Number(n), episodeCount: 2, airDate: PAST })), mediaInfo: o.media });
}
const followed = () => series.seasons.filter((s) => s.monitored).map((s) => s.seasonNumber);

beforeEach(() => {
  vi.resetAllMocks();
  m.order.length = 0;
  m.sonarr.getSeriesById.mockImplementation(async () => structuredClone(series));
  m.sonarr.getQueueForSeries.mockResolvedValue([]);
  m.sonarr.updateSeries.mockImplementation(async (_id: number, next: typeof series) => { m.order.push("sonarr"); series = structuredClone(next); });
  m.jellyseerr.createRequest.mockImplementation(async () => { m.order.push("jellyseerr"); });
  m.jellyseerr.getUser.mockResolvedValue({ permissions: 128 });
  m.jellyseerr.getQuota.mockResolvedValue({ tv: { limit: 0 } });
});

describe("requestSeries", () => {
  it("une demande ordinaire ne touche pas à Sonarr", async () => {
    setup({ seasons: { 1: true, 2: false }, episodes: [ep(1, 1, true, true), ep(2, 2)] });
    expect(await requestSeries(7, [2], user)).toEqual({ seasons: [2], missed: [] });
    expect(m.jellyseerr.createRequest).toHaveBeenCalledWith("tv", 7, 23, undefined, [2]);
    expect(m.sonarr.updateSeries).not.toHaveBeenCalled();
  });

  it("réveiller une série éteinte n'y réveille pas les autres saisons incomplètes", async () => {
    setup({ monitored: false, seasons: { 1: true, 2: true, 3: false }, episodes: [ep(1, 1, true, true), ep(2, 2, true), ep(3, 3)] });
    await requestSeries(7, [3], user);
    expect(followed()).toEqual([1]);
    expect(m.order).toEqual(["sonarr", "jellyseerr"]);
  });

  it("une saison que Jellyseerr refuserait est remise au suivi, et elle seule est cherchée", async () => {
    setup({ monitored: false, seasons: { 1: true, 2: false }, episodes: [ep(1, 1, true), ep(2, 2), ep(3, 2)], media: { status: 3, seasons: [{ seasonNumber: 2, status: 3 }] } });
    expect(await requestSeries(7, [2], user)).toEqual({ seasons: [2], missed: [] });
    expect(series.monitored).toBe(true);
    expect(followed()).toEqual([2]);
    expect(m.sonarr.monitorEpisodes).toHaveBeenCalledWith([2, 3]);
    expect(m.sonarr.triggerSearch.mock.calls).toEqual([[66, 2]]);
    expect(m.jellyseerr.createRequest).not.toHaveBeenCalled();
  });

  it("un seul épisode manquant : lui seul est cherché", async () => {
    setup({ seasons: { 1: false }, episodes: [ep(1, 1, false, true), ep(2, 1)], media: { status: 4, seasons: [{ seasonNumber: 1, status: 4 }] } });
    await requestSeries(7, [1], user);
    expect(m.sonarr.triggerEpisodeSearch).toHaveBeenCalledWith([2]);
    expect(m.sonarr.triggerSearch).not.toHaveBeenCalled();
  });

  it("média « disponible » : la demande est aussi créée, et un quota atteint arrête avant Sonarr", async () => {
    setup({ seasons: { 1: true, 2: false }, episodes: [ep(1, 1, true, true), ep(2, 2)], media: { status: 5 } });
    await requestSeries(7, [2], user);
    expect(m.order).toEqual(["jellyseerr", "sonarr"]);
    setup({ seasons: { 1: true, 2: false }, episodes: [ep(1, 1, true, true), ep(2, 2)], media: { status: 5 } });
    m.sonarr.updateSeries.mockClear();
    m.jellyseerr.createRequest.mockRejectedValue(new HttpError("403 Series Quota exceeded", 403));
    await expect(requestSeries(7, [2], user)).rejects.toThrow();
    expect(m.sonarr.updateSeries).not.toHaveBeenCalled();
  });

  it("les deux chemins ensemble : Sonarr d'abord, et ce qui échoue se dit sans annuler le reste", async () => {
    const mixed = () => setup({ seasons: { 1: false, 2: false }, episodes: [ep(1, 1), ep(2, 2)], media: { status: 3, seasons: [{ seasonNumber: 1, status: 3 }] } });
    mixed();
    expect(await requestSeries(7, [1, 2], user)).toEqual({ seasons: [1, 2], missed: [] });
    expect(m.order).toEqual(["sonarr", "jellyseerr"]);
    mixed();
    m.jellyseerr.createRequest.mockRejectedValue(new Error("500"));
    expect(await requestSeries(7, [1, 2], user)).toEqual({ seasons: [1], missed: [2] });
  });

  it("qui attend une approbation ne relance rien lui-même ; l'administrateur, si", async () => {
    const stuck = () => setup({ seasons: { 1: false }, episodes: [ep(1, 1)], media: { status: 3, seasons: [{ seasonNumber: 1, status: 3 }] } });
    stuck();
    m.jellyseerr.getUser.mockResolvedValue({ permissions: 32 });
    await expect(requestSeries(7, [1], user)).rejects.toMatchObject({ status: 403, code: "request_needs_admin" });
    expect(m.sonarr.updateSeries).not.toHaveBeenCalled();
    await requestSeries(7, [1], { identity: { userId: null }, admin: true });
    expect(followed()).toEqual([1]);
  });

  describe("une demande échouée (saisons 1 et 2)", () => {
    const failed = (owner: number) => {
      const seasons = [{ seasonNumber: 1 }, { seasonNumber: 2 }];
      setup({ seasons: { 1: false, 2: false }, episodes: [], media: { status: 3, requests: [{ id: 5, status: 4, seasons }] } });
      m.library = [];
      m.jellyseerr.getRequest.mockResolvedValue({ id: 5, requestedBy: { id: owner }, seasons });
    };

    it("la sienne, voulue entière : renvoyée", async () => {
      failed(23);
      await requestSeries(7, [1, 2], user);
      expect(m.jellyseerr.retryRequest).toHaveBeenCalledWith(5);
      expect(m.jellyseerr.deleteRequest).not.toHaveBeenCalled();
    });

    it("la sienne, dont on ne veut plus qu'une saison : refaite pour elle seule", async () => {
      failed(23);
      await requestSeries(7, [2], user);
      expect(m.jellyseerr.retryRequest).not.toHaveBeenCalled();
      expect(m.jellyseerr.deleteRequest).toHaveBeenCalledWith(5);
      expect(m.jellyseerr.createRequest).toHaveBeenCalledWith("tv", 7, 23, undefined, [2]);
    });

    it("celle d'un autre : seulement par qui approuve, et jamais effacée", async () => {
      failed(99);
      m.jellyseerr.getUser.mockResolvedValue({ permissions: 32 });
      await expect(requestSeries(7, [2], user)).rejects.toMatchObject({ code: "request_needs_admin" });
      expect(m.jellyseerr.retryRequest).not.toHaveBeenCalled();
      m.jellyseerr.getUser.mockResolvedValue({ permissions: 128 });
      await requestSeries(7, [2], user);
      expect(m.jellyseerr.retryRequest).toHaveBeenCalledWith(5);
      expect(m.jellyseerr.deleteRequest).not.toHaveBeenCalled();
    });
  });

  it("un quota épuisé refuse aussi la relance directe, que Jellyseerr ne voit pas passer", async () => {
    const stuck = () => setup({ seasons: { 1: false }, episodes: [ep(1, 1)], media: { status: 3, seasons: [{ seasonNumber: 1, status: 3 }] } });
    stuck();
    m.jellyseerr.getQuota.mockResolvedValue({ tv: { limit: 5, remaining: 0 } });
    await expect(requestSeries(7, [1], user)).rejects.toMatchObject({ code: "request_quota" });
    expect(m.sonarr.updateSeries).not.toHaveBeenCalled();
    m.jellyseerr.getQuota.mockResolvedValue({ tv: { limit: 5, remaining: 1 } });
    await requestSeries(7, [1], user);
    expect(followed()).toEqual([1]);
  });

  it("une recherche refusée retire le suivi : la saison reste à demander", async () => {
    setup({ seasons: { 1: true, 2: false }, episodes: [ep(1, 1, true, true), ep(2, 2), ep(3, 2)], media: { status: 3, seasons: [{ seasonNumber: 2, status: 3 }] } });
    m.sonarr.triggerSearch.mockRejectedValue(new HttpError("503", 503));
    await expect(requestSeries(7, [2], user)).rejects.toThrow("503");
    expect(followed()).toEqual([1]);
  });

  it("une annulation et une demande simultanées : aucune n'efface l'autre", async () => {
    setup({ seasons: { 2: true, 3: false }, episodes: [ep(2, 2, true), ep(3, 3)], media: { status: 3, seasons: [{ seasonNumber: 3, status: 3 }] } });
    // Chaque écriture met un moment à arriver, comme chez Sonarr.
    m.sonarr.updateSeries.mockImplementation(async (_id: number, next: typeof series) => { await new Promise((r) => setTimeout(r, 10)); series = structuredClone(next); });
    await Promise.all([unfollowSeasons(66, new Set([2])), requestSeries(7, [3], user)]);
    expect(followed()).toEqual([3]);
  });

  it("déjà là, déjà suivie : refusé, rien ne part", async () => {
    setup({ seasons: { 1: true, 2: true }, episodes: [ep(1, 1, true, true), ep(2, 2, true)] });
    await expect(requestSeries(7, [1, 2], user)).rejects.toMatchObject({ status: 409, code: "request_duplicate" });
    expect(m.order).toEqual([]);
  });

  it("Sonarr en panne : la demande ordinaire part quand même", async () => {
    setup({ seasons: { 1: false }, episodes: [] });
    m.sonarr.getSeriesById.mockRejectedValue(new HttpError("502", 502));
    expect(await requestSeries(7, [1], user)).toEqual({ seasons: [1], missed: [] });
  });

  it("le numéro de Jellyseerr désigne une autre série : Sonarr n'est ni cru ni touché", async () => {
    setup({ seasons: { 1: false }, episodes: [ep(1, 1)], media: { status: 5, externalServiceId: 66, tvdbId: 900 } });
    m.library = [];
    Object.assign(series, { tmdbId: 8, tvdbId: 901 });
    await requestSeries(7, [1], user);
    expect(m.sonarr.updateSeries).not.toHaveBeenCalled();
    expect(m.jellyseerr.createRequest).toHaveBeenCalledOnce();
  });

  it("la même série sous un autre numéro TMDB est bien la sienne", async () => {
    setup({ seasons: { 1: false }, episodes: [ep(1, 1)], media: { status: 3, seasons: [{ seasonNumber: 1, status: 3 }], externalServiceId: 66, tvdbId: 900 } });
    m.library = [];
    Object.assign(series, { tmdbId: 8, tvdbId: 900 });
    await requestSeries(7, [1], user);
    expect(followed()).toEqual([1]);
  });
});
