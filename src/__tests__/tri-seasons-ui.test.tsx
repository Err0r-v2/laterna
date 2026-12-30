// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SWRConfig } from "swr";
import { afterEach, expect, it, vi } from "vitest";

/** Choisir des saisons dans le tri (DECISIONS.md §198) : ce qui est envoyé est ce qui est coché. */
vi.mock("@/components/TranslationProvider", () => ({ useT: () => (key: string) => key, useLocale: () => ({ locale: "fr" }) }));

import { Tri } from "@/components/gestion/Tri";

const season = (number: number) => ({ number, files: 2, total: 2, sizeBytes: 1e9, viewers: [] });
const title = (id: number, kind: string, seasons: unknown[]) => ({
  kind, id, title: `${kind} ${id}`, year: 2020, genres: [], rating: null, ratingSource: null, sizeBytes: 3e9, added: null, episodes: null, seasons, poster: null,
  requests: [], viewers: [], sessions: [], flags: [], score: 50, reasons: [], genreDistance: null, jellyseerrMediaId: null,
});
const sent: { url: string; body: Record<string, unknown> }[] = [];
let loads = 0;
let downloading: number[] = [];

function mount() {
  sent.length = 0;
  loads = 0;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (!init?.body) {
      loads++;
      return Response.json({ computedAt: 0, titles: [title(1, "series", [season(1), season(2), season(3)]), title(2, "movie", [])], accounts: [], profiles: [], removed: [], freedBytesTotal: 0 });
    }
    const body = JSON.parse(String(init.body));
    sent.push({ url, body });
    if (url.endsWith("/plan")) return Response.json({ ...body, title: "x", seasons: body.seasons ?? null, libraryFiles: [], torrents: [], skipped: [], freedBytesEstimate: 0, jellyseerrMediaId: null, requests: 0, jellyseerrRequestIds: [], episodeFileIds: [], downloading, fingerprint: "f" });
    return Response.json({ at: "", title: "x", seasons: body.seasons, freedBytes: 0, torrents: 0, requestedBy: [], steps: [] });
  }));
  render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><Tri /></SWRConfig>);
}
const box = (name: RegExp) => screen.getByRole("checkbox", { name });
const prepare = () => screen.getByRole("button", { name: /tri\.remove\.prepare/ }) as HTMLButtonElement;
const open = async (name: string) => fireEvent.click(await screen.findByRole("button", { name: new RegExp(name) }));

afterEach(() => {
  cleanup();
  downloading = [];
  vi.unstubAllGlobals();
});

it("rien n'est coché d'avance ; les saisons cochées partent, à l'aperçu comme à la confirmation", async () => {
  mount();
  await open("series 1");
  expect(screen.getAllByRole("checkbox").every((b) => b.getAttribute("aria-checked") === "false")).toBe(true);
  expect(prepare().disabled).toBe(true);
  const rows = screen.getAllByRole("checkbox");
  fireEvent.click(rows[1]);
  fireEvent.click(rows[3]);
  fireEvent.click(prepare());
  fireEvent.click(await screen.findByTestId("tri-confirm"));
  await screen.findByTestId("tri-removed");
  expect(sent.map((s) => s.body)).toEqual([{ kind: "series", id: 1, seasons: [1, 3] }, { kind: "series", id: 1, seasons: [1, 3], fingerprint: "f" }]);
  // La série reste dans la liste, et ses chiffres sont relus en refermant sa fiche.
  await open("series 1");
  await waitFor(() => expect(loads).toBe(2));
  expect(screen.getByRole("button", { name: /series 1/ })).toBeTruthy();
});

it("« toute la série » est un choix à part : cocher toutes les saisons ne la retire pas de Sonarr", async () => {
  mount();
  await open("series 1");
  screen.getAllByRole("checkbox").slice(1).forEach((b) => fireEvent.click(b));
  expect(box(/tri\.season\.whole/).getAttribute("aria-checked")).toBe("false");
  fireEvent.click(prepare());
  await screen.findByTestId("tri-plan");
  fireEvent.click(screen.getByRole("button", { name: "tri.remove.cancel" }));
  fireEvent.click(box(/tri\.season\.whole/));
  fireEvent.click(prepare());
  await screen.findByTestId("tri-plan");
  expect(sent.map((s) => s.body)).toEqual([{ kind: "series", id: 1, seasons: [1, 2, 3] }, { kind: "series", id: 1 }]);
});

it("décocher une saison quand toute la série l'est garde les autres cochées", async () => {
  mount();
  await open("series 1");
  fireEvent.click(box(/tri\.season\.whole/));
  fireEvent.click(screen.getAllByRole("checkbox")[2]);
  expect(screen.getAllByRole("checkbox").map((b) => b.getAttribute("aria-checked"))).toEqual(["false", "true", "false", "true"]);
});

it("un téléchargement en cours bloque la confirmation", async () => {
  downloading = [1];
  mount();
  await open("series 1");
  fireEvent.click(screen.getAllByRole("checkbox")[1]);
  fireEvent.click(prepare());
  expect(((await screen.findByTestId("tri-confirm")) as HTMLButtonElement).disabled).toBe(true);
});

it("un film n'a pas de choix", async () => {
  mount();
  await open("movie 2");
  expect(screen.queryByRole("checkbox")).toBeNull();
  fireEvent.click(prepare());
  await screen.findByTestId("tri-plan");
  expect(sent[0].body).toEqual({ kind: "movie", id: 2 });
});
