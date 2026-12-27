/**
 * Quand descendre, quand remonter — la règle du prototype « même lecteur, autre source », pure et simulée
 * (`simulate`). Labo seulement : la production garde `slowLinkPolicy.ts`.
 *
 * Trois idées.
 * 1. **On descend sur une prévision, pas sur un blocage** : à ce débit, dans combien de secondes l'avance est-elle vide ?
 *    La préparation part quand cette échéance n'est plus loin du temps qu'elle demande. L'original continue jusqu'au bout.
 * 2. **Le lien n'est partagé que quand il y a deux choses à charger.** Pendant que le serveur encode, rien n'arrive de la
 *    version allégée : l'original garde tout. Dès qu'elle a des octets à livrer, elle passe devant : elle pèse dix fois moins.
 * 3. **Remonter coûte cher si l'on se trompe** : il faut une marge large, tenue longtemps, et chaque remontée ratée
 *    double l'attente avant la suivante.
 */

/** Un palier tient quand le lien vaut au moins tant de fois son débit. */
export const DOWN_SHARE = 0.6;
export const UP_SHARE = 1.4;
export const UP_SUSTAINED_S = 20;
export const MIN_STAY_S = 45;
export const MAX_STAY_S = 600;
/** Une remontée suivie d'une descente en moins de ce temps était une erreur. */
export const FAILED_UP_S = 120;
/** Avance qu'il faut avoir pour tenter de remonter : la remontée elle-même peut attendre un groupe d'images entier. */
export const UP_LEAD_S = 10;
const PREPARE_MARGIN_S = 6;

export interface Rung {
  name: string;
  bps: number;
}

export interface Tick {
  now: number;
  /** Secondes jouables devant la tête. */
  leadS: number;
  /** Débit pendant la réception (jamais une moyenne qui compte les silences) ; `null` : rien reçu récemment. */
  linkBps: number | null;
  /** Le temps que la préparation d'un palier demande ici (mesuré, ou l'estimation de départ). */
  prepareS: number;
}

export type Decision = { kind: "stay" } | { kind: "prepare"; rung: number; up: boolean };

/** Dans combien de temps l'avance est vide, à ce débit. */
export function emptyInS(leadS: number, linkBps: number, needBps: number): number {
  return linkBps >= needBps ? Infinity : leadS / (1 - linkBps / needBps);
}

/** `rungs[0]` est l'original ; du plus lourd au plus léger. */
export class LadderPolicy {
  current = 0;
  private since = -Infinity;
  private stayS = MIN_STAY_S;
  private goodSince: number | null = null;
  private lastUpAt = -Infinity;

  constructor(private readonly rungs: readonly Rung[]) {}

  decide({ now, leadS, linkBps, prepareS }: Tick): Decision {
    if (linkBps === null) return { kind: "stay" };
    const need = this.rungs[this.current].bps;
    if (emptyInS(leadS, linkBps, need) < prepareS * 1.5 + PREPARE_MARGIN_S) {
      this.goodSince = null;
      const fits = this.rungs.findIndex((r, i) => i > this.current && r.bps <= linkBps * DOWN_SHARE);
      const rung = fits < 0 ? this.rungs.length - 1 : fits;
      return rung > this.current ? { kind: "prepare", rung, up: false } : { kind: "stay" };
    }
    if (this.current === 0) return { kind: "stay" };
    // Le plus haut palier que le lien porte largement : on ne remonte pas marche par marche, chaque marche se voit.
    const target = this.rungs.findIndex((r) => linkBps >= r.bps * UP_SHARE);
    if (target < 0 || target >= this.current) {
      this.goodSince = null;
      return { kind: "stay" };
    }
    this.goodSince ??= now;
    if (now - this.goodSince < UP_SUSTAINED_S || now - this.since < this.stayS || leadS < UP_LEAD_S) return { kind: "stay" };
    return { kind: "prepare", rung: target, up: true };
  }

  /** Une préparation qui ne sert plus : le lien est revenu avant qu'elle soit prête. */
  stillNeeded({ leadS, linkBps }: Tick): boolean {
    return linkBps === null || emptyInS(leadS, linkBps, this.rungs[this.current].bps) < 60;
  }

  switched(now: number, rung: number): void {
    if (rung < this.current) this.lastUpAt = now;
    else if (now - this.lastUpAt < FAILED_UP_S) this.stayS = Math.min(MAX_STAY_S, this.stayS * 2);
    this.current = rung;
    this.since = now;
    this.goodSince = null;
  }
}

export interface SimulationResult {
  switches: number;
  stalledS: number;
  stalls: number;
  originalS: number;
  path: string;
}

/**
 * Un film sur un lien imposé, pas à pas (0,1 s). `prepareS` : le serveur encode sans rien livrer, puis un premier morceau
 * de 3 s arrive par le lien. `naive` : la règle qu'on écrirait d'abord — le palier qui tient dans le débit, tout de suite.
 */
export function simulate(link: (t: number) => number, rungs: readonly Rung[], options: { seconds?: number; prepareS?: number; leadCapS?: number; naive?: boolean } = {}): SimulationResult {
  const { seconds = 600, prepareS = 9, leadCapS = 14, naive = false } = options;
  const policy = new LadderPolicy(rungs);
  const dt = 0.1;
  let lead = 8;
  let preparing: { rung: number; readyAt: number; bits: number; up: boolean } | null = null;
  let measured: number | null = null;
  let measuredAt = 0;
  let stalledS = 0;
  let stalls = 0;
  let stalled = false;
  let originalS = 0;
  const path = [rungs[0].name];
  let switches = 0;
  for (let step = 0; step * dt < seconds; step++) {
    const t = step * dt;
    const bps = link(t);
    let now = policy.current;
    const loadingLight = preparing !== null && t >= preparing.readyAt;
    // Lu avant l'ajout : un lien rapide dépasse le plafond d'un seul pas, et ne serait jamais mesuré.
    const receiving = bps > 0 && (loadingLight || lead < leadCapS);
    if (loadingLight && preparing) {
      preparing.bits -= bps * dt;
      if (preparing.bits <= 0) {
        policy.switched(t, preparing.rung);
        lead = Math.max(lead, 0) + (preparing.up ? 0 : 3);
        path.push(`${t.toFixed(0)}s ${rungs[preparing.rung].name}`);
        switches += 1;
        preparing = null;
        now = policy.current;
      }
    } else if (lead < leadCapS) lead += (bps * dt) / rungs[now].bps;
    // Mesuré seulement quand quelque chose arrive, lissé sur ~5 s d'horloge : tampon plein, les morceaux viennent par
    // rafales espacées et chacune pèse d'autant plus. Plus aucun octet : une coupure, pas une lenteur (§78) — rien n'est mesuré.
    if (receiving) {
      measured = measured === null ? bps : measured + (bps - measured) * (1 - Math.exp(-(t - measuredAt) / 5));
      measuredAt = t;
    }
    if (stalled ? lead >= 2 : lead > 0) {
      if (stalled) stalled = false;
      lead -= dt;
      if (now === 0) originalS += dt;
    } else {
      if (!stalled) stalls += 1;
      stalled = true;
      stalledS += dt;
    }
    const tick: Tick = { now: t, leadS: Math.max(0, lead), linkBps: measured, prepareS };
    if (preparing) {
      if (!naive && !preparing.up && t < preparing.readyAt && !policy.stillNeeded(tick)) preparing = null;
      continue;
    }
    let decision: Decision;
    if (naive) {
      const fits = rungs.findIndex((r) => r.bps <= (measured ?? Infinity));
      const rung = fits < 0 ? rungs.length - 1 : fits;
      decision = rung === now ? { kind: "stay" } : { kind: "prepare", rung, up: rung < now };
    } else decision = policy.decide(tick);
    // L'original n'a rien à préparer : ses octets sont là, il lui faut seulement un groupe d'images.
    if (decision.kind === "prepare") preparing = { rung: decision.rung, readyAt: t + (decision.rung === 0 ? 0 : prepareS), bits: rungs[decision.rung].bps * 3, up: decision.up };
  }
  return { switches, stalledS: Math.round(stalledS * 10) / 10, stalls, originalS: Math.round(originalS), path: path.join(" → ") };
}
