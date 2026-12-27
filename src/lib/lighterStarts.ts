import { ANSWER_WITHIN_MS, knowsLighter } from "@/lib/lighterReadiness";

/**
 * Les négociations d'une bascule, rejouables par leur clé (DECISIONS.md §209). La réponse peut se perdre sur un lien
 * qui lâche : la page redemande sous la même clé et retrouve la même séance, au lieu d'en ouvrir une seconde — deux
 * ffmpeg pour une bascule, dont un que personne n'arrête.
 */

export interface ReadyRequest {
  key: string;
  seconds: number;
  /** La page rechargée va lire tout de suite. */
  reloaded: boolean;
  /**
   * La séance que la page tient déjà : la réponse ne redit alors que son état (chaque kilo-octet compte sur ce
   * lien), et y joint les requêtes que le relais a vues. Une autre séance dans la réponse : tout y est.
   */
  playSessionId?: string;
  /** Combien de temps la page attend la production avant qu'on lui réponde « en cours ». */
  waitMs?: number;
}

export function readyRequestOf(body: unknown): ReadyRequest | null {
  const raw = (body as { ready?: unknown } | null)?.ready;
  if (!raw || typeof raw !== "object") return null;
  const { key, seconds, reloaded, playSessionId, waitMs } = raw as Record<string, unknown>;
  if (typeof key !== "string" || !/^[A-Za-z0-9-]{8,64}$/.test(key)) return null;
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds < 0) return null;
  return {
    key, seconds, reloaded: reloaded === true,
    ...(typeof playSessionId === "string" && /^[A-Za-z0-9._-]{1,128}$/.test(playSessionId) ? { playSessionId } : {}),
    ...(typeof waitMs === "number" && Number.isFinite(waitMs) ? { waitMs: Math.min(ANSWER_WITHIN_MS, Math.max(0, waitMs)) } : {}),
  };
}

export interface StartedOnce {
  status: number;
  data: Record<string, unknown>;
}

const KEY = Symbol.for("cine-app.lighterStarts");
const KEEP_MS = 10 * 60_000;
const MAX = 60;

type Held = { at: number; started: Promise<StartedOnce>; settled: StartedOnce | null };

function held(): Map<string, Held> {
  const holder = globalThis as unknown as Record<symbol, Map<string, Held> | undefined>;
  return (holder[KEY] ??= new Map());
}

export async function joinStart(account: string, key: string, start: () => Promise<StartedOnce>, now = Date.now()): Promise<StartedOnce> {
  const all = held();
  const id = `${account}\n${key}`;
  const known = all.get(id);
  // Une séance que le serveur a abandonnée depuis (ou qu'un redémarrage a oubliée) est à refaire.
  if (known && now - known.at <= KEEP_MS && (!known.settled || known.settled.data.isDirectPlay === true || knowsLighter(account, String(known.settled.data.playSessionId ?? "")))) return known.started;
  const entry: Held = { at: now, started: start(), settled: null };
  all.set(id, entry);
  while (all.size > MAX) all.delete(all.keys().next().value as string);
  try {
    const done = await entry.started;
    if (done.status !== 200) all.delete(id);
    // Retenue seulement une fois suivie par `ensureLighter`, que l'appelant enchaîne aussitôt.
    else setTimeout(() => (entry.settled = done), 0);
    return done;
  } catch (error) {
    all.delete(id);
    throw error;
  }
}

export function forgetStart(account: string, key: string): void {
  held().delete(`${account}\n${key}`);
}

/** Pour les tests. */
export function resetLighterStarts(): void {
  held().clear();
}
