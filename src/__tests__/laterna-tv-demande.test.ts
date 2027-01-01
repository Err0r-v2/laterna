// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { chooseSubtitleTrack, type TrackPreferences } from "@/lib/trackPreferences";
import { SUBTITLE_BACKGROUNDS, SUBTITLE_COLORS, SUBTITLE_SIZES, subtitleFontPx } from "@/lib/subtitleStyle";

/**
 * La TV est une page autonome : elle recopie des règles du site au lieu de les importer. Ce fichier les
 * tient ensemble — « Demander » se confirme (§95), les réglages de sous-titres sont ceux de
 * `subtitleStyle.ts`, sous la même clé, et la piste allumée est celle de `chooseSubtitleTrack`.
 */
const source = readFileSync("public/tv/app.js", "utf8");
const settle = () => new Promise(resolve => setTimeout(resolve, 20));
const press = (keyCode: number) => document.dispatchEvent(new KeyboardEvent("keydown", { keyCode }));
const focused = () => document.activeElement?.textContent;

it("cherche, confirme une demande, et partage l'apparence des sous-titres", async () => {
  const style = { v: 2, size: 1.2, color: "yellow", background: "box" };
  localStorage.setItem("cine:subtitle-style", JSON.stringify(style));
  const calls: [string, string, unknown][] = [];
  let requested = false;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    calls.push([init?.method ?? "GET", url, init?.body ? JSON.parse(String(init.body)) : null]);
    if (url === "/api/auth/tv-profiles") return Response.json({ profiles: [{ id: "abc", name: "test", active: true }], canAdd: true });
    if (url === "/api/auth/me") return Response.json({ jfId: "abc", username: "test" });
    if (url === "/api/jellyfin/resume") return Response.json({ items: [] });
    if (url === "/api/watchlist") return Response.json({ items: [{ mediaType: "movie", tmdbId: 777, title: "Absent" }] });
    if (url === "/api/cinema/movies?view=tv") return Response.json({ items: [{ radarrId: 1, tmdbId: 1, jellyfinItemId: "a", title: "Présent" }] });
    if (url === "/api/cinema/series?view=tv") return Response.json({ items: [] });
    if (url === "/api/cinema/next-up") return Response.json({ items: [] });
    if (url === "/api/search?q=ab") return Response.json({ library: [], tmdb: [{ type: "movie", tmdbId: 777, title: "Absent", available: false }] });
    if (url === "/api/player/requests" && !init?.body) return Response.json({ requests: [] });
    if (url === "/api/player/requests") { requested = true; return Response.json({ ok: true }); }
    if (url === "/api/player/title/movie/777") return Response.json({
      tmdbId: 777, title: "Absent", genres: [], libraryId: null, downloading: null, requestState: requested ? "unreleased" : null,
    });
    if (url === "/api/jellyfin/playback/start") return Response.json({
      playSessionId: "s", mediaSourceId: "m", playbackInfo: { playMethod: "DirectPlay" }, manifestUrl: "/demo.mp4", isDirectPlay: true,
      subtitleTracks: [{ index: 3, language: "fra", url: "/sub.vtt" }],
    });
    return Response.json({ ok: true });
  }));
  const video = HTMLMediaElement.prototype;
  vi.spyOn(video, "play").mockResolvedValue();
  vi.spyOn(video, "pause").mockImplementation(() => {});
  vi.spyOn(video, "load").mockImplementation(() => {});
  document.body.innerHTML = new DOMParser().parseFromString(readFileSync("public/tv.html", "utf8"), "text/html").body.innerHTML;
  window.eval(source);
  await settle();
  document.querySelector<HTMLButtonElement>(".peopleRow button")!.click();
  await settle();

  // « Ma liste » porte aussi les titres absents de la bibliothèque.
  document.querySelector<HTMLElement>("#saved")!.click();
  await settle();
  expect(document.querySelector("#rails h2")).toHaveTextContent("Ma liste");
  press(13);
  await settle();
  expect(document.querySelector("#name h1")).toHaveTextContent("Absent");
  expect(focused()).toBe("Dans ma liste");
  const sent = () => calls.filter(([method, url]) => method === "POST" && url === "/api/player/requests");

  press(38);
  expect(focused()).toBe("Demander");
  press(13);
  await settle();
  expect(focused()).toBe("Annuler");
  press(13);
  await settle();
  expect(sent()).toHaveLength(0);
  press(38);
  press(13);
  await settle();
  press(38);
  press(13);
  await settle();
  expect(sent()).toEqual([["POST", "/api/player/requests", { type: "movie", tmdbId: 777 }]]);
  expect(document.querySelector("#meta em")).toHaveTextContent("Pas encore sorti");
  expect(document.querySelector(".ask")).toBeNull();

  // La recherche s'écrit au clavier de l'écran, et mène aussi à un titre absent.
  press(10009);
  await settle();
  press(10009);
  document.querySelector<HTMLElement>("#find")!.click();
  expect(focused()).toBe("a");
  expect(document.querySelector("#found h2")).toHaveTextContent("Recommandations");
  press(13);
  press(39);
  press(13);
  expect(document.querySelector("#found h2")).toHaveTextContent("ab");
  expect(document.querySelectorAll("#grid button")).toHaveLength(0);
  await vi.waitFor(() => expect(document.querySelectorAll("#grid button")).toHaveLength(1), { timeout: 2000 });
  expect(document.querySelector("#grid em")).toHaveTextContent("Pas encore là");
  for (let i = 0; i < 5; i++) press(39);
  expect(focused()).toContain("Absent");
  press(13);
  await settle();
  expect(document.querySelector("#name h1")).toHaveTextContent("Absent");

  // Lecture d'un film : l'apparence gardée par le site s'applique telle quelle.
  press(10009);
  await settle();
  document.querySelectorAll<HTMLElement>("nav button")[1].click();
  await settle();
  document.querySelector<HTMLElement>("#actions button")!.click();
  await settle();
  const sample = document.querySelector<HTMLElement>("#sample")!;
  expect(parseFloat(sample.style.fontSize)).toBeCloseTo(subtitleFontPx(1.2, innerWidth, innerHeight), 1);
  document.querySelector<HTMLElement>("#look")!.click();
  await settle();
  const values = () => Array.from(document.querySelectorAll("#tracks em"), el => el.textContent);
  expect(values()).toEqual(["Grande", "Jaune", "Boîte"]);
  press(37);
  expect(JSON.parse(localStorage.getItem("cine:subtitle-style")!)).toEqual({ ...style, size: 1 });
  press(10009);
  press(10009);
  vi.unstubAllGlobals();
});

it("propose exactement les choix du site", () => {
  const block = source.slice(source.indexOf("const styleChoices"), source.indexOf("let cueStyle"));
  const offered = (name: string) => {
    const line = block.split("\n").find(text => text.includes(`["${name}"`))!;
    return Array.from(line.slice(line.indexOf("[[")).matchAll(/\[+("?)([\w.]+)\1, /g), match => match[2]);
  };
  expect(offered("size")).toEqual(SUBTITLE_SIZES.map(size => String(size.value)));
  expect(offered("color")).toEqual(SUBTITLE_COLORS);
  expect(offered("background")).toEqual(SUBTITLE_BACKGROUNDS);
});

it("allume les sous-titres que le site allumerait", () => {
  const code = source.slice(source.indexOf("  const isForced"), source.indexOf("  // La langue en grand"));
  const helpers = source.slice(source.indexOf("  const twoLetters = {"), source.indexOf("  const isForced"));
  const choose = new Function(`const T = text => text; ${helpers}${code}; return chooseSubtitle;`)();
  const track = (index: number, language: string | null, title = "", more = {}) => ({ index, language, title, name: title, isDefault: false, isForced: false, ...more });
  const files = [
    [],
    [track(1, "eng", "Commentary"), track(2, "eng", "English (SDH)"), track(3, "eng", "English"), track(4, "fra", "Forcés"), track(5, "fra", "Français", { isDefault: true })],
    [track(1, "ara", "Arabic"), track(2, "fra", "", { isForced: true }), track(3, "fra", "SDH", { isHearingImpaired: true })],
    [track(1, "jpn"), track(2, "eng", "Forced", { isForced: true })],
  ];
  for (const tracks of files) for (const subtitleMode of ["Default", "Always", "OnlyForced", "None", "Smart"])
    for (const subtitleLanguage of [null, "fra", "eng"]) for (const spoken of [null, "fr", "en", "ja"]) {
      const prefs = { subtitleMode, subtitleLanguage, audioLanguage: null, playDefaultAudioTrack: false } as TrackPreferences;
      expect(choose(tracks, prefs, spoken)?.index ?? null, JSON.stringify([subtitleMode, subtitleLanguage, spoken])).toBe(chooseSubtitleTrack(tracks, prefs, spoken)?.index ?? null);
    }
});
