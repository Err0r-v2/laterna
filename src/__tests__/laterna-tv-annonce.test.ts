// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

/** La bande-annonce de l'affiche choisie, sur la TV (30/12/2026, DECISIONS.md §217). */
const film = (n: number) => ({ title: `Film ${n}`, jellyfinItemId: `m${n}`, radarrId: n, tmdbId: n, backdropUrl: `/fond/${n}`, posterUrl: `/affiche/${n}` });
const asked: { url: string; aborted: boolean }[] = [];
let answer: object;
const play = vi.fn(async () => {}), load = vi.fn();

class Request {
  status = 200;
  responseText = "";
  onload?: () => void;
  entry = { url: "", aborted: false };
  open(_: string, url: string) { this.entry.url = url; asked.push(this.entry); }
  abort() { this.entry.aborted = true; }
  send() { setTimeout(() => { if (this.entry.aborted) return; this.responseText = JSON.stringify(answer); this.onload?.(); }, 100); }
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
  play.mockClear(); load.mockClear();
  localStorage.clear();
  vi.useFakeTimers();
  vi.stubGlobal("XMLHttpRequest", Request);
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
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
  await key("ArrowDown");
  expect(document.querySelector("#rails .selected")).not.toBeNull();
});
afterEach(() => {
  listening.splice(0).forEach(([target, type, listener]) => target.removeEventListener(type, listener));
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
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
  expect(asked).toHaveLength(1);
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
  expect(asked.map((entry) => entry.url)).toEqual(["/api/cinema/trailer/m1/ready?home=1", "/api/cinema/trailer/m3/ready?home=1"]);
  // Quittée pendant que le serveur cherche : la demande est abandonnée.
  await key("ArrowLeft");
  expect(asked[1].aborted).toBe(true);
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
