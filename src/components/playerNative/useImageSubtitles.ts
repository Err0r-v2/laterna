// L'essai « sous-titres en images » dans le lecteur natif (DECISIONS.md §208) : ce que l'hôte en sait. Éteint,
// ce hook ne rend que des vides, toujours les mêmes, et rien d'autre n'est chargé ni demandé.
import { useCallback, useEffect, useState, type RefObject } from "react";
import useSWR from "swr";
import { fetcher, playerBootstrapOptions } from "@/lib/swr";
import { ImageSubtitleFeed, imageSubtitlesLab } from "@/lib/imageSubtitles";
import type { PlayerTrack } from "@/lib/webcodecs/playerTrack";
import type { RemuxPlayback } from "@/lib/webcodecs/remuxPlayback";

const NONE: PlayerTrack[] = [];

export function useImageSubtitles(remuxRef: RefObject<RemuxPlayback | null>) {
  // Lu une fois par lecteur : l'interrupteur est dans le panneau Compte, jamais sous un film.
  const [feed] = useState(() =>
    typeof window !== "undefined" && typeof DecompressionStream !== "undefined" && imageSubtitlesLab.snapshot() ? new ImageSubtitleFeed() : null
  );
  const { data: me } = useSWR<{ role: string }>(feed ? "/api/auth/me" : null, fetcher, playerBootstrapOptions);
  const [found, setFound] = useState<PlayerTrack[]>(NONE);
  // La réponse du serveur, pas l'appareil : sans elle, aucune piste n'est proposée.
  const tracks = feed && me?.role === "admin" ? found : NONE;

  useEffect(() => {
    if (!feed) return;
    let gone = false;
    void import("@/lib/webcodecs/pgs/blocks")
      .then(({ PgsBlocks }) => {
        if (gone || feed.blocks) return;
        const blocks = new PgsBlocks();
        const playback = remuxRef.current;
        if (playback) attachTo(blocks, playback);
        feed.adopt(blocks);
      })
      // Sans le module, les pistes restent au menu et ne montrent rien : le film, lui, joue.
      .catch(() => {});
    return () => {
      gone = true;
    };
  }, [feed, remuxRef]);

  /** Un lecteur vient de s'ouvrir, ou d'être reconstruit. Une question annexe : elle ne doit rien casser. */
  const opened = useCallback(
    (playback: RemuxPlayback) => {
      if (!feed) return;
      try {
        if (feed.blocks) attachTo(feed.blocks, playback);
        const { tracks: next } = playback.imageSubtitles();
        setFound(next.length > 0 ? next : NONE);
      } catch {
        setFound(NONE);
      }
    },
    [feed]
  );

  const isImage = useCallback((id: number | null) => id !== null && tracks.some((track) => track.number === id), [tracks]);
  return { feed, tracks, isImage, opened };
}

function attachTo(blocks: { attach: (file: ReturnType<RemuxPlayback["imageSubtitles"]>["file"], source: ReturnType<RemuxPlayback["imageSubtitles"]>["source"]) => void }, playback: RemuxPlayback): void {
  const { file, source } = playback.imageSubtitles();
  blocks.attach(file, source);
}
