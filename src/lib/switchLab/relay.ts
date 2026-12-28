import type { StreamShape } from "@/lib/streamQuery";

/**
 * Ce que le relais de flux sait d'un essai du labo de bascule (`/labo?essai=bascule`, DECISIONS.md §207).
 *
 * Une séance Jellyfin est inscrite ici par la route du labo, réservée à l'administrateur, et par elle seule. Pour
 * cette séance le relais fait deux choses de plus : il pose `EXT-X-START` dans la liste maître si l'essai le demande,
 * et il note chaque requête de Safari — la page ne les voit pas toutes, c'est le système qui charge le HLS. Toute
 * autre lecture : une recherche dans une carte vide, et rien d'autre.
 *
 * Sur `globalThis` : la route du labo et le relais ont chacun leur copie du module.
 */

const KEY = Symbol.for("cine-app.switchLab");
const KEEP_MS = 15 * 60_000;
const MAX_RUNS = 8;
const MAX_REQUESTS = 300;

export interface LabRequest {
  /** Millisecondes depuis l'inscription. */
  t: number;
  kind: "master" | "variant" | "init" | "segment" | "other";
  /** Le numéro du segment demandé. */
  n?: number;
  /** Jusqu'à la réponse de Jellyfin, et son statut (0 : la requête a été abandonnée ou a échoué). */
  ms?: number;
  status?: number;
}

export interface LabRelayRun {
  itemId: string;
  /** La position d'`EXT-X-START`, ou `null` : la liste d'aujourd'hui. */
  startAt: number | null;
  armedAt: number;
  requests: LabRequest[];
}

function runs(): Map<string, LabRelayRun> {
  const holder = globalThis as unknown as Record<symbol, Map<string, LabRelayRun> | undefined>;
  return (holder[KEY] ??= new Map());
}

export function armLabRun(playSessionId: string, itemId: string, startAt: number | null, now = Date.now()): void {
  const all = runs();
  for (const [key, run] of all) if (now - run.armedAt > KEEP_MS || all.size >= MAX_RUNS) all.delete(key);
  all.set(playSessionId, { itemId, startAt, armedAt: now, requests: [] });
}

/** L'essai de cette séance et de ce titre — `null` pour toute lecture ordinaire. */
export function labRunOf(playSessionId: string | null | undefined, itemId: string, now = Date.now()): LabRelayRun | null {
  const all = runs();
  if (all.size === 0 || !playSessionId) return null;
  const run = all.get(playSessionId);
  return run && run.itemId === itemId && now - run.armedAt <= KEEP_MS ? run : null;
}

export function disarmLabRun(playSessionId: string): void {
  runs().delete(playSessionId);
}

/** Note une requête ; rend de quoi dire sa réponse. */
export function noteLabRequest(run: LabRelayRun, shape: StreamShape, path: readonly string[], now = Date.now()): (status: number) => void {
  if (run.requests.length >= MAX_REQUESTS) return () => {};
  const n = shape.kind === "segment" ? Number.parseInt(path[path.length - 1], 10) : undefined;
  const kind = n === undefined ? (shape.kind === "master" || shape.kind === "variant" ? shape.kind : "other") : n < 0 ? "init" : "segment";
  const request: LabRequest = { t: now - run.armedAt, kind, ...(kind === "segment" ? { n } : {}) };
  run.requests.push(request);
  return (status) => {
    request.ms = Date.now() - now;
    request.status = status;
  };
}

/** Tout ce que le relais demande au labo : `null` pour une lecture ordinaire, sinon où partir et à qui dire la réponse. */
export function labStreamOf(playSessionId: string | null | undefined, itemId: string, shape: StreamShape, path: readonly string[]): { startAt: number | null; answered: (status: number) => void } | null {
  const run = labRunOf(playSessionId, itemId);
  return run && { startAt: run.startAt, answered: noteLabRequest(run, shape, path) };
}

/** Pour les tests. */
export function resetLabRuns(): void {
  runs().clear();
}
