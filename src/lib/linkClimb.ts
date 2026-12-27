"use client";

// La remontée en qualité du lecteur serveur (27/12/2026) : pendant une version allégée, le lien revenu
// ramène d'abord un meilleur palier, puis l'original — sans attendre la fin du film. L'inverse de la
// bascule (`slowLinkRunner.ts`), avec les mêmes outils.
//
//   capacité vue sur les segments → sonde sur un morceau du vrai fichier → préchauffage un peu plus
//   loin → passage quand la lecture arrive à cet endroit
//
// La sonde est nécessaire : un palier de 350 kbit/s arrive par petites rafales, qui disent mal ce que le
// lien porterait. Rien n'est tenté en pause, page cachée, pendant un saut ou tampon court ; et une remontée
// suivie d'une rechute espace les suivantes. Rien ici ne lève.

import { cancelPrewarm, prewarmGone, startPrewarm, type Prewarm } from "@/lib/lighterPrewarm";
import { LOW_STEP_SHARE, LOW_STEPS_BPS, mbps, type LighterStep } from "@/lib/slowLinkPolicy";
import { MIN_RECEIVED_BYTES } from "@/lib/slowLink";

/**
 * Entre deux changements : une minute, doublée à chaque rechute, jusqu'à une demi-heure. Sur un réseau
 * instable, mieux vaut rester un peu bas que changer d'image sans cesse (27/12/2026).
 */
export const CLIMB_WAIT_MS = 60_000;
export const CLIMB_WAIT_MAX_MS = 1_800_000;
/** Et le tampon doit être resté confortable aussi longtemps : un lien qui hoquette ne remonte pas. */
export const CLIMB_CALM_MS = 30_000;
/** Après une sonde décevante ou un préchauffage manqué. */
export const CLIMB_RETRY_MS = 60_000;
/** La marge sur le débit moyen de l'original : ses scènes lourdes le dépassent (même règle que la TV). */
export const ORIGINAL_SHARE = 1.3;
/** Un palier à peine meilleur ne vaut pas la coupure d'image. */
export const CLIMB_GAIN = 1.5;
/** Au-delà, une version ré-encodée en 1080p ne gagne plus rien de visible. */
const STEP_CEILING_BPS = 20_000_000;
/** L'avance laissée au préchauffage, en secondes de film. */
export const CLIMB_LEAD_S = 15;
/** Le tampon exigé avant de prendre du débit pour la sonde, et ce qu'il doit rester à voir. */
const MIN_BUFFER_S = 15;
const MIN_REMAINING_S = 120;
const PROBE_MS = 3_000;
const PROBE_TIMEOUT_MS = 7_000;
const PROBE_MAX_BYTES = 32 * 1024 * 1024;

export type ClimbTarget = { kind: "original" } | { kind: "step"; step: LighterStep };

/** Ce qu'un lien de cette capacité porterait de mieux que le palier en cours — `null` : rien qui vaille la coupure. */
export function climbTarget(capacityBps: number | null, sourceBps: number | null, current: LighterStep, originalAllowed = true): ClimbTarget | null {
  if (capacityBps === null || !(capacityBps > 0)) return null;
  const source = sourceBps !== null && sourceBps > 0 ? sourceBps : null;
  if (originalAllowed && source !== null && capacityBps >= ORIGINAL_SHARE * source) return { kind: "original" };
  const ceiling = Math.min(STEP_CEILING_BPS, source !== null ? source * 0.9 : Infinity);
  const free = Math.min(capacityBps / 2, ceiling);
  const targetBps =
    free >= LOW_STEPS_BPS[0] ? Math.floor(free / 100_000) * 100_000 : LOW_STEPS_BPS.find((step) => step <= capacityBps * LOW_STEP_SHARE && step <= ceiling);
  if (targetBps === undefined || targetBps < current.targetBps * CLIMB_GAIN) return null;
  return { kind: "step", step: { targetBps, tier: Math.max(1, current.tier - 1) } };
}

/** Le débit réel du lien, sur un morceau du fichier d'origine — au plus trois secondes. `null` : rien de sûr. */
export async function probeLink(url: string, sourceBps: number | null, signal: AbortSignal): Promise<number | null> {
  const abort = new AbortController();
  const stop = () => abort.abort();
  signal.addEventListener("abort", stop);
  const timer = setTimeout(stop, PROBE_TIMEOUT_MS);
  try {
    if (signal.aborted) return null;
    // De quoi reconnaître une fois et demie l'original, pas plus : un forfait mobile n'a pas à payer le reste.
    const limit = Math.round(Math.min(PROBE_MAX_BYTES, Math.max(2_000_000, (((sourceBps ?? 2 * STEP_CEILING_BPS) * 1.5) / 8) * (PROBE_MS / 1000))));
    const res = await fetch(url, { headers: { Range: `bytes=0-${limit - 1}` }, cache: "no-store", signal: abort.signal });
    const reader = res.ok ? res.body?.getReader() : undefined;
    if (!reader) return null;
    let from: number | null = null;
    let bytes = 0;
    let elapsed = 0;
    while (bytes < limit && elapsed < PROBE_MS) {
      const { done, value } = await reader.read();
      if (done) break;
      const now = performance.now();
      // Le premier morceau attendait déjà quand la lecture commence : il ouvre la mesure, sans y compter.
      if (from === null) from = now;
      else bytes += value.byteLength;
      elapsed = now - from;
    }
    void reader.cancel().catch(() => {});
    return bytes >= MIN_RECEIVED_BYTES ? (bytes * 8000) / Math.max(50, elapsed) : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", stop);
    abort.abort();
  }
}

/** Ce que la remontée lit du lecteur, et le passage qu'elle lui demande. */
export interface ClimbHost {
  itemId: string;
  /** Une lecture tranquille : l'image avance, page visible, réseau stable, rien d'autre en préparation. */
  ready(): boolean;
  position(): number;
  remaining(): number;
  bufferAhead(): number;
  currentStep(): LighterStep | null;
  sourceBps(): number | null;
  /** La capacité vue sur les derniers segments. */
  capacityBps(): number | null;
  maxBitrate(): number;
  audioStreamIndex(): number | undefined;
  probeUrl(): string | null;
  note(what: string): void;
  climb(target: ClimbTarget, at: number, capacityBps: number): void;
}

export class LinkClimb {
  private wait = CLIMB_WAIT_MS;
  private nextAt: number | null = null;
  private climbed = false;
  private originalAllowed = true;
  private probing: AbortController | null = null;
  private prepared: { prewarm: Prewarm; target: ClimbTarget; capacityBps: number } | null = null;

  /** Une bascule vers le bas : juste après une remontée, la suivante attend deux fois plus. */
  descended(now: number): void {
    this.drop();
    if (this.climbed) this.wait = Math.min(CLIMB_WAIT_MAX_MS, this.wait * 2);
    this.climbed = false;
    this.nextAt = now + this.wait;
  }

  /** Un autre titre, ou le lecteur se ferme. */
  reset(): void {
    this.drop();
    this.wait = CLIMB_WAIT_MS;
    this.nextAt = null;
    this.climbed = false;
    this.originalAllowed = true;
  }

  /** Ce qui se prépare ne servira pas : la sonde s'arrête, le préchauffage est refermé chez Jellyfin. */
  drop(): void {
    this.probing?.abort();
    this.probing = null;
    if (this.prepared) cancelPrewarm(this.prepared.prewarm);
    this.prepared = null;
  }

  /** Chaque seconde d'une version allégée. */
  tick(host: ClimbHost, now: number): void {
    try {
      const current = host.currentStep();
      if (!current) return this.drop();
      this.nextAt ??= now + this.wait;
      if (this.prepared) return this.follow(host, now);
      if (host.bufferAhead() < MIN_BUFFER_S) this.nextAt = Math.max(this.nextAt, now + CLIMB_CALM_MS);
      if (this.probing) {
        if (!host.ready()) {
          this.drop();
          this.nextAt = now + CLIMB_RETRY_MS;
        }
        return;
      }
      if (now < this.nextAt || !host.ready() || host.remaining() < MIN_REMAINING_S) return;
      if (!climbTarget(host.capacityBps(), host.sourceBps(), current, this.originalAllowed)) return;
      const url = host.probeUrl();
      if (!url) return;
      const probing = new AbortController();
      this.probing = probing;
      void probeLink(url, host.sourceBps(), probing.signal).then((capacityBps) => {
        if (this.probing !== probing) return;
        this.probing = null;
        this.prepare(host, current, capacityBps);
      });
    } catch {
      /* la remontée n'est pas la lecture */
    }
  }

  private prepare(host: ClimbHost, current: LighterStep, capacityBps: number | null): void {
    try {
      this.nextAt = Date.now() + CLIMB_RETRY_MS;
      const target = climbTarget(capacityBps, host.sourceBps(), current, this.originalAllowed);
      if (capacityBps === null || !target || !host.ready() || host.currentStep() !== current) return;
      const startSeconds = host.position() + CLIMB_LEAD_S;
      const prewarm = startPrewarm({
        itemId: host.itemId,
        step: target.kind === "step" ? target.step : null,
        startSeconds,
        audioStreamIndex: host.audioStreamIndex(),
        maxBitrate: host.maxBitrate(),
      });
      this.prepared = { prewarm, target, capacityBps };
      host.note(`remontée préparée à ${Math.round(startSeconds)} s : ${targetText(target)} (lien à ${mbps(capacityBps)} Mb/s)`);
    } catch {
      /* rien */
    }
  }

  private follow(host: ClimbHost, now: number): void {
    const { prewarm, target, capacityBps } = this.prepared!;
    const giveUp = (why: string, retryMs = CLIMB_RETRY_MS) => {
      this.drop();
      this.nextAt = now + retryMs;
      host.note(`remontée abandonnée (${why})`);
    };
    if (prewarmGone(prewarm) || prewarm.state === "failed") return giveUp("préchauffage perdu");
    if (!host.ready()) return giveUp("lecture interrompue");
    if (target.kind === "original" && prewarm.data) {
      // L'original seulement s'il part copié par hls.js : une lecture directe ne mesure plus le lien, et ne
      // redescendrait pas ; un ré-encodage au plafond viserait 100 Mbit/s. Un palier haut les remplace.
      const info = prewarm.data.playbackInfo as { playMethod?: string } | undefined;
      if (prewarm.data.isDirectPlay || info?.playMethod !== "DirectStream") {
        this.originalAllowed = false;
        return giveUp("original non copiable", 0);
      }
    }
    const left = prewarm.startSeconds - host.position();
    if (left > CLIMB_LEAD_S + 2 || left < -2) return giveUp(left < 0 ? "pas prêt à temps" : "saut ailleurs");
    if (left > 0.5 || prewarm.state !== "ready") return;
    this.prepared = null;
    this.climbed = true;
    this.nextAt = now + this.wait;
    host.note(`remontée à ${Math.round(prewarm.startSeconds)} s : ${targetText(target)}`);
    host.climb(target, prewarm.startSeconds, capacityBps);
  }
}

function targetText(target: ClimbTarget): string {
  return target.kind === "original" ? "original" : `${mbps(target.step.targetBps)} Mb/s`;
}
