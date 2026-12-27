import type { SeenRequest } from "@/lib/lighterReadiness";

/**
 * Réparer une bascule qui échoue, selon ce qui a cassé (DECISIONS.md §209).
 *
 * L'échelle d'avant (`useElementErrorLadder`) lisait un défaut du son dans toute erreur : elle renégociait, retirait
 * des codecs, et retenait comme coupable celui de la marche qui réussissait par hasard. Ici l'erreur est classée
 * d'après ce que le relais a réellement servi à Safari, puis réparée une fois à la bonne place.
 *
 * Pur et sans horloge : l'appelant donne l'instant et les signes.
 */

export type Trouble = "rien demandé" | "fichier absent" | "corps coupé" | "décodage" | "lien" | "trop lent" | "sans image" | "place" | "session" | "inconnue";
export type Repair = "attendre" | "même séance" | "nouvelle séance" | "son ré-encodé" | "image en H.264" | "palier le plus bas" | "attendre le réseau" | "reconnexion" | "fini";

export interface Signs {
  /** `MediaError.code`, ou `null` : pas d'erreur, mais pas d'image non plus. */
  code: number | null;
  online: boolean;
  /** La réponse du relevé : son statut, ou `null` sans réponse. */
  status: number | null;
  requests: readonly SeenRequest[];
}

/** Le dernier mot sur chaque fichier : un segment refusé puis servi est servi. */
function lastOfEach(requests: readonly SeenRequest[]): SeenRequest[] {
  const last = new Map<string, SeenRequest>();
  for (const request of requests) last.set(`${request.kind}:${request.n ?? ""}`, request);
  return [...last.values()];
}

export function classifyTrouble({ code, online, status, requests }: Signs): Trouble {
  if (status === 401 || status === 403) return "session";
  if (status === 429) return "place";
  if (!online || status === null) return "lien";
  const seen = lastOfEach(requests);
  if (seen.some((r) => r.status === 403)) return "session";
  if (seen.some((r) => r.status === 429)) return "place";
  if (seen.length === 0) return "rien demandé";
  if (seen.some((r) => r.status >= 400)) return "fichier absent";
  const media = seen.filter((r) => r.kind === "segment" || r.kind === "init");
  // `ms` à 0 : la réponse court encore. Des octets arrivent, trop lentement pour une image.
  if (code === null) return media.some((r) => r.bytes > 0 && !r.whole && r.ms === 0) ? "trop lent" : "sans image";
  const cut = media.some((r) => r.status === 200 && !r.whole && r.ms > 0);
  if (cut && code !== 4) return "corps coupé";
  if (code === 3 || (code === 4 && media.some((r) => r.kind === "segment" && r.whole))) return "décodage";
  if (code === 2) return "lien";
  return "inconnue";
}

const CHAINS: Record<Exclude<Trouble, "session" | "lien">, readonly Repair[]> = {
  "rien demandé": ["attendre", "nouvelle séance", "son ré-encodé"],
  "fichier absent": ["même séance", "nouvelle séance", "son ré-encodé"],
  "corps coupé": ["même séance", "nouvelle séance", "son ré-encodé"],
  "sans image": ["même séance", "nouvelle séance", "son ré-encodé"],
  inconnue: ["même séance", "nouvelle séance", "son ré-encodé"],
  décodage: ["son ré-encodé", "image en H.264"],
  "trop lent": ["palier le plus bas"],
  place: ["nouvelle séance"],
};

export const MAX_REPAIRS = 3;
export const REPAIR_WINDOW_MS = 45_000;
export const MAX_LINK_WAITS = 3;
/** Le compteur ne repart de zéro qu'après tant de film réellement lu — au `loadeddata`, une erreur juste après chaque image bouclait sans fin. */
export const HEALTHY_AFTER_S = 30;

export class LighterRepairs {
  private done: Repair[] = [];
  private links = 0;
  private firstAt: number | null = null;

  get count(): number {
    return this.done.length;
  }

  /** Une lecture qui avance depuis assez longtemps, ou un « Réessayer » du spectateur. */
  reset(): void {
    this.done = [];
    this.links = 0;
    this.firstAt = null;
  }

  /** Le temps passé à attendre le réseau ne compte pas contre les réparations. */
  waited(ms: number): void {
    if (this.firstAt !== null) this.firstAt += ms;
  }

  next(trouble: Trouble, now: number, playedSeconds: number, atFloor: boolean): Repair {
    if (playedSeconds >= HEALTHY_AFTER_S) this.reset();
    if (trouble === "session") return "reconnexion";
    this.firstAt ??= now;
    if (trouble === "lien") return ++this.links <= MAX_LINK_WAITS ? "attendre le réseau" : "fini";
    if (this.done.length >= MAX_REPAIRS || now - this.firstAt > REPAIR_WINDOW_MS) return "fini";
    const repair = CHAINS[trouble].find((r) => !this.done.includes(r) && !(r === "palier le plus bas" && atFloor));
    if (!repair) return "fini";
    this.done.push(repair);
    return repair;
  }
}
