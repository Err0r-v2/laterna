"use client";

// Le lecteur natif préparé pendant que le lecteur serveur joue encore (DECISIONS.md §78, 28/12/2026).
//
// Premier essai réel du retour : 7,5 s sans image. Le journal les répartit : 0,4 s pour le lecteur lui-même, 3,7 s à
// attendre les octets du son à la position de reprise, 3,3 s ceux de l'image. Rien d'autre ne comptait : les mêmes octets
// lus d'avance suffisent, là où l'ouverture d'une fiche laisse déjà les siens (`closePrepared`, §200). Ni second
// `<video>`, ni décodeur : seulement une lecture de fichier, la même sur Safari.

import { jellyfinAudioIndex } from "@/components/player/nativeHostHelpers";
import { fetchDirectInfo } from "@/lib/directInfo";
import { readZone } from "@/lib/sheetHeaderWarmup";
import { HttpByteSource } from "@/lib/webcodecs/byteSource";
import { keptRangeAt } from "@/lib/webcodecs/matroska";
import { mediaHeaderKey, openMediaFile } from "@/lib/webcodecs/mediaFile";

/** Le film lu d'avance après la position du retour : de quoi montrer l'image, puis tenir pendant que le lecteur prend son avance. */
export const NATIVE_ZONE_S = 8;
/** Un original très lourd ne remplit pas la mémoire d'un téléphone. */
const MAX_ZONE_CHUNKS = 24;
/** Deux morceaux à la fois : le lecteur serveur garde sa part des connexions. */
const ZONE_LANES = 2;

export interface NativeReady {
  /**
   * Laisse les octets à l'ouverture qui suit, et rend la piste son du fichier qui répond à cet index Jellyfin : ouvert
   * sur une autre, le natif se reconstruirait aussitôt, une seconde coupure. À appeler à l'instant du passage.
   */
  hand(audioStreamIndex: number | null): number | undefined;
}

/**
 * Lit l'en-tête, l'index, puis le film autour de la position que `aim` rend une fois l'index connu. `null` : rien n'a
 * pu être lu. `signal` referme tout, requêtes en cours et octets reçus, tant que `hand` n'a pas été appelé.
 */
export async function prepareNative(itemId: string, aim: () => number, signal: AbortSignal): Promise<NativeReady | null> {
  let source: HttpByteSource | null = null;
  const close = () => source?.close(false);
  try {
    const info = await fetchDirectInfo(itemId);
    if (signal.aborted || !info.streamUrl) return null;
    source = (await HttpByteSource.open(info.streamUrl, info.sizeBytes)).withoutReadahead();
    signal.addEventListener("abort", close, { once: true });
    if (signal.aborted) throw new Error("abandonné");
    const key = mediaHeaderKey(info.streamUrl, info.fileVersion);
    const file = await openMediaFile(source, key);
    // Une seconde plus tôt : le passage se décide à la seconde près, et l'ouverture part de l'image clé d'avant.
    const zone = keptRangeAt(file, Math.max(0, aim() - 1), file.tracks.find((track) => track.type === "video")?.number, NATIVE_ZONE_S + 1);
    if (zone && !signal.aborted) await readZone(source, zone, MAX_ZONE_CHUNKS, ZONE_LANES);
    if (signal.aborted) throw new Error("abandonné");
    const ready = source;
    return {
      hand: (audioStreamIndex) => {
        signal.removeEventListener("abort", close);
        // Sans version connue, un fichier remplacé se retrouverait sous le même nom : rien n'est gardé.
        if (info.fileVersion) ready.closePrepared(key);
        else ready.close(false);
        const audio = file.tracks.filter((track) => track.type === "audio");
        return audioStreamIndex === null ? undefined : audio.find((track) => jellyfinAudioIndex(audio, info.audio, track.number) === audioStreamIndex)?.number;
      },
    };
  } catch {
    signal.removeEventListener("abort", close);
    close();
    return null;
  }
}
