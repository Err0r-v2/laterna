/**
 * Les saisons d'une demande de série (DECISIONS.md §215) — une seule règle pour la fenêtre du site et
 * pour la route. L'app TV la recopie (`seasonLeft` dans `public/tv/app.js`), un test les tient ensemble.
 */

/** `MediaStatus` de Jellyseerr : 2 en attente, 3 en traitement, 4 partielle, 5 disponible — rien à redemander. */
const COVERED_STATUSES = new Set([2, 3, 4, 5]);

/** Cette saison est-elle déjà demandée ou déjà là ? */
export function seasonCovered(status: number | null | undefined): boolean {
  return status != null && COVERED_STATUSES.has(status);
}

/** À partir de trois saisons cochées, on conseille de s'en tenir à celles à regarder maintenant. Rien n'est bloqué. */
export const MANY_SEASONS = 3;

/**
 * Les numéros reçus, propres et sans doublon ; `null` s'il n'y en a aucun de bon. La saison 0 (bonus et
 * hors-séries) n'est proposée nulle part : elle ne se demande pas non plus.
 */
export function requestedSeasons(input: unknown): number[] | null {
  if (!Array.isArray(input) || !input.every((n) => Number.isInteger(n) && n > 0)) return null;
  const seasons = [...new Set(input as number[])].sort((a, b) => a - b);
  return seasons.length > 0 ? seasons : null;
}
