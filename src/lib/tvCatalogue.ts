import { preparedUnkept, type Prepared } from "@/lib/cachedJson";
import { genreLabel } from "@/lib/top10Label";
import { qualityBadges } from "@/lib/videoQuality";
import { createT, type Locale } from "@/lib/i18n";
import de from "@/locales/de.json";
import en from "@/locales/en.json";
import es from "@/locales/es.json";
import fr from "@/locales/fr.json";
import type { CinemaMovie } from "@/app/api/cinema/movies/route";
import type { CinemaSeries } from "@/app/api/cinema/series/route";

type Entry = Pick<CinemaMovie, "title"> & Partial<Pick<CinemaMovie,
  "radarrId" | "jellyfinItemId" | "year" | "imdbRating" | "runtimeMinutes" | "genres" |
  "posterUrl" | "backdropUrl" | "logoUrl" | "overview" | "quality"
> & Pick<CinemaSeries, "sonarrId" | "episodeRuntime" | "tmdbId" | "seasonCount" | "arrival">>;
export interface TvCatalogueInput {
  items: Entry[];
  spotlight: number[];
  top10: number[];
  recentlyAdded: number[];
}

// La réponse complète, déjà filtrée par compte, sert de clé. Le jour où elle est
// remplacée, la version TV peut être libérée aussi. Rien à garder par appareil.
const translators = { fr: createT(fr, {}), en: createT(en, fr), es: createT(es, fr), de: createT(de, fr) };
const variants = new WeakMap<Prepared, Prepared>();

export function tvCatalogue(full: Prepared, data: TvCatalogueInput, locale: Locale): Prepared {
  const cached = variants.get(full);
  if (cached) return cached;
  const translate = translators[locale];
  const compact = preparedUnkept({
    spotlight: data.spotlight.slice(0, 8),
    top10: data.top10,
    recentlyAdded: data.recentlyAdded,
    items: data.items.map(item => ({
      radarrId: item.radarrId,
      sonarrId: item.sonarrId,
      jellyfinItemId: item.jellyfinItemId,
      title: item.title,
      tmdbId: item.tmdbId || undefined,
      year: item.year,
      imdbRating: item.imdbRating || undefined,
      runtimeMinutes: item.runtimeMinutes || item.episodeRuntime || undefined,
      seasons: item.seasonCount || undefined,
      arrival: item.arrival,
      // Les mots du site (§8), jamais recalculés par le client. Radarr seul les connaît : pas de série.
      quality: item.quality && qualityBadges(item.quality),
      genres: item.genres?.slice(0, 3).map(genre => genreLabel(genre, translate)),
      posterUrl: item.posterUrl || undefined,
      backdropUrl: item.backdropUrl || undefined,
      logoUrl: item.logoUrl || undefined,
      overview: item.overview || undefined,
    })),
  });
  variants.set(full, compact);
  return compact;
}
