/**
 * L'essai de la bascule fluide sur un bon lien (DECISIONS.md §210) : le vrai lecteur change de source à intervalles réguliers,
 * pour voir et entendre les raccords là où un simulateur ne prouve rien — Safari. Allumé depuis le labo, dans cet onglet, deux heures.
 * Ou sur un lien bridé dans la page (`faible`) : là, c'est la vraie règle qui décide, et la connexion qui suit un scénario.
 */
import { armLinkSimulator, disarmLinkSimulator, setSimulatedLink } from "@/lib/linkSimulator";

const KEY = "cine:bascule-essai";
const LASTS_MS = 2 * 3600_000;

export type FluidTrialMode = "minuterie" | "faible";

export function fluidTrialMode(now = Date.now()): FluidTrialMode | null {
  try {
    const [since, mode] = (sessionStorage.getItem(KEY) ?? "").split(":");
    if (!(Number(since) > 0 && now - Number(since) < LASTS_MS)) return null;
    return mode === "faible" ? "faible" : "minuterie";
  } catch {
    return null;
  }
}

export function setFluidTrial(mode: FluidTrialMode | null): void {
  try {
    if (mode) sessionStorage.setItem(KEY, `${Date.now()}:${mode}`);
    else sessionStorage.removeItem(KEY);
  } catch {
    // Sans stockage, pas d'essai : le lecteur reste celui de tous les jours.
  }
}

export type WeakPhase = "bon" | "faible" | "retabli" | "coupe" | "faible2" | "fini";

/**
 * Le scénario du lien bridé : bon, faible, rétabli, coupé puis faible, rétabli. Chaque étape attend ce qu'elle veut montrer, avec
 * un plafond — la réserve d'un téléphone tient parfois deux minutes sur un lien faible, et des durées fixes ne montraient rien.
 * Le lien n'est jamais très bon : il laisserait la réserve se remplir, et la chute suivante ne se verrait pas.
 */
export class WeakLink {
  phase: WeakPhase = "bon";
  private inPhaseS = 0;
  private seenS = 0;

  constructor(private readonly needBps: number) {}

  /** Le débit de l'étape, en Mb/s ; 0 : plus rien ne passe. */
  get mbps(): number {
    const need = this.needBps / 1e6;
    if (this.phase === "coupe") return 0;
    if (this.phase === "faible" || this.phase === "faible2") return Math.round(Math.min(5, Math.max(1.8, need * 0.4)) * 10) / 10;
    // Rétabli : assez pour que le retour à l'original se voie. À 1,8 fois le besoin, il échouait une fois sur deux.
    return Math.round(Math.max(8, need * (this.phase === "bon" ? 1.8 : 3)));
  }

  /** `dt` secondes de lecture ont passé. Vrai quand l'étape change. */
  tick(dt: number, light: boolean, leadS: number): boolean {
    this.inPhaseS += dt;
    const after = (shown: boolean, s: number, limit: number) => {
      this.seenS = shown ? this.seenS + dt : 0;
      return this.seenS >= s || this.inPhaseS >= limit;
    };
    const next = ((): WeakPhase | null => {
      switch (this.phase) {
        case "bon":
          return this.inPhaseS >= 12 ? "faible" : null;
        case "faible":
          return after(light, 30, 240) ? "retabli" : null;
        case "retabli":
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

/** Joue le scénario sur la page, tant que le film joue. Rend de quoi l'arrêter : la connexion redevient alors la vraie. */
export function runWeakLink(needBps: number, look: () => { playing: boolean; light: boolean; leadS: number }, tell: (phase: WeakPhase, mbps: number) => void): () => void {
  const link = new WeakLink(needBps);
  armLinkSimulator();
  setSimulatedLink({ mbps: link.mbps });
  let last = performance.now();
  const timer = setInterval(() => {
    const now = performance.now();
    const dt = Math.min(2, (now - last) / 1000);
    last = now;
    const { playing, light, leadS } = look();
    if (!playing || !link.tick(dt, light, leadS)) return;
    setSimulatedLink(link.mbps > 0 ? { mbps: link.mbps, silent: false } : { silent: true });
    tell(link.phase, link.mbps);
    // La fin de l'essai rend la vraie connexion.
    if (link.phase === "fini") disarmLinkSimulator();
  }, 500);
  return () => {
    clearInterval(timer);
    disarmLinkSimulator();
  };
}
