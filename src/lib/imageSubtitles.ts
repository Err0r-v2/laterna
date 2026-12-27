/**
 * Ce qui reçoit les sous-titres en images du fichier (DECISIONS.md §208). Volontairement petit : c'est tout ce que
 * l'application charge pour un film qui n'en a pas.
 */
import type { MediaSample } from "@/lib/webcodecs/matroska";
import type { PgsBlocks } from "@/lib/webcodecs/pgs/blocks";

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
