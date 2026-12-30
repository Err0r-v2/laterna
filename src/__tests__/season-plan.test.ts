import { describe, expect, it } from "vitest";
import { hasRequestable, planSeasons, type SeasonPlanInput } from "@/lib/seasonPlan";
import { seriesRequestState } from "@/lib/playerRequestState";
import type { SonarrEpisode, SonarrSeries } from "@/lib/clients/sonarr";

/** L'état de chaque saison et par où elle se demande (DECISIONS.md §215). */
const NOW = Date.parse("2026-12-29T12:00:00Z");
const PAST = "2025-01-01T00:00:00Z";
const FUTURE = "2027-06-01T00:00:00Z";
let nextId = 1;
const ep = (seasonNumber: number, over: Partial<SonarrEpisode> = {}) => ({ id: nextId++, seasonNumber, hasFile: false, monitored: true, airDateUtc: PAST, ...over }) as SonarrEpisode;
const shows = (seasons: Record<number, boolean>, episodes: SonarrEpisode[], over: { monitored?: boolean; queued?: number[] } = {}): NonNullable<SeasonPlanInput["sonarr"]> => ({
  series: { id: 1, monitored: over.monitored ?? true, seasons: Object.entries(seasons).map(([n, monitored]) => ({ seasonNumber: Number(n), monitored })) } as SonarrSeries,
  episodes,
  queuedEpisodeIds: new Set(over.queued ?? []),
});
const known = (...numbers: number[]) => numbers.map((seasonNumber) => ({ seasonNumber, episodeCount: 8, airDate: PAST }));
const plan = (input: Partial<SeasonPlanInput>) => planSeasons({ known: known(1), now: NOW, ...input });
const one = (input: Partial<SeasonPlanInput>) => plan(input)[0];
const request = (status: number, over = {}) => ({ id: 5, status, updatedAt: PAST, seasons: [{ seasonNumber: 1 }], ...over });

describe("planSeasons, série chez Sonarr", () => {
  it.each([
    ["complète", [ep(1, { hasFile: true })], {}, "available"],
    ["une partie, le reste suivi", [ep(1, { hasFile: true }), ep(1)], {}, "partial"],
    ["suivie, rien trouvé", [ep(1), ep(1)], {}, "searching"],
    ["pas encore diffusée, suivie", [ep(1, { airDateUtc: FUTURE })], {}, "upcoming"],
    ["en cours de diffusion, à jour", [ep(1, { hasFile: true }), ep(1, { airDateUtc: FUTURE })], {}, "available"],
    ["annoncée sans épisode", [], {}, "upcoming"],
  ] as const)("%s", (_label, episodes, over, state) => {
    const season = one({ sonarr: shows({ 1: true }, [...episodes], over) });
    expect(season.state).toBe(state);
    expect(season.route).toBeNull();
  });

  it("dans la file : en téléchargement, même plus suivie", () => {
    const e = ep(1, { monitored: false });
    expect(one({ sonarr: shows({ 1: false }, [e], { queued: [e.id] }) }).state).toBe("downloading");
  });

  it("incomplète et plus suivie : demandable, avec ce qui manque", () => {
    const season = one({ sonarr: shows({ 1: false }, [ep(1, { hasFile: true }), ep(1, { monitored: false }), ep(1, { monitored: false })]) });
    expect(season).toMatchObject({ state: "requestable", files: 1, missing: 2, route: { by: "jellyseerr" } });
  });

  it("une série éteinte ne fait rien arriver, ses saisons cochées non plus", () => {
    expect(one({ sonarr: shows({ 1: true }, [ep(1)], { monitored: false }) }).state).toBe("requestable");
  });

  it("des épisodes écartés un à un d'une saison suivie ne la rouvrent pas", () => {
    expect(one({ sonarr: shows({ 1: true }, [ep(1, { hasFile: true }), ep(1, { monitored: false })]) })).toMatchObject({ state: "available", missing: 0 });
  });

  it("pas encore diffusée et pas suivie : demandable, avec sa date", () => {
    expect(one({ sonarr: shows({ 1: false }, [ep(1, { monitored: false, airDateUtc: FUTURE })]) })).toMatchObject({ state: "requestable", airDate: FUTURE });
  });

  it("inconnue de Sonarr : à venir ; inconnue de TMDB : montrée quand même ; hors-séries : jamais", () => {
    const seasons = plan({ known: known(0, 1, 2), sonarr: shows({ 0: false, 1: true, 3: false }, [ep(1), ep(3, { monitored: false })]) });
    expect(seasons.map((s) => [s.seasonNumber, s.state])).toEqual([[1, "searching"], [2, "upcoming"], [3, "requestable"]]);
  });
});

describe("planSeasons, par où passe la demande", () => {
  const idle = () => shows({ 1: false }, [ep(1, { monitored: false })]);
  it.each([
    ["rien ne la retient", {}, { by: "jellyseerr" }],
    ["Jellyseerr la croit en route", { mediaSeasons: [{ seasonNumber: 1, status: 3 }] }, { by: "sonarr", record: false }],
    ["une vieille demande la retient", { requests: [request(2)] }, { by: "sonarr", record: false }],
    ["une demande échouée la retient", { requests: [request(4)] }, { by: "sonarr", record: false }],
    ["média « disponible » : la demande serait classée sans suite", { mediaStatus: 5 }, { by: "sonarr", record: true }],
    ["une demande 4K ne retient rien", { requests: [request(2, { is4k: true })] }, { by: "jellyseerr" }],
    ["refusée ou finie non plus", { requests: [request(3), request(5)] }, { by: "jellyseerr" }],
  ])("%s", (_label, input, route) => {
    expect(one({ sonarr: idle(), ...input })).toMatchObject({ state: "requestable", route });
  });

  it("en attente d'approbation, ou approuvée il y a un instant : demandée", () => {
    expect(one({ sonarr: idle(), requests: [request(1)] }).state).toBe("requested");
    expect(one({ sonarr: idle(), requests: [request(2, { updatedAt: new Date(NOW - 60_000).toISOString() })] }).state).toBe("requested");
  });

  it("sans la série chez Sonarr : Jellyseerr décide ; une demande échouée se renvoie", () => {
    expect(one({ sonarr: null }).route).toEqual({ by: "jellyseerr" });
    expect(one({ sonarr: null, requests: [request(2)] }).state).toBe("requested");
    expect(one({ sonarr: null, requests: [request(4)] }).route).toEqual({ by: "retry", requestId: 5 });
  });

  it("Sonarr muet : rien n'est relancé, ce que Jellyseerr refuserait reste couvert", () => {
    expect(one({ sonarr: undefined, requests: [request(4)] }).state).toBe("requested");
    expect(one({ sonarr: undefined, mediaSeasons: [{ seasonNumber: 1, status: 4 }] }).state).toBe("partial");
  });

  it("hasRequestable", () => {
    expect(hasRequestable(undefined)).toBe(false);
    expect(hasRequestable([{ state: "available" }, { state: "requestable" }])).toBe(true);
  });
});

describe("seriesRequestState : l'état de la demande, pas de la série", () => {
  const s = (seasonNumber: number, episodeFileCount: number, episodeCount: number) => ({ seasonNumber, statistics: { episodeFileCount, episodeCount } });
  it.each([
    ["la saison demandée n'est pas là, d'autres si", [3], [s(1, 8, 8), s(3, 0, 8)], { state: "processing", progress: null }],
    ["en partie", [3], [s(3, 3, 8)], { state: "partial", progress: { unit: "episodes", ready: 3, total: 8 } }],
    ["deux saisons, une complète", [1, 3], [s(1, 8, 8), s(3, 0, 8)], { state: "partial", progress: { unit: "seasons", ready: 1, total: 2 } }],
    ["complète", [1], [s(1, 8, 8)], { state: "available", progress: null }],
    ["pas diffusée", [4], [s(4, 0, 0)], { state: "unreleased", progress: null }],
    ["inconnue de Sonarr", [9], [s(1, 8, 8)], null],
  ])("%s", (_label, asked, seasons, expected) => {
    expect(seriesRequestState(asked, 2, seasons)).toEqual(expected);
  });
});
