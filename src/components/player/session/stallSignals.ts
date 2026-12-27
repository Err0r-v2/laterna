// Les saccades en pleine lecture, pour la bascule sur la version allégée (DECISIONS.md §78) — la règle
// que le lecteur natif (`startRemux`, `ExperimentalPlayerHost.tsx`) et le lecteur serveur
// (`useServerSessionWaits`) écrivaient chacun, écrite une fois le 23/10/2026 (§115) : un blocage qui
// dure 5 s bascule s'il tient au réseau ; un blocage compte dès qu'il atteint une seconde : le 1er
// préchauffe, le 3e bascule, ou le 2e sur un lien à la peine (`StutterWatch.waitEndedSignal`) ; un blocage de plus
// d'une seconde est montré au simulateur de la page de test (`pushSlowLinkEvent`, rien s'il est éteint).
//
// Chaque hôte garde ce qui dit « réseau » (le verdict du diagnostic pour le natif ; pour le serveur,
// moins d'une seconde devant et hls.js seul, qui compte ses octets), son décompte (`SessionTally`),
// sa mesure des sauts et le texte du simulateur.
import { LONG_STALL_MS, SHORT_STALL_MS, type StutterWatch } from "@/lib/slowLinkPolicy";
import { pushSlowLinkEvent } from "@/lib/slowLinkMonitor";

export interface StallSignalHandlers {
  /** Basculer : `"long"` (5 s d'un seul blocage) ou `"repeated"` (le 3e, le 2e sous 60 % du besoin). */
  onSwitch(kind: "long" | "repeated"): void;
  /** Préchauffer sans basculer (le 1er). */
  onPrewarm(): void;
}

/** Une fin de blocage : sa durée, le texte du simulateur, et s'il tenait au réseau (lu après le texte). */
export interface EndedWait {
  ms: number;
  text: string;
  network: () => boolean;
}

export class StallSignals {
  private longTimer: ReturnType<typeof setTimeout> | null = null;
  private shortTimer: ReturnType<typeof setTimeout> | null = null;
  /** Ce blocage est déjà compté, à sa première seconde : sa fin ne le compte pas une seconde fois. */
  private counted = false;

  /** `stutter` est relu à chaque décision : le serveur le tient dans une référence. */
  constructor(
    private readonly stutter: () => StutterWatch,
    private readonly handlers: StallSignalHandlers,
    /** Le lien est-il nettement sous le besoin (`playbackLinkStarved`) ? Lu quand un blocage compte. */
    private readonly starved: () => boolean = () => false
  ) {}

  /**
   * Un blocage commence : à une seconde il compte, à 5 s la bascule, s'il tient au réseau. `longIsNetwork` est lu à
   * chaque échéance — `null` : plus de blocage en cours, rien à décider. Compter à la fin perdait la durée du blocage :
   * l'image est justement figée, c'est le moment de préparer (27/12/2026).
   */
  started(longIsNetwork: () => boolean | null): void {
    this.cancel();
    this.shortTimer = setTimeout(() => {
      this.shortTimer = null;
      if (longIsNetwork() !== true) return;
      this.counted = true;
      this.count(Date.now(), SHORT_STALL_MS + 1, true);
    }, SHORT_STALL_MS);
    this.longTimer = setTimeout(() => {
      this.longTimer = null;
      const network = longIsNetwork();
      if (network !== null && this.stutter().longWait(Date.now(), network)) this.handlers.onSwitch("long");
    }, LONG_STALL_MS);
  }

  /**
   * Le blocage est fini (image, pause) — `null` s'il n'y en avait pas : le minuteur s'arrête, et rien
   * d'autre.
   */
  ended(now: number, wait: EndedWait | null): void {
    const counted = this.counted;
    this.cancel();
    // Le tableau du simulateur de la page de test, s'il est allumé (rien sinon).
    if (wait && wait.ms > 1000) pushSlowLinkEvent(wait.text);
    // Pas encore compté : la cause ne se lisait pas à une seconde (mesure trop courte), elle se lit peut-être à la fin.
    if (wait && !counted) this.count(now, wait.ms, wait.network());
  }

  private count(now: number, ms: number, network: boolean): void {
    const signal = this.stutter().waitEndedSignal(now, ms, network, network && this.starved());
    if (signal === "switch") this.handlers.onSwitch("repeated");
    else if (signal === "prewarm") this.handlers.onPrewarm();
  }

  /**
   * Les minuteurs s'arrêtent sans rien décider : un saut (ses attentes n'y entrent jamais), ou le
   * pipeline / l'effet qui s'en va — il ne doit rien décider pour le suivant.
   */
  cancel(): void {
    if (this.longTimer !== null) clearTimeout(this.longTimer);
    this.longTimer = null;
    if (this.shortTimer !== null) clearTimeout(this.shortTimer);
    this.shortTimer = null;
    this.counted = false;
  }
}
