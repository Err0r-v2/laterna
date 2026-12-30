import type { TmdbReleaseDates, TmdbTrendingMovie, TmdbTrendingTv } from "@/lib/clients/tmdb";
import { withCache } from "@/lib/server-cache";

/**
 * Le Top 10 de l'accueil : les tendances du jour de TMDB, toutes plateformes, qu'on ait le titre ou
 * non (28/12/2026, DECISIONS.md §TV-214). Des tendances, pas des vues : personne ne publie celles de
 * toutes les plateformes réunies.
 */

/** Le classement change une fois par jour ; une heure suffit à suivre sans redemander sans cesse. */
const RANKING_TTL = 3600_000;
const RELEASE_TTL = 6 * 3600_000;
/** De quoi garder dix titres une fois retirés ceux que les tags bloqués d'un compte lui cachent. */
const WANTED = 20;
/** Vingt titres par page. Autour des fêtes, un tiers du haut du classement est encore en salle. */
const MAX_PAGES = 4;

/** Types de sortie TMDB : 4 numérique, 5 disque (3 est la salle, 6 la télévision). */
const HOME_RELEASES = new Set([4, 5]);

/**
 * Sorti en numérique ou en disque, quelque part dans le monde. Pas seulement en France : c'est à la
 * première de ces sorties qu'un film devient trouvable, et TMDB ignore souvent la date française.
 */
export function releasedAtHome(dates: TmdbReleaseDates, now: number): boolean {
  return dates.results.some((country) =>
    country.release_dates.some((release) => HOME_RELEASES.has(release.type) && Date.parse(release.release_date) <= now)
  );
}

export interface TrendingClient {
  trendingMoviesToday: (page: number) => Promise<{ results: TmdbTrendingMovie[] }>;
  trendingTvToday: () => Promise<{ results: TmdbTrendingTv[] }>;
  movieReleaseDates: (tmdbId: number) => Promise<TmdbReleaseDates>;
}

/** Les films du jour déjà sortis en numérique ou en disque, dans l'ordre de TMDB. */
export function trendingMoviesAtHome(tmdb: TrendingClient, locale: string): Promise<TmdbTrendingMovie[]> {
  return withCache(`tmdb:top10:movie:${locale}`, RANKING_TTL, async () => {
    const now = Date.now();
    const seen = new Set<number>();
    const kept: TmdbTrendingMovie[] = [];
    let failure: unknown = null;
    for (let page = 1; page <= MAX_PAGES && kept.length < WANTED; page++) {
      const { results } = await tmdb.trendingMoviesToday(page);
      if (results.length === 0) break;
      // Le classement bouge entre deux pages : un titre peut revenir sur la suivante.
      const fresh = results.filter((movie) => movie.poster_path && !seen.has(movie.id));
      fresh.forEach((movie) => seen.add(movie.id));
      const released = await Promise.all(
        fresh.map((movie) =>
          withCache(`tmdb:athome:${movie.id}`, RELEASE_TTL, async () => releasedAtHome(await tmdb.movieReleaseDates(movie.id), now)).catch(
            (error: unknown) => {
              failure = error;
              return false;
            }
          )
        )
      );
      kept.push(...fresh.filter((_, i) => released[i]));
    }
    // Une panne ne doit pas s'installer pour une heure à la place du classement : `withCache` ressert
    // alors le dernier bon.
    if (failure && kept.length < 10) throw failure;
    return kept.slice(0, WANTED);
  });
}

/** Les séries du jour déjà commencées. Une série se regarde dès sa diffusion : rien d'autre à trier. */
export function trendingSeriesOnAir(tmdb: TrendingClient, locale: string): Promise<TmdbTrendingTv[]> {
  return withCache(`tmdb:top10:tv:${locale}`, RANKING_TTL, async () => {
    const now = Date.now();
    const { results } = await tmdb.trendingTvToday();
    return results.filter((show) => show.poster_path && Date.parse(show.first_air_date) <= now);
  });
}
