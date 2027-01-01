// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

/** La bande-annonce de l'affiche choisie, sur la TV (30/12/2026, DECISIONS.md §217). */
const film = (n: number) => ({ title: `Film ${n}`, jellyfinItemId: `m${n}`, radarrId: n, tmdbId: n, backdropUrl: `/fond/${n}`, posterUrl: `/affiche/${n}` });
const asked: { url: string; aborted: boolean }[] = [];
let answer: object, captions: object[], late: number;
const subtitles = () => asked.filter((entry) => entry.url.endsWith("/subtitles"));
const play = vi.fn(async () => {}), load = vi.fn();

class Request {
  status = 200;
  responseText = "";
  onload?: () => void;
  entry = { url: "", aborted: false };
  open(_: string, url: string) { this.entry.url = url; asked.push(this.entry); }
  abort() { this.entry.aborted = true; }
  send() { setTimeout(() => { if (this.entry.aborted) return; this.responseText = JSON.stringify(this.entry.url.endsWith("/subtitles") ? { language: "fr", cues: captions } : answer); this.onload?.(); }, this.entry.url.endsWith("/subtitles") ? late : 100); }
}

const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const codes = { ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40 };
const key = async (name: keyof typeof codes) => { document.body.dispatchEvent(new KeyboardEvent("keydown", { key: name, keyCode: codes[name], bubbles: true, cancelable: true })); await wait(0); };
// Chaque essai relance l'app : les écoutes de la précédente partent avec elle.
const listening: [EventTarget, string, EventListener][] = [];
const clip = () => document.querySelector<HTMLVideoElement>("#rails video");
const running = () => document.querySelector("#rails [data-clip]");

beforeEach(async () => {
  asked.length = 0;
  answer = { state: "ready", src: "/api/cinema/trailer/m1?v=k", start: 2, bars: 0 };
  captions = [];
  late = 100;
  play.mockClear(); load.mockClear();
  localStorage.clear();
  vi.useFakeTimers();
  vi.stubGlobal("XMLHttpRequest", Request);
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (url === "/api/auth/tv-profiles") return Response.json({ profiles: [{ id: "abc", name: "test", active: true }], canAdd: true });
    if (url === "/api/auth/me") return Response.json({ jfId: "abc", username: "test" });
    if (url === "/api/cinema/movies?view=tv") return Response.json({ items: [1, 2, 3].map(film), recentlyAdded: [1, 2, 3], spotlight: [1], top10: [] });
    return Response.json({ items: [] });
  }));
  for (const target of [document, window]) {
    const add = target.addEventListener.bind(target);
    vi.spyOn(target, "addEventListener").mockImplementation((type: string, listener: unknown, options?: unknown) => {
      listening.push([target, type, listener as EventListener]);
      add(type, listener as EventListener, options as AddEventListenerOptions);
    });
  }
  Object.assign(HTMLMediaElement.prototype, { play, pause: vi.fn(), load });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  document.body.innerHTML = new DOMParser().parseFromString(readFileSync("public/tv.html", "utf8"), "text/html").body.innerHTML;
  window.eval(readFileSync("public/tv/app.js", "utf8"));
  await wait(1500);
  document.querySelector<HTMLButtonElement>(".peopleRow button")!.click();
  await wait(1500);
  await key("ArrowDown");
  expect(document.querySelector("#rails .selected")).not.toBeNull();
});
afterEach(() => {
  listening.splice(0).forEach(([target, type, listener]) => target.removeEventListener(type, listener));
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("annule la préparation et coupe la lecture dès le retour au menu Films", async () => {
  const movies = document.querySelectorAll("nav button")[2] as HTMLButtonElement;
  movies.click();
  await wait(450);
  const pending = asked[asked.length - 1];
  await key("ArrowUp");
  expect(document.activeElement).toBe(movies);
  expect(pending.aborted).toBe(true);
  await wait(1500);
  expect(play).not.toHaveBeenCalled();
  await key("ArrowDown");
  await wait(950);
  expect(clip()).toBeNull();
  await wait(150);
  const video = clip()!;
  video.onplaying!(new Event("playing"));
  await key("ArrowUp");
  expect(document.activeElement).toBe(movies);
  expect(video.hasAttribute("src")).toBe(false);
  expect(clip()).toBeNull();
  await key("ArrowRight");
  await wait(1500);
  expect(play).toHaveBeenCalledTimes(1);
});

it("part après une seconde sur l'affiche, avec le son, et ne se montre qu'en mouvement", async () => {
  await wait(950);
  expect(clip()).toBeNull();
  await wait(100);
  expect(clip()!.getAttribute("src")).toBe("/api/cinema/trailer/m1?v=k");
  expect(clip()!.muted).toBe(false);
  expect(running()).toBeNull();
  clip()!.onplaying!(new Event("playing"));
  expect(running()).not.toBeNull();
  // Finie, l'image revient et rien ne repart.
  clip()!.onended!(new Event("ended"));
  await wait(5000);
  expect([clip(), running()]).toEqual([null, null]);
  expect(asked.map((entry) => entry.url)).toEqual(["/api/cinema/trailer/m1/ready?home=1", "/api/cinema/trailer/m1/subtitles"]);
});

it("s'arrête et rend le décodeur dès qu'on change d'affiche ; une affiche traversée ne demande rien", async () => {
  await wait(1100);
  const first = clip()!;
  load.mockClear();
  await key("ArrowRight");
  expect([first.isConnected, first.hasAttribute("src"), load.mock.calls.length]).toEqual([false, false, 1]);
  await wait(300);
  await key("ArrowRight");
  await wait(450);
  expect(asked.map((entry) => entry.url)).toEqual(["/api/cinema/trailer/m1/ready?home=1", "/api/cinema/trailer/m1/subtitles", "/api/cinema/trailer/m3/ready?home=1"]);
  // Quittée pendant que le serveur cherche : la demande est abandonnée.
  await key("ArrowLeft");
  expect(asked[2].aborted).toBe(true);
});

it("rien sans bande-annonce, et rien par-dessus une fiche", async () => {
  await wait(1100);
  expect(clip()).not.toBeNull();
  (document.querySelector("#rails .selected") as HTMLElement).click();
  await wait(3000);
  expect(clip()).toBeNull();
});

it("un titre sans bande-annonce garde son image", async () => {
  answer = { state: "unavailable", gone: false };
  await key("ArrowRight");
  await wait(3000);
  expect(clip()).toBeNull();
});

it("le son coupé dans le profil le reste", async () => {
  localStorage.setItem("tv:trailer-sound", "off");
  await key("ArrowRight");
  await wait(1100);
  expect(clip()!.muted).toBe(true);
});

it("ses sous-titres s'écrivent au bas de l'affiche, et le logo leur laisse la place tant qu'elle joue", async () => {
  type Cue = { text: string };
  const track = { mode: "", cues: [] as Cue[], activeCues: [] as Cue[], addCue(cue: Cue) { this.cues.push(cue); }, oncuechange: () => {} };
  Object.assign(HTMLMediaElement.prototype, { addTextTrack: () => track });
  vi.stubGlobal("VTTCue", class { constructor(public start: number, public end: number, public text: string) {} });
  captions = [{ start: 3, end: 5, text: "Une ligne\nl'autre" }];
  await key("ArrowRight");
  await wait(1100);
  // Pas avant que la vidéo se montre.
  expect(document.querySelector("[data-captioned]")).toBeNull();
  clip()!.onplaying!(new Event("playing"));
  expect(document.querySelector(".selected[data-captioned]")).not.toBeNull();
  track.activeCues = track.cues;
  track.oncuechange();
  expect(document.querySelector("[data-captioned] p")!.textContent).toBe("Une ligne\nl'autre");
  track.activeCues = [];
  track.oncuechange();
  expect(document.querySelector("[data-captioned] p")!.textContent).toBe("");
  await key("ArrowLeft");
  expect(document.querySelector("[data-captioned], #rails button p")).toBeNull();
});

it("coupés dans le profil, ils ne se demandent plus", async () => {
  await wait(1100);
  expect(subtitles()).toHaveLength(1);
  localStorage.setItem("cine:trailer-subtitles", "off");
  await key("ArrowRight");
  await wait(1100);
  expect(subtitles()).toHaveLength(1);
});

it("le logo monte dès que la vidéo se montre, même sans sous-titres ; préparés en cours de route, ils s'ajoutent", async () => {
  await key("ArrowRight");
  await wait(1100);
  clip()!.onplaying!(new Event("playing"));
  expect(document.querySelector(".selected[data-captioned]")).not.toBeNull();
  await wait(6000);
  expect(document.querySelector("[data-captioned] p")).toBeNull();
  late = 3000;
  captions = [{ start: 3, end: 5, text: "Bonjour." }];
  Object.assign(HTMLMediaElement.prototype, { addTextTrack: () => ({ addCue() {} }) });
  vi.stubGlobal("VTTCue", class {});
  await key("ArrowRight");
  await wait(1100);
  clip()!.onplaying!(new Event("playing"));
  await wait(1500);
  expect(document.querySelector("[data-captioned] p")).toBeNull();
  await wait(1500);
  expect(document.querySelector(".selected[data-captioned] p")).not.toBeNull();
});

it("regroupe les deux réglages et revient sur le bouton des bandes-annonces", async () => {
  document.querySelector<HTMLButtonElement>("#account")!.click();
  document.querySelector<HTMLButtonElement>("#trailers")!.click();
  await wait(1);
  const controls = document.querySelectorAll<HTMLButtonElement>('#panel [role="switch"]');
  expect(controls).toHaveLength(2);
  expect(document.activeElement).toBe(controls[0]);
  controls[0].click();
  await wait(1);
  expect(localStorage.getItem("tv:trailer-sound")).toBe("off");
  expect(controls[1].getAttribute("aria-checked")).toBe("true");
  await key("ArrowDown");
  controls[1].click();
  await wait(1);
  expect(localStorage.getItem("cine:trailer-subtitles")).toBe("off");
  document.dispatchEvent(new KeyboardEvent("keydown", { keyCode: 10009 }));
  expect(document.activeElement?.id).toBe("trailers");
});
