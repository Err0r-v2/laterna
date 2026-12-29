"use client";

import { useState } from "react";
import { Clock, CalendarClock, CircleCheck, CircleAlert, CircleSlash, Trash2, X } from "lucide-react";
import { ActionSheet } from "@/components/ActionSheet";
import { PosterImage } from "@/components/PosterImage";
import { useT } from "@/components/TranslationProvider";
import type { PlayerRequest } from "@/lib/playerRequests";
import type { PlayerRequestState } from "@/lib/playerRequestState";

const STATE_ICON: Record<PlayerRequestState, React.ElementType> = {
  unreleased: CalendarClock,
  processing: Clock,
  partial: Clock,
  available: CircleCheck,
  removed: CircleSlash,
  failed: CircleAlert,
};

// À 10–20 %, le voile clair laissait passer le titre que l'affiche porte souvent en bas, et le mot s'y perdait
// (27/12/2026, Err0r-v2 ; les cinq états depuis le 28/12). La même teinte, assombrie et presque opaque — `request-*`,
// globals.css.
const STATE_TONE: Record<PlayerRequestState, string> = {
  unreleased: "request-neutral text-muted",
  processing: "request-processing text-accent-400",
  partial: "request-processing text-accent-400",
  available: "request-available text-success",
  removed: "request-neutral text-muted",
  failed: "request-failed text-danger",
};

/** « 1-3, 5 » : les saisons d'une demande, en peu de place. */
export function seasonRanges(seasons: number[]): string {
  const out: [number, number][] = [];
  for (const n of seasons) {
    const last = out[out.length - 1];
    if (last && last[1] === n - 1) last[1] = n;
    else out.push([n, n]);
  }
  return out.map(([from, to]) => (from === to ? `${from}` : `${from}-${to}`)).join(", ");
}

/**
 * Une demande, avec son état écrit en toutes lettres.
 *
 * Trois états et rien de plus, parce que la validation est automatique : « pas encore sorti »,
 * « en cours », « disponible » — plus le cas où ça n'a pas abouti, qu'on préfère dire plutôt que
 * de laisser tourner un chargement éternel. Aucune mention de Jellyseerr, de Radarr, de qualité
 * ou d'approbation : ce sont des mots d'administration, et personne ici n'administre.
 *
 * Une demande disponible devient cliquable et mène à la fiche : c'est la récompense, et c'est
 * aussi pourquoi elle reste dans la liste au lieu d'en disparaître le jour où elle aboutit.
 */
export function PlayerRequestCard({
  request,
  onOpen,
  onCancel,
  busy,
}: {
  request: PlayerRequest;
  onOpen: () => void;
  onCancel: () => void;
  busy: boolean;
}) {
  const t = useT();
  const Icon = STATE_ICON[request.state];
  // La croix demande confirmation (05/10/2026) : un doigt qui frôle la croix en faisant défiler la
  // grille retirait une demande sans retour possible.
  const [confirming, setConfirming] = useState(false);
  // Ouvrable dès que le titre est arrivé — vers sa fiche de bibliothèque, ou à défaut vers sa
  // fiche TMDB (voir `openRequest`). Une carte qui annonce « disponible » et ne réagit pas au
  // clic est le pire des deux mondes.
  const openable = (request.state === "available" || request.state === "partial") && (request.libraryId !== null || request.tmdbId !== null);

  return (
    <div className="group relative flex flex-col">
      <button
        type="button"
        onClick={openable ? onOpen : undefined}
        aria-disabled={!openable}
        data-nav-item
        className={`relative overflow-hidden rounded-lg bg-white/5 ring-1 ring-white/10 transition duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-500 active:scale-[0.96] active:delay-75 ${
          openable ? "cursor-pointer group-hover:ring-white/30" : "cursor-default"
        }`}
      >
        <div className="aspect-[2/3]">
          {request.poster ? (
            // Même raison que PlayerResultCard : le CDN TMDB sert déjà la bonne taille.
            <PosterImage
              src={request.poster}
              alt={request.title}
              subtle
              unoptimized
              sizes="(max-width: 640px) 30vw, (max-width: 1024px) 18vw, 150px"
            />
          ) : (
            <div className="flex h-full w-full items-center justify-center text-subtle">
              <Icon size={26} />
            </div>
          )}
        </div>
        {/* Un titre en attente n'est pas encore un titre qu'on regarde : l'affiche est voilée
            tant qu'il n'est pas là, et redevient nette le jour où il arrive. */}
        {!openable && <div className="absolute inset-0 bg-ink/55" />}
        <span
          className={`absolute bottom-1.5 left-1.5 right-1.5 flex items-center justify-center gap-1 truncate rounded px-1.5 py-1 text-[11px] font-medium ${STATE_TONE[request.state]}`}
        >
          <Icon size={11} className="shrink-0" />
          {request.progress ? t(`player.requests.progress.${request.progress.unit}`, { n: request.progress.ready, total: request.progress.total }) : t(`player.requests.state.${request.state}`)}
        </span>
      </button>

      {/* La croix apparaît partout où la demande peut être retirée — y compris une fois le titre
          arrivé. Elle était cachée sur les demandes abouties, c'est-à-dire sur la quasi-totalité
          de la liste : la croix semblait donc apparaître au hasard, et rien ne permettait de faire
          le ménage. Les seules qui n'en ont pas sont celles que Jellyseerr refuse lui-même de
          supprimer, et elles disent pourquoi juste au-dessus. */}
      {request.canCancel && (
        <button
          type="button"
          onClick={() => setConfirming(true)}
          disabled={busy || confirming}
          aria-label={t("player.requests.cancel", { title: request.title })}
          title={t("player.requests.cancelHint")}
          // Visible en permanence, pas seulement au survol : sur un téléphone il n'y a pas de
          // survol, et un bouton qui n'apparaît jamais n'existe pas. Discret au repos, franc dès
          // qu'on s'en approche.
          className="absolute right-1.5 top-1.5 flex h-7 w-7 items-center justify-center rounded-full bg-black/70 text-muted opacity-70 transition hover:text-white hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-500 group-hover:opacity-100 disabled:opacity-30"
        >
          <X size={14} />
        </button>
      )}

      {/* La confirmation, dans la carte de verre des menus d'actions (`ActionSheet`) : l'affiche et
          le titre en tête, deux actions à la taille d'un doigt. Elle était dessinée sur l'affiche
          même, en lettres de 12 px — trop petite sur téléphone comme au bureau (07/10/2026). */}
      <ActionSheet
        open={confirming}
        onClose={() => setConfirming(false)}
        role="alertdialog"
        title={request.title}
        subtitle={t("player.requests.confirmQuestion")}
        poster={request.poster}
        actions={[
          { label: t("player.requests.confirmYes"), icon: <Trash2 size={18} />, variant: "danger", disabled: busy, onClick: onCancel },
          { label: t("player.requests.confirmNo"), icon: <X size={18} />, onClick: () => {} },
        ]}
      />

      <p className="mt-2 line-clamp-2 text-[13px] font-medium leading-snug text-white">{request.title}</p>
      {(request.year || request.seasons) && (
        <p className="mt-0.5 text-[11px] text-subtle">
          {[request.year, request.seasons && t(request.seasons.length > 1 ? "player.requests.seasons" : "cinema.season", { n: seasonRanges(request.seasons) })].filter(Boolean).join(" · ")}
        </p>
      )}
    </div>
  );
}
