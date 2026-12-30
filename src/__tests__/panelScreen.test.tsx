// @vitest-environment jsdom
import { Component, type ComponentType, type ReactNode } from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { panelScreen } from "@/components/player/panelScreen";

/**
 * La première ouverture d'un onglet est la même que les suivantes (30/12/2026). Par `next/dynamic`,
 * elle montrait 300 ms de noir alors que le code était déjà là, puis l'écran entrait en fondu sur
 * l'accueil.
 */
afterEach(cleanup);

const Screen = ({ leaving, fromTab }: { leaving?: boolean; fromTab?: boolean }) => (
  <p>{leaving ? "sort" : fromTab ? "d'un onglet" : "de l'accueil"}</p>
);
const waiting = () => document.querySelector("[data-panel-wait]") !== null;

/** Un écran dont le code n'arrive que lorsqu'on le dit. */
function pending() {
  let arrive!: () => void;
  let fail!: (error: Error) => void;
  const code = new Promise<ComponentType<{ leaving?: boolean; fromTab?: boolean }>>((resolve, reject) => {
    arrive = () => resolve(Screen);
    fail = reject;
  });
  return { Panel: panelScreen(() => code), arrive: () => act(async () => arrive()), fail: (e: Error) => act(async () => fail(e)) };
}

describe("panelScreen", () => {
  it("rend l'écran dans l'image même de l'appui quand son code est déjà là", async () => {
    const Panel = panelScreen(async () => Screen);
    await Panel.load();
    render(<Panel fromTab />);
    // Sans attendre quoi que ce soit : c'est tout l'objet du test.
    expect(screen.queryByText("d'un onglet")).not.toBeNull();
    expect(waiting()).toBe(false);
  });

  it("montre l'écran dès l'arrivée du code, le fond restant dessous jusqu'au départ", async () => {
    const { Panel, arrive } = pending();
    const view = render(<Panel />);
    expect(waiting()).toBe(true);
    await arrive();
    expect(screen.queryByText("de l'accueil")).not.toBeNull();
    expect(waiting()).toBe(true);
    view.rerender(<Panel leaving />);
    expect(screen.queryByText("sort")).not.toBeNull();
    expect(waiting()).toBe(false);
    // Rouvert pendant sa sortie : le fond noir ne revient pas par-dessus l'accueil.
    view.rerender(<Panel />);
    expect(waiting()).toBe(false);
  });

  it("ne monte rien si on est reparti avant l'arrivée du code, et s'ouvre encore au retour", async () => {
    const { Panel, arrive } = pending();
    const view = render(<Panel />);
    view.rerender(<Panel leaving />);
    expect(waiting()).toBe(false);
    await arrive();
    expect(screen.queryByText("sort")).toBeNull();
    view.rerender(<Panel />);
    await act(async () => {});
    expect(screen.queryByText("de l'accueil")).not.toBeNull();
  });

  it("rend l'échec du chargement à l'écran d'erreur, au lieu de rester noir", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    class Boundary extends Component<{ children: ReactNode }, { failed: boolean }> {
      state = { failed: false };
      static getDerivedStateFromError() {
        return { failed: true };
      }
      render() {
        return this.state.failed ? <p>erreur</p> : this.props.children;
      }
    }
    const { Panel, fail } = pending();
    render(<Boundary><Panel /></Boundary>);
    await fail(new Error("morceau introuvable"));
    expect(screen.queryByText("erreur")).not.toBeNull();
    vi.restoreAllMocks();
  });
});
