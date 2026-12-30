import type { TriKind } from "./types";

export interface TriTarget {
  kind: TriKind;
  id: number;
  /** Les saisons à supprimer, triées ; absent : le titre entier. */
  seasons?: number[];
}

/**
 * `{ kind, id, seasons? }` d'un corps de requête, ou `null`. Une liste de saisons illisible ou vide refuse la
 * requête : la lire comme absente supprimerait la série entière.
 */
export function parseTarget(body: unknown): TriTarget | null {
  if (!body || typeof body !== "object") return null;
  const { kind, id, seasons } = body as { kind?: unknown; id?: unknown; seasons?: unknown };
  if ((kind !== "movie" && kind !== "series") || typeof id !== "number" || !Number.isInteger(id) || id <= 0) return null;
  if (seasons === undefined) return { kind, id };
  if (kind !== "series" || !Array.isArray(seasons) || seasons.length === 0) return null;
  if (!seasons.every((n): n is number => typeof n === "number" && Number.isInteger(n) && n >= 0)) return null;
  return { kind, id, seasons: [...new Set(seasons)].sort((a, b) => a - b) };
}
