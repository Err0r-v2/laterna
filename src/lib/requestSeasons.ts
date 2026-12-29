/**
 * Les saisons d'une demande de série (DECISIONS.md §215) — une seule règle pour
 * les deux routes qui créent une demande. L'état de chaque saison : `seasonPlan.ts`.
 */

/**
 * Les numéros reçus, propres et sans doublon ; `null` s'il n'y en a aucun de bon. La saison 0 (bonus et
 * hors-séries) n'est proposée nulle part : elle ne se demande pas non plus.
 */
export function requestedSeasons(input: unknown): number[] | null {
  if (!Array.isArray(input) || !input.every((n) => Number.isInteger(n) && n > 0)) return null;
  const seasons = [...new Set(input as number[])].sort((a, b) => a - b);
  return seasons.length > 0 ? seasons : null;
}
