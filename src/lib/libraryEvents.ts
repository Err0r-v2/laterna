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

import { noteLibraryImport } from "@/lib/libraryVersion";

// Le webhook facultatif prévient les écrans par le même canal que la surveillance de Jellyfin (§211).
// Seule la version change. Chaque compte relit ses propres listes avec ses restrictions habituelles.
/** Ce qui décrit la bibliothèque et les demandes — pas ce qui décrit un spectateur. */
const PREFIXES = ["jf:movies:", "jf:series:", "jf:seasons:", "jf:first-episodes:", "jf:recent-episodes:", "jf:episode-count:", "sonarr:episodes:", "js:", "search:"];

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
  noteLibraryImport();
}
