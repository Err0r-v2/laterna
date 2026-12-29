// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { MANY_SEASONS, seasonCovered } from "@/lib/requestSeasons";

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
  const status: Record<number, (number | null)[]> = { 777: [null, null, null], 5: [5, null] };
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const at = new URL(url, "http://tv");
    if (url === "/api/auth/me") return Response.json({ jfId: "abc", username: "test" });
    if (url === "/api/watchlist") return Response.json({ items: [{ mediaType: "series", tmdbId: 777, title: "Absente" }] });
    if (url === "/api/cinema/movies?view=tv") return Response.json({ items: [] });
    if (url === "/api/cinema/series?view=tv") return Response.json({ items: [{ sonarrId: 9, tmdbId: 5, jellyfinItemId: "b", title: "Présente", seasons: 1 }] });
    if (url === "/api/jellyfin/resume" || url === "/api/cinema/next-up") return Response.json({ items: [] });
    if (url === "/api/player/requests" && !init?.body) return Response.json({ requests: [] });
    if (url === "/api/player/requests") {
      const body = JSON.parse(String(init!.body));
      sent.push(body);
      body.seasons.forEach((n: number) => { status[body.tmdbId][n - 1] = 3; });
      return Response.json({ ok: true });
    }
    if (at.pathname === "/api/jellyseerr/media") return Response.json({
      status: 1, seasons: status[Number(at.searchParams.get("tmdbId"))].map((s, i) => ({ seasonNumber: i + 1, name: "", episodeCount: 8, status: s })),
    });
    if (url === "/api/player/title/series/777") return Response.json({
      tmdbId: 777, title: "Absente", genres: [], libraryId: null, downloading: null, requestState: status[777].includes(3) ? "processing" : null,
    });
    if (url === "/api/cinema/series/b/episodes") return Response.json({ seasons: [], nextEpisode: null });
    return Response.json({ ok: true });
  }));
  document.body.innerHTML = new DOMParser().parseFromString(readFileSync("public/tv.html", "utf8"), "text/html").body.innerHTML;
  window.eval(source);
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
  await press(OK, LEFT, OK, BACK);
  expect(sent[1]).toEqual({ type: "series", tmdbId: 5, seasons: [2] });
  expect(document.querySelector("#name h1")).toHaveTextContent("Présente");
  expect(ask()).toBeNull();
  vi.unstubAllGlobals();
});

it("suit la règle du site pour ce qui reste à demander", () => {
  expect(source).toContain(`const MANY_SEASONS = ${MANY_SEASONS};`);
  const line = source.split("\n").find(text => text.includes("const seasonLeft"))!;
  const left = new Function(`${line} return seasonLeft;`)();
  for (const status of [null, undefined, 1, 2, 3, 4, 5, 6, 7]) expect(left({ status }), String(status)).toBe(!seasonCovered(status));
});
