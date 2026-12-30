// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";

/**
 * La ligne d'un épisode au téléphone (30/12/2026, DECISIONS.md §117.6) : la vignette et le titre en haut,
 * le résumé dessous sur toute la largeur, et un seul bouton pour la ligne entière.
 */
vi.mock("@/components/TranslationProvider", () => ({ useT: () => (k: string) => k }));
import { PhoneEpisodeRow } from "@/components/cinema/PhoneEpisodeRow";

afterEach(cleanup);
const onPlay = vi.fn();
function mount(over: Partial<Parameters<typeof PhoneEpisodeRow>[0]> = {}) {
  onPlay.mockClear();
  render(
    <PhoneEpisodeRow name="3. Titre" thumbnailUrl={null} playable onPlay={onPlay} watched={false} resumeTicks={4} runtimeTicks={10} remaining="6 min" detail={null} overview="Le résumé." actions={<button type="button">gestes</button>} {...over} />
  );
}
const row = () => document.querySelector<HTMLElement>("[data-episode-row]")!;

describe("PhoneEpisodeRow", () => {
  it("la pastille et la barre de reprise sont ancrées à une boîte qui ne s'étire pas avec le texte", () => {
    mount();
    const box = document.querySelector("[data-episode-play]")!.parentElement!;
    expect(box.className).toMatch(/\bself-start\b/);
    expect(box.querySelector(".bottom-0")).not.toBeNull();
  });

  it("le résumé est hors de la colonne du titre, sur toutes les colonnes, et lance l'épisode", () => {
    mount();
    const overview = screen.getByText("Le résumé.");
    expect(overview.contains(screen.getByText("3. Titre"))).toBe(false);
    expect(screen.getByText("3. Titre").parentElement!.contains(overview)).toBe(false);
    expect(overview.className).toContain("col-[1/-1]");
    fireEvent.click(overview);
    expect(onPlay).toHaveBeenCalledOnce();
  });

  it("les gestes de droite sont à côté du bouton de la ligne, jamais dedans", () => {
    mount();
    expect(document.querySelectorAll("button button")).toHaveLength(0);
    fireEvent.click(screen.getByText("gestes"));
    expect(onPlay).not.toHaveBeenCalled();
    expect(row().querySelectorAll(":scope > button")).toHaveLength(1);
  });

  it("sans résumé, rien sous la vignette ; illisible, ni pastille ni lancement", () => {
    mount({ overview: null, playable: false });
    expect(document.querySelector("[data-episode-overview]")).toBeNull();
    expect(document.querySelector("[data-episode-play]")).toBeNull();
    fireEvent.click(row().querySelector("button")!);
    expect(onPlay).not.toHaveBeenCalled();
  });

  it.each(["src/components/cinema/mobile/CinemaMobileDetail.tsx", "src/components/shareGuest/ShareTitleSheet.tsx", "src/components/offline/OfflineTitleSheet.tsx"])("%s l'emploie", (f) => {
    expect(readFileSync(f, "utf8")).toContain("<PhoneEpisodeRow");
  });
});
