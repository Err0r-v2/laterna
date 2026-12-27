/**
 * L'essai « sous-titres en images » (Compte → Lab, DECISIONS.md §208) : l'interrupteur, et ce qui reçoit les
 * blocs. Volontairement petit : c'est tout ce que l'application charge tant que l'essai est éteint.
 *
 * Rangé par appareil, éteint d'office, comme le simulateur d'iPad. L'interrupteur ne se montre qu'à
 * l'administrateur, et le lecteur vérifie le compte à son tour (`useImageSubtitles`) : un appareil partagé ne
 * donne pas l'essai à celui qui s'y connecte ensuite.
 */
import type { MediaSample } from "@/lib/webcodecs/matroska";
import type { PgsBlocks } from "@/lib/webcodecs/pgs/blocks";

const KEY = "cine:image-subtitles";
const listeners = new Set<() => void>();

export const imageSubtitlesLab = {
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  snapshot(): boolean {
    try {
      return window.localStorage.getItem(KEY) === "1";
    } catch {
      return false;
    }
  },
  serverSnapshot: (): boolean => false,
  set(on: boolean): void {
    try {
      if (on) window.localStorage.setItem(KEY, "1");
      else window.localStorage.removeItem(KEY);
    } catch {
      // Stockage refusé (navigation privée) : l'essai reste éteint.
    }
    for (const listener of listeners) listener();
  },
};

/** En attendant le module : quelques secondes de film au plus. */
const MAX_WAITING = 400;

/**
 * Reçoit les blocs dès l'ouverture, avant que le module qui les garde ne soit chargé : la première réplique
 * serait perdue sinon. Un par lecteur, au-dessus des reconstructions, comme les fichiers à côté du film.
 */
export class ImageSubtitleFeed {
  blocks: PgsBlocks | null = null;
  /** La piste affichée et l'instant : ce qu'il faut garder quand la place manque. */
  private selected: number | null = null;
  private playheadUs = 0;
  private waiting: MediaSample[] = [];

  readonly push = (sample: MediaSample): void => {
    // Copié : le bloc est une vue sur un morceau du fichier, qu'il garderait entier en mémoire.
    const own = { ...sample, data: sample.data.slice() };
    if (this.blocks) this.blocks.add(own, this.playheadUs, this.selected);
    else if (this.waiting.length < MAX_WAITING) this.waiting.push(own);
  };

  watch(track: number | null): void {
    this.selected = track;
  }

  /** L'image de cette piste à cet instant (`PgsBlocks.at`) ; rien de connu tant que le module n'est pas là. */
  async at(track: number, us: number): Promise<Awaited<ReturnType<PgsBlocks["at"]>>> {
    this.playheadUs = us;
    return this.blocks ? this.blocks.at(track, us) : { shown: undefined, changesAt: null };
  }

  adopt(blocks: PgsBlocks): void {
    this.blocks = blocks;
    for (const sample of this.waiting) blocks.add(sample, this.playheadUs, this.selected);
    this.waiting = [];
  }
}
