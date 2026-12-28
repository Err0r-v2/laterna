// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { setFluidTrial, fluidTrialMode, holdWeakLink, resumeWeakLink, runWeakLink, weakLinkChoice, weakLinkView, WeakLink, type WeakLook } from "@/lib/fluidTrial";
import { timedTrialMode } from "@/lib/labTimedTrial";
import { labTabOf } from "@/lib/labTabs";
import { simulatedLink } from "@/lib/linkSimulator";

// Le labo réuni (`/labo`) : un seul endroit, et le vrai lecteur sur un lien très faible (DECISIONS.md §210).

const item = "c".repeat(32);
vi.mock("swr", () => ({ default: () => ({ data: { items: [{ jellyfinItemId: item, title: "Un film", runtimeMinutes: 100 }], rows: {}, spotlight: [] } }) }));
vi.mock("@/components/TranslationProvider", () => ({ useLocale: () => ({ locale: "fr" }), useT: () => (key: string, vars?: { n?: string }) => (vars?.n ? `${vars.n} ${key}` : key) }));
vi.mock("@/components/mseLab/MseLab", () => ({ MseLab: () => <p>mse</p> }));
vi.mock("@/components/switchLab/SwitchLab", () => ({ SwitchLab: () => <p>bascule</p> }));
vi.mock("@/components/switchLab/labStore", () => ({ stopLab: vi.fn() }));
vi.mock("@/components/player/BenchSection", () => ({ BenchSection: () => <p>banc</p> }));
const playback = { session: null as { itemId: string; fromReload?: boolean } | null, play: vi.fn() };
vi.mock("@/components/PlaybackProvider", () => ({ usePlayback: () => playback }));

const NEED = 12e6;
const look: WeakLook = { playing: true, light: false, leadS: 20, step: null };

beforeEach(() => {
  vi.useFakeTimers();
  sessionStorage.clear();
  playback.session = null;
  playback.play.mockClear();
  Object.assign(look, { playing: true, light: false, leadS: 20, step: null });
});
afterEach(() => {
  cleanup();
  holdWeakLink(false);
  vi.useRealTimers();
});

const wait = (s: number) => act(() => vi.advanceTimersByTime(s * 1000));

describe("les liens très faibles", () => {
  const phases = (choice: "0.3" | "remontee") => {
    const link = new WeakLink(NEED, choice);
    const seen: [string, number][] = [];
    for (let t = 0; t < 1800; t += 0.5) if (link.tick(0.5, link.phase !== "bon", 20)) seen.push([link.phase, link.mbps]);
    return seen;
  };
  it("un débit fixe tombe après l'ouverture et ne remonte pas seul", () => expect(phases("0.3")).toEqual([["faible", 0.3]]));
  it("la remontée passe par 0,5, 8, puis la vraie connexion", () =>
    expect(phases("remontee").map(([p, n]) => (p === "fini" ? p : n))).toEqual([0.5, 8, "fini"]));

  it("le choix survit à un rechargement ; un essai allumé par une page d'avant reste le scénario complet", () => {
    setFluidTrial("faible", "0.5");
    expect([fluidTrialMode(), weakLinkChoice()]).toEqual(["faible", "0.5"]);
    sessionStorage.setItem("cine:bascule-essai", `${Date.now()}:faible`);
    expect([fluidTrialMode(), weakLinkChoice()]).toEqual(["faible", "scenario"]);
  });
});

describe("le lien tenu par le labo", () => {
  it("survit au passage au lecteur de secours, et le lecteur natif revenu le trouve où il en était", () => {
    setFluidTrial("faible", "0.5");
    holdWeakLink(true);
    const gone = runWeakLink(NEED, () => look, () => {});
    wait(13);
    expect(simulatedLink()).toMatchObject({ active: true, bps: 5e5 });
    gone();
    wait(5);
    expect(simulatedLink()).toMatchObject({ active: true, bps: 5e5 });
    expect(weakLinkView()).toMatchObject({ phase: "faible", handedOver: true });
    runWeakLink(NEED, () => look, () => {});
    expect(weakLinkView()).toMatchObject({ phase: "faible", mbps: 0.5, handedOver: false });
  });

  it("hors du labo, un film fermé rend la vraie connexion", () => {
    setFluidTrial("faible", "0.5");
    const gone = runWeakLink(NEED, () => look, () => {});
    wait(13);
    gone();
    expect(simulatedLink()).toMatchObject({ active: false, bps: 50e6 });
    expect(weakLinkView()).toBeNull();
  });

  it("une page rechargée reprend à l'étape en cours, pas au début", () => {
    setFluidTrial("faible", "0.3");
    holdWeakLink(true);
    sessionStorage.setItem("cine:bascule-essai-etape", `faible:${NEED}`);
    resumeWeakLink();
    expect(simulatedLink()).toMatchObject({ active: true, bps: 3e5 });
  });
});

describe("la page", () => {
  const page = async (first = labTabOf(undefined)) => {
    const { Lab } = await import("@/components/lab/Lab");
    return render(<Lab first={first} />);
  };

  it("ouvre l'essai de l'adresse, et une adresse inconnue sur la connexion faible", async () => {
    expect([labTabOf("source"), labTabOf("n'importe quoi")]).toEqual(["source", "faible"]);
    await page("bascule");
    expect(screen.getByText("bascule")).toBeTruthy();
    fireEvent.click(screen.getByText("lab.tab_source"));
    expect(screen.getByText("mse")).toBeTruthy();
    expect(window.location.search).toBe("?essai=source");
  });

  it("choisit un lien, lance le film sans rien noter, montre le palier, rétablit et affaiblit", async () => {
    const { Lab } = await import("@/components/lab/Lab");
    const view = render(<Lab first="faible" />);
    fireEvent.click(screen.getByText("lab.link_0_3"));
    fireEvent.click(screen.getByText("lab.launch"));
    expect(playback.play).toHaveBeenCalledWith({ itemId: item, title: "Un film", resumeAt: 3000, scene: true });
    playback.session = { itemId: item };
    view.rerender(<Lab first="faible" />);
    act(() => void runWeakLink(NEED, () => look, () => {}));
    expect(screen.getByText("lab.goodLink")).toBeTruthy();
    // Rien à rétablir tant que le lien est bon.
    expect(screen.queryByText("lab.restore")).toBeNull();
    Object.assign(look, { light: true, step: { targetBps: 350_000, tier: 4 } });
    wait(13);
    expect(screen.getByText("0,3 lab.mbps")).toBeTruthy();
    expect(screen.getByText("0,35 lab.mbps · 240p")).toBeTruthy();
    fireEvent.click(screen.getByText("lab.restore"));
    expect(simulatedLink().active).toBe(false);
    expect(screen.getByText("lab.realLink")).toBeTruthy();
    fireEvent.click(screen.getByText("lab.weaken"));
    expect(simulatedLink()).toMatchObject({ active: true, bps: 3e5 });
    // Le film fermé, la vraie connexion revient.
    playback.session = null;
    view.rerender(<Lab first="faible" />);
    expect(simulatedLink().active).toBe(false);
    expect(document.querySelector("[data-lab-link]")).toBeNull();
    // Et l'essai s'éteint : le film suivant, ouvert du cinéma, joue sur la vraie connexion.
    expect(fluidTrialMode()).toBeNull();
    expect(screen.getByText("lab.everywhereStart")).toBeTruthy();
  });

  it("allumé pour tout le cinéma, il reste allumé après le film", async () => {
    const { Lab } = await import("@/components/lab/Lab");
    const view = render(<Lab first="faible" />);
    fireEvent.click(screen.getByText("lab.everywhereStart"));
    fireEvent.click(screen.getByText("lab.launch"));
    playback.session = { itemId: item };
    view.rerender(<Lab first="faible" />);
    playback.session = null;
    view.rerender(<Lab first="faible" />);
    expect([fluidTrialMode(), weakLinkChoice()]).toEqual(["faible", "0.5"]);
    // Un autre lien choisi vaut aussitôt pour le film suivant.
    fireEvent.click(screen.getByText("lab.link_0_8"));
    expect(weakLinkChoice()).toBe("0.8");
    fireEvent.click(screen.getByText("lab.stopTrial"));
    expect(fluidTrialMode()).toBeNull();
  });
});

// Labo à retirer (§207).
describe("l'essai à heure fixe", () => {
  it("s'allume à la place du lien bridé, s'éteint avec le film, et cède au lien choisi ensuite", async () => {
    const { Lab } = await import("@/components/lab/Lab");
    const view = render(<Lab first="faible" />);
    fireEvent.click(screen.getByText("lab.link_minuterie"));
    fireEvent.click(screen.getByText("lab.launch"));
    expect([timedTrialMode(), fluidTrialMode()]).toEqual(["minuterie", null]);
    playback.session = { itemId: item };
    view.rerender(<Lab first="faible" />);
    playback.session = null;
    view.rerender(<Lab first="faible" />);
    expect(timedTrialMode()).toBeNull();
    fireEvent.click(screen.getByText("lab.everywhereStart"));
    expect([timedTrialMode(), screen.queryByText("lab.stopTrial") !== null]).toEqual(["minuterie", true]);
    fireEvent.click(screen.getByText("lab.link_0_8"));
    expect([timedTrialMode(), fluidTrialMode(), weakLinkChoice()]).toEqual([null, "faible", "0.8"]);
  });
});

describe("les adresses", () => {
  it("les anciennes mènent à la nouvelle", async () => {
    const redirect = vi.fn();
    vi.doMock("next/navigation", () => ({ redirect }));
    (await import("@/app/labo-bascule/page")).default();
    (await import("@/app/labo-mse/page")).default();
    expect(redirect.mock.calls).toEqual([["/labo?essai=bascule"], ["/labo?essai=source"]]);
  });
});
