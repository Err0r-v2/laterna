"use client";

import { useRef, useState } from "react";
import useSWR from "swr";
import { Check, Plus, X } from "lucide-react";
import { fetcher } from "@/lib/swr";
import { ActionSheet, SHEET_UNMOUNT_MS } from "@/components/ActionSheet";
import { LoadingState, ErrorState } from "@/components/StateViews";
import { useToast } from "@/components/Toast";
import { useLocale, useT } from "@/components/TranslationProvider";
import { apiAction } from "@/lib/apiAction";
import { useErrorText } from "@/lib/useErrorText";
import type { SeasonInfo } from "@/app/api/jellyseerr/media/route";

/**
 * Ce qu'une ligne dit de sa saison : ce qui est là, ce qui arrive, ou ce qu'une demande irait chercher
 * (DECISIONS.md §215, `seasonPlan.ts`).
 */
export function seasonNote(s: SeasonInfo, t: (key: string, vars?: Record<string, string | number>) => string, locale: string): string {
  const airs = s.airDate ? new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric" }).format(new Date(s.airDate)) : null;
  switch (s.state) {
    case "available":
      return t("common.available");
    case "partial":
      return t("modals.request.partlyHere", { n: s.files, total: s.files + s.missing });
    case "downloading":
      return t("modals.request.arriving");
    case "searching":
      return t("modals.request.searching");
    case "requested":
      return t("modals.request.alreadyRequested");
    case "upcoming":
      return airs ? t("modals.request.airsOn", { date: airs }) : t("modals.request.upcoming");
    case "requestable":
      if (s.files > 0 && s.missing > 0) return t("modals.request.missingCount", { n: s.missing });
      if (airs) return t("modals.request.airsOn", { date: airs });
      return s.episodeCount > 0 ? t("modals.request.episodeCount", { n: s.episodeCount }) : t("modals.request.upcoming");
  }
}

/** Ce qu'une demande irait chercher : ce qui manque d'une saison entamée, sinon la saison. */
const toFetch = (s: SeasonInfo) => (s.files > 0 ? s.missing : s.episodeCount);

// Single entry point for creating a Jellyseerr request, for both movies and series — was two
// separate ad-hoc implementations before (RequestButton, PosterCard's own doRequest), unified
// here so the season-picker fix (see below) only has to exist once.
//
// Movies: a plain confirm — Jellyseerr has no per-season concept for them.
// Series: THIS is the actual fix for the "Cannot read properties of undefined (reading
// 'filter')" 500 reported live — creating a tv request with no `seasons` field crashes
// Jellyseerr's own request handler. Fetches the series' real per-season status from Jellyseerr
// first (not guessed) so already-requested/available seasons are shown as such and can't be picked,
// and a second, later request for the REMAINING seasons of an already
// partially-requested series ("Demander plus") is a normal, expected flow — not blocked as a
// duplicate, since only the still-missing seasons are ever sent.
export function RequestFlowModal({
  mediaType,
  tmdbId,
  title,
  year,
  poster,
  onClose,
  onSuccess,
}: {
  mediaType: "movie" | "series";
  tmdbId: number;
  title: string;
  year?: number | null;
  poster?: string | null;
  onClose: () => void;
  onSuccess?: () => void;
}) {
  const t = useT();
  const { locale } = useLocale();
  const toast = useToast();
  const errorText = useErrorText();
  const [submitting, setSubmitting] = useState(false);
  // La carte sort avant que l'appelant ne la démonte.
  const [open, setOpen] = useState(true);
  const closing = useRef(false);

  function close(after?: () => void) {
    if (closing.current) return;
    closing.current = true;
    setOpen(false);
    setTimeout(() => {
      after?.();
      onClose();
    }, SHEET_UNMOUNT_MS);
  }

  const { data: answer, error, isLoading, mutate } = useSWR<{ status: number; seasons?: SeasonInfo[]; unavailable?: boolean }>(
    mediaType === "series" ? `/api/jellyseerr/media?tmdbId=${tmdbId}&type=series` : null,
    fetcher,
    { revalidateOnFocus: false }
  );

  // Jellyseerr en panne répond 200 « aucune saison » (`unavailable`) : la fenêtre concluait que la série n'en a
  // pas. Écartée ici plutôt qu'à l'affichage, pour ne pas décocher les saisons de la relecture suivante (24/12/2026).
  const data = answer?.unavailable ? undefined : answer;
  const seasons = data?.seasons ?? [];
  const missing = seasons.filter((s) => s.state === "requestable");

  // Rien n'est coché d'avance (DECISIONS.md §215) : toutes les saisons manquantes l'étaient, et un appui
  // de confirmation suffisait à télécharger une série entière (29/12/2026).
  const [selected, setSelected] = useState<ReadonlySet<number>>(new Set());
  // Une série d'une seule saison n'a pas de choix à faire : la fenêtre est sa confirmation, comme pour un film.
  const single = seasons.length === 1 && missing.length === 1;

  // Seulement ce qui se voit coché : la relecture peut couvrir une saison entre-temps. Elle perdait sa
  // case mais repartait dans la demande, et le bouton restait actif sans rien de coché (24/12/2026).
  const chosen = missing.map((s) => s.seasonNumber).filter((n) => single || selected.has(n));
  const everything = missing.length > 0 && chosen.length === missing.length;
  const chosenEpisodes = missing.filter((s) => chosen.includes(s.seasonNumber)).reduce((n, s) => n + toFetch(s), 0);

  async function submit(seasonNumbers?: number[]) {
    setSubmitting(true);
    try {
      const outcome = (await apiAction("/api/jellyseerr/requests", {
        method: "POST",
        body: JSON.stringify({
          mediaType: mediaType === "movie" ? "movie" : "tv",
          mediaId: tmdbId,
          ...(seasonNumbers ? { seasons: seasonNumbers } : {}),
        }),
      })) as { missed?: number[] } | null;
      // Une partie seulement est partie : on le dit, et ces saisons-là restent à demander.
      if (outcome?.missed?.length) toast.error(t("modals.request.partlySent", { seasons: outcome.missed.join(", ") }));
      else toast.success(t("modals.request.sentToast"));
      // Cache carries availability/request status shown elsewhere (discover, watchlist) — a
      // request made here should be reflected there without waiting out the cache's own TTL.
      fetch("/api/cache/invalidate", { method: "POST" }).catch(() => {});
      onSuccess?.();
      // Et l'état des saisons d'avant la demande est oublié : la prochaine ouverture le redemande. Une fois
      // la carte partie, sinon elle se viderait sous les yeux.
      close(() => void mutate(undefined));
    } catch (err) {
      // Déjà demandée, quota, droits : dans la langue du compte, comme partout (`apiErrorText`).
      toast.error(errorText(err));
      // Quelqu'un d'autre l'a peut-être demandée entre-temps : la liste se relit, les cases restent.
      void mutate();
    } finally {
      setSubmitting(false);
    }
  }

  function toggleSeason(seasonNumber: number) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(seasonNumber)) next.delete(seasonNumber);
      else next.add(seasonNumber);
      return next;
    });
  }

  const movie = mediaType === "movie";
  const heading = year ? `${title} (${year})` : title;
  // La même carte en verre que « Demander ce film ? » (`RequestConfirm`), saisons en plus (29/12/2026).
  return (
      <ActionSheet
        open={open}
        onClose={() => close()}
        role={movie ? "alertdialog" : "dialog"}
        centerOnWide
        title={heading}
        subtitle={
          movie
            ? t("player.discover.confirmRequestMovie")
            : single
              ? t("player.discover.confirmRequestSeries")
              : chosen.length > 0
                ? t("modals.request.chosen", { n: chosen.length, episodes: chosenEpisodes })
                : missing.length > 0
                  ? t("modals.request.pickSeasons")
                  : undefined
        }
        poster={poster}
        actions={[
          ...(movie || missing.length > 0
            ? [{
                label: submitting ? "…" : t("common.request"),
                icon: <Plus size={18} />,
                noAutoFocus: true,
                keepOpen: true,
                disabled: submitting || (!movie && chosen.length === 0),
                onClick: () => void submit(movie ? undefined : chosen),
              }]
            : []),
          { label: t("common.cancel"), icon: <X size={18} />, onClick: () => {} },
        ]}
      >
        {!movie && (
          <div className="border-b border-white/10 py-1.5">
            {isLoading && <LoadingState label={t("modals.request.loadingSeasons")} />}
            {(error || answer?.unavailable) && <div className="px-5 py-2"><ErrorState message={t("modals.request.loadError")} /></div>}
            {data && missing.length === 0 && (
              <p className="px-5 py-3 text-sm text-muted">{t(seasons.length === 0 ? "modals.request.noSeasons" : "modals.request.allCovered")}</p>
            )}
            {seasons.length > 0 && (
              <div data-sheet-scroll className="scrollbar-thin max-h-[42dvh] overflow-y-auto overscroll-contain" style={{ touchAction: "pan-y" }}>
                {/* Tout prendre reste un geste, mais voulu : rien n'est coché d'avance (§215). */}
                {missing.length > 1 && (
                  <button
                    type="button"
                    role="checkbox"
                    aria-checked={everything}
                    onClick={() => setSelected(everything ? new Set() : new Set(missing.map((s) => s.seasonNumber)))}
                    className="flex w-full items-center gap-4 border-b border-white/10 px-5 py-3 text-sm text-white transition-colors hover:bg-white/5 active:bg-white/5"
                  >
                    <span className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full ${everything ? "bg-white text-black" : "border border-white/35"}`}>
                      {everything && <Check size={13} strokeWidth={3} />}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-left font-medium">{t("modals.request.allSeasons")}</span>
                    <span className="shrink-0 text-xs text-muted">{t("modals.request.episodeCount", { n: missing.reduce((n, s) => n + toFetch(s), 0) })}</span>
                  </button>
                )}
                {seasons.map((s) => {
                  const covered = s.state !== "requestable";
                  const checked = chosen.includes(s.seasonNumber);
                  const row = (
                    <>
                      <span
                        className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full ${
                          checked ? "bg-white text-black" : covered ? "" : "border border-white/35"
                        }`}
                      >
                        {/* La coche grise : elle est là. Ce qui est en route ou à venir ne la porte pas. */}
                        {(checked || s.state === "available") && <Check size={checked ? 13 : 16} strokeWidth={checked ? 3 : 2} />}
                      </span>
                      <span className="min-w-0 flex-1 truncate text-left font-medium">{t("cinema.season", { n: s.seasonNumber })}</span>
                      <span className="shrink-0 text-xs text-muted">
                        {seasonNote(s, t, locale)}
                      </span>
                    </>
                  );
                  return covered ? (
                    <div key={s.seasonNumber} className="flex items-center gap-4 px-5 py-3 text-sm text-subtle">{row}</div>
                  ) : (
                    <button
                      key={s.seasonNumber}
                      type="button"
                      role="checkbox"
                      aria-checked={checked}
                      // Le focus d'arrivée : une case, jamais « Demander ».
                      data-sheet-action
                      onClick={() => !single && toggleSeason(s.seasonNumber)}
                      className={`flex w-full items-center gap-4 px-5 py-3 text-sm text-white transition-colors hover:bg-white/5 active:bg-white/5 ${checked ? "bg-white/[0.07]" : ""}`}
                    >
                      {row}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </ActionSheet>
  );
}
