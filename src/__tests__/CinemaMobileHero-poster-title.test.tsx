// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, cleanup, within } from "@testing-library/react";

vi.mock("@/components/TranslationProvider", () => ({
  useT: () => (k: string, v?: Record<string, unknown>) => (v ? `${k}(${Object.values(v).join(",")})` : k),
  useLocale: () => ({ locale: "fr" }),
}));
vi.mock("@/components/cinema/CinemaLogo", () => ({ CinemaLogo: ({ alt }: { alt: string }) => <span data-testid="logo">{alt}</span> }));

import { CinemaMobileHero } from "@/components/cinema/mobile/CinemaMobileHero";
import type { CinemaMovie } from "@/app/api/cinema/movies/route";

/**
 * La bannière du téléphone (30/12/2026) : un titre n'est écrit qu'une fois — sur l'affiche quand elle
 * le porte, par nous sinon — et le bouton ne se coupe plus.
 */
beforeEach(() => {
  vi.stubGlobal("requestAnimationFrame", () => 0);
  vi.stubGlobal("cancelAnimationFrame", () => {});
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const TMDB = "https://image.tmdb.org/t/p";
const POSTER = `${TMDB}/w342/affiche.jpg`;
const TEXTLESS = `${TMDB}/w500/sans-texte.jpg`;
const LOGO = `${TMDB}/w500/logo.png`;
type Art = { posterUrl: string | null; posterTextlessUrl: string | null; logoUrl: string | null };
const show = (art: Art, props: Partial<Parameters<typeof CinemaMobileHero>[0]> = {}) => {
  const item = { radarrId: 1, title: "Mon film", genres: ["Drame"], year: 2000, ...art } as unknown as CinemaMovie;
  render(<CinemaMobileHero items={[item]} paused short={false} onPlay={() => {}} onOpen={() => {}} {...props} />);
};

describe("le titre de la bannière", () => {
  it("affiche sans texte : le logo et les genres par-dessus", () => {
    show({ posterUrl: POSTER, posterTextlessUrl: TEXTLESS, logoUrl: LOGO });
    expect(screen.getByTestId("logo")).toBeTruthy();
    expect(screen.getByText("Drame")).toBeTruthy();
  });

  it.each([
    ["un logo, mais pas d'affiche sans texte", { posterUrl: POSTER, posterTextlessUrl: null, logoUrl: LOGO }],
    ["ni logo ni affiche sans texte", { posterUrl: POSTER, posterTextlessUrl: null, logoUrl: null }],
    // Sans logo, c'est l'affiche ordinaire qu'on montre, même s'il en existe une sans texte.
    ["pas de logo", { posterUrl: POSTER, posterTextlessUrl: TEXTLESS, logoUrl: null }],
  ])("%s : rien sur l'affiche, et le titre reste annoncé", (_, art) => {
    show(art);
    expect(screen.queryByTestId("logo")).toBeNull();
    expect(screen.queryByRole("heading")).toBeNull();
    expect(screen.queryByText("Drame")).toBeNull();
    expect(screen.getAllByRole("img", { name: "Mon film" })).toHaveLength(1);
  });

  it("aucune affiche : le titre est posé, en logo ou écrit", () => {
    show({ posterUrl: null, posterTextlessUrl: null, logoUrl: LOGO });
    expect(screen.getByTestId("logo")).toBeTruthy();
    cleanup();
    show({ posterUrl: null, posterTextlessUrl: null, logoUrl: null });
    expect(screen.getByRole("heading", { name: "Mon film" })).toBeTruthy();
    expect(screen.getByText("Drame")).toBeTruthy();
  });

  it("écran couché : l'affiche est à côté, le titre reste écrit près d'elle", () => {
    show({ posterUrl: POSTER, posterTextlessUrl: null, logoUrl: null }, { short: true });
    expect(screen.getByRole("heading", { name: "Mon film" })).toBeTruthy();
  });
});

describe("le bouton de la bannière", () => {
  const TICKS = 60 * 10_000_000;
  const textless = { posterUrl: POSTER, posterTextlessUrl: TEXTLESS, logoUrl: LOGO };
  const play = () => screen.getAllByRole("button")[0];

  it("dit « Reprendre » seul ; ce qu'il reste est au-dessus, à la place des genres", () => {
    show(textless, { resumeFor: () => ({ positionTicks: 10 * TICKS, runtimeTicks: 124 * TICKS }) });
    expect(play().textContent).toBe("common.resume");
    expect(within(play()).queryByText(/timeRemaining/)).toBeNull();
    expect(screen.getByText(/^cinema\.timeRemaining\(1\sh\s54\)$/)).toBeTruthy();
    expect(screen.queryByText("Drame")).toBeNull();
  });

  it.each([["couché", { short: true }], ["iPad", { wide: true }]])("%s : le temps restant prend aussi la place des genres", (_, props) => {
    show(textless, { ...props, resumeFor: () => ({ positionTicks: 10 * TICKS, runtimeTicks: 124 * TICKS }) });
    expect(play().textContent).toBe("common.resume");
    expect(screen.getByText(/^cinema\.timeRemaining/)).toBeTruthy();
    expect(screen.queryByText("Drame")).toBeNull();
  });

  it("un épisode à suivre : le bouton court, l'épisode au-dessus", () => {
    show(textless, { resumeFor: () => ({ positionTicks: 0, runtimeTicks: 40 * TICKS, seasonNumber: 1, episodeNumber: 3 }) });
    expect(play().textContent).toBe("cinema.upNext");
    expect(screen.getByText("cinema.episodeShort(3,1)")).toBeTruthy();
  });

  it("un titre jamais commencé garde « Lire » et ses genres", () => {
    show(textless, { resumeFor: () => null });
    expect(play().textContent).toBe("common.play");
    expect(screen.getByText("Drame")).toBeTruthy();
  });
});
