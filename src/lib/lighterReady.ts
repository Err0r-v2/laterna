import { touchHintHeaders } from "@/lib/deviceLabel";
import type { Readiness, SeenRequest } from "@/lib/lighterReadiness";

/**
 * La page demande au serveur « la version allégée est-elle prête ici ? » (DECISIONS.md §209) — le côté page de
 * `ensureLighter`. La clé est choisie ici et passe le rechargement : une réponse perdue sur un lien qui lâche se
 * redemande sans ouvrir une seconde séance.
 */

export type StartData = Record<string, unknown> & { playSessionId?: string; mediaSourceId?: string; manifestUrl?: string; castUrl?: string | null };

export interface ReadyAnswer {
  status: number;
  /** La négociation entière : celle de la réponse, ou celle que la page tenait si la séance n'a pas changé. */
  data: StartData;
  prepared: Readiness | null;
  /** Ce que le relais a vu Safari demander pour la séance tenue. */
  requests: SeenRequest[];
}

export const newReadyKey = (): string =>
  typeof crypto !== "undefined" && typeof crypto.randomUUID === "function" ? crypto.randomUUID() : `cle-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Une demande. `null` : aucune réponse (lien, ou réponse illisible). Ne lève jamais. */
export async function askReady(
  body: Record<string, unknown>,
  ready: { key: string; seconds: number; waitMs: number; timeoutMs?: number; reloaded?: boolean; held?: StartData | null },
  signal?: AbortSignal
): Promise<ReadyAnswer | null> {
  const timeout = AbortSignal.timeout(ready.timeoutMs ?? ready.waitMs + 12_000);
  try {
    const held = ready.held ?? null;
    const res = await fetch("/api/jellyfin/playback/start", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...touchHintHeaders() },
      body: JSON.stringify({
        ...body,
        ready: { key: ready.key, seconds: ready.seconds, waitMs: ready.waitMs, ...(ready.reloaded ? { reloaded: true } : {}), ...(held?.playSessionId ? { playSessionId: held.playSessionId } : {}) },
      }),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    const { prepared, requests, ...rest } = (await res.json()) as StartData & { prepared?: Readiness; requests?: SeenRequest[] };
    return {
      status: res.status,
      data: held && rest.playSessionId === held.playSessionId ? { ...held, ...rest } : rest,
      prepared: prepared ?? null,
      requests: Array.isArray(requests) ? requests : [],
    };
  } catch {
    return null;
  }
}

/** La page rechargée attend la production au plus ceci par demande ; au-delà, la source est posée quand même. */
export const VERIFY_WAIT_MS = 15_000;
const VERIFY_TOTAL_MS = 45_000;

/**
 * La page rechargée : la séance, et ses segments produits autour de la position avant que Safari ne demande quoi que
 * ce soit. Rend la réponse telle que la négociation du lecteur serveur la lit, ou `null` si le réseau est injoignable.
 *
 * « En cours » au bout de l'attente : la source est posée quand même, la demande est déjà chez Jellyfin et celle de
 * Safari attendra derrière elle. « En échec » : la clé est oubliée côté serveur, la demande suivante refait tout.
 */
export async function assureStart(
  body: Record<string, unknown>,
  ready: { key: string; seconds: number; held?: StartData | null },
  current: () => boolean
): Promise<{ response: Response | null; prepared: Readiness | null }> {
  const since = Date.now();
  let failures = 0;
  const as = (status: number, data: unknown) => new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
  while (current()) {
    // Une seule borne, échecs compris : au-delà, l'écran avec « Réessayer » plutôt que « Préparation… » sans fin.
    const left = VERIFY_TOTAL_MS - (Date.now() - since);
    const waitMs = Math.min(VERIFY_WAIT_MS, Math.max(1_000, left));
    const answer = await askReady(body, { ...ready, waitMs, timeoutMs: Math.max(5_000, Math.min(waitMs + 12_000, left)), reloaded: true });
    if (answer && answer.status !== 200) return { response: as(answer.status, answer.data), prepared: null };
    // Sans état de préparation (lecture directe, réponse d'un serveur d'avant) : l'adresse suffit.
    if (answer && answer.prepared?.state !== "failed") return { response: as(200, answer.data), prepared: answer.prepared };
    if (answer) {
      failures += 1;
      if (failures >= 3 || Date.now() - since >= VERIFY_TOTAL_MS) return { response: as(502, { error: "", code: "lighter-not-produced" }), prepared: answer.prepared };
    } else if (Date.now() - since >= VERIFY_TOTAL_MS) {
      return { response: null, prepared: null };
    }
    await sleep(2_000);
  }
  return { response: null, prepared: null };
}
