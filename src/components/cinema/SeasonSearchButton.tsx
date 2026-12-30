"use client";

import { useEffect, useState } from "react";
import { useSWRConfig } from "swr";
import { Check, RefreshCw } from "lucide-react";
import { DOWNLOAD_REFRESH_MS } from "@/components/cinema/CinemaDetailExtras";
import { useT } from "@/components/TranslationProvider";
import { useToast } from "@/components/Toast";
import { apiAction } from "@/lib/apiAction";
import { useErrorText } from "@/lib/useErrorText";
import { useRole } from "@/lib/useRole";

/** Le temps que Sonarr interroge ses sources : au-delà, la recherche n'a rien donné et se relance. */
const WATCH_MS = 120_000;

/**
 * « Relancer la recherche » d'une saison, pour l'administrateur (DECISIONS.md §215).
 *
 * Retiré pour tous le 23/09/2026 parce qu'une recherche sans résultat ne le disait pas, et passait pour un
 * bouton cassé. Revenu le 29/12/2026 pour qui administre : le bouton garde la trace du geste, le message dit
 * ce qui suivra, et la liste est relue pendant deux minutes pour qu'un épisode trouvé s'y montre.
 */
export function SeasonSearchButton({ sonarrId, seasonNumber, searchable }: { sonarrId: number; seasonNumber: number; searchable: boolean }) {
  const t = useT();
  const toast = useToast();
  const errorText = useErrorText();
  const { role } = useRole();
  const { mutate } = useSWRConfig();
  const [state, setState] = useState<"idle" | "sending" | "launched">("idle");

  useEffect(() => {
    if (state !== "launched") return;
    const refresh = setInterval(() => void mutate(`/api/player/series/${sonarrId}/missing`), DOWNLOAD_REFRESH_MS);
    const end = setTimeout(() => setState("idle"), WATCH_MS);
    return () => {
      clearInterval(refresh);
      clearTimeout(end);
    };
  }, [state, sonarrId, mutate]);

  // Lancée, elle reste affichée même si tout est désormais en route : disparaître sous le focus rendrait
  // le clavier muet.
  if (role !== "admin" || (!searchable && state === "idle")) return null;

  async function launch() {
    if (state !== "idle") return;
    setState("sending");
    try {
      await apiAction(`/api/sonarr/series/${sonarrId}/search?seasonNumber=${seasonNumber}`, { method: "POST" });
      setState("launched");
      toast.success(t("cinema.missing.searchLaunched"));
    } catch (error) {
      setState("idle");
      toast.error(errorText(error));
    }
  }

  return (
    <button
      type="button"
      // Dans la colonne des épisodes : ↓ depuis le dernier l'atteint. `aria-disabled` et non `disabled`,
      // qui ferait perdre le focus au clavier.
      data-episode-item="true"
      aria-disabled={state !== "idle"}
      onClick={() => void launch()}
      className={`-my-1 inline-flex min-h-10 items-center gap-2 rounded-full bg-white/10 px-4 text-sm font-medium text-white outline-none transition-colors focus-visible:ring-2 focus-visible:ring-white ${
        state === "idle" ? "hover:bg-white/20 active:bg-white/20" : "opacity-60"
      }`}
    >
      {state === "launched" ? <Check size={15} /> : <RefreshCw size={15} className={state === "sending" ? "animate-spin" : ""} />}
      {t(state === "launched" ? "cinema.missing.searching" : "cinema.missing.search")}
    </button>
  );
}
