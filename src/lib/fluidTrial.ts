/**
 * L'essai de la bascule fluide dans le vrai lecteur (DECISIONS.md §210), allumé depuis `/labo`, dans cet onglet, deux heures.
 * `minuterie` : le lecteur change de source à intervalles réguliers, pour voir et entendre les raccords là où un simulateur ne
 * prouve rien — Safari. `faible` : le lien est bridé dans la page, et c'est la vraie règle qui décide.
 */
import { armLinkSimulator, disarmLinkSimulator, setSimulatedLink } from "@/lib/linkSimulator";
import type { LighterStep } from "@/lib/slowLinkPolicy";

const KEY = "cine:bascule-essai";
/** L'étape en cours d'un film lancé du labo : le passage au lecteur de secours recharge la page sur iPhone. */
const PHASE_KEY = "cine:bascule-essai-etape";
const LASTS_MS = 2 * 3600_000;
/** L'essai allumé ou éteint, et ce que le lien bridé montre. */
const listeners = new Set<() => void>();

export type FluidTrialMode = "minuterie" | "faible";

/** Les liens à essayer : un débit fixe, une chute à 0,5 qui remonte, ou le scénario complet (baisse, retour, coupure). */
export const WEAK_LINKS = ["0.8", "0.5", "0.3", "remontee", "scenario"] as const;
export type WeakLinkChoice = (typeof WEAK_LINKS)[number];

function readTrial(now: number): { mode: FluidTrialMode; link: WeakLinkChoice } | null {
  try {
    const [since, mode, link] = (sessionStorage.getItem(KEY) ?? "").split(":");
    if (!(Number(since) > 0 && now - Number(since) < LASTS_MS)) return null;
    return { mode: mode === "faible" ? "faible" : "minuterie", link: WEAK_LINKS.find((l) => l === link) ?? "scenario" };
  } catch {
    return null;
  }
}

export const fluidTrialMode = (now = Date.now()): FluidTrialMode | null => readTrial(now)?.mode ?? null;
export const weakLinkChoice = (now = Date.now()): WeakLinkChoice => readTrial(now)?.link ?? "scenario";

export function setFluidTrial(mode: FluidTrialMode | null, link: WeakLinkChoice = "scenario"): void {
  try {
    if (mode) sessionStorage.setItem(KEY, `${Date.now()}:${mode}${mode === "faible" ? `:${link}` : ""}`);
    else sessionStorage.removeItem(KEY);
  } catch {
    // Sans stockage, pas d'essai : le lecteur reste celui de tous les jours.
  }
  for (const listener of listeners) listener();
}

export type WeakPhase = "bon" | "faible" | "retabli" | "coupe" | "faible2" | "fini";
const PHASES: readonly WeakPhase[] = ["bon", "faible", "retabli", "coupe", "faible2", "fini"];

/**
 * Le lien bridé, étape par étape. Il commence toujours bon : ouvert sur un lien déjà faible, le film partirait au lecteur de
 * secours avant sa première image, et les paliers ne se verraient pas. Un débit fixe tombe ensuite et ne remonte plus ; la
 * « remontée » tombe à 0,5, revient à 8, puis à la vraie connexion ; le scénario baisse, revient, se coupe et revient.
 * Chaque étape attend ce qu'elle veut montrer, avec un plafond — la réserve d'un téléphone tient parfois deux minutes sur un
 * lien faible, et des durées fixes ne montraient rien. Le lien « bon » n'est jamais très bon : il laisserait la réserve se
 * remplir, et la chute suivante ne se verrait pas.
 */
export class WeakLink {
  phase: WeakPhase;
  private inPhaseS = 0;
  private seenS = 0;

  constructor(
    readonly needBps: number,
    private readonly choice: WeakLinkChoice = "scenario",
    phase: WeakPhase = "bon"
  ) {
    this.phase = phase;
  }

  /** Le débit de l'étape, en Mb/s ; 0 : plus rien ne passe. */
  get mbps(): number {
    const { phase, choice } = this;
    const need = this.needBps / 1e6;
    if (phase === "coupe") return 0;
    if (phase === "faible" || phase === "faible2") {
      if (choice === "remontee") return 0.5;
      return choice === "scenario" ? Math.round(Math.min(5, Math.max(1.8, need * 0.4)) * 10) / 10 : Number(choice);
    }
    if (choice === "remontee" && phase === "retabli") return 8;
    // Rétabli : assez pour que le retour à l'original se voie. À 1,8 fois le besoin, il échouait une fois sur deux.
    return Math.round(Math.max(8, need * (phase === "bon" ? 1.8 : 3)));
  }

  /** `dt` secondes de lecture ont passé. Vrai quand l'étape change. */
  tick(dt: number, light: boolean, leadS: number): boolean {
    this.inPhaseS += dt;
    const after = (shown: boolean, s: number, limit: number) => {
      this.seenS = shown ? this.seenS + dt : 0;
      return this.seenS >= s || this.inPhaseS >= limit;
    };
    const climbs = this.choice === "remontee";
    const next = ((): WeakPhase | null => {
      switch (this.phase) {
        case "bon":
          return this.inPhaseS >= 12 ? "faible" : null;
        case "faible":
          if (climbs) return after(light, 90, 240) ? "retabli" : null;
          return this.choice === "scenario" && after(light, 30, 240) ? "retabli" : null;
        case "retabli":
          // À 8 Mb/s, la remontée se fait palier par palier : deux minutes pour la voir, avant la vraie connexion.
          if (climbs) return this.inPhaseS >= 120 ? "fini" : null;
          return after(!light, 20, 180) ? "coupe" : null;
        case "coupe":
          return leadS < 5 || this.inPhaseS >= 40 ? "faible2" : null;
        case "faible2":
          return after(light, 30, 180) ? "fini" : null;
        case "fini":
          return null;
      }
    })();
    if (!next) return false;
    this.phase = next;
    this.inPhaseS = 0;
    this.seenS = 0;
    return true;
  }
}

/** Ce que le lecteur dit de lui à chaque tour. `step` : le palier **à l'écran**, `null` pour l'original. */
export interface WeakLook {
  playing: boolean;
  light: boolean;
  leadS: number;
  step?: LighterStep | null;
}

/** Ce que le labo montre pendant le film. */
export interface WeakView {
  phase: WeakPhase;
  /** Le débit simulé ; `null` : la vraie connexion. */
  mbps: number | null;
  /** Rétablie à la main : l'étape attend. */
  restored: boolean;
  /** Le lecteur natif a passé la main : ses paliers ne se lisent plus d'ici. */
  handedOver: boolean;
  light: boolean;
  /** Le débit du palier à l'écran ; `null` : l'original, ou un palier que le lecteur ne dit pas. */
  stepBps: number | null;
}

interface Source {
  look: () => WeakLook;
  tell: (phase: WeakPhase, mbps: number) => void;
}

let link: WeakLink | null = null;
let source: Source | null = null;
let timer: ReturnType<typeof setInterval> | null = null;
let restored = false;
/** Le labo est sous le film : le lien lui appartient, et survit au passage d'un lecteur à l'autre. */
let held = false;
let view: WeakView | null = null;

export const weakLinkView = (): WeakView | null => view;
export function subscribeWeakLink(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

function show(look: WeakLook | null): void {
  const next: WeakView | null = link && {
    phase: link.phase,
    mbps: restored || link.phase === "fini" ? null : link.mbps,
    restored,
    handedOver: source === null,
    light: look?.light ?? true,
    stepBps: look?.step?.targetBps ?? null,
  };
  // Le même objet tant que rien ne change : `useSyncExternalStore` compare par identité.
  if (next && view && (Object.keys(next) as (keyof WeakView)[]).every((k) => next[k] === view?.[k])) return;
  if (next === view) return;
  view = next;
  for (const listener of listeners) listener();
}

/** La vraie connexion. Le chargeur d'hls.js garde le dernier débit réglé même désarmé : il est remis à celui d'origine. */
function release(): void {
  setSimulatedLink({ mbps: 50, silent: false });
  disarmLinkSimulator();
}

/** Pose sur la page le débit de l'étape, et la garde pour un rechargement. */
function apply(): void {
  if (!link) return;
  if (restored || link.phase === "fini") release();
  else {
    armLinkSimulator();
    setSimulatedLink(link.mbps > 0 ? { mbps: link.mbps, silent: false } : { silent: true });
  }
  if (!held) return;
  try {
    sessionStorage.setItem(PHASE_KEY, `${restored ? "fini" : link.phase}:${link.needBps}`);
  } catch {
    // Sans stockage, un rechargement rend la vraie connexion.
  }
}

function start(next: WeakLink, from: Source | null): void {
  endWeakLink();
  link = next;
  source = from;
  apply();
  let last = performance.now();
  timer = setInterval(() => {
    const now = performance.now();
    const dt = Math.min(2, (now - last) / 1000);
    last = now;
    if (!link) return;
    const look = source?.look() ?? null;
    // Passé au lecteur de secours : une version allégée joue, le scénario continue sans la voir.
    const { playing, light, leadS } = look ?? { playing: true, light: true, leadS: 0 };
    if (!restored && playing && link.tick(dt, light, leadS)) {
      apply();
      source?.tell(link.phase, link.mbps);
    }
    show(look);
  }, 500);
  show(source?.look() ?? null);
}

/** Le film est fermé : la vraie connexion revient, plus rien ne tourne. */
export function endWeakLink(): void {
  if (timer) clearInterval(timer);
  timer = null;
  if (link) release();
  link = null;
  source = null;
  restored = false;
  try {
    sessionStorage.removeItem(PHASE_KEY);
  } catch {
    // Rien à oublier.
  }
  show(null);
}

/** Le labo prend le lien en main, ou le rend. */
export function holdWeakLink(on: boolean): void {
  held = on;
  if (!on) endWeakLink();
}

/**
 * La page a rechargé sous le film (Safari) : le lien reprend à son étape, sans attendre que le lecteur natif revienne. Faux :
 * rien n'était en route.
 */
export function resumeWeakLink(): boolean {
  if (link || fluidTrialMode() !== "faible") return false;
  try {
    const [name, need] = (sessionStorage.getItem(PHASE_KEY) ?? "").split(":");
    const phase = PHASES.find((p) => p === name);
    if (phase && phase !== "fini" && Number(need) > 0) {
      start(new WeakLink(Number(need), weakLinkChoice(), phase), null);
      return true;
    }
  } catch {
    // Sans stockage, la vraie connexion.
  }
  return false;
}

/** Rétablir la connexion à la main, ou la faire retomber là où elle en était. */
export function restoreWeakLink(on: boolean): void {
  if (!link) return;
  restored = on;
  apply();
  show(source?.look() ?? null);
}

/** Joue le scénario sur la page, tant que le film joue. Rend de quoi l'arrêter : la connexion redevient alors la vraie. */
export function runWeakLink(needBps: number, look: Source["look"], tell: Source["tell"]): () => void {
  const mine: Source = { look, tell };
  // Le lecteur natif revient après celui de secours, sous le labo : le lien reste où il en est.
  if (!held || !link) start(new WeakLink(needBps, weakLinkChoice()), mine);
  else {
    source = mine;
    show(look());
  }
  return () => {
    if (source !== mine) return;
    if (!held) return endWeakLink();
    source = null;
    show(null);
  };
}
