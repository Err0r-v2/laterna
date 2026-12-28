import { createHash } from "node:crypto";
import { matchMovies, matchSeries } from "@/lib/catalogueMembers";
import { jellyfin, type JellyfinItem } from "@/lib/clients/jellyfin";
import { asJellyfinWitness } from "@/lib/jellyfinBreaker";
import { currentLibraryVersion, screensListening, setLibraryVersion } from "@/lib/libraryVersion";
import { logError } from "@/lib/logger";
import { syncRequestHide } from "@/lib/requestHide/run";
import {
  cachedJellyfinFirstEpisodes,
  cachedJellyfinMoviesAdmin,
  cachedJellyfinRecentEpisodes,
  cachedJellyfinSeasons,
  cachedJellyfinSeriesAdmin,
  cachedMovies,
  cachedSeries,
  invalidateByPrefix,
} from "@/lib/server-cache";
import { taskLog } from "@/lib/taskLog";

/**
 * Un titre arrivé paraît sur les écrans ouverts, dès que Jellyfin sait le lire (28/12/2026, DECISIONS.md §211).
 *
 * Un écran ouvert gardait son catalogue un quart d'heure, et seulement jusqu'au prochain retour au premier plan :
 * un film importé pendant qu'on regardait l'accueil n'y paraissait pas.
 *
 * **C'est Jellyfin qu'on interroge, pas Radarr ni Sonarr.** Eux préviennent à la fin de l'import, mais Jellyfin
 * attend une minute sans mouvement dans le dossier avant de le lire (`LibraryMonitorDelay`, 60 s par défaut) :
 * averti à ce moment-là, l'écran relisait un catalogue qui n'avait pas encore le titre. Son nombre de films et
 * d'épisodes, lui, ne bouge que lorsque le titre est là — sans rien à régler, et pour ce que Jellyfin a seul aussi.
 *
 * Deux temps, à chaque passage :
 *  1. le compte a bougé et s'est posé : les listes concernées sont relues sans attendre leur échéance ;
 *  2. l'empreinte des listes en mémoire a changé : la version change, et les écrans la voient à leur prochain
 *     `/api/maintenance`. L'empreinte voit aussi ce qu'un compte ne voit pas (un film remplacé par un autre), au
 *     rythme ordinaire des listes (`withKeptCache`).
 */
export const WATCH_EVERY_MS = 15_000;
/**
 * Au-delà, il n'y a plus personne. Les écrans demandent la version toutes les 15 s, 30 s pendant un film, et 60 s quand
 * il est en pause : une minute aurait cessé de surveiller entre deux battements.
 */
export const LISTENING_MS = 90_000;
/** Une saison qui arrive épisode par épisode : on attend que le compte se pose, mais pas plus longtemps que ceci. */
export const SETTLE_MAX_MS = 60_000;
/** Et jamais deux annonces plus rapprochées : chacune fait relire le catalogue à tous les écrans. */
export const ANNOUNCE_GAP_MS = 60_000;

interface Counts {
  movies: number;
  episodes: number;
}
const same = (a: Counts, b: Counts) => a.movies === b.movies && a.episodes === b.episodes;

export interface LibraryWatchState {
  /** Le dernier compte pour lequel les listes ont été relues. */
  settled: Counts | null;
  /** Un compte différent, vu mais pas encore posé. */
  moving: { counts: Counts; since: number } | null;
  announcedAt: number;
  /** Une panne ne s'écrit qu'une fois, pas à chaque passage. */
  failed: boolean;
  /** La dernière empreinte, et les listes dont elle vient. */
  print: { inputs: readonly unknown[]; value: string } | null;
}

export const createLibraryWatchState = (): LibraryWatchState => ({ settled: null, moving: null, announcedAt: 0, failed: false, print: null });

/** Relire ce que ce changement touche. La valeur en mémoire sert encore pendant le trajet (`forceRefresh`). */
async function rereadLists(before: Counts, after: Counts): Promise<void> {
  const force = { forceRefresh: true };
  const reads: Promise<unknown>[] = [];
  if (before.movies !== after.movies) reads.push(cachedMovies(force), cachedJellyfinMoviesAdmin(force));
  if (before.episodes !== after.episodes) {
    // Comptés avant l'arrivée : une série « Jellyfin seul » serait restée dehors faute d'épisode (§89), et le
    // nouvel épisode aurait gardé dix minutes le titre que Jellyfin lui donne.
    invalidateByPrefix("jf:episode-count:");
    invalidateByPrefix("sonarr:episode-texts:");
    reads.push(
      cachedSeries(force),
      cachedJellyfinSeriesAdmin(force),
      cachedJellyfinFirstEpisodes(force),
      cachedJellyfinSeasons(force),
      cachedJellyfinRecentEpisodes(force)
    );
  }
  await Promise.allSettled(reads);
}

/**
 * L'empreinte de ce que le catalogue montre, d'après les listes en mémoire et ses propres rapprochements
 * (`matchMovies`, `matchSeries`). Un titre que Radarr a et que Jellyfin n'a pas encore n'y change rien : l'annoncer
 * pour rien ferait attendre `ANNOUNCE_GAP_MS` à la vraie arrivée. Quand Radarr revendique un film que Jellyfin avait
 * seul, si : sa fiche change d'identifiant (§89). Et les tags, qui décident qui voit le titre.
 */
async function libraryFingerprint(state: LibraryWatchState, counts: Counts): Promise<string> {
  const lists = await Promise.all([cachedMovies(), cachedSeries(), cachedJellyfinMoviesAdmin(), cachedJellyfinSeriesAdmin()]);
  const inputs = [...lists, counts.episodes];
  // Les mêmes listes qu'au passage d'avant, neuf fois sur dix : rien à rapprocher ni à trier de nouveau.
  if (state.print && inputs.every((input, i) => input === state.print!.inputs[i])) return state.print.value;
  const [movies, series, jfMovies, jfSeries] = lists;
  const item = (i: JellyfinItem) => `${i.Id}:${[...(i.Tags ?? [])].sort().join(",")}`;
  // Triées : l'ordre d'une réponse n'est pas un changement.
  const parts = [
    jfMovies.map(item),
    jfSeries.map(item),
    matchMovies(movies, jfMovies).map(({ m, jfItem }) => `${m.id}:${jfItem.Id}`),
    matchSeries(series, jfSeries).map(({ s, jfItem }) => `${s.id}:${jfItem.Id}`),
    [String(counts.episodes)],
  ].map((part) => part.sort());
  const value = createHash("sha256").update(JSON.stringify(parts)).digest("base64url").slice(0, 16);
  state.print = { inputs, value };
  return value;
}

/** Un passage. Exporté pour les tests ; les passages ne se chevauchent pas (`startLibraryWatch`). */
export async function pollLibrary(state: LibraryWatchState, now = Date.now()): Promise<void> {
  if (!screensListening(LISTENING_MS, now)) return;
  try {
    const counts = await jellyfin.getPlayableCounts();
    if (state.settled === null || same(state.settled, counts)) {
      state.settled = counts;
      state.moving = null;
    } else {
      const moving = state.moving;
      const posed = moving !== null && same(moving.counts, counts);
      state.moving = { counts, since: moving?.since ?? now };
      if (!posed && now - state.moving.since < SETTLE_MAX_MS) return;
      await rereadLists(state.settled, counts);
      state.settled = counts;
      state.moving = null;
    }

    const version = await libraryFingerprint(state, counts);
    const known = currentLibraryVersion();
    state.failed = false;
    if (version === known) return;
    if (known === null) {
      // Le premier relevé apprend, il n'annonce rien.
      setLibraryVersion(version);
      return;
    }
    if (now - state.announcedAt < ANNOUNCE_GAP_MS) return;
    // D'abord ce qui pose des tags sur les titres arrivés : annoncé avant, un titre à cacher à un compte serait
    // montré sur son écran jusqu'au passage suivant. Sans effet quand l'option est coupée.
    await syncRequestHide();
    setLibraryVersion(await libraryFingerprint(state, counts));
    state.announcedAt = now;
    taskLog("bibliothèque", "changement annoncé aux écrans", { films: counts.movies, épisodes: counts.episodes });
  } catch (err) {
    if (!state.failed) logError("library-watch", err);
    state.failed = true;
  }
}

let timer: ReturnType<typeof setInterval> | null = null;

export function startLibraryWatch(): void {
  if (timer) return;
  const state = createLibraryWatchState();
  let running = false;
  timer = setInterval(() => {
    if (running) return;
    running = true;
    // En témoin, comme les relectures des listes : personne n'attend cette réponse, et un Jellyfin occupé par un
    // scan ne doit pas passer pour en panne (§92).
    void asJellyfinWitness(() => pollLibrary(state)).finally(() => {
      running = false;
    });
  }, WATCH_EVERY_MS);
  timer.unref?.();
}
