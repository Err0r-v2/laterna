"use client";

import { useRef, useState } from "react";
import useSWR from "swr";
import { ArrowLeft, Check, Plus, X } from "lucide-react";
import { fetcher } from "@/lib/swr";
import { ActionSheet, SHEET_UNMOUNT_MS } from "@/components/ActionSheet";
import { LoadingState, ErrorState } from "@/components/StateViews";
import { useToast } from "@/components/Toast";
import { useT } from "@/components/TranslationProvider";
import { apiAction } from "@/lib/apiAction";
import { useErrorText } from "@/lib/useErrorText";
import { MANY_SEASONS, seasonCovered } from "@/lib/requestSeasons";

// Le `name` de Jellyseerr est dans la langue de Jellyseerr, pas dans celle du compte : on écrit le numéro.
interface SeasonInfo {
  seasonNumber: number;
  episodeCount: number;
  status: number | null;
}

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
  const toast = useToast();
  const errorText = useErrorText();
  const [submitting, setSubmitting] = useState(false);
  // La carte sort avant que l'appelant ne la démonte.
  const [open, setOpen] = useState(true);
  const closing = useRef(false);
  const [warning, setWarning] = useState(false);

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
  const missing = seasons.filter((s) => !seasonCovered(s.status));

  // Rien n'est coché d'avance (DECISIONS.md §215) : toutes les saisons manquantes l'étaient, et un appui
  // de confirmation suffisait à télécharger une série entière (29/12/2026).
  const [selected, setSelected] = useState<ReadonlySet<number>>(new Set());

  // Seulement ce qui se voit coché : la relecture peut couvrir une saison entre-temps. Elle perdait sa
  // case mais repartait dans la demande, et le bouton restait actif sans rien de coché (24/12/2026).
  const chosen = missing.map((s) => s.seasonNumber).filter((n) => selected.has(n));

  async function submit(seasonNumbers?: number[]) {
    setSubmitting(true);
    try {
      await apiAction("/api/jellyseerr/requests", {
        method: "POST",
        body: JSON.stringify({
          mediaType: mediaType === "movie" ? "movie" : "tv",
          mediaId: tmdbId,
          ...(seasonNumbers ? { seasons: seasonNumbers } : {}),
        }),
      });
      toast.success(t("modals.request.sentToast"));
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
    <>
      <ActionSheet
        open={open && !warning}
        onClose={() => close()}
        role={movie ? "alertdialog" : "dialog"}
        centerOnWide
        title={heading}
        subtitle={movie ? t("player.discover.confirmRequestMovie") : missing.length > 0 ? t("modals.request.pickSeasons") : undefined}
        poster={poster}
        actions={[
          ...(movie || missing.length > 0
            ? [{
                label: submitting ? "…" : t("common.request"),
                icon: <Plus size={18} />,
                noAutoFocus: true,
                keepOpen: true,
                disabled: submitting || (!movie && chosen.length === 0),
                onClick: () => (chosen.length >= MANY_SEASONS ? setWarning(true) : void submit(movie ? undefined : chosen)),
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
            {missing.length > 0 && (
              <div data-sheet-scroll className="scrollbar-thin max-h-[42dvh] overflow-y-auto overscroll-contain" style={{ touchAction: "pan-y" }}>
                {seasons.map((s) => {
                  const covered = seasonCovered(s.status);
                  const checked = !covered && selected.has(s.seasonNumber);
                  const row = (
                    <>
                      <span
                        className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full ${
                          checked ? "bg-white text-black" : covered ? "" : "border border-white/35"
                        }`}
                      >
                        {(checked || covered) && <Check size={checked ? 13 : 16} strokeWidth={checked ? 3 : 2} />}
                      </span>
                      <span className="min-w-0 flex-1 truncate text-left font-medium">{t("cinema.season", { n: s.seasonNumber })}</span>
                      <span className="shrink-0 text-xs text-muted">
                        {covered
                          ? t(s.status === 5 ? "common.available" : "modals.request.alreadyRequested")
                          : t("modals.request.episodeCount", { n: s.episodeCount })}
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
                      onClick={() => toggleSeason(s.seasonNumber)}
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
      {/* L'avertissement : la carte de « Demander ce film ? », à la place de la liste, qui revient avec ses
          saisons cochées. Posées l'une sur l'autre, les deux cartes se mélangeaient (29/12/2026). */}
      <ActionSheet
        open={open && warning}
        onClose={() => setWarning(false)}
        role="alertdialog"
        centerOnWide
        warning
        title={heading}
        subtitle={t("modals.request.manySeasons", { n: chosen.length })}
        poster={poster}
        actions={[
          { label: t("modals.request.changeSeasons"), icon: <ArrowLeft size={18} />, disabled: submitting, onClick: () => {} },
          {
            label: submitting ? "…" : t("modals.request.requestAnyway"),
            icon: <Plus size={18} />,
            noAutoFocus: true,
            keepOpen: true,
            disabled: submitting,
            onClick: () => void submit(chosen),
          },
        ]}
      >
        <p className="border-b border-white/10 px-5 py-4 text-sm leading-relaxed text-muted">{t("modals.request.manySeasonsHint")}</p>
      </ActionSheet>
    </>
  );
}
