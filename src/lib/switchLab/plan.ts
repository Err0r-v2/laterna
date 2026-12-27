import type { LabRequest } from "@/lib/switchLab/relay";

/**
 * Le labo de bascule (DECISIONS.md §207), sans navigateur : les essais, leur ordre, et la lecture d'un relevé.
 *
 * Deux idées, chacune à part, puis ensemble, à côté de la bascule d'aujourd'hui :
 * - **A** : la liste maître dit où commencer (`EXT-X-START`) au lieu du `#t=` de l'adresse — le saut exact reste ;
 * - **B** : pas d'attente de 3 s dans la page rechargée, quand la page quittée ne jouait que par MediaSource.
 */

export const VARIANTS = ["now", "a", "b", "ab"] as const;
export type Variant = (typeof VARIANTS)[number];

export const startsByTag = (variant: Variant): boolean => variant === "a" || variant === "ab";
/** L'attente de la page rechargée : celle de `PlayerHost` (`fromReload`), ou aucune. */
export const LAB_GRACE_MS = 3000;
export const graceOf = (variant: Variant): number => (variant === "b" || variant === "ab" ? 0 : LAB_GRACE_MS);

/**
 * Les quatre essais, décalés d'un rang à chaque série : le premier d'une série lit un disque froid et attend plus
 * longtemps, et ce désavantage doit tomber tour à tour sur chacun.
 */
export function seriesOrder(round: number): Variant[] {
  const shift = ((Math.trunc(round) % VARIANTS.length) + VARIANTS.length) % VARIANTS.length;
  return [...VARIANTS.slice(shift), ...VARIANTS.slice(0, shift)];
}

export interface LabResult {
  variant: Variant;
  itemId: string;
  title: string;
  at: number;
  mbps: number;
  /** La préparation d'avance a été demandée, et reprise par la page rechargée. */
  prewarm: boolean;
  prewarmUsed: boolean;
  /** Secondes réellement jouées par le lecteur natif avant la bascule : à zéro, l'essai ne dit rien de B. */
  nativeS: number;
  /** Tout ce qui suit : millisecondes depuis la décision de basculer. */
  pageMs?: number;
  sourceMs?: number;
  firstPictureMs?: number;
  /** Où en était l'horloge à cette première image, en secondes par rapport à la position demandée. */
  firstPictureGapS?: number;
  exactMs?: number;
  playingMs?: number;
  /** L'image montrée à l'arrivée, en secondes par rapport à la position demandée ; et l'horloge de l'élément. */
  landingS?: number;
  clockGapS?: number;
  /** Les segments demandés, dans l'ordre (`segmentsAsked`), et ce qu'on en lit. */
  segments: number[];
  fromZero: boolean;
  backs: number;
  /** Safari a refusé de lancer la lecture sans un geste, ou la page est passée en arrière-plan : essai à refaire. */
  tapped?: boolean;
  hidden?: boolean;
  error?: string;
}

/** Les numéros de segments demandés, dans l'ordre, sans les redemandes à la suite. */
export function segmentsAsked(requests: readonly LabRequest[]): number[] {
  const out: number[] = [];
  for (const r of requests) if (r.kind === "segment" && typeof r.n === "number" && out[out.length - 1] !== r.n) out.push(r.n);
  return out;
}

/**
 * Le détour, lu dans les segments : parti du début du film alors que la reprise est plus loin, et combien de fois
 * Safari est revenu avant tout ce qu'il avait demandé depuis son dernier saut — chaque retour vers un segment que
 * Jellyfin n'a pas encore produit lui fait relancer ffmpeg.
 */
export function readDetour(segments: readonly number[], at: number): { fromZero: boolean; backs: number } {
  let backs = 0;
  let runStart = Infinity;
  let last = -Infinity;
  for (const n of segments) {
    if (n < runStart && runStart !== Infinity) backs += 1;
    // Un bond en avant ouvre une nouvelle suite ; un retour aussi.
    if (n < runStart || n > last + 20) runStart = n;
    last = n;
  }
  return { fromZero: at > 60 && segments.length > 0 && segments[0] <= 1, backs };
}

export function median(values: readonly (number | undefined)[]): number | null {
  const known = values.filter((v): v is number => typeof v === "number" && Number.isFinite(v)).sort((a, b) => a - b);
  if (known.length === 0) return null;
  const mid = known.length >> 1;
  return known.length % 2 ? known[mid] : (known[mid - 1] + known[mid]) / 2;
}

/** Un essai compte dans la comparaison : arrivé, page restée devant, sans geste, après une vraie lecture native. */
export const counts = (r: LabResult): boolean => !r.error && !r.hidden && !r.tapped && r.nativeS > 0 && r.exactMs !== undefined;

export interface VariantSummary {
  variant: Variant;
  runs: number;
  counted: number;
  errors: number;
  firstPictureMs: number | null;
  exactMs: number | null;
  /** Le plus grand écart à l'arrivée, en secondes (valeur absolue). */
  worstLandingS: number | null;
}

export function summarize(results: readonly LabResult[]): VariantSummary[] {
  return VARIANTS.map((variant) => {
    const mine = results.filter((r) => r.variant === variant);
    const good = mine.filter(counts);
    const gaps = good.map((r) => Math.abs(r.landingS ?? r.clockGapS ?? NaN)).filter(Number.isFinite);
    return {
      variant,
      runs: mine.length,
      counted: good.length,
      errors: mine.filter((r) => r.error).length,
      firstPictureMs: median(good.map((r) => r.firstPictureMs)),
      exactMs: median(good.map((r) => r.exactMs)),
      worstLandingS: gaps.length ? Math.max(...gaps) : null,
    };
  });
}

/** Ce qui traverse les rechargements de la page (`sessionStorage`). */
export interface LabPlan {
  runId: string;
  itemId: string;
  title: string;
  at: number;
  mbps: number;
  prewarm: boolean;
  queue: Variant[];
  /** L'essai en cours : le lecteur natif joue, ou la page rechargée ouvre la version allégée. */
  phase: "native" | "server";
  decidedAt?: number;
  nativeS?: number;
  savedAt: number;
}

/** Un plan plus vieux que cela n'est pas repris : la page a été fermée, et rouverte plus tard. */
export const PLAN_KEEP_MS = 3 * 60_000;

export function parsePlan(raw: string | null, now = Date.now()): LabPlan | null {
  if (!raw) return null;
  try {
    const p = JSON.parse(raw) as LabPlan | null;
    if (!p || typeof p.itemId !== "string" || typeof p.at !== "number" || !Array.isArray(p.queue)) return null;
    const queue = p.queue.filter((v) => (VARIANTS as readonly string[]).includes(v));
    if (queue.length === 0 || (p.phase !== "native" && p.phase !== "server")) return null;
    if (typeof p.savedAt !== "number" || now - p.savedAt > PLAN_KEEP_MS || now < p.savedAt) return null;
    return { ...p, queue };
  } catch {
    return null;
  }
}
