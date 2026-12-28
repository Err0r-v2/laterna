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

/**
 * Quel Top 10 montre l'accueil (DECISIONS.md §213) — une décision, lue par le bureau et le téléphone.
 *
 * `null` : celui de la bibliothèque, parce que l'administrateur a coupé `HOME_TRENDING`, ou que
 * les tendances manquent (TMDB en panne, requête en échec). Tant que la réponse n'est pas là, une
 * liste vide plutôt que l'autre classement : il s'afficherait un instant avant d'être remplacé.
 */
export function trendingTop10(discovery: PlayerDiscoverPayload | undefined, failed: boolean): TrendingTop10 | null {
  if (!discovery) return failed ? null : WAITING;
  if (!discovery.top10) return null;
  return { movies: discovery.top10.movies.map(card), series: discovery.top10.series.map(card) };
}
