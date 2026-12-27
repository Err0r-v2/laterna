import {
  cachedJellyfinFirstEpisodes,
  cachedJellyfinMoviesAdmin,
  cachedJellyfinSeasons,
  cachedJellyfinSeriesAdmin,
  cachedMovies,
  cachedSeries,
  invalidateByPrefix,
  invalidateLibrary,
} from "@/lib/server-cache";

/**
 * « La bibliothèque vient de changer » (27/12/2026).
 *
 * Les listes du serveur vivent jusqu'à deux minutes et un écran ouvert garde son catalogue un quart
 * d'heure : un film importé restait donc invisible bien après son arrivée. Radarr et Sonarr préviennent
 * maintenant `POST /api/hooks/library` ; les listes sont relues tout de suite, puis chaque écran ouvert
 * (`/api/library/events`) apprend qu'il y a une nouvelle version et relit le sien.
 *
 * Seule une version opaque circule, jamais un titre : chacun relit par ses routes habituelles, avec
 * ses tags bloqués. Sur `globalThis`, pour la raison dite dans `server-cache.ts` : les routes sont
 * compilées séparément.
 */
interface LibraryState {
  version: string;
  listeners: Set<(version: string) => void>;
}
const KEY = Symbol.for("laterna.libraryEvents");
const state = ((globalThis as unknown as Record<symbol, LibraryState>)[KEY] ??= {
  version: Date.now().toString(36),
  listeners: new Set(),
});

export const libraryVersion = () => state.version;

export function onLibraryVersion(listener: (version: string) => void): () => void {
  state.listeners.add(listener);
  return () => void state.listeners.delete(listener);
}

/** Ce qui décrit la bibliothèque et les demandes — pas ce qui décrit un spectateur. */
const PREFIXES = ["jf:movies:", "jf:series:", "jf:seasons:", "jf:first-episodes:", "jf:recent-episodes:", "jf:episode-count:", "sonarr:episodes:", "js:", "search:"];

let counter = 0;

/** Relire les listes, puis prévenir les écrans — dans cet ordre : ils les redemandent aussitôt. */
export async function refreshLibraryNow(): Promise<void> {
  invalidateLibrary();
  PREFIXES.forEach(invalidateByPrefix);
  await Promise.allSettled([
    cachedMovies(),
    cachedSeries(),
    cachedJellyfinMoviesAdmin(),
    cachedJellyfinSeriesAdmin(),
    cachedJellyfinSeasons(),
    cachedJellyfinFirstEpisodes(),
  ]);
  state.version = `${Date.now().toString(36)}-${++counter}`;
  for (const listener of state.listeners) listener(state.version);
}
