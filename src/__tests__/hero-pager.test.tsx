// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

// Les tirets de la bannière restent sous l'aperçu d'une affiche et ramènent aux nouveautés : ils
// remplacent la pastille « ‹ À la une » (27/12/2026, DECISIONS.md §52).

vi.mock("@/components/TranslationProvider", () => ({
  useT: () => (key: string, vars?: Record<string, unknown>) => (vars ? `${key} ${vars.n}/${vars.total}` : key),
  useLocale: () => ({ locale: "fr" }),
}));

import { HeroPager } from "@/components/cinema/CinemaHero";

afterEach(cleanup);

const door = () => document.querySelector<HTMLElement>('[data-tv-escape-up="hero"]');

describe("HeroPager", () => {
  it("sous un aperçu : aucun tiret actif, et en toucher un ramène ce titre", async () => {
    const onPick = vi.fn();
    render(<HeroPager count={3} index={1} onPick={onPick} />);
    expect(document.querySelector("[aria-current]")).toBeNull();
    await userEvent.click(screen.getByLabelText("cinema.heroSlide 3/3"));
    expect(onPick).toHaveBeenLastCalledWith(2);
  });

  it("sous un aperçu : la flèche du haut entre par le titre laissé, le focus suffit", () => {
    const onPick = vi.fn();
    render(<HeroPager count={3} index={1} onPick={onPick} />);
    expect(door()).toBe(screen.getByLabelText("cinema.heroSlide 2/3"));
    door()!.focus();
    expect(onPick).toHaveBeenCalledWith(1);
  });

  it("un seul titre à la une garde son tiret : sans lui, rien ne ramènerait à la bannière", () => {
    render(<HeroPager count={1} index={0} onPick={vi.fn()} />);
    expect(door()).not.toBeNull();
  });

  it("dans la bannière : le tiret montré est nommé, et l'entrée du clavier reste « Lire »", () => {
    render(<HeroPager count={3} index={1} onPick={vi.fn()} fill={{ running: true, runKey: "1:true" }} />);
    expect(screen.getByLabelText("cinema.heroSlide 2/3").getAttribute("aria-current")).toBe("true");
    expect(door()).toBeNull();
  });
});
