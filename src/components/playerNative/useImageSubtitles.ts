// Les sous-titres en images dans le lecteur natif (DECISIONS.md §208) : ce que l'hôte en sait. Un film sans piste de ce
// genre ne charge rien de plus et ne rend que des vides, toujours les mêmes.
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { ImageSubtitleFeed } from "@/lib/imageSubtitles";
import type { PlayerTrack } from "@/lib/webcodecs/playerTrack";
import type { RemuxPlayback } from "@/lib/webcodecs/remuxPlayback";

const NONE: PlayerTrack[] = [];

export function useImageSubtitles(remuxRef: RefObject<RemuxPlayback | null>) {
  // Sans `DecompressionStream`, les blocs du fichier ne se lisent pas : aucune piste n'est proposée.
  const [feed] = useState(() => (typeof DecompressionStream !== "undefined" ? new ImageSubtitleFeed() : null));
  const [tracks, setTracks] = useState<PlayerTrack[]>(NONE);
  const loading = useRef(false);
  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
    };
  }, []);

  /** Un lecteur vient de s'ouvrir, ou d'être reconstruit. Une question annexe : elle ne doit rien casser. */
  const opened = useCallback(
    (playback: RemuxPlayback) => {
      if (!feed) return;
      try {
        const { tracks: next } = playback.imageSubtitles();
        setTracks(next.length > 0 ? next : NONE);
        if (feed.blocks) attachTo(feed.blocks, playback);
        else if (next.length > 0 && !loading.current) {
          loading.current = true;
          void import("@/lib/webcodecs/pgs/blocks")
            .then(({ PgsBlocks }) => {
              if (gone.current) return;
              const blocks = new PgsBlocks();
              // Celui d'à présent : une reconstruction a pu passer pendant le chargement.
              const current = remuxRef.current;
              if (current) attachTo(blocks, current);
              feed.adopt(blocks);
            })
            // Sans le module, les pistes restent au menu et ne montrent rien : le film, lui, joue.
            .catch(() => {
              loading.current = false;
            });
        }
      } catch {
        setTracks(NONE);
      }
    },
    [feed, remuxRef]
  );

  const isImage = useCallback((id: number | null) => id !== null && tracks.some((track) => track.number === id), [tracks]);
  return { feed, tracks, isImage, opened };
}

function attachTo(blocks: { attach: (file: ReturnType<RemuxPlayback["imageSubtitles"]>["file"], source: ReturnType<RemuxPlayback["imageSubtitles"]>["source"]) => void }, playback: RemuxPlayback): void {
  const { file, source } = playback.imageSubtitles();
  blocks.attach(file, source);
}
