// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { hasRequestable, type SeasonState } from "@/lib/seasonPlan";

/** Sur la TV, une série se demande saison par saison (§215) : absente, puis déjà dans la bibliothèque. */
const source = readFileSync("public/tv/app.js", "utf8");
const settle = () => new Promise(resolve => setTimeout(resolve, 20));
const press = async (...keys: number[]) => {
  for (const keyCode of keys) { document.dispatchEvent(new KeyboardEvent("keydown", { keyCode })); await settle(); }
};
const [OK, LEFT, UP, RIGHT, DOWN, BACK] = [13, 37, 38, 39, 40, 10009];
const focused = () => document.activeElement?.textContent;

it("demande les saisons cochées, et rien d'autre", async () => {
  const sent: unknown[] = [];
  const states: Record<number, SeasonState[]> = {
    777: ["requestable", "requestable", "requestable"],
    5: ["available", "requestable", "searching", "downloading", "partial", "upcoming", "requested"],
  };
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const at = new URL(url, "http://tv");
    if (url === "/api/auth/tv-profiles") return Response.json({ profiles: [{ id: "abc", name: "test", active: true }], canAdd: true });
    if (url === "/api/auth/me") return Response.json({ jfId: "abc", username: "test" });
    if (url === "/api/watchlist") return Response.json({ items: [{ mediaType: "series", tmdbId: 777, title: "Absente" }] });
    if (url === "/api/cinema/movies?view=tv") return Response.json({ items: [] });
    if (url === "/api/cinema/series?view=tv") return Response.json({ items: [{ sonarrId: 9, tmdbId: 5, jellyfinItemId: "b", title: "Présente", seasons: 1 }] });
    if (url === "/api/jellyfin/resume" || url === "/api/cinema/next-up") return Response.json({ items: [] });
    if (url === "/api/player/requests" && !init?.body) return Response.json({ requests: [] });
    if (url === "/api/player/requests") {
      const body = JSON.parse(String(init!.body));
      sent.push(body);
      const missed = sent.length === 1 ? [3] : [];
      const seasons = body.seasons.filter((n: number) => !missed.includes(n));
      seasons.forEach((n: number) => { states[body.tmdbId][n - 1] = "requested"; });
      return Response.json({ seasons, missed });
    }
    if (at.pathname === "/api/jellyseerr/media") return Response.json({
      status: 1, seasons: states[Number(at.searchParams.get("tmdbId"))].map((s, i) => ({ seasonNumber: i + 1, name: "", episodeCount: 8, state: s })),
    });
    if (url === "/api/player/title/series/777") return Response.json({
      tmdbId: 777, title: "Absente", genres: [], libraryId: null, downloading: null, requestState: states[777].includes("requested") ? "processing" : null,
    });
    if (url === "/api/cinema/series/b/episodes") return Response.json({ seasons: [], nextEpisode: null });
    return Response.json({ ok: true });
  }));
  document.body.innerHTML = new DOMParser().parseFromString(readFileSync("public/tv.html", "utf8"), "text/html").body.innerHTML;
  window.eval(source);
  await settle();
  document.querySelector<HTMLButtonElement>(".peopleRow button")!.click();
  await settle();

  document.querySelector<HTMLElement>("#saved")!.click();
  await settle();
  await press(OK);
  expect(document.querySelector("#name h1")).toHaveTextContent("Absente");
  await press(UP);
  expect(focused()).toBe("Demander");
  await press(OK);
  expect(document.querySelectorAll('#pick [role="checkbox"]')).toHaveLength(3);
  expect(document.querySelectorAll('#pick [aria-checked="true"]')).toHaveLength(0);

  // OK répété coche et décoche, sans rien envoyer.
  await press(OK, OK);
  expect(document.querySelectorAll('#pick [aria-checked="true"]')).toHaveLength(0);
  await press(LEFT);
  expect(focused()).toBe("Retour");
  await press(RIGHT, OK, DOWN, DOWN, OK, LEFT);
  expect(sent).toEqual([]);
  expect(focused()).toBe("Demander 2 saisons");
  // Trois saisons : un conseil, qui ne bloque rien.
  const advice = document.querySelector<HTMLElement>("#about p")!;
  expect(advice.hidden).toBe(true);
  await press(RIGHT, UP, OK);
  expect(advice.hidden).toBe(false);
  await press(OK, LEFT);
  expect(advice.hidden).toBe(true);
  await press(OK);
  expect(sent).toEqual([{ type: "series", tmdbId: 777, seasons: [1, 3] }]);
  expect(document.querySelector("#about small")).toHaveTextContent("Saisons non envoyées : 3");
  expect(document.querySelectorAll("#pick button")).toHaveLength(2);
  expect(document.querySelectorAll('#pick [aria-checked="true"]')).toHaveLength(0);
  await press(RIGHT, DOWN, OK, LEFT, OK);
  expect(sent[1]).toEqual({ type: "series", tmdbId: 777, seasons: [3] });
  expect(document.querySelector("#about small")).toHaveTextContent("Demande envoyée");
  expect(document.querySelectorAll("#pick button")).toHaveLength(1);
  expect(focused()).toBe("Retour");

  // La fiche suit, et propose la saison qui reste.
  await press(OK);
  expect(document.querySelector("#meta em")).toHaveTextContent("Demande en cours");
  const ask = () => document.querySelector<HTMLElement>("#actions .ask:not([hidden])");
  expect(ask()).toHaveTextContent("Demander d’autres saisons");

  // Une série déjà là : le bouton disparaît avec la dernière saison.
  await press(BACK, BACK);
  document.querySelectorAll<HTMLElement>("nav button")[1].click();
  await settle();
  document.querySelectorAll<HTMLElement>("#actions button")[1].click();
  await settle();
  expect(document.querySelector("#name h1")).toHaveTextContent("Présente");
  expect(ask()).toHaveTextContent("Demander d’autres saisons");
  ask()!.click();
  await settle();
  expect(document.querySelector("#pick div")).toHaveTextContent("Saison 1Disponible");
  expect(document.querySelectorAll("#pick button")).toHaveLength(1);
  for (const text of ["Recherche en cours", "Téléchargement en cours", "En partie disponible", "À venir", "Déjà demandée"]) {
    expect(document.querySelector("#pick")).toHaveTextContent(text);
  }
  await press(OK, LEFT, OK, BACK);
  expect(sent[2]).toEqual({ type: "series", tmdbId: 5, seasons: [2] });
  expect(document.querySelector("#name h1")).toHaveTextContent("Présente");
  expect(ask()).toBeNull();
  vi.unstubAllGlobals();
});

it("suit la règle du site pour ce qui reste à demander", () => {
  const line = source.split("\n").find(text => text.includes("const seasonLeft"))!;
  const left = new Function(`${line} return seasonLeft;`)();
  const states: SeasonState[] = ["available", "partial", "downloading", "searching", "requested", "upcoming", "requestable"];
  for (const state of states) expect(left({ state })).toBe(hasRequestable([{ state }]));
  expect(left({})).toBe(false);
});
