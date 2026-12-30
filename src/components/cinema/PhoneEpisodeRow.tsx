"use client";

import type { ReactNode } from "react";
import { Check, Play } from "lucide-react";
import { CinemaEpisodeProgress } from "@/components/cinema/CinemaEpisodeProgress";
import { PosterImage } from "@/components/PosterImage";
import { useT } from "@/components/TranslationProvider";

/**
 * La ligne d'un épisode au téléphone — la fiche d'une série, celle d'un lien de partage et celle des
 * téléchargements, qui l'écrivaient chacune (30/12/2026, DECISIONS.md §117.6).
 *
 * La vignette, le titre et la durée en haut ; le résumé dessous, sur toute la largeur. Il se serrait à
 * droite de la vignette, dans une colonne d'une quinzaine de caractères — et la rendait plus haute que
 * l'image, dont la boîte s'étirait avec elle : la pastille Lecture et la barre de reprise, ancrées à
 * cette boîte, descendaient jusqu'à sortir de l'image. D'où `self-start` sur la vignette. Sur tablette
 * le texte a la place : le résumé y reste à côté.
 *
 * Toute la ligne est un seul bouton, résumé et marges compris. Les gestes de droite (`actions`) sont
 * posés sur la même grille, jamais dedans — un bouton dans un bouton n'est pas du HTML — : la
 * sous-grille réserve leur largeur au titre, et à lui seul.
 */
export function PhoneEpisodeRow({
  name,
  thumbnailUrl,
  thumbnailFallback,
  playable,
  onPlay,
  watched,
  resumeTicks,
  runtimeTicks,
  isNext = false,
  remaining,
  detail,
  overview,
  actions,
  navItem = false,
}: {
  /** « 3. Le titre ». */
  name: string;
  thumbnailUrl: string | null | undefined;
  /** À la place de la vignette quand il n'y en a pas. */
  thumbnailFallback?: ReactNode;
  /** Faux : la ligne reste lisible et ne lance rien, sans pastille de lecture. */
  playable: boolean;
  onPlay: () => void;
  watched: boolean;
  resumeTicks: number | null;
  runtimeTicks: number | null;
  isNext?: boolean;
  /** Le temps restant, déjà mis en forme ; il remplace `detail`. */
  remaining: string | null;
  /** La durée, ou l'état d'un téléchargement. */
  detail: string | null;
  overview: string | null | undefined;
  /** Les boutons de droite, hauts de 40 px : centrés sur la vignette, pas sur la ligne. */
  actions?: ReactNode;
  /** Atteinte par les flèches, là où l'écran les écoute. */
  navItem?: boolean;
}) {
  const t = useT();
  return (
    <div data-episode-row="" className="grid grid-cols-[8rem_minmax(0,1fr)_auto]">
      <button
        type="button"
        data-nav-item={navItem ? "" : undefined}
        aria-disabled={!playable || undefined}
        onClick={() => {
          if (playable) onPlay();
        }}
        // Une ligne pleine largeur s'allume, elle ne s'enfonce pas : à 0,95 elle glissait d'une quinzaine
        // de pixels sous le doigt — voir `pressable` dans globals.css. `active:transform-none` écarte aussi
        // l'enfoncement de base des boutons. La lueur déborde de 8 px : elle s'arrêtait au ras du texte.
        className="col-[1/-1] row-start-1 -m-2 grid grid-cols-subgrid grid-rows-[auto_1fr] rounded-xl p-2 text-left transition-colors active:transform-none active:bg-white/10 active:delay-75"
      >
        <div className="relative col-start-1 row-start-1 self-start tablet:row-span-2">
          {thumbnailUrl || !thumbnailFallback ? (
            <PosterImage src={thumbnailUrl} alt={name} aspectRatio="aspect-video" unoptimized subtle />
          ) : (
            thumbnailFallback
          )}
          {playable && (
            <span data-episode-play="" className="absolute inset-0 flex items-center justify-center">
              <span className="flex h-8 w-8 items-center justify-center rounded-full bg-black/65 text-white">
                <Play size={14} fill="currentColor" />
              </span>
            </span>
          )}
          {watched && (
            <span className="absolute right-1 top-1 flex h-4 w-4 items-center justify-center rounded-full bg-brand">
              <Check size={10} className="text-ink" />
            </span>
          )}
          <CinemaEpisodeProgress resumeTicks={resumeTicks} runtimeTicks={runtimeTicks} watched={watched} />
        </div>
        <div className="col-start-2 row-start-1 min-w-0 pl-3">
          <p className="text-sm font-medium text-white">
            {name}
            {isNext && (
              // D'un bloc : coupée entre « À » et « suivre », l'étiquette se dessinait en deux morceaux
              // sur deux lignes (19/10/2026). Une espace avant elle, pas une marge : passée à la
              // ligne, elle s'aligne sur le titre.
              <>
                {" "}
                <span className="inline-block whitespace-nowrap rounded-full bg-accent-600/25 px-2 py-0.5 text-xs font-medium text-accent-400">
                  {t("cinema.nextUpBadge")}
                </span>
              </>
            )}
          </p>
          {remaining !== null ? (
            <p className="mt-0.5 text-xs text-accent-400">{t("cinema.timeRemaining", { time: remaining })}</p>
          ) : (
            detail !== null && <p className="mt-0.5 text-xs text-subtle">{detail}</p>
          )}
        </div>
        {overview && (
          <p
            data-episode-overview=""
            className="col-[1/-1] row-start-2 mt-2 line-clamp-3 text-xs leading-5 text-muted tablet:col-[2] tablet:mt-1 tablet:pl-3"
          >
            {overview}
          </p>
        )}
      </button>
      {actions && <div className="col-start-3 row-start-1 flex gap-1 self-start pl-1 pt-4">{actions}</div>}
    </div>
  );
}
