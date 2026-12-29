import fs from "node:fs/promises";
import path from "node:path";
import { jellyfin, type JellyfinMediaSource } from "@/lib/clients/jellyfin";
import { MEDIA_ROOT, MOVIES_PATH, TV_PATH } from "@/lib/media-paths";
import { FileByteSource, TARGETED_CHUNK } from "@/lib/repliques/fileSource";
import { languageCode } from "@/lib/repliques/languages";
import { openMatroskaText, readTextTracks, type MatroskaText, type TextTrack } from "@/lib/repliques/mkvText";
import type { CueLine } from "@/lib/repliques/sidecar";
import { isTextSubtitle } from "@/lib/subtitleGen/source";
import { toWebVtt } from "@/lib/subtitleVtt";
import { subtitleText } from "@/lib/webcodecs/subtitleMarkup";

/**
 * Une piste de sous-titres du conteneur, entière, lue par nous dans le fichier (DECISIONS.md §212).
 *
 * Jellyfin extrait une piste en relisant tout le fichier, et compte mal les pistes : celles en images, qu'il ne liste
 * pas, manquent à son décompte. Sur *Mission : Impossible* (79 Go, 29/12/2026), il désignait une piste PGS à la place
 * du français complet, l'extraction échouait en entier, et les quatre demandes d'une séance ont reçu 404 : pendant une
 * version allégée, aucun sous-titre choisi n'arrivait. L'index du Matroska désigne chaque réplique (`mkvText.ts`,
 * §88) : la même piste se lit en quelques milliers de petites lectures, quelle que soit la taille du fichier.
 *
 * `null` dès qu'un doute existe — fichier hors de portée, pas un Matroska, piste sans index, décompte différent — :
 * l'appelant demande alors à Jellyfin, comme avant.
 */

/** Lectures menées de front. Un disque qui sert aussi le film : assez pour qu'il range ses déplacements, pas plus. */
const AHEAD = 8;
/** Les autres pistes du même fichier, lues d'avance : la suivante choisie est déjà là. Au-delà, elles attendent d'être demandées. */
const WARM_CUES = 6000;
/** Fichiers dont les pistes sont gardées en mémoire (une piste pèse une centaine de kilo-octets). */
const MAX_FILES = 12;
/** Fichiers lus en même temps. */
const MAX_READING = 2;

type Entry = {
  text: Promise<MatroskaText>;
  file: string;
  tracks: Map<number, Promise<string | null>>;
};

const store: { files: Map<string, Entry>; reading: number; waiting: (() => void)[] } = ((
  globalThis as unknown as { __containerSubtitles?: { files: Map<string, Entry>; reading: number; waiting: (() => void)[] } }
).__containerSubtitles ??= { files: new Map(), reading: 0, waiting: [] });

async function withSlot<T>(run: () => Promise<T>): Promise<T> {
  // La place est passée de main en main : sans quoi un nouveau venu la prenait avant celui qu'on réveille.
  if (store.reading >= MAX_READING) await new Promise<void>((resolve) => store.waiting.push(resolve));
  else store.reading++;
  try {
    return await run();
  } finally {
    const next = store.waiting.shift();
    if (next) next();
    else store.reading--;
  }
}

async function withFile<T>(file: string, run: (source: FileByteSource) => Promise<T>): Promise<T> {
  const source = await FileByteSource.open(file, { chunkBytes: TARGETED_CHUNK, maxChunks: 2048 });
  try {
    return await run(source);
  } finally {
    source.close();
  }
}

/**
 * Le fichier de Jellyfin, vu d'ici : les deux conteneurs ne montent pas la médiathèque au même endroit. On cherche la
 * fin de son chemin sous nos racines, et seule la même taille à l'octet près le confirme.
 */
export async function localFileOf(jellyfinPath: string, size: number, roots: readonly string[] = [MOVIES_PATH, TV_PATH, MEDIA_ROOT]): Promise<string | null> {
  const parts = jellyfinPath.split(/[\\/]+/).filter(Boolean);
  if (parts.length === 0 || parts.includes("..")) return null;
  const candidates = [jellyfinPath];
  for (let keep = Math.min(4, parts.length); keep >= 1; keep--) {
    for (const root of roots) candidates.push(path.join(root, ...parts.slice(-keep)));
  }
  for (const file of candidates) {
    const stat = await fs.stat(file).catch(() => null);
    if (stat?.isFile() && stat.size === size) return file;
  }
  return null;
}

/**
 * La piste du fichier que Jellyfin nomme `index` : même rang parmi les pistes de texte, seules à être comptées pareil
 * des deux côtés. Un nombre différent, ou deux langues qui se contredisent : rien, plutôt qu'une voisine.
 */
export function textTrackFor(source: Pick<JellyfinMediaSource, "MediaStreams">, index: number, tracks: readonly TextTrack[]): TextTrack | null {
  const streams = (source.MediaStreams ?? []).filter((s) => !s.IsExternal && isTextSubtitle(s)).sort((a, b) => a.Index - b.Index);
  const rank = streams.findIndex((s) => s.Index === index);
  if (rank < 0 || streams.length !== tracks.length) return null;
  const agrees = streams.every((s, i) => {
    const theirs = s.Language ? languageCode(s.Language) : null;
    return !theirs || !tracks[i].language || theirs === tracks[i].language;
  });
  return agrees ? tracks[rank] : null;
}

function readTrack(entry: Entry, text: MatroskaText, track: TextTrack): Promise<string | null> {
  const known = entry.tracks.get(track.number);
  if (known) return known;
  const reading = withSlot(() =>
    withFile(entry.file, async (source) => {
      const { lines } = await readTextTracks(
        source,
        text,
        [track.number],
        // Un index qui ne mène pas à ses répliques : relire 79 Go n'est pas pour le chemin d'une requête.
        async () => {
          throw new Error("index inutilisable");
        },
        { format: subtitleText, ahead: AHEAD }
      );
      const cues: CueLine[] = lines.get(track.number) ?? [];
      return cues.length > 0 ? toWebVtt(cues) : null;
    })
  ).catch(() => null);
  entry.tracks.set(track.number, reading);
  return reading;
}

/** Les autres pistes, les plus courtes d'abord, une à une. Rien n'attend ce travail. */
async function warmOthers(entry: Entry, text: MatroskaText): Promise<void> {
  let left = WARM_CUES;
  for (const track of [...text.tracks].filter((t) => t.indexed > 0).sort((a, b) => a.indexed - b.indexed)) {
    left -= track.indexed;
    if (left < 0) return;
    await readTrack(entry, text, track);
  }
}

/** La piste en WebVTT, sur l'horloge du fichier, ou `null` : à Jellyfin de la rendre. Ne lève jamais. */
export async function containerSubtitleVtt(itemId: string, mediaSourceId: string, index: number): Promise<string | null> {
  try {
    const [item] = await jellyfin.getItemsWithStreams([itemId]);
    const source = item?.MediaSources?.find((s) => s.Id === mediaSourceId);
    if (!source?.Path || !source.Size || !/\.(mkv|webm|mk3d)$/i.test(source.Path)) return null;
    // Avant d'ouvrir quoi que ce soit : un fichier posé à côté n'est pas à nous.
    if (!source.MediaStreams?.some((s) => s.Index === index && !s.IsExternal && isTextSubtitle(s))) return null;

    const key = `${source.Path}|${source.Size}|${source.ETag ?? ""}`;
    let entry = store.files.get(key);
    if (!entry) {
      const file = await localFileOf(source.Path, source.Size);
      if (!file) return null;
      // Une demande jumelle a pu l'ouvrir pendant la recherche du fichier.
      entry = store.files.get(key) ?? { file, text: withFile(file, openMatroskaText), tracks: new Map() };
    }
    // Remis en dernier : le plus anciennement servi part le premier.
    store.files.delete(key);
    store.files.set(key, entry);
    while (store.files.size > MAX_FILES) store.files.delete(store.files.keys().next().value!);

    let text: MatroskaText;
    try {
      text = await entry.text;
    } catch {
      store.files.delete(key);
      return null;
    }
    const track = textTrackFor(source, index, text.tracks);
    if (!track || track.indexed === 0) return null;
    const vtt = await readTrack(entry, text, track);
    // Un échec n'est pas gardé : un disque réveillé trop tard répondra à la demande suivante.
    if (vtt === null) entry.tracks.delete(track.number);
    else void warmOthers(entry, text);
    return vtt;
  } catch {
    return null;
  }
}
