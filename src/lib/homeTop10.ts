"use client";

import useSWR, { mutate as globalMutate } from "swr";
import { writeAccountPreference } from "@/lib/accountPreferenceWrite";
import { fetcher, followOnlyOptions } from "@/lib/swr";
import type { DiscoveryItem, PlayerDiscoverPayload } from "@/app/api/player/discover/route";

/** Une affiche du Top 10 des tendances, dans la forme que lisent les cartes classées. */
export interface TrendingCard extends DiscoveryItem {
  posterUrl: string | null;
  addedAt: null;
}

export interface TrendingTop10 {
  movies: TrendingCard[];
  series: TrendingCard[];
}

const card = (item: DiscoveryItem): TrendingCard => ({ ...item, posterUrl: item.poster, addedAt: null });
/** Rien à montrer encore : stable, pour les rangées `memo`. */
const WAITING: TrendingTop10 = { movies: [], series: [] };

const PREFS = "/api/user/preferences";

/**
 * Quel Top 10 montre l'accueil (DECISIONS.md §TV-214) — une décision, lue par le bureau et le téléphone.
 *
 * `null` : celui de la bibliothèque, tant que le compte n'a pas choisi les tendances (`chosen`), ou
 * quand elles manquent (TMDB en panne, requête en échec). Choisies mais pas encore là : une liste vide
 * plutôt que l'autre classement, qui s'afficherait un instant avant d'être remplacé. Les préférences
 * pas encore lues (`undefined`), la dernière réponse gardée sur l'appareil décide.
 */
export function trendingTop10(discovery: PlayerDiscoverPayload | undefined, failed: boolean, chosen: boolean | undefined): TrendingTop10 | null {
  if (chosen === false) return null;
  if (!discovery) return chosen && !failed ? WAITING : null;
  if (!discovery.top10) return null;
  return { movies: discovery.top10.movies.map(card), series: discovery.top10.series.map(card) };
}

/** Le choix du compte, le même sur tous ses appareils ; `undefined` avant la réponse. */
export function useTrendingTop10Choice(): boolean | undefined {
  const { data } = useSWR<{ trendingTop10?: boolean }>(PREFS, fetcher, followOnlyOptions);
  return data?.trendingTop10;
}

export async function setTrendingTop10(on: boolean): Promise<void> {
  await writeAccountPreference("trendingTop10", () => on, { trendingTop10: on });
  // Le classement vient avec la découverte : redemandée, l'accueil change sans rechargement.
  await globalMutate("/api/player/discover");
}
