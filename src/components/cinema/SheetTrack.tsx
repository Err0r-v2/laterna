import type { ReactNode } from "react";

/**
 * Les rangées d'une fiche qui défilent de côté vont jusqu'à son bord (30/12/2026).
 *
 * Elles s'arrêtaient à la marge du texte : la dernière affiche visible était tranchée net à 16 px du
 * bord du téléphone, au milieu de rien. La piste déborde donc de la marge de la fiche, et se la rend à
 * l'intérieur : le premier élément reste aligné sur le titre de la rangée, le dernier garde la même
 * marge en fin de défilement, et rien ne bouge quand tout tient à l'écran.
 *
 * La marge est dite **une fois**, par la colonne de la fiche (`--sheet-gutter`), qui s'en sert pour son
 * propre retrait : la piste ne peut donc ni dépasser la fiche, ni s'arrêter avant son bord. Sans marge
 * déclarée (les fiches plein écran du bureau), la piste reste dans sa colonne.
 */

/**
 * La colonne des fiches de titre au téléphone — bibliothèque et découverte, qui doivent avoir la même
 * forme (DECISIONS.md §31) : 1 rem, 2 rem sur tablette ; téléphone couché, une colonne de 34 rem au
 * centre. `--sheet-safe-*` : l'encoche, que la fiche écarte de son texte (`safe-x`) mais sous laquelle
 * les rangées défilent.
 */
export const PHONE_SHEET_COLUMN =
  "px-(--sheet-gutter) [--sheet-gutter:1rem] tablet:[--sheet-gutter:2rem] " +
  "[@media(max-height:500px)]:[--sheet-gutter:max(1rem,calc((100vw-env(safe-area-inset-left,0px)-env(safe-area-inset-right,0px)-34rem)/2))] " +
  "[--sheet-safe-left:env(safe-area-inset-left,0px)] [--sheet-safe-right:env(safe-area-inset-right,0px)]";

// `scroll-pl` / `scroll-pr` : un élément amené par le clavier s'arrête à la marge, pas collé au bord.
const BLEED =
  "ml-[calc(-1*(var(--sheet-gutter,0px)+var(--sheet-safe-left,0px)))] mr-[calc(-1*(var(--sheet-gutter,0px)+var(--sheet-safe-right,0px)))] " +
  "pl-[calc(var(--sheet-gutter,0px)+var(--sheet-safe-left,0px))] pr-[calc(var(--sheet-gutter,0px)+var(--sheet-safe-right,0px))] " +
  "scroll-pl-[calc(var(--sheet-gutter,0px)+var(--sheet-safe-left,0px))] scroll-pr-[calc(var(--sheet-gutter,0px)+var(--sheet-safe-right,0px))]";

export function SheetTrack({ children, className = "" }: { children: ReactNode; className?: string }) {
  return (
    <div data-sheet-track="" className={`scrollbar-thin flex overflow-x-auto overflow-y-hidden ${BLEED} ${className}`}>
      {children}
    </div>
  );
}
