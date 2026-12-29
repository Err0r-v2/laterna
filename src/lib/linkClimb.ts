"use client";

// Le lien revenu, pendant une version allégée du lecteur serveur (DECISIONS.md §78, 28/12/2026) : le film revient de
// lui-même au lecteur natif, sur le fichier d'origine. Jusque-là, un creux de deux minutes laissait le reste du film
// en 480p : seule la lecture suivante remontait. À défaut, avec hls.js seulement, un meilleur palier.
//
//   lecture tranquille → sonde courte sur le vrai fichier → seconde sonde → retour (ou palier) préparé plus loin
//
// La sonde est nécessaire : un palier de 350 kbit/s arrive par petites rafales qui disent mal ce que le lien porterait,
// et Safari en HLS natif ne laisse rien mesurer du tout. Chaque passage est ici une coupure visible : d'où deux mesures
// et une attente qui double après chaque rechute. D'après la remontée d'Err0r-v2. Rien ici ne lève.

import type { PlaybackSession } from "@/components/PlaybackProvider";
import { cancelPrewarm, prewarmGone, startPrewarm, type Prewarm } from "@/lib/lighterPrewarm";
import { simulateRequestGate, simulateTransfer, simulatorActive } from "@/lib/linkSimulator";
import { NATIVE_ZONE_S, type NativeReady } from "@/lib/nativeWarmup";
import { isSlowLinkReason } from "@/lib/slowLink";
import { mbps, nextHeavier, type LighterStep } from "@/lib/slowLinkPolicy";
import type { StableTakeover } from "@/lib/useStableFallback";

/** Du début de la version allégée à la première sonde ; doublé par chaque rechute, dix minutes au plus. */
export const CLIMB_WAIT_MS = 60_000;
export const CLIMB_WAIT_MAX_MS = 600_000;
/** Un palier intermédiaire attend trois fois plus : il coûte une coupure et ne rend pas l'original. */
export const STEP_WAIT_FACTOR = 3;
/** Une version allégée revenue moins de dix minutes après une montée est une rechute. */
export const RELAPSE_MS = 600_000;
/** La marge sur le débit moyen de l'original : celle du retour de la bascule fluide (§210). */
export const ORIGINAL_SHARE = 1.3;
/** La seconde mesure, qui confirme la première : une seule peut tomber sur une embellie de quelques secondes. */
export const PROOF_GAP_MS = 10_000;
const PROOF_FRESH_MS = 60_000;
/** Après une sonde décevante, l'écart double : sur un lien resté faible, chacune prend du débit au film. */
export const PROBE_GAP_MS = 60_000;
const PROBE_GAP_MAX_MS = 600_000;
/** L'avance exigée pour sonder, et celle sous laquelle la sonde rend le lien au film. */
export const PROBE_AHEAD_S = 12;
export const PROBE_YIELD_S = 6;
/** Près de la fin, une coupure coûte plus qu'elle ne rapporte. */
const MIN_REMAINING_S = 120;
/** L'avance donnée à la préparation d'un palier, en secondes de film. */
export const CLIMB_LEAD_S = 15;
/** Celle du retour se calcule : le temps de lire le début de l'original au débit mesuré, dans ces bornes. */
const RETURN_LEAD_MIN_S = 5;
const RETURN_LEAD_MAX_S = 25;
/** L'en-tête et l'index d'abord ; au-delà, le lien n'est plus celui qu'on a mesuré. */
const HEADER_TIMEOUT_MS = 20_000;
/** Ce que le passage peut attendre sa préparation après la position visée : elle porte huit secondes de film. */
const RETURN_LATE_S = 4;

const PROBE_MS = 3_000;
const PROBE_TIMEOUT_MS = 6_000;
const PROBE_EARLY_MS = 1_000;
const PROBE_MIN_BYTES = 64 * 1024;
const PROBE_MAX_BYTES = 32 * 1024 * 1024;

/** Le motif du natif quand le spectateur change de piste pendant une version allégée : le natif n'a rien refusé. */
const AUDIO_WHILE_LIGHTER = "piste changée pendant une version allégée";

/**
 * Le lecteur natif a-t-il cédé ce film pour le lien seulement ? Refusé pour un codec ou un moteur, il referait son
 * échec à chaque retour, en boucle. Une diffusion n'y revient que par sa propre fin.
 */
export function nativeLeftForLink(input: {
  /** Le titre est dans `handedOver` : le natif y a renoncé pour toute la page. */
  refused: boolean;
  /** Le relais de cette lecture (`takeoverFor`), s'il y en a un. */
  takeover: StableTakeover | null;
  /** Après un rechargement, `handedOver` est perdu : la cause emportée en tient lieu. */
  carriedReason: string | null | undefined;
}): boolean {
  if (input.refused) return false;
  if (input.takeover) return input.takeover.lighter !== undefined && !input.takeover.cast && !input.takeover.videoH264Only;
  return !input.carriedReason || isSlowLinkReason(input.carriedReason) || input.carriedReason === AUDIO_WHILE_LIGHTER;
}

/** Ce que le spectateur entend et lit au moment du retour ; `nativeAudioTrack` : la même piste, en numéro du fichier. */
export interface ReturnTracks {
  audioStreamIndex: number | null;
  nativeAudioTrack?: number;
  subtitleStreamIndex: number | null;
}

/**
 * La même lecture, rendue au lecteur natif : à la seconde où elle en est, sur ses pistes, et sans rien de ce qui la
 * tenait au lecteur serveur. Le budget de rechargement repart aussi : sur WebKit, une rechute doit pouvoir recharger la
 * page (`shouldReloadDirect`), la seule façon d'y rouvrir du HLS.
 */
export function sessionBackToNative(
  session: PlaybackSession,
  at: number,
  tracks: ReturnTracks
): PlaybackSession {
  return {
    ...session,
    resumeAt: at,
    lighter: undefined,
    reloadedOnServer: undefined,
    fromReload: undefined,
    reloadAttempt: undefined,
    startPaused: undefined,
    initialAudioStreamIndex: tracks.audioStreamIndex ?? undefined,
    nativeAudioTrack: tracks.nativeAudioTrack,
    reloadCarry: { subtitleStreamIndex: tracks.subtitleStreamIndex },
  };
}

/**
 * Le débit du lien, lu sur un morceau du fichier d'origine : trois secondes et 32 Mo au plus. `null` : rien de sûr.
 * `uselessBelow` : au bout d'une seconde sous ce débit, la réponse est connue, le lien est rendu au film.
 */
export async function probeLink(
  url: string,
  options: { from: number; sourceBps: number; uselessBelow: number; signal: AbortSignal }
): Promise<number | null> {
  const abort = new AbortController();
  const stop = () => abort.abort();
  options.signal.addEventListener("abort", stop);
  const timer = setTimeout(stop, PROBE_TIMEOUT_MS);
  let first: number | null = null;
  let bytes = 0;
  let elapsed = 0;
  try {
    if (options.signal.aborted) return null;
    if (simulatorActive()) simulateRequestGate();
    // De quoi reconnaître une fois et demie l'original, pas plus : un forfait mobile n'a pas à payer le reste.
    const limit = Math.round(Math.min(PROBE_MAX_BYTES, Math.max(2_000_000, ((options.sourceBps * 1.5) / 8) * (PROBE_MS / 1000))));
    const from = Math.max(0, Math.floor(options.from));
    const res = await fetch(url, { headers: { Range: `bytes=${from}-${from + limit - 1}` }, cache: "no-store", signal: abort.signal });
    const reader = res.ok ? res.body?.getReader() : undefined;
    if (!reader) return null;
    try {
      while (bytes < limit && elapsed < PROBE_MS) {
        const { done, value } = await reader.read();
        if (done) break;
        if (simulatorActive()) await simulateTransfer(value.byteLength, performance.now(), abort.signal);
        const now = performance.now();
        // Le premier morceau attendait déjà quand la lecture commence : il ouvre la mesure, sans y compter.
        if (first === null) first = now;
        else bytes += value.byteLength;
        elapsed = now - first;
        if (elapsed >= PROBE_EARLY_MS && (bytes * 8000) / elapsed < options.uselessBelow) break;
      }
    } catch {
      // Interrompue par son délai : le silence compte dans la mesure, un lien qui se tait n'est pas un lien rapide.
      if (first !== null) elapsed = performance.now() - first;
    }
    void reader.cancel().catch(() => {});
    if (options.signal.aborted || bytes < PROBE_MIN_BYTES) return null;
    return (bytes * 8000) / Math.max(50, elapsed);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    options.signal.removeEventListener("abort", stop);
    abort.abort();
  }
}

/** Ce que la montée lit du lecteur, et les deux passages qu'elle lui demande. */
export interface ClimbHost {
  itemId: string;
  /** Une lecture tranquille : l'image avance, page visible, ni coupure, ni erreur, ni diffusion, rien en préparation. */
  ready(): boolean;
  position(): number;
  remaining(): number;
  ahead(): number;
  currentStep(): LighterStep | null;
  /** Le débit moyen du fichier d'origine. */
  sourceBps(): number | null;
  sourceUrl(): string | null;
  /** Le lecteur natif peut reprendre ce film. */
  mayReturn(): boolean;
  /** Un changement de palier se fait dans la page (hls.js) : Safari devrait la recharger. */
  mayStep(): boolean;
  audioStreamIndex(): number | undefined;
  note(what: string): void;
  /** Le début de l'original lu d'avance (`prepareNative`) ; `aim` fixe la position du passage, l'index une fois lu. */
  prepareReturn(aim: () => number, signal: AbortSignal): Promise<NativeReady | null>;
  returnToNative(ready: NativeReady): void;
  climbTo(step: LighterStep, at: number, capacityBps: number): void;
}

/**
 * Le dernier retour au natif, pour reconnaître une rechute. Hors du lecteur, qui est démonté par le retour ; et dans la
 * page suivante, puisque sur WebKit la rechute la recharge. Sans cela, l'attente repartait d'une minute à chaque fois.
 */
const MEMORY_KEY = "cine:link-climb";
type Memory = { itemId: string; at: number; wait: number };
let memory: Memory | null = null;

function remember(value: Memory | null): void {
  memory = value;
  try {
    if (value) sessionStorage.setItem(MEMORY_KEY, JSON.stringify(value));
    else sessionStorage.removeItem(MEMORY_KEY);
  } catch {
    /* la mémoire de la page suffit */
  }
}

function lastReturn(): Memory | null {
  if (memory) return memory;
  try {
    const raw = JSON.parse(sessionStorage.getItem(MEMORY_KEY) ?? "null") as Partial<Memory> | null;
    return raw && typeof raw.itemId === "string" && typeof raw.at === "number" && typeof raw.wait === "number" ? (raw as Memory) : null;
  } catch {
    return null;
  }
}

/** Pour les tests : la page vient d'être rechargée (`sessionStorage` reste), ou l'onglet est neuf (`all`). */
export function __forgetLinkClimb(all = true): void {
  if (all) remember(null);
  memory = null;
}

/** Un retour qui se prépare : où il aura lieu, et de quoi le refermer. */
type Return = { abort: AbortController; since: number; lead: number; at: number | null; ready: NativeReady | null };

type Target = { kind: "original" } | { kind: "step"; step: LighterStep };

/** Assez pour tout porter : sert à savoir s'il y a seulement quelque chose à gagner. */
const ANY_LINK_BPS = 1e9;

export class LinkClimb {
  private opened = false;
  private wait = CLIMB_WAIT_MS;
  private gap = PROBE_GAP_MS;
  private nextAt = 0;
  private changedAt = 0;
  private climbedAt: number | null = null;
  private proof: { bps: number; at: number } | null = null;
  private probing: AbortController | null = null;
  private prepared: { prewarm: Prewarm; step: LighterStep; bps: number } | null = null;
  private returning: Return | null = null;
  private count = 0;
  private readings: string[] = [];

  constructor(private readonly clock: () => number = () => Date.now()) {}

  /** Les sondes de la séance, pour son bilan : leur nombre et les huit dernières, en Mb/s. */
  summary(): string | null {
    return this.count === 0 ? null : `${this.count} : ${this.readings.join(", ")}`;
  }

  /** Une bascule vers le bas. Peu après une montée, la suivante attend deux fois plus. */
  descended(): void {
    const now = this.clock();
    this.drop();
    if (this.climbedAt !== null && now - this.climbedAt < RELAPSE_MS) this.wait = Math.min(CLIMB_WAIT_MAX_MS, this.wait * 2);
    this.climbedAt = null;
    this.rest(now);
  }

  /** Un autre titre, ou le lecteur se ferme. */
  reset(): void {
    this.drop();
    this.opened = false;
    this.climbedAt = null;
    this.count = 0;
    this.readings = [];
  }

  /** Ce qui se prépare ne servira pas : la sonde et la lecture d'avance s'arrêtent, le palier est refermé chez Jellyfin. */
  drop(): void {
    this.returning?.abort.abort();
    this.returning = null;
    this.probing?.abort();
    this.probing = null;
    this.proof = null;
    if (this.prepared) cancelPrewarm(this.prepared.prewarm);
    this.prepared = null;
  }

  /** Chaque seconde d'une version allégée. */
  tick(host: ClimbHost): void {
    try {
      const now = this.clock();
      const current = host.currentStep();
      if (!current) return this.drop();
      if (!this.opened) this.open(host.itemId, now);
      if (this.prepared) return this.follow(host, now);
      if (this.returning) return this.followReturn(host, this.returning, now);
      if (this.probing) {
        if (host.ready() && host.ahead() >= PROBE_YIELD_S) return;
        this.drop();
        this.nextAt = now + PROBE_GAP_MS;
        return;
      }
      if (now < this.nextAt || !host.ready() || host.ahead() < PROBE_AHEAD_S || host.remaining() < MIN_REMAINING_S) return;
      const url = host.sourceUrl();
      const sourceBps = host.sourceBps();
      if (!url || sourceBps === null || !this.target(host, current, ANY_LINK_BPS, now)) return;
      const probing = new AbortController();
      this.probing = probing;
      const original = host.mayReturn() ? ORIGINAL_SHARE * sourceBps : Infinity;
      const step = host.mayStep() ? current.targetBps : Infinity;
      void probeLink(url, {
        // Là où le film en est : le début du fichier peut dormir dans un cache. Un peu avant, le débit moyen est une moyenne.
        from: (sourceBps / 8) * host.position() * 0.95,
        sourceBps,
        uselessBelow: Math.min(original, step) / 2,
        signal: probing.signal,
      }).then((bps) => {
        if (this.probing !== probing) return;
        this.probing = null;
        this.measured(host, current, bps);
      });
    } catch {
      /* la montée n'est pas la lecture */
    }
  }

  private open(itemId: string, now: number): void {
    this.opened = true;
    const last = lastReturn();
    const relapse = last !== null && last.itemId === itemId && now >= last.at && now - last.at < RELAPSE_MS;
    this.wait = relapse ? Math.min(CLIMB_WAIT_MAX_MS, last.wait * 2) : CLIMB_WAIT_MS;
    this.rest(now);
  }

  private rest(now: number): void {
    this.changedAt = now;
    this.gap = PROBE_GAP_MS;
    this.nextAt = now + this.wait;
  }

  private backOff(now: number): void {
    this.nextAt = now + this.gap;
    this.gap = Math.min(PROBE_GAP_MAX_MS, this.gap * 2);
  }

  /** Ce qu'un lien de ce débit porterait de mieux, ou `null` : rien qui vaille la coupure. */
  private target(host: ClimbHost, current: LighterStep, bps: number, now: number): Target | null {
    const sourceBps = host.sourceBps();
    if (sourceBps !== null && host.mayReturn() && bps >= ORIGINAL_SHARE * sourceBps) return { kind: "original" };
    if (!host.mayStep() || now - this.changedAt < this.wait * STEP_WAIT_FACTOR) return null;
    const step = nextHeavier(bps, sourceBps, current);
    return step ? { kind: "step", step } : null;
  }

  private measured(host: ClimbHost, current: LighterStep, bps: number | null): void {
    try {
      const now = this.clock();
      this.count += 1;
      this.readings = [...this.readings, mbps(bps)].slice(-8);
      const earlier = this.proof !== null && now - this.proof.at < PROOF_FRESH_MS ? this.proof : null;
      const sure = bps === null ? null : Math.min(bps, earlier?.bps ?? bps);
      const target = sure === null || host.currentStep() !== current ? null : this.target(host, current, sure, now);
      if (sure === null || bps === null || !target) {
        this.proof = null;
        this.backOff(now);
        return;
      }
      if (!earlier) {
        this.proof = { bps, at: now };
        this.nextAt = now + PROOF_GAP_MS;
        return;
      }
      this.proof = null;
      // Un saut, une pause ou une attente depuis la sonde : la preuve se refait.
      if (!host.ready()) {
        this.nextAt = now + PROOF_GAP_MS;
        return;
      }
      if (target.kind === "original") {
        this.prepareReturn(host, sure, now);
        return;
      }
      const startSeconds = host.position() + CLIMB_LEAD_S;
      const prewarm = startPrewarm({ itemId: host.itemId, step: target.step, startSeconds, audioStreamIndex: host.audioStreamIndex() });
      this.prepared = { prewarm, step: target.step, bps: sure };
      host.note(`montée préparée à ${Math.round(startSeconds)} s : ${mbps(target.step.targetBps)} Mb/s (${mbps(sure)} mesurés)`);
    } catch {
      /* rien */
    }
  }

  /** Le natif ouvert à froid laissait 7,5 s sans image : le début de l'original se lit d'abord, pendant que ceci joue. */
  private prepareReturn(host: ClimbHost, sure: number, now: number): void {
    // Un groupe d'images d'avance (quatre secondes environ) en plus de la zone, un tiers de marge, et le temps de décider.
    const reading = ((NATIVE_ZONE_S + 4) * (host.sourceBps() ?? sure) * 1.3) / sure;
    const lead = Math.min(RETURN_LEAD_MAX_S, Math.max(RETURN_LEAD_MIN_S, Math.ceil(reading) + 3));
    const plan: Return = { abort: new AbortController(), since: now, lead, at: null, ready: null };
    this.returning = plan;
    host.note(`retour préparé (${mbps(sure)}/${mbps(host.sourceBps())})`);
    void host
      .prepareReturn(() => (plan.at = host.position() + lead), plan.abort.signal)
      .catch(() => null)
      .then((ready) => {
        if (this.returning !== plan) return;
        if (ready) plan.ready = ready;
        else this.abandonReturn(host, "lecture impossible");
      });
  }

  private abandonReturn(host: ClimbHost, why: string): void {
    this.drop();
    // Chaque essai a lu jusqu'à 24 Mo : comme une sonde décevante, le suivant s'éloigne.
    this.backOff(this.clock());
    host.note(`retour abandonné (${why})`);
  }

  private followReturn(host: ClimbHost, plan: Return, now: number): void {
    if (!host.ready() || !host.mayReturn()) return this.abandonReturn(host, "lecture interrompue");
    if (host.ahead() < PROBE_YIELD_S) return this.abandonReturn(host, "avance courte");
    if (plan.at === null) return now - plan.since > HEADER_TIMEOUT_MS ? this.abandonReturn(host, "en-tête trop long") : undefined;
    const left = plan.at - host.position();
    if (left > plan.lead + 2 || left < -RETURN_LATE_S) return this.abandonReturn(host, plan.ready || left > 0 ? "saut ailleurs" : "pas prêt à temps");
    if (left > 0.5 || !plan.ready) return;
    this.returning = null;
    remember({ itemId: host.itemId, at: now, wait: this.wait });
    this.rest(now);
    host.note(`retour au lecteur natif à ${Math.round(host.position())} s`);
    host.returnToNative(plan.ready);
  }

  private follow(host: ClimbHost, now: number): void {
    const { prewarm, step, bps } = this.prepared!;
    const giveUp = (why: string) => {
      this.drop();
      this.nextAt = now + PROBE_GAP_MS;
      host.note(`montée abandonnée (${why})`);
    };
    if (prewarmGone(prewarm) || prewarm.state === "failed") return giveUp("préparation perdue");
    if (!host.ready()) return giveUp("lecture interrompue");
    const left = prewarm.startSeconds - host.position();
    if (left > CLIMB_LEAD_S + 2 || left < -2) return giveUp(left < 0 ? "pas prête à temps" : "saut ailleurs");
    if (left > 0.5 || prewarm.state !== "ready") return;
    this.prepared = null;
    this.climbedAt = now;
    this.rest(now);
    host.climbTo(step, prewarm.startSeconds, bps);
  }
}
