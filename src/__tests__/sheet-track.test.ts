import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

/** Les rangées qui défilent dans une fiche (30/12/2026, DECISIONS.md §31) : une seule pièce, une seule marge. */
describe("les rangées des fiches vont jusqu'au bord par une seule pièce (`SheetTrack`)", () => {
  const lire = (f: string) => readFileSync(`src/components/${f}`, "utf8");
  it.each(["cinema/CinemaCastRow.tsx", "cinema/CinemaCollectionRow.tsx", "cinema/CinemaSimilarRow.tsx", "player/PlayerPersonSheet.tsx", "cinema/mobile/CinemaMobileDetail.tsx", "shareGuest/ShareTitleSheet.tsx"])("%s", (f) => {
    expect(lire(f)).toContain("<SheetTrack");
    expect(lire(f)).not.toContain("overflow-x-auto");
  });
  // La marge dont la piste déborde est celle de la colonne : écrite ailleurs, la rangée dépasserait la fiche
  // ou s'arrêterait avant son bord.
  it.each(["cinema/mobile/CinemaMobileDetail.tsx", "player/PlayerDiscoverSheet.tsx"])("%s prend la colonne commune du téléphone", (f) => {
    expect(lire(f)).toMatch(/data-sheet-content="" className=\{`relative -mt-6 pb-16 \$\{PHONE_SHEET_COLUMN\}`\}/);
  });
});
