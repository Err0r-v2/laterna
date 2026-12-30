"use client";

import { useEffect, useState, type RefObject } from "react";
import { flushSync } from "react-dom";

/** Le temps sans rien toucher avant que les rangées descendent. */
export const STILL_MS = 1500;
/** Ce qui reste des rangées en bas de l'écran : le nom de la première et le haut de ses affiches. */
const PEEK_PX = 136;

/**
 * De combien les rangées et le texte de la bannière descendent pendant qu'une bande-annonce joue (DECISIONS.md
 * §217) : elles en couvraient la moitié. `0` : l'accueil ordinaire.
 *
 * Dès qu'on ne touche plus à rien. Un geste vers les rangées les ramène : la molette, une touche, la souris qui y
 * entre — ou qui bouge, quand c'est une affiche qui joue : elle était dessous, et la main y retourne. Sur
 * « À la une », la souris peut aller aux boutons de la bannière sans que tout remonte sous elle.
 */
export function useWideBanner(
  /** Le titre dont la bande-annonce est à l'écran. */
  playing: string | null,
  /** Une affiche choisie, plutôt qu'« À la une ». */
  preview: boolean,
  rowsRef: RefObject<HTMLElement | null>,
  videoRef: RefObject<HTMLVideoElement | null>,
): number {
  const [shift, setShift] = useState(0);
  if (playing === null && shift !== 0) setShift(0);

  useEffect(() => {
    if (playing === null) return;
    let timer: ReturnType<typeof setTimeout>;
    const widen = () => {
      const rows = rowsRef.current;
      const video = videoRef.current;
      if (!rows || !video) return;
      // Sans dépasser le bas de l'image : un film en 2.39 finit bien avant celui de l'écran.
      const picture = video.offsetHeight * (1 - 2 * Number(video.dataset.bars));
      setShift(Math.max(0, Math.round(Math.min(rows.offsetHeight - PEEK_PX, picture - rows.offsetTop))));
    };
    const back = () => {
      clearTimeout(timer);
      timer = setTimeout(widen, STILL_MS);
      setShift(0);
    };
    const onPointer = (e: PointerEvent) => {
      const rows = rowsRef.current;
      if (preview || (rows && e.clientY >= rows.getBoundingClientRect().top)) back();
    };
    // Avant les flèches de la grille : elles mesurent où sont les affiches.
    const onKey = () => flushSync(back);
    timer = setTimeout(widen, STILL_MS);
    window.addEventListener("pointermove", onPointer);
    window.addEventListener("pointerdown", onPointer);
    window.addEventListener("wheel", back, { passive: true });
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("resize", back);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("pointermove", onPointer);
      window.removeEventListener("pointerdown", onPointer);
      window.removeEventListener("wheel", back);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("resize", back);
    };
  }, [playing, preview, rowsRef, videoRef]);

  return shift;
}
