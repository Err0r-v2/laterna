"use client";

import { noteReturn } from "@/lib/returnDiag";
import { useCallback, useEffect, useRef } from "react";
import { useSWRConfig } from "swr";
import { readCatalogueBody } from "@/lib/cinemaPayload";
import { catalogueRefreshDue, markCataloguesDue, refreshCatalogues, REFRESHED_CATALOGUE_KEYS } from "@/lib/catalogueRefresh";
import { followLibrary } from "@/lib/libraryStream";
import { isWatchingFullScreen } from "@/lib/playbackBusy";
import { renewPersisted } from "@/lib/persistentCache";
import { whenUiQuiet } from "@/lib/uiQuiet";
import { afterForegroundCheck } from "@/lib/foregroundGate";
import { onLibraryChange } from "@/lib/libraryArrival";
import { NEXT_UP_KEY } from "@/lib/swr";

/**
 * Après une annonce, deux rappels : une lecture était peut-être déjà en vol, partie avant l'arrivée, ou la requête a
 * échoué. Sans rien de dû, un rappel ne demande rien.
 */
export const ARRIVAL_RETRY_MS = [5_000, 30_000] as const;

/** Où un nouvel épisode se voit, hors des catalogues. SWR ne relit que ce qu'un écran affiche. */
const showsNewEpisode = (key: unknown) => key === NEXT_UP_KEY || (typeof key === "string" && key.startsWith("/api/cinema/series/"));

/** Les réponses qui disent « demandé » ou « disponible ». SWR ne relit que celles qu'un écran affiche. */
const AVAILABILITY_PREFIXES = ["/api/player/lists", "/api/player/title/", "/api/search?", "/api/cinema/series/", "/api/cinema/next-up"];
const showsAvailability = (key: unknown) => typeof key === "string" && AVAILABILITY_PREFIXES.some((prefix) => key.startsWith(prefix));

/**
 * Les deux catalogues relus au retour au premier plan, passé un quart d'heure — pour les deux
 * accueils (15/10/2026, DECISIONS.md §96). La décision et la requête vivent dans
 * `catalogueRefresh.ts` ; ce crochet ne dit que *quand*.
 *
 * - **Au retour** : `visibilitychange` vers « visible », et le focus de la fenêtre (un ordinateur
 *   qui revient d'une autre application sans que l'onglet ait été caché).
 * - **Jamais pendant un film**, ni sous la grille complète ouverte (`blocked`) : SWR est en pause en
 *   plein écran et la donnée posée redessinerait une page qu'on ne regarde pas ; la grille, elle,
 *   se décalerait sous le doigt. À la levée de `blocked` — le lecteur fermé, la grille refermée —,
 *   la règle est relue : l'échéance passée pendant le film est rattrapée là, une fois. Aucune
 *   requête n'est confiée à SWR pendant sa pause : elle serait jetée, pas différée (CLAUDE.md).
 * - **Jamais page cachée** ; **une seule relecture en vol** (`refreshCatalogues`) ; seulement les
 *   catalogues que l'écran tient déjà — celui des séries, différé, n'est pas demandé pour autant.
 * - **Dès que le serveur annonce un changement** (28/12/2026, DECISIONS.md §211), sans attendre ni le retour ni le
 *   quart d'heure — sous les mêmes interdits : pendant un film ou sous la grille, l'annonce attend leur fermeture.
 * - **Et dès que Radarr ou Sonarr signale un import** (27/12/2026, `libraryEvents.ts`), quand ils sont réglés pour :
 *   le signal arrive avant que §211 ne voie Jellyfin changer. Flux fermé pendant un film : la version est comparée à sa réouverture.
 */
export function useCatalogueRefresh(blocked: boolean): void {
  const { cache, mutate } = useSWRConfig();
  const blockedRef = useRef(blocked);

  const canApply = useCallback(
    () => typeof document !== "undefined" && document.visibilityState !== "hidden" && !blockedRef.current && !isWatchingFullScreen(),
    []
  );

  const run = useCallback(() => {
    if (!canApply()) return;
    const keys = REFRESHED_CATALOGUE_KEYS.filter((key) => {
      const entry = cache.get(key) as { data?: unknown; isValidating?: boolean } | undefined;
      // Tenu par l'écran, dû, et sans lecture de SWR en cours — elle ferait la même chose.
      return entry?.data !== undefined && entry.isValidating !== true && catalogueRefreshDue(key);
    });
    if (keys.length === 0) return;
    void refreshCatalogues({
      keys,
      heldNow: (key) => (cache.get(key) as { data?: unknown } | undefined)?.data,
      apply: (key, data) => {
        // Pour la mesure du retour (`returnDiag.ts`) : le catalogue a changé, la grille se redessine.
        noteReturn("catalogue", key.includes("series") ? "séries-changé" : "films-changé");
        void mutate(key, data, { revalidate: false });
      },
      canApply,
      whenQuiet: () => whenUiQuiet(),
      unchanged: (key, data) => {
        noteReturn("catalogue", key.includes("series") ? "séries-inchangé" : "films-inchangé");
        renewPersisted(key, data);
      },
      read: (key, res) => readCatalogueBody(key, res),
    });
  }, [cache, mutate, canApply]);

  // La levée de `blocked` relit la règle : c'est la reprise après un film ou la grille.
  useEffect(() => {
    blockedRef.current = blocked;
    if (!blocked) run();
  }, [blocked, run]);

  useEffect(() => {
    if (blocked) return;
    let again: ReturnType<typeof setTimeout> | undefined;
    const unfollow = followLibrary(() => {
      markCataloguesDue();
      run();
      // Une lecture était peut-être déjà en vol, partie avant l'import. Sans rien de dû, ce rappel ne demande rien.
      clearTimeout(again);
      again = setTimeout(run, 3000);
      if (canApply()) void mutate(showsAvailability);
    });
    return () => {
      clearTimeout(again);
      unfollow();
    };
  }, [blocked, run, canApply, mutate]);

  useEffect(() => {
    let timers: ReturnType<typeof setTimeout>[] = [];
    const stop = onLibraryChange(() => {
      run();
      timers.forEach(clearTimeout);
      timers = ARRIVAL_RETRY_MS.map((ms) => setTimeout(run, ms));
      // Pas pendant un film : SWR y est en pause et jetterait la demande ; sa fermeture relit déjà ces clés.
      if (canApply()) void mutate(showsNewEpisode);
    });
    return () => {
      stop();
      timers.forEach(clearTimeout);
    };
  }, [run, canApply, mutate]);

  useEffect(() => {
    // Après la question de version (DECISIONS.md §134) : une page qui va se recharger ne télécharge pas
    // le catalogue que la page neuve redemandera — c'était le double téléchargement du 06/11/2026.
    const onVisible = () => {
      if (document.visibilityState === "visible") afterForegroundCheck(run);
    };
    const onFocus = () => afterForegroundCheck(run);
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onFocus);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onFocus);
    };
  }, [run]);
}
