"use client";

import { useState, type ReactNode } from "react";
import useSWR, { mutate } from "swr";
import { ListPlus } from "lucide-react";
import { fetcher } from "@/lib/swr";
import { RequestFlowModal } from "@/components/RequestFlowModal";
import { useT } from "@/components/TranslationProvider";
import { refreshWatchlistViews } from "@/lib/watchlistCache";
import { seasonCovered } from "@/lib/requestSeasons";
import { useRole } from "@/lib/useRole";
import { MENU_BADGE, MENU_ROW, MENU_ROW_INACTIVE } from "@/components/cinema/detailMenu";
import type { SeasonInfo } from "@/app/api/jellyseerr/media/route";

export interface SeasonRequest {
  /** Il reste au moins une saison ni demandée ni présente. */
  available: boolean;
  /** La fenêtre est ouverte : la fiche dessous se tait au clavier. */
  open: boolean;
  ask: () => void;
  sheet: ReactNode;
}

/**
 * Demander une série, saison par saison, depuis n'importe quelle fiche du cinéma (DECISIONS.md §215).
 *
 * La fenêtre est celle de la recherche et de la gestion (`RequestFlowModal`), et la liste des saisons
 * la même réponse, partagée par le cache de SWR. `target` nul : rien à demander ici (film, série que
 * seule Jellyfin connaît).
 */
export function useSeasonRequest(target: { tmdbId: number; title: string; year?: number | null; poster?: string | null } | null): SeasonRequest {
  const [open, setOpen] = useState(false);
  // Un invité d'un lien de partage n'a rien à demander, et la route n'existe pas pour lui (§112).
  const { role } = useRole();
  const { data } = useSWR<{ seasons?: SeasonInfo[]; unavailable?: boolean }>(
    target && role && role !== "share" ? `/api/jellyseerr/media?tmdbId=${target.tmdbId}&type=series` : null,
    fetcher,
    { revalidateOnFocus: false, shouldRetryOnError: false }
  );

  return {
    available: (data?.seasons ?? []).some((season) => !seasonCovered(season.status)),
    open: open && target !== null,
    ask: () => setOpen(true),
    sheet: open && target && (
      <RequestFlowModal
        mediaType="series"
        tmdbId={target.tmdbId}
        title={target.title}
        year={target.year}
        poster={target.poster}
        onClose={() => setOpen(false)}
        onSuccess={() => {
          refreshWatchlistViews();
          void mutate("/api/player/requests");
          void mutate(`/api/player/title/series/${target.tmdbId}`);
        }}
      />
    ),
  };
}

/** « Demander d'autres saisons » : une ligne du menu au bureau, un bouton large au téléphone. */
export function MoreSeasonsButton({ request, variant }: { request: SeasonRequest; variant: "row" | "wide" }) {
  const t = useT();
  if (!request.available) return null;
  if (variant === "wide") {
    return (
      <button
        type="button"
        onClick={request.ask}
        className="mb-4 flex w-full items-center justify-center gap-2 rounded-lg bg-white/10 px-4 py-3 text-sm font-medium text-white"
      >
        <ListPlus size={16} />
        {t("cinema.requestSeasons")}
      </button>
    );
  }
  return (
    <button type="button" data-detail-menu data-detail-no-autofocus="" onClick={request.ask} className={`${MENU_ROW} ${MENU_ROW_INACTIVE}`}>
      <span className={MENU_BADGE}>
        <ListPlus size={14} />
      </span>
      <span className="text-sm font-medium">{t("cinema.requestSeasons")}</span>
    </button>
  );
}
