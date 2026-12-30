import { noteLibraryImport } from "@/lib/libraryVersion";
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

// Le site suit la version du catalogue. Les clients encore abonnés à /api/library/events
// reçoivent aussi un signal après la mise à jour des listes.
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
  noteLibraryImport();
  state.version = `${Date.now().toString(36)}-${++counter}`;
  for (const listener of state.listeners) listener(state.version);
}
