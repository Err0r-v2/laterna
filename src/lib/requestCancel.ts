import { jellyseerr, type JellyseerrRequest } from "@/lib/clients/jellyseerr";
import { radarr } from "@/lib/clients/radarr";
import { sonarr } from "@/lib/clients/sonarr";
import { invalidateLibrary } from "@/lib/server-cache";
import { logError } from "@/lib/logger";
import { isSameSeries, readSonarrSeries, unfollowSeasons } from "@/lib/seriesRequest";

/**
 * Annuler une demande — la règle décidée le 05/10/2026 (DECISIONS.md §49).
 *
 * Chacun peut retirer **sa** demande, quel que soit son état. Jellyseerr ne laisse un compte
 * ordinaire retirer que ses demandes *en attente* ; avec l'approbation automatique, il n'y en a
 * jamais, et la croix échouait sur toutes (trois refus le 05/10). La propriété est donc vérifiée
 * ici, et le retrait fait avec la clé d'API.
 *
 * - **Restée sans suite** — rien sur le disque, rien en téléchargement (souvent : pas de version
 *   disponible à ce moment-là) : le titre est aussi retiré de Radarr ou Sonarr, sans toucher à
 *   aucun fichier, et Jellyseerr l'oublie — il pourra être redemandé plus tard.
 * - **En cours ou déjà là** : seule la demande disparaît ; Radarr, Sonarr et le téléchargement
 *   restent tels quels.
 *
 * Une série demandée saison par saison (§215) suit la même règle, à l'échelle de ses saisons : quand la série
 * reste (d'autres saisons y sont, quelqu'un d'autre l'attend), les saisons de cette demande restées sans suite ne
 * sont plus cherchées. Sinon la demande disparaissait et Sonarr les téléchargeait quand même.
 *
 * Le titre n'est retiré de Radarr ou Sonarr que s'il n'appartient qu'à cette demande : personne
 * d'autre ne l'a demandé, et il a été ajouté *par* elle (pas avant, à la main, par
 * l'administrateur). Sinon, une annulation le retirerait à quelqu'un qui l'attend aussi.
 */

/** Ajouté par cette demande : au plus tôt une minute avant qu'elle ne soit faite. */
const ADDED_BY_REQUEST_SLACK_MS = 60_000;

export type CancelOutcome = { ok: true; removedFromLibrary: boolean } | { ok: false; status: 404 };

function addedByRequest(added: string | undefined, request: JellyseerrRequest): boolean {
  const addedAt = Date.parse(added ?? "");
  const requestedAt = Date.parse(request.createdAt);
  return Number.isFinite(addedAt) && Number.isFinite(requestedAt) && addedAt >= requestedAt - ADDED_BY_REQUEST_SLACK_MS;
}

/**
 * Ce qu'il faut retirer de Radarr ou Sonarr avec la demande, ou `null` : rien, parce que le titre
 * a un fichier, se télécharge, est demandé par quelqu'un d'autre ou existait avant la demande.
 */
async function libraryEntryToRemove(request: JellyseerrRequest): Promise<{ service: "radarr" | "sonarr"; id: number; mediaId: number } | null> {
  const serviceId = request.media.externalServiceId;
  const tmdbId = request.media.tmdbId;
  const mediaId = request.media.id;
  if (!serviceId || !tmdbId || !mediaId) return null;
  const movie = request.type === "movie";

  const media = movie ? await jellyseerr.getMovieMedia(tmdbId) : await jellyseerr.getTvMedia(tmdbId);
  const others = (media.mediaInfo?.requests ?? []).filter((r) => r.id !== request.id);
  if (others.length > 0) return null;

  if (movie) {
    // La file de ce film seulement, entière : la première page de la file générale ne suffit pas
    // (voir `getQueueForSeries`).
    const [entry, queue] = await Promise.all([radarr.getMovie(serviceId), radarr.getQueueForMovie(serviceId)]);
    if (entry.tmdbId !== tmdbId || entry.hasFile || !addedByRequest(entry.added, request)) return null;
    if (queue.length > 0) return null;
    return { service: "radarr", id: serviceId, mediaId };
  }
  const [entry, queue] = await Promise.all([sonarr.getSeriesById(serviceId), sonarr.getQueueForSeries(serviceId)]);
  // Le numéro peut désigner un autre titre depuis une réinstallation : on n'y retire rien (`isSameSeries`).
  if (!isSameSeries(entry, tmdbId, media.mediaInfo?.tvdbId)) return null;
  if ((entry.statistics?.episodeFileCount ?? 0) > 0 || !addedByRequest(entry.added, request)) return null;
  if (queue.length > 0) return null;
  return { service: "sonarr", id: serviceId, mediaId };
}

/** Une demande qui attend encore quelque chose : en attente, approuvée, échouée. */
const LIVE_REQUEST = new Set([1, 2, 4]);

/**
 * Les saisons à ne plus chercher : celles de la demande, si **aucune** n'est arrivée ni n'est en route, et que
 * personne d'autre n'attend. Une seule arrivée, et la demande a eu une suite : comme avant, elle seule disparaît —
 * nettoyer « Mes demandes » ne doit pas arrêter une série suivie.
 */
async function seasonsToStop(request: JellyseerrRequest): Promise<{ seriesId: number; seasons: Set<number> } | null> {
  const { externalServiceId: seriesId, tmdbId } = request.media;
  const asked = (request.seasons ?? []).map((s) => s.seasonNumber);
  if (request.type === "movie" || request.is4k || !seriesId || !tmdbId || asked.length === 0) return null;
  const [media, view] = await Promise.all([jellyseerr.getTvMedia(tmdbId), readSonarrSeries(seriesId)]);
  if (!view || !isSameSeries(view.series, tmdbId, media.mediaInfo?.tvdbId)) return null;
  const mine = view.episodes.filter((e) => asked.includes(e.seasonNumber));
  if (mine.some((e) => e.hasFile || view.queuedEpisodeIds.has(e.id))) return null;
  const awaited = new Set(
    (media.mediaInfo?.requests ?? [])
      .filter((r) => r.id !== request.id && !r.is4k && LIVE_REQUEST.has(r.status ?? 0))
      .flatMap((r) => (r.seasons ?? []).map((s) => s.seasonNumber))
  );
  const followed = new Set((view.series.seasons ?? []).filter((s) => s.monitored).map((s) => s.seasonNumber));
  const seasons = new Set(asked.filter((n) => followed.has(n) && !awaited.has(n)));
  return seasons.size > 0 ? { seriesId, seasons } : null;
}

/**
 * Annule la demande `requestId` pour `userId` (son identifiant Jellyseerr). L'administrateur peut
 * retirer n'importe laquelle, avec la même règle pour Radarr et Sonarr.
 */
export async function cancelRequest(requestId: number, caller: { userId: number | null; admin: boolean }): Promise<CancelOutcome> {
  const request = await jellyseerr.getRequest(requestId).catch(() => null);
  if (!request) return { ok: false, status: 404 };
  if (!caller.admin && (caller.userId == null || request.requestedBy?.id !== caller.userId)) return { ok: false, status: 404 };

  // Décidé avant de retirer la demande : après, Jellyseerr ne la compte plus parmi celles du titre.
  // Une vérification qui échoue ne coûte que le ménage dans Radarr/Sonarr, jamais l'annulation.
  let entry: Awaited<ReturnType<typeof libraryEntryToRemove>> = null;
  let stop: Awaited<ReturnType<typeof seasonsToStop>> = null;
  try {
    entry = await libraryEntryToRemove(request);
    if (!entry) stop = await seasonsToStop(request);
  } catch (error) {
    logError("request-cancel-check", error, { requestId });
  }

  await jellyseerr.deleteRequest(requestId);
  if (stop) {
    try {
      await unfollowSeasons(stop.seriesId, stop.seasons);
      invalidateLibrary();
    } catch (error) {
      logError("request-cancel-seasons", error, { requestId, seasons: [...stop.seasons] });
    }
  }
  if (!entry) return { ok: true, removedFromLibrary: false };

  try {
    if (entry.service === "radarr") await radarr.deleteMovie(entry.id);
    else await sonarr.deleteSeries(entry.id);
    // Et Jellyseerr l'oublie : sinon le titre resterait « en traitement » chez lui, sans
    // personne pour le traiter, et ne pourrait plus être redemandé.
    await jellyseerr.deleteMedia(entry.mediaId).catch((error) => logError("request-cancel-media", error, { requestId }));
    invalidateLibrary();
    return { ok: true, removedFromLibrary: true };
  } catch (error) {
    // La demande est déjà retirée : c'est ce qu'a demandé la personne. Le reste est à faire à la main.
    logError("request-cancel-library", error, { requestId, service: entry.service, id: entry.id });
    return { ok: true, removedFromLibrary: false };
  }
}
