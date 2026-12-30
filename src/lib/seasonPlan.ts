import type { SonarrEpisode, SonarrSeries } from "@/lib/clients/sonarr";

/**
 * L'état de chaque saison d'une série, et par où elle peut être demandée (DECISIONS.md §215).
 *
 * Deux services en parlent, et ne disent pas la même chose. **Sonarr dit ce qui est vrai** : les fichiers, ce
 * qui est diffusé, ce qu'il suit encore. **Jellyseerr dit qui a demandé quoi**, et refuse une saison qu'il croit
 * couverte. Lu seul, Jellyseerr se trompe dans les deux sens (relevé sur 222 séries le 29/12/2026) : il laisse
 * redemander une saison que Sonarr suit déjà — son passage par Jellyfin efface cet état —, et tient pour demandées
 * des saisons que Sonarr ne suit plus et que rien ne fera arriver.
 *
 * Module pur : rien n'est lu ici, tout est donné. `seriesRequest.ts` lit et agit.
 */

export type SeasonState =
  /** Tout ce qui est diffusé est là. */
  | "available"
  /** Une partie est là, Sonarr suit le reste. */
  | "partial"
  /** Au moins un épisode dans la file. */
  | "downloading"
  /** Suivie, diffusée, rien encore trouvé. */
  | "searching"
  /** Demandée : attend une approbation, ou part à l'instant. */
  | "requested"
  /** Pas encore diffusée : elle arrivera seule, ou n'est pas encore annoncée. Rien à demander. */
  | "upcoming"
  | "requestable";

/** Par où passe la demande d'une saison `requestable`. */
export type SeasonRoute =
  /** Une demande ordinaire. */
  | { by: "jellyseerr" }
  /** Jellyseerr la refuserait, ou l'accepterait sans rien envoyer : le suivi se remet dans Sonarr. `record` : la
   *  demande est aussi créée chez Jellyseerr, qui la classe « terminée » d'office (média déjà « disponible »). */
  | { by: "sonarr"; record: boolean }
  /** Une demande échouée la retient : Jellyseerr la renvoie. */
  | { by: "retry"; requestId: number };

export interface PlannedSeason {
  seasonNumber: number;
  state: SeasonState;
  /** Tous les épisodes connus, diffusés ou non. */
  episodeCount: number;
  /** Ceux qui sont là. */
  files: number;
  /** Diffusés et absents. */
  missing: number;
  /** La première diffusion, quand rien n'est encore diffusé. */
  airDate: string | null;
  route: SeasonRoute | null;
}

export interface SeasonRequestRecord {
  id: number;
  status?: number;
  is4k?: boolean;
  updatedAt?: string;
  createdAt?: string;
  seasons?: { seasonNumber: number }[];
}

export interface SeasonPlanInput {
  /** Les saisons de TMDB, telles que Jellyseerr les rend. */
  known: { seasonNumber: number; episodeCount?: number; airDate?: string | null }[];
  /** `mediaInfo.status` et `mediaInfo.seasons` de Jellyseerr. */
  mediaStatus?: number | null;
  mediaSeasons?: { seasonNumber: number; status: number }[];
  requests?: SeasonRequestRecord[];
  /**
   * La série chez Sonarr. `null` : il répond, et ne l'a pas. `undefined` : on ne sait pas (non configuré, en
   * panne) — seul Jellyseerr est alors cru, et rien n'est relancé.
   */
  sonarr?: { series: SonarrSeries; episodes: SonarrEpisode[]; queuedEpisodeIds: ReadonlySet<number> } | null;
  now: number;
}

/** `MediaRequestStatus` de Jellyseerr. */
const PENDING = 1;
const APPROVED = 2;
const FAILED = 4;
/** `MediaStatus` de Jellyseerr. */
const MEDIA_AVAILABLE = 5;
const COVERED: Record<number, SeasonState> = { 2: "requested", 3: "requested", 4: "partial", 5: "available" };

/**
 * Une demande approuvée part vers Sonarr en arrière-plan, et la série s'y ajoute puis s'y rafraîchit : pendant ce
 * temps, Sonarr ne suit rien et la saison paraîtrait à relancer.
 */
const JUST_SENT_MS = 15 * 60_000;

function requestsBySeason(requests: SeasonRequestRecord[]): Map<number, SeasonRequestRecord> {
  const out = new Map<number, SeasonRequestRecord>();
  for (const request of requests) {
    // Une demande 4K est un autre fichier pour Jellyseerr ; refusée (3) ou finie (5), elle ne retient plus rien.
    if (request.is4k || ![PENDING, APPROVED, FAILED].includes(request.status ?? 0)) continue;
    for (const { seasonNumber } of request.seasons ?? []) {
      const known = out.get(seasonNumber);
      // En attente ou approuvée l'emporte sur une demande échouée du même titre.
      if (!known || known.status === FAILED) out.set(seasonNumber, request);
    }
  }
  return out;
}

const timeOf = (date: string | null | undefined): number => (date ? Date.parse(date) : Number.NaN);

export function planSeasons(input: SeasonPlanInput): PlannedSeason[] {
  const { now, sonarr } = input;
  const known = new Map(input.known.map((s) => [s.seasonNumber, s]));
  const mediaStatus = new Map((input.mediaSeasons ?? []).map((s) => [s.seasonNumber, s.status]));
  const requests = requestsBySeason(input.requests ?? []);
  const inSonarr = new Map((sonarr?.series.seasons ?? []).map((s) => [s.seasonNumber, s]));
  // Les saisons des deux : TMDB et TVDB ne découpent pas toujours une série pareil (animés).
  const numbers = [...new Set([...known.keys(), ...inSonarr.keys()])].filter((n) => n > 0).sort((a, b) => a - b);

  return numbers.map((seasonNumber): PlannedSeason => {
    const tmdb = known.get(seasonNumber);
    const request = requests.get(seasonNumber);
    const base = {
      seasonNumber,
      episodeCount: tmdb?.episodeCount ?? 0,
      files: 0,
      missing: 0,
      airDate: null as string | null,
      route: null as SeasonRoute | null,
    };
    const airsAt = timeOf(tmdb?.airDate);
    const notAired = tmdb?.airDate === null || airsAt > now;

    // ── Sonarr n'a pas la série, ou ne répond pas : Jellyseerr seul ──
    if (!sonarr) {
      if (notAired) base.airDate = tmdb?.airDate ?? null;
      // Échouée, et rien chez Sonarr : c'est bien elle qui n'est jamais partie. Dans le doute (Sonarr muet), elle couvre.
      if (request?.status === FAILED && sonarr === null) return { ...base, state: "requestable", route: { by: "retry", requestId: request.id } };
      const covered = COVERED[mediaStatus.get(seasonNumber) ?? 0] ?? (request ? "requested" : undefined);
      if (covered) return { ...base, state: covered };
      return { ...base, state: "requestable", route: { by: "jellyseerr" } };
    }

    const season = inSonarr.get(seasonNumber);
    // Annoncée ailleurs, inconnue de Sonarr : la demander ne ferait rien. S'il la découvre, il la suit de lui-même.
    if (!season) return { ...base, airDate: tmdb?.airDate ?? null, state: "upcoming" };

    const episodes = sonarr.episodes.filter((e) => e.seasonNumber === seasonNumber);
    const files = episodes.filter((e) => e.hasFile).length;
    const absent = episodes.filter((e) => !e.hasFile);
    const aired = absent.filter((e) => timeOf(e.airDateUtc ?? e.airDate) <= now);
    const upcoming = absent.length - aired.length;
    const seasonFollowed = sonarr.series.monitored && season.monitored;
    // Suivie pour de bon : un épisode absent que Sonarr prendrait. Sans épisode connu, la saison en décide.
    const followed = sonarr.series.monitored && (absent.length > 0 ? absent.some((e) => e.monitored) : season.monitored);
    const firstAir = files === 0 && aired.length === 0 ? (absent.map((e) => e.airDateUtc ?? e.airDate).filter((d): d is string => !!d).sort()[0] ?? tmdb?.airDate ?? null) : null;
    const planned = { ...base, episodeCount: episodes.length || base.episodeCount, files, missing: aired.length, airDate: firstAir };

    if (absent.some((e) => sonarr.queuedEpisodeIds.has(e.id))) return { ...planned, state: "downloading" };
    if (absent.length === 0 && files > 0) return { ...planned, state: "available" };
    if (episodes.length === 0) return { ...planned, state: "upcoming" };
    if (followed) {
      if (aired.length > 0) return { ...planned, state: files > 0 ? "partial" : "searching" };
      return { ...planned, state: files > 0 ? "available" : "upcoming" };
    }
    // Une saison suivie dont seuls des épisodes écartés un à un manquent : quelqu'un l'a voulu (hors-séries
    // classés dans la saison, épisode jamais diffusé). La proposer la laisserait « à demander » pour toujours.
    if (files > 0 && seasonFollowed && upcoming === 0) return { ...planned, state: "available", missing: 0 };

    // ── Plus rien ne la fera arriver : elle se demande ──
    if (request) {
      if (request.status === PENDING) return { ...planned, state: "requested" };
      const sentAt = timeOf(request.updatedAt ?? request.createdAt);
      if (request.status === APPROVED && now - sentAt < JUST_SENT_MS) return { ...planned, state: "requested" };
      return { ...planned, state: "requestable", route: { by: "sonarr", record: false } };
    }
    if (COVERED[mediaStatus.get(seasonNumber) ?? 0]) return { ...planned, state: "requestable", route: { by: "sonarr", record: false } };
    if (input.mediaStatus === MEDIA_AVAILABLE) return { ...planned, state: "requestable", route: { by: "sonarr", record: true } };
    return { ...planned, state: "requestable", route: { by: "jellyseerr" } };
  });
}

/** Reste-t-il quelque chose à demander ? */
export function hasRequestable(seasons: { state: SeasonState }[] | undefined): boolean {
  return (seasons ?? []).some((s) => s.state === "requestable");
}
