"use client";

// Le calque des sous-titres en images (DECISIONS.md §208), chargé seulement quand une de ces pistes est choisie.
// Il lit l'horloge de l'élément lui-même : rien de ce qu'il fait ne passe par l'état du lecteur.
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { ImageSubtitleFeed } from "@/lib/imageSubtitles";
import { SUBTITLE_LAYER_STYLE, subtitleRowStyle, type ChromeEdges } from "@/lib/subtitleStyle";
import type { SubtitleFrame } from "@/lib/webcodecs/pgs/decode";
import { groupPictures, placeGroup, type Size, type SubtitleGroup } from "@/lib/webcodecs/pgs/place";
import type { RemuxPlayback } from "@/lib/webcodecs/remuxPlayback";

/** Un bloc est en route : on regarde à nouveau vite, l'horloge d'un film en pause ne battant pas. */
const RETRY_MS = 120;
/** `timeupdate` bat toutes les 250 ms : un changement attendu avant le battement suivant a son propre réveil. */
const WAKE_WITHIN_S = 0.4;

export function ImageSubtitleLayer({
  feed,
  track,
  offset,
  size,
  hidden,
  chromeEdges,
  videoRef,
  remuxRef,
}: {
  feed: ImageSubtitleFeed;
  track: number;
  /** Le décalage réglé par le spectateur, en secondes. */
  offset: number;
  /** Le réglage de taille des sous-titres : un facteur. */
  size: number;
  /** Une ligne de texte occupe la place (l'aide d'un passage rejoué, §150). */
  hidden: boolean;
  chromeEdges: ChromeEdges | null;
  videoRef: RefObject<HTMLVideoElement | null>;
  remuxRef: RefObject<RemuxPlayback | null>;
}) {
  const layerRef = useRef<HTMLDivElement>(null);
  const [zone, setZone] = useState<Size | null>(null);
  const [shown, setShown] = useState<{ frame: SubtitleFrame; groups: SubtitleGroup[]; video: Size } | null>(null);

  useEffect(() => {
    const layer = layerRef.current;
    if (!layer) return;
    const measure = () => setZone({ width: layer.clientWidth, height: layer.clientHeight });
    const observer = new ResizeObserver(measure);
    observer.observe(layer);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    let gone = false;
    let looking = false;
    let again = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let key: number | null = null;
    feed.watch(track);

    const look = async () => {
      // Une recherche à la fois ; un battement arrivé pendant qu'elle court en demande une de plus.
      if (looking) {
        again = true;
        return;
      }
      looking = true;
      clearTimeout(timer);
      try {
        do {
          again = false;
          const at = video.currentTime - offset - (remuxRef.current?.presentationDelay ?? 0);
          const found = await feed.at(track, Math.round(at * 1e6));
          if (gone) return;
          const nextKey = found.shown ? found.shown.key : -1;
          if (nextKey !== key) {
            key = nextKey;
            const frame = found.shown?.frame;
            setShown(
              frame && frame.pictures.length > 0
                ? { frame, groups: groupPictures(frame), video: { width: video.videoWidth, height: video.videoHeight } }
                : null
            );
          }
          if (!found.shown) timer = setTimeout(() => void look(), RETRY_MS);
          else if (found.changesAt !== null && !video.paused) {
            const wait = found.changesAt / 1e6 - at;
            if (wait > 0 && wait < WAKE_WITHIN_S) timer = setTimeout(() => void look(), (wait / (video.playbackRate || 1)) * 1000 + 8);
          }
        } while (again);
      } catch {
        // Un sous-titre illisible n'est jamais une panne de lecture.
        if (!gone && key !== -1) {
          key = -1;
          setShown(null);
        }
      } finally {
        looking = false;
      }
    };
    const onTime = () => void look();
    const events = ["timeupdate", "seeking", "seeked", "playing"] as const;
    for (const event of events) video.addEventListener(event, onTime);
    onTime();
    return () => {
      gone = true;
      clearTimeout(timer);
      feed.watch(null);
      for (const event of events) video.removeEventListener(event, onTime);
    };
  }, [feed, track, offset, videoRef, remuxRef]);

  return (
    <div ref={layerRef} data-image-subtitles="" aria-hidden className="pointer-events-none absolute inset-0 z-10 overflow-hidden" style={SUBTITLE_LAYER_STYLE}>
      {!hidden &&
        zone &&
        shown?.groups.map((group) => {
          const place = placeGroup(group, shown.frame, zone, shown.video, size);
          const picture = <Picture group={group} width={place.width} height={place.height} />;
          return place.top === null ? (
            <div key={group.edge} data-image-subtitle={group.edge} className="subtitle-lift absolute" style={{ left: place.left, ...subtitleRowStyle(group.edge === "top", chromeEdges) }}>
              {picture}
            </div>
          ) : (
            <div key={group.edge} data-image-subtitle={group.edge} className="absolute" style={{ left: place.left, top: place.top }}>
              {picture}
            </div>
          );
        })}
    </div>
  );
}

/** Les images d'un bord, dans un seul canevas à leurs pixels d'origine ; le navigateur les met à l'échelle. */
function Picture({ group, width, height }: { group: SubtitleGroup; width: number; height: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const canvas = ref.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return;
    canvas.width = group.width;
    canvas.height = group.height;
    for (const picture of group.pictures) context.putImageData(new ImageData(picture.rgba, picture.width, picture.height), picture.x - group.x, picture.y - group.y);
  }, [group]);
  return <canvas ref={ref} className="block" style={{ width, height }} />;
}
