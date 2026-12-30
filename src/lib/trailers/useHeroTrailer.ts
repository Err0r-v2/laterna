"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { HeroTrailerTarget } from "@/components/cinema/HeroTrailer";
import { usePrefersReducedMotion } from "@/lib/reducedMotion";
import { useTrailerSettings } from "@/lib/trailers/useTrailerSettings";

/** Une affiche survolée ou choisie aux flèches : au plus tôt, puis dès que le début est prêt. */
const PREVIEW_DELAY_MS = 950;
/** « À la une » tourne toute seule : son visuel se regarde d'abord. */
const SPOTLIGHT_DELAY_MS = 2500;

/** Le navigateur a-t-il demandé d'économiser les données ? */
const savingData = () =>
  typeof navigator !== "undefined" && (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData === true;

/**
 * Ce que l'accueil du bureau retient de sa bande-annonce (DECISIONS.md §217) : celles déjà vues, le son, et
 * le popup qui l'agrandit.
 *
 * Une bande-annonce finie, ou agrandie, ne repart pas sous les yeux de qui n'a pas bougé : il faut changer
 * de titre. Et « À la une », qui tourne seule, ne joue chacune des siennes qu'une fois — un accueil laissé
 * ouvert ne lit pas des bandes-annonces toute la nuit.
 */
export function useHeroTrailer() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState<string | null>(null);
  const [muted, setMuted] = useState(true);
  const [popup, setPopup] = useState<{ itemId?: string; youtubeKey: string; title: string; startAt?: number } | null>(null);
  const [seen, setSeen] = useState<ReadonlySet<string>>(new Set());
  const [doneHere, setDoneHere] = useState<string | null>(null);

  const finish = useCallback((key: string) => {
    setDoneHere(key);
    setSeen((before) => new Set(before).add(key));
  }, []);

  // Un autre titre est passé dans la bannière : celui d'avant peut se rejouer.
  const noteTitle = useCallback((key: string) => setDoneHere((done) => (done === key ? done : null)), []);

  const expand = useCallback(
    (key: string, itemId: string, youtubeKey: string, title: string) => {
      finish(key);
      setPopup({ itemId, youtubeKey, title, startAt: videoRef.current?.currentTime });
    },
    [finish],
  );
  const closePopup = useCallback(() => setPopup(null), []);
  const toggleMuted = useCallback(() => setMuted((value) => !value), []);

  return { playing, setPlaying, muted, toggleMuted, videoRef, popup, closePopup, expand, finish, noteTitle, seen, doneHere };
}

/**
 * La bande-annonce à jouer pour le titre de la bannière, ou `null`. Rien que des valeurs primitives en
 * entrée, pour la raison que donne `useHeroOrder`.
 */
export function useHeroTrailerTarget(
  key: string | null,
  /** Le titre chez Jellyfin ; `null` : pas de fichier, ou pas de bande-annonce. */
  itemId: string | null,
  /** L'accueil est-il l'écran du dessus, sans rien qui joue ? */
  onScreen: boolean,
  /** « À la une », plutôt qu'une affiche choisie. */
  spotlight: boolean,
  { seen, doneHere, noteTitle }: Pick<ReturnType<typeof useHeroTrailer>, "seen" | "doneHere" | "noteTitle">,
): HeroTrailerTarget | null {
  const settings = useTrailerSettings();
  const reducedMotion = usePrefersReducedMotion();
  useEffect(() => {
    if (key !== null) noteTitle(key);
  }, [key, noteTitle]);
  if (!settings?.banner || reducedMotion || !onScreen || savingData()) return null;
  if (key === null || itemId === null || doneHere === key || (spotlight && seen.has(key))) return null;
  return { key, itemId, delayMs: spotlight ? SPOTLIGHT_DELAY_MS : PREVIEW_DELAY_MS };
}
