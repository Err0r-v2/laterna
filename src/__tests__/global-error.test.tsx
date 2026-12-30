// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

const reportClientError = vi.fn();
vi.mock("@/lib/reportClientError", () => ({ reportClientError: (...a: unknown[]) => reportClientError(...a) }));
const { default: GlobalError } = await import("@/app/global-error");
const { default: RootError } = await import("@/app/error");

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

// `reset()` ne redemande rien au serveur : le layout tombé là-bas donnait la même erreur à chaque appui (29/12/2026).
it.each([
  ["le layout racine", GlobalError, "boundary:global"],
  ["une page", RootError, "boundary:racine"],
])("%s tombe : « Réessayer » recharge la page", (_, Screen, scope) => {
  const reload = vi.fn();
  vi.stubGlobal("location", { reload });
  vi.spyOn(console, "error").mockImplementation(() => {}); // <html> dans le <div> du test
  render(<Screen error={new Error("layout")} />);
  expect(reportClientError).toHaveBeenCalledWith(expect.any(Error), scope);
  expect(reload).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Réessayer" }));
  expect(reload).toHaveBeenCalledTimes(1);
});

it("fournit le document entier, sans rien demander à l'application", () => {
  expect(renderToStaticMarkup(<GlobalError error={new Error("layout")} />)).toMatch(/^<html lang="fr">.*<body/);
});
