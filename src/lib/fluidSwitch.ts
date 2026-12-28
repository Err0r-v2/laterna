"use client";

import {
  FluidPolicy,
  TrialPolicy,
  STAGE_ABORT_LEAD_S,
  STALLED_LEAD_S,
  STAGE_LIMIT_S,
  STAGE_NEAR,
  STAGE_MAX_BYTES,
  STAGE_SECONDS,
  URGENT_EMPTY_IN_S,
  overtaken,
  readLink,
  type FluidAction,
  type LinkReading,
  type Prepared,
} from "@/lib/fluidPolicy";
import { mbps, nextLighter, type LighterStep, type SlowLog } from "@/lib/slowLinkPolicy";
import type { LinkMeasure } from "@/lib/slowLink";
import { NetworkUnavailable } from "@/lib/webcodecs/byteSource";
import { RELOAD_LEAD_S } from "@/lib/webcodecs/dualReader";
import { LightSession } from "@/lib/webcodecs/lightSession";
import type { RemuxPlayback } from "@/lib/webcodecs/remuxPlayback";
import { isWebKit } from "@/lib/webkitEngine";

/**
 * La bascule fluide (DECISIONS.md §210) : pendant que le film joue, elle prépare une version allégée quand l'avance fond,
 * y passe au dernier moment dans le même lecteur, puis revient à l'original quand le lien le porte de nouveau.
 *
 * Elle ne remplace pas la bascule d'avant (§78, §209) : dès qu'elle ne peut rien — négociation refusée, codec que ce
 * navigateur ne prend pas, raccord impossible —, elle s'efface (`usable` faux) et l'autre reprend la main.
 */

const TICK_MS = 500;
const MEASURE_MS = 15_000;
const RECENT_MS = 4_000;
const AWAITED_MS = 2_000;
/** La négociation et le premier segment : au-delà, la préparation est perdue. */
const PREPARE_LIMIT_MS = 45_000;
/** Un lien muet ne dit rien de la demande : elle est refaite, sans compter ce temps ni l'échec. */
const ASK_AGAIN_MS = 1_000;
const ASK_LIMIT_MS = 20_000;
/** Deux échecs, et la bascule d'avant reprend la main jusqu'à la fin du film. */
const MAX_FAILURES = 2;
/** Un raccord demandé et jamais posé : le segment n'est pas venu. */
const JOIN_LIMIT_MS = 20_000;

/** Une version allégée ouverte chez Jellyfin, et de quoi l'y arrêter. */
export interface Negotiated {
  manifestUrl: string;
  stop: () => void;
}

export interface FluidHost {
  /** Demande cette version à Jellyfin. La seule chose que chaque installation fait à sa façon ; lève si elle ne l'a pas. */
  negotiate(step: LighterStep, at: number, sound: { codec: string; copied: boolean } | null, signal: AbortSignal): Promise<Negotiated>;
  playback(): RemuxPlayback | null;
  video(): HTMLVideoElement | null;
  needBps(): number | null;
  measure(windowMs: number): LinkMeasure | null;
  /** L'essai du labo : les passages se font à l'heure dite, pas au débit (`fluidTrial.ts`). */
  trial?: boolean;
  /** « Automatique », et la version allégée permise à ce compte. */
  allowed(): boolean;
  /** Une coupure, une erreur à l'écran, une page cachée : rien à décider. */
  blocked(): boolean;
  /** Des tentatives échouent : rien à préparer, mais ce qui est prêt peut servir. */
  unstable(): boolean;
  log(): SlowLog;
  trace(text: string): void;
  report(fields: Record<string, unknown>): void;
  changed(state: FluidState): void;
}

export type FluidState = "original" | "light";

/** Ce que le panneau technique montre de la bascule, lu à chaque tour : ce qui est à l'écran, ce qui arrive, ce qui suit. */
export interface FluidLive {
  /** La version allégée **à l'écran** ; `null` : l'original. */
  shown: {
    step: LighterStep;
    /** Où elle a commencé (horloge du lecteur). */
    at: number | null;
    videoCodec: string;
    audioCodec: string | null;
    width: number | null;
    height: number | null;
    /** Son débit réel, mesuré sur les segments reçus ; le débit demandé tant qu'aucun n'est là. */
    bps: number;
  } | null;
  /** Ce que le lien porte en ce moment, avant même que cela se voie ; `null` : l'original. */
  loading: { step: LighterStep; bps: number } | null;
  next: FluidNext | null;
  /** Jellyfin encode pour cette lecture, à l'écran ou d'avance. */
  encoding: boolean;
}
export type FluidNext =
  | { kind: "preparing" | "ready"; bps: number }
  /** Déjà raccordé : l'image change à cette position. `bps` nul : l'original. */
  | { kind: "coming"; bps: number | null; at: number }
  | { kind: "trying" };

/**
 * Cette version ne conviendra jamais à ce lecteur : inutile de la redemander. La bascule fluide s'efface aussitôt, et l'autre
 * (§78) prend la main. Comptée comme un échec ordinaire, elle était redemandée une minute après, le film arrêté.
 */
export class LightUnfit extends Error {}

interface Opened {
  /** Où l'encodeur est parti. Un segment d'avant l'oblige à repartir, quelques secondes de plus. */
  from: number;
  step: LighterStep;
  session: LightSession;
  stop: () => void;
}

interface Preparation {
  step: LighterStep;
  state: Exclude<Prepared, "none">;
  opened: Opened | null;
  startedAt: number;
  readyMs: number | null;
  cancelled: boolean;
  /** Son segment ne passait pas à temps : une plus légère a pris sa place, elle ne la reprend que si celle-ci échoue. */
  overtaken?: boolean;
}

export class FluidSwitch {
  private policy: FluidPolicy | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private preparation: Preparation | null = null;
  private spare: Preparation | null = null;
  private playing: Opened | null = null;
  private busy = false;
  private failures = 0;
  private closed = false;
  private lastHead = 0;
  /** Le segment d'un rechargement se charge : l'original lui laisse le lien jusqu'à la décision suivante. */
  private holding = false;
  /** Bascules, retours, essais ratés — au bilan de la séance. */
  readonly counts = { down: 0, up: 0, tries: 0, cancelled: 0, reloads: 0 };
  /** Le palier de chaque version ouverte, et où elle a commencé : l'image d'avant peut encore être à l'écran. */
  private readonly known = new WeakMap<LightSession, { step: LighterStep; at: number | null }>();
  /** L'original se lit à côté, pour y revenir. */
  private trying = false;
  private lightSince: number | null = null;
  private lightMs = 0;
  worstJoinMs = 0;

  constructor(private readonly host: FluidHost) {}

  start(): void {
    this.timer ??= setInterval(() => this.tick(), TICK_MS);
  }

  get state(): FluidState {
    return this.playing ? "light" : "original";
  }
  /** Le palier qui joue, ou `null`. */
  get step(): LighterStep | null {
    return this.playing?.step ?? null;
  }
  /** Pour le panneau technique. */
  live(): FluidLive {
    const fluid = this.host.playback()?.fluid ?? null;
    const video = this.host.video();
    const { playing, preparation } = this;
    const onScreen = fluid?.onScreen ?? null;
    const known = onScreen ? this.known.get(onScreen) : undefined;
    let next: FluidNext | null = null;
    if (fluid && onScreen !== (playing?.session ?? null)) {
      const at = fluid.lastJoin?.joinAt ?? null;
      // Accepté mais pas encore posé : la position du raccord d'avant ne dirait rien.
      if (at !== null && at > (video?.currentTime ?? 0)) next = { kind: "coming", bps: playing?.step.targetBps ?? null, at };
    } else if (this.trying) next = { kind: "trying" };
    else if (preparation?.state === "running") next = { kind: "preparing", bps: preparation.step.targetBps };
    else if (preparation?.state === "ready") next = { kind: "ready", bps: preparation.step.targetBps };
    return {
      shown:
        onScreen && known
          ? {
              ...known,
              videoCodec: onScreen.video.codec,
              audioCodec: onScreen.audio?.codec ?? null,
              width: video?.videoWidth || null,
              height: video?.videoHeight || null,
              bps: onScreen.mediaBps ?? known.step.targetBps,
            }
          : null,
      loading: playing ? { step: playing.step, bps: playing.session.mediaBps ?? playing.step.targetBps } : null,
      next,
      encoding: playing !== null || preparation?.state === "running" || preparation?.state === "ready",
    };
  }
  /** Sait-elle encore agir ici ? Sinon la bascule d'avant garde ses règles. */
  get usable(): boolean {
    return !this.closed && this.failures < MAX_FAILURES && this.host.allowed() && this.host.playback()?.fluid !== null;
  }

  private linkBps(): number | null {
    return readLink(this.host.measure(MEASURE_MS), null).bps;
  }
  private link(): LinkReading {
    const reading = readLink(this.host.measure(MEASURE_MS), this.host.measure(RECENT_MS));
    // Tampon plein, l'original ne demande rien : ce n'est pas le lien qui se tait. Pris pour lui, chaque retour à l'original
    // en préparait une autre cinq secondes après (28/12/2026).
    return { ...reading, quiet: reading.quiet && (this.host.playback()?.fluid?.awaitedMs ?? 0) >= AWAITED_MS };
  }
  /** Le débit sur lequel choisir une version : rien d'arrivé, rien de promis, donc la plus légère. */
  private stepBps(): number | null {
    const { bps, quiet } = this.link();
    return quiet && this.policy?.settled ? null : bps;
  }

  /** Pendant une version allégée : ce que ses segments ont montré, s'ils ont montré mieux. */
  private lightLinkBps(): number | null {
    const [measured, best] = [this.linkBps(), this.playing?.session.bestBps ?? null];
    return measured === null || best === null ? (measured ?? best) : Math.max(measured, best);
  }

  private tick(): void {
    try {
      const { host } = this;
      const fluid = host.playback()?.fluid;
      const video = host.video();
      const needBps = host.needBps();
      if (this.closed || this.busy || !fluid || !video || !needBps || host.blocked()) return;
      this.policy ??= host.trial ? new TrialPolicy(needBps) : new FluidPolicy(needBps);
      if (!host.allowed()) {
        this.cancel("qualité Originale");
        if (this.playing && video.currentTime > 0) void this.goBack("qualité Originale");
        return;
      }
      // Un saut ne remet rien à zéro : le lien, lui, n'a pas changé de place.
      this.lastHead = video.currentTime;
      // Une version allégée joue : ses échecs à en trouver une plus légère n'interdisent pas le retour à l'original.
      if (video.paused || (!this.playing && this.failures >= MAX_FAILURES)) return;
      const { preparation } = this;
      const unstable = host.unstable();
      if (unstable && preparation?.state === "ready") {
        if (fluid.leadS <= STALLED_LEAD_S) void this.goLight(true);
        return;
      }
      if (preparation?.state === "failed") {
        this.preparation = null;
        this.backToSpare();
      }
      const link = this.link();
      // L'original est chargé jusqu'au bout : l'avance fond parce que le film finit.
      if (!this.playing && video.duration - video.currentTime - fluid.leadS < 1) return;
      const tick = {
        now: performance.now() / 1000,
        leadS: fluid.leadS,
        linkBps: this.playing ? this.lightLinkBps() : this.linkBps(),
        lowBps: link.bps,
        quiet: link.quiet,
        idle: fluid.awaitedMs === 0,
        prepared: this.preparation?.state ?? ("none" as const),
        spare: this.spare !== null && !this.spare.overtaken,
        lightBps: (this.preparation?.step ?? this.playing?.step)?.targetBps ?? null,
      };
      const action: FluidAction = this.playing ? this.policy.light({ ...tick, lightBps: this.playing.step.targetBps }) : this.policy.original(tick);
      if (this.holding && action !== "switch" && action !== "reload") {
        this.holding = false;
        fluid.yieldLink(false);
      }
      // Pendant une coupure, une seule chose a un sens : demander tout de suite ce qui repartira le premier.
      if (unstable && (action !== "prepare" || this.playing)) return;
      if (video.seeking && action !== "prepare" && action !== "reload") return;
      switch (action) {
        case "prepare":
        case "lower":
          return this.prepare(host.trial ? needBps / 2 : this.playing ? tick.linkBps : this.stepBps(), needBps);
        case "spare":
          this.backToSpare();
          return void this.goLight(false);
        case "cancel":
          this.counts.cancelled += 1;
          return this.cancel("le lien s'est remis");
        case "switch":
          return void this.goLight(false);
        case "reload":
          return void this.goLight(true);
        case "stage":
          return void this.goBack(`lien à ${mbps(tick.linkBps)} pour ${mbps(needBps)}`);
      }
    } catch (error) {
      this.host.trace(`bascule fluide : ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  // ——— préparer ———

  private prepare(linkBps: number | null, needBps: number): void {
    const ready = this.preparation?.state === "ready" ? this.preparation : null;
    if (this.preparation && !ready) return;
    const step = nextLighter(linkBps, needBps, ready?.step ?? this.playing?.step);
    if (!step) return;
    this.spare = ready;
    const preparation: Preparation = { step, state: "running", opened: null, startedAt: performance.now(), readyMs: null, cancelled: false };
    this.preparation = preparation;
    this.host.log().note(`allégée préparée d'avance à ${Math.round(this.lastHead)} s : ${mbps(step.targetBps)} Mb/s (${mbps(linkBps)}/${mbps(needBps)})`);
    let waitedMs = 0;
    const limit = setInterval(() => {
      if (!this.silent()) waitedMs += ASK_AGAIN_MS;
      if (waitedMs >= PREPARE_LIMIT_MS) this.failed(preparation, "trop long");
    }, ASK_AGAIN_MS);
    const fluid = this.host.playback()?.fluid;
    // La lecture en avance se tait le temps de la négociation : elle tenait les six connexions d'un serveur en HTTP/1.1,
    // et la demande n'est jamais partie (mesuré le 28/12/2026). L'original continue, un morceau à la fois.
    // Pendant une coupure, elle est même coupée : au retour, ses six morceaux prenaient le lien à chaque étape de la demande.
    // Avance courte sur un lien tombé : de même, elle serait vide avant que ces morceaux servent.
    const short = (fluid?.leadS ?? Infinity) <= URGENT_EMPTY_IN_S;
    const fell = this.policy?.settled === true && (linkBps === null || (short && linkBps < needBps));
    if (!this.playing) fluid?.yieldLink(true, fell || this.silent());
    void this.insist(preparation)
      .then((opened) => {
        if (preparation.cancelled || this.closed || preparation.state === "failed") return opened.stop();
        preparation.opened = opened;
        preparation.state = "ready";
        this.dropSpare();
        preparation.readyMs = Math.round(performance.now() - preparation.startedAt);
        this.host.trace(`version allégée prête en ${preparation.readyMs} ms (${opened.session.video.mime}, ${opened.session.audio?.mime ?? "sans son"})`);
      })
      .catch((error: unknown) => {
        this.failed(preparation, error instanceof Error ? error.message : String(error));
        // Une version déjà prête, elle, convient toujours.
        if (error instanceof LightUnfit && !preparation.cancelled && !this.spare) this.failures = MAX_FAILURES;
      })
      .finally(() => {
        clearInterval(limit);
        if (!this.playing) fluid?.yieldLink(false);
        // L'avance courte n'attend pas le tour suivant.
        if (preparation.state === "ready") this.tick();
      });
  }

  private backToSpare(): void {
    if (!this.spare) return;
    if (this.preparation) {
      this.preparation.cancelled = true;
      this.preparation.opened?.stop();
    }
    this.preparation = this.spare;
    this.spare = null;
  }
  private dropSpare(): void {
    this.spare?.opened?.stop();
    this.spare = null;
  }

  private failed(preparation: Preparation, why: string): void {
    if (preparation.cancelled || preparation.state !== "running") return;
    preparation.state = "failed";
    this.failures += 1;
    this.policy?.prepareFailed(performance.now() / 1000);
    this.host.log().note(`préparation allégée en échec (${why.slice(0, 80)})`);
  }

  /** Rien n'arrive : tentatives en échec, ou trop peu reçu pour mesurer quoi que ce soit. */
  private silent(): boolean {
    return this.host.unstable() || this.linkBps() === null;
  }

  private async insist(preparation: Preparation): Promise<Opened> {
    for (;;) {
      try {
        return await this.open(preparation.step);
      } catch (error) {
        const network = error instanceof NetworkUnavailable || error instanceof TypeError || (error instanceof DOMException && error.name === "TimeoutError");
        if (!network || !this.silent() || preparation.cancelled || preparation.state !== "running" || this.closed) throw error;
        await new Promise((resolve) => setTimeout(resolve, ASK_AGAIN_MS));
      }
    }
  }

  private async open(step: LighterStep): Promise<Opened> {
    const { host } = this;
    const fluid = host.playback()?.fluid;
    if (!fluid) throw new Error("lecteur parti");
    // Là où la version allégée commencera : au bout de ce qui est déjà là. L'encodeur part de cet endroit.
    const at = fluid.joinTargetS;
    const sound = soundAsked(fluid.sound);
    const { manifestUrl, stop } = await host.negotiate(step, at, sound, AbortSignal.timeout(this.silent() ? ASK_LIMIT_MS : PREPARE_LIMIT_MS));
    let session: LightSession;
    try {
      session = await LightSession.open(manifestUrl, at, { peek: true });
    } catch (error) {
      stop();
      throw error;
    }
    this.known.set(session, { step, at: null });
    const opened: Opened = {
      from: at,
      step,
      session,
      stop: () => {
        session.close();
        stop();
      },
    };
    const refusal = refusalOf(session, fluid.sound);
    if (refusal) {
      opened.stop();
      throw new LightUnfit(refusal);
    }
    return opened;
  }

  private cancel(why: string): void {
    this.dropSpare();
    if (this.holding && !this.playing) this.host.playback()?.fluid?.yieldLink(false);
    this.holding = false;
    const { preparation } = this;
    if (!preparation) return;
    preparation.cancelled = true;
    preparation.opened?.stop();
    this.preparation = null;
    this.host.log().note(`préparation allégée rendue (${why})`);
  }

  // ——— basculer ———

  /** Un blocage visible, ou un saut sans image : si une version allégée est prête, elle est prise tout de suite. */
  urgent(): boolean {
    if (!this.usable) return false;
    if (this.busy || this.preparation?.state === "running") return true;
    if (this.preparation?.state === "ready") {
      void this.goLight(true);
      return true;
    }
    if (this.playing) return true;
    const needBps = this.host.needBps();
    if (!needBps) return false;
    // Rien de prêt : la préparation part maintenant, et le tour qui la trouve prête sans avance recharge la position.
    this.prepare(this.stepBps(), needBps);
    return this.preparation !== null;
  }

  private async goLight(reload: boolean): Promise<void> {
    const preparation = this.preparation;
    const opened = preparation?.opened;
    const fluid = this.host.playback()?.fluid;
    if (this.busy || !preparation || !opened || !fluid) return;
    this.busy = true;
    this.holding = false;
    const before = this.playing;
    const from = fluid.leadS;
    let loadMs: number | null = null;
    /** Le débit sur lequel préparer plus léger, le segment d'ici ne passant pas. */
    let lowerBps: number | null = null;
    if (!before) fluid.yieldLink(true, true);
    try {
      // Le segment du raccord d'abord : tant qu'il n'est pas là, l'original continue de jouer et de se charger.
      if (!reload) {
        const index = fluid.joinIndex(opened.session);
        // Une image clé allégée trop loin ou trop près : le tour suivant regardera de nouveau, l'avance fond.
        if (index === null) {
          if (from > RELOAD_LEAD_S) {
            fluid.warmReload(opened.session);
            this.holding = true;
            return;
          }
          reload = true;
        } else {
          const askedAt = performance.now();
          // Sans limite : le segment a ses propres essais. Une coupure de vingt-cinq secondes faisait jeter ici une version
          // prête, au moment où elle seule pouvait repartir (28/12/2026).
          lowerBps = await this.overtakenBy(preparation, opened, index);
          if (lowerBps !== null) return;
          loadMs = Math.round(performance.now() - askedAt);
          this.host.log().note(`segment allégé de ${Math.round(opened.session.segments[index].at)} s en ${(loadMs / 1000).toFixed(1)} s (encodé depuis ${Math.round(opened.from)} s)`);
        }
      }
      if (this.closed || preparation.cancelled || this.host.playback()?.fluid !== fluid) return;
      // L'avance s'est vidée pendant l'attente : plus rien à raccorder, la position est rechargée.
      reload ||= fluid.leadS <= STALLED_LEAD_S;
      const joined = await this.joined(fluid, () => fluid.toLight(opened.session, reload), () => {
        this.playing = opened;
        this.preparation = null;
        before?.stop();
        // Fermé pendant l'attente : personne d'autre n'arrêterait cet encodage.
        if (this.closed) opened.stop();
      });
      if (!joined) {
        // Refusée au moment de passer (un saut, une coupure) : la préparation reste, elle resservira.
        return;
      }
      this.known.set(opened.session, { step: opened.step, at: fluid.lastJoin?.joinAt ?? null });
      this.policy?.switchedToLight(performance.now() / 1000);
      this.counts.down += 1;
      if (reload) this.counts.reloads += 1;
      this.lightSince ??= performance.now();
      this.failures = 0;
      this.host.changed("light");
      this.note(reload ? "rechargée" : "allégée", opened.step, from, preparation.readyMs);
    } catch (error) {
      this.failures += 1;
      this.host.log().note(`bascule fluide impossible (${(error instanceof Error ? error.message : String(error)).slice(0, 80)})`);
      if (this.preparation === preparation && this.playing !== opened) this.cancel("raccord impossible");
    } finally {
      if (!this.playing && !this.holding) fluid.yieldLink(false);
      this.busy = false;
      const needBps = this.host.needBps();
      if (lowerBps !== null && needBps && !this.closed && this.preparation === preparation) this.prepare(lowerBps, needBps);
    }
  }

  /**
   * Attend le segment du raccord. Rend un débit s'il ne passera pas à temps et qu'une version plus légère arriverait avant : le
   * lien a continué de tomber, et l'attente n'avait pas de fin (28/12/2026). `null` : le segment est là.
   */
  private async overtakenBy(preparation: Preparation, opened: Opened, index: number): Promise<number | null> {
    const { session, step } = opened;
    const began = performance.now();
    const arrived = session.bytes(index).then(() => true);
    for (;;) {
      if (await Promise.race([arrived, new Promise<false>((resolve) => setTimeout(() => resolve(false), TICK_MS))])) return null;
      if (preparation.overtaken || preparation.cancelled || this.closed || this.host.unstable()) continue;
      const { bps, quiet } = this.link();
      const lower = nextLighter(bps, this.host.needBps(), step);
      const waitedS = (performance.now() - began) / 1000;
      if (quiet || !overtaken(bps, session.segments[index].duration, step.targetBps, lower?.targetBps ?? null, waitedS)) continue;
      preparation.overtaken = true;
      // Il prendrait le lien à celle qui le remplace.
      arrived.catch(() => {});
      session.abandon();
      this.host.log().note(`segment allégé trop lourd (${mbps(step.targetBps)} Mb/s pour ${mbps(bps)})`);
      return bps;
    }
  }

  /** Lit l'original à côté ; s'il arrive nettement plus vite qu'il ne se joue, y revient. */
  private async goBack(why: string): Promise<void> {
    const fluid = this.host.playback()?.fluid;
    const video = this.host.video();
    if (this.busy || !fluid || !video || !this.playing) return;
    this.busy = true;
    const forced = !this.host.allowed() || this.host.trial === true;
    this.trying = true;
    this.counts.tries += 1;
    const began = performance.now();
    const tookS = () => (performance.now() - began) / 1000;
    let read = 0;
    let first: { seconds: number; tookS: number } | null = null;
    const watch = setInterval(() => {
      if (this.closed || video.seeking || (!forced && (fluid.leadS < STAGE_ABORT_LEAD_S || tookS() > STAGE_LIMIT_S))) fluid.cancelStage();
    }, 250);
    try {
      const enough = await fluid
        .stage((seconds, bytes) => {
          read = seconds;
          first ??= { seconds, tookS: tookS() };
          return seconds >= STAGE_SECONDS || bytes >= STAGE_MAX_BYTES;
        })
        .catch(() => false);
      const stageS = tookS();
      if (!enough || this.closed || (!forced && !FluidPolicy.carries(read, stageS, first))) {
        fluid.cancelStage();
        this.policy?.stageFailed(performance.now() / 1000, read >= STAGE_NEAR * stageS || this.silent());
        this.host.log().note(`retour à l'original remis (${read.toFixed(1)} s lues en ${stageS.toFixed(1)} s, ${why})`);
        return;
      }
      const from = fluid.leadS;
      // L'image clé préparée est devant : la version allégée joue jusqu'à elle.
      const until = performance.now() + JOIN_LIMIT_MS;
      let joined = false;
      while (!joined && !this.closed && performance.now() < until && fluid.stageAhead) {
        joined = await this.joined(fluid, () => fluid.toOriginal(), () => {
          this.playing?.stop();
          this.playing = null;
        });
        if (!joined) await new Promise((resolve) => setTimeout(resolve, 200));
      }
      if (!joined) {
        fluid.cancelStage();
        this.policy?.stageFailed(performance.now() / 1000);
        this.host.log().note("retour à l'original manqué");
        return;
      }
      this.policy?.switchedToOriginal(performance.now() / 1000);
      this.counts.up += 1;
      if (this.lightSince !== null) this.lightMs += performance.now() - this.lightSince;
      this.lightSince = null;
      this.host.changed("original");
      this.note("originale", null, from, Math.round(stageS * 1000));
    } catch (error) {
      this.host.log().note(`retour à l'original impossible (${(error instanceof Error ? error.message : String(error)).slice(0, 80)})`);
      this.policy?.stageFailed(performance.now() / 1000);
    } finally {
      clearInterval(watch);
      this.trying = false;
      this.busy = false;
    }
  }

  /**
   * Le changement est accepté, puis posé par le segment suivant. Dès qu'il est accepté, le lecteur lit la nouvelle source :
   * il n'y a plus de retour en arrière, même si ce segment tarde. L'avoir cru fermait la version allégée sous le lecteur, et
   * le film partait au lecteur serveur (3 Mb/s après une coupure, 28/12/2026). Un segment qui ne vient jamais est l'affaire
   * de `MseSource`, comme pour l'original.
   */
  private async joined(fluid: NonNullable<RemuxPlayback["fluid"]>, change: () => Promise<boolean>, accepted: () => void): Promise<boolean> {
    const joins = fluid.joins;
    if (!(await change())) return false;
    accepted();
    const until = performance.now() + JOIN_LIMIT_MS;
    while (fluid.joins === joins && !this.closed && !fluid.gone && performance.now() < until) await new Promise((resolve) => setTimeout(resolve, 50));
    this.worstJoinMs = Math.max(this.worstJoinMs, fluid.lastJoin?.tookMs ?? 0);
    return true;
  }

  private note(to: string, step: LighterStep | null, leadS: number, readyMs: number | null): void {
    const { host } = this;
    const join = host.playback()?.fluid?.lastJoin ?? null;
    host.log().note(`source ${to}${step ? ` ${mbps(step.targetBps)} Mb/s` : ""} à ${Math.round(join?.joinAt ?? this.lastHead)} s, ${leadS.toFixed(1)} s d'avance`);
    host.report({
      to: step ? "light" : "original",
      ...(step ? { lighterMbps: Math.round(step.targetBps / 1e5) / 10, lighterTier: step.tier } : {}),
      ...(host.trial ? { trial: true } : {}),
      reloaded: to === "rechargée",
      leadS: Math.round(leadS * 10) / 10,
      readyMs,
      ...(join ? { at: Math.round(join.joinAt * 10) / 10, holeMs: join.holeMs, gapMs: join.gapMs, joinMs: join.tookMs } : {}),
      recvMbps: Math.round((this.linkBps() ?? 0) / 1e5) / 10,
      needMbps: Math.round((host.needBps() ?? 0) / 1e5) / 10,
    });
  }

  /** Pour le bilan de la séance ; rien quand rien n'a changé de source. */
  fields(): Record<string, string> {
    const { down, up, tries, cancelled, reloads } = this.counts;
    if (down + tries + cancelled === 0) return {};
    const lightS = Math.round((this.lightMs + (this.lightSince !== null ? performance.now() - this.lightSince : 0)) / 1000);
    return { fluid: `b${down} r${up} e${tries} a${cancelled} c${reloads} s${lightS} m${Math.round(this.worstJoinMs)}` };
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.preparation) this.preparation.cancelled = true;
    this.preparation?.opened?.stop();
    this.playing?.stop();
    this.dropSpare();
    this.preparation = null;
    this.playing = null;
  }
}

/** Le son que le tampon reçoit aujourd'hui : son type, et s'il vient du fichier tel quel. */
export interface SoundNow {
  mime: string | null;
  copied: boolean;
}

/**
 * Le codec à demander pour le son : celui qui est déjà dans le tampon, pour que rien ne change à l'oreille ni pour le
 * décodeur. Copié par le lecteur, il l'est aussi par Jellyfin — les mêmes octets (écart mesuré : 0,00 dB). Ré-encodé
 * par le lecteur (DTS, TrueHD), Jellyfin en fait de l'AAC lui aussi (0,02 dB en 5.1).
 */
export function soundAsked({ mime, copied }: SoundNow): { codec: string; copied: boolean } | null {
  if (!mime) return null;
  const codec = /codecs="([^"]+)"/.exec(mime)?.[1].toLowerCase() ?? "";
  if (copied && codec === "ec-3") return { codec: "eac3", copied };
  if (copied && codec === "ac-3") return { codec: "ac3", copied };
  return { codec: "aac", copied: copied && codec.startsWith("mp4a") };
}

const family = (mime: string | null | undefined) => (/codecs="([a-z0-9-]+)/i.exec(mime ?? "")?.[1] ?? "").toLowerCase();

/** Ce navigateur prend-il ces morceaux, et le son garde-t-il son codec là où en changer le casse (WebKit) ? */
function refusalOf(session: LightSession, sound: SoundNow): string | null {
  const Source = (globalThis as { ManagedMediaSource?: typeof MediaSource }).ManagedMediaSource ?? MediaSource;
  if (!Source.isTypeSupported(session.video.mime)) return `image refusée ici (${session.video.mime})`;
  if (sound.mime && !session.audio) return "version allégée sans son";
  if (session.audio && !Source.isTypeSupported(session.audio.mime)) return `son refusé ici (${session.audio.mime})`;
  if (session.audio && isWebKit() && family(session.audio.mime) !== family(sound.mime)) return `le son changerait de codec (${session.audio.mime})`;
  return null;
}
