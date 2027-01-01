// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";

/** Le Top 10 de la TV : les tendances du jour, ou la bibliothèque quand le compte ne les a pas choisies (§TV-214). */
const source = readFileSync("public/tv/app.js", "utf8");
const own = { radarrId: 1, tmdbId: 1, jellyfinItemId: "a", title: "Présent", posterUrl: "/api/img/a" };
const top10 = {
  movies: [
    { type: "movie", tmdbId: 777, title: "Absent", year: 2026, poster: "https://img/777.jpg", libraryId: null },
    { type: "movie", tmdbId: 1, title: "Présent", year: 2020, poster: "https://img/1.jpg", libraryId: 1 },
  ],
  series: [],
};

async function open(discover: () => Promise<Response>) {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (url === "/api/auth/tv-profiles") return Response.json({ profiles: [{ id: "abc", name: "test", active: true }], canAdd: true });
    if (url === "/api/auth/me") return Response.json({ jfId: "abc", username: "test" });
    if (url === "/api/cinema/movies?view=tv") return Response.json({ items: [own], top10: [1] });
    if (url === "/api/player/discover?top10=1") return discover();
    return Response.json({ items: [], requests: [] });
  }));
  document.body.innerHTML = new DOMParser().parseFromString(readFileSync("public/tv.html", "utf8"), "text/html").body.innerHTML;
  window.eval(source);
  await vi.advanceTimersByTimeAsync(30);
  document.querySelector<HTMLButtonElement>(".peopleRow button")!.click();
  await vi.advanceTimersByTimeAsync(30);
  const titles = [...document.querySelectorAll("#rails h2")].map((h) => h.textContent);
  return { titles, ranked: [...document.querySelectorAll("#rails section.ranked label")].map((label) => label.textContent) };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("montre les tendances, titres absents compris", async () => {
  const { titles, ranked } = await open(async () => Response.json({ rows: [], top10 }));
  expect(titles).toContain("Top 10 des films tendance du jour");
  expect(titles).not.toContain("Top 10 des films aujourd’hui");
  expect(ranked).toEqual(["Absent", "Présent"]);
});

it.each([
  ["pas choisies par le compte", async () => Response.json({ rows: [], top10: null })],
  ["introuvables", async () => new Response("", { status: 500 })],
])("%s : le classement de la bibliothèque", async (_name, discover) => {
  const { titles, ranked } = await open(discover);
  expect(titles).toContain("Top 10 des films aujourd’hui");
  expect(ranked).toEqual(["Présent"]);
});
