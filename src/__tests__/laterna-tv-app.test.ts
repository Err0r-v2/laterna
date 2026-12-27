// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { beforeEach, expect, it, vi } from "vitest";
import { isPublicPath } from "@/lib/publicPaths";

/** L'app Samsung (`tizen/`) : quelles adresses elle essaie pour ce qui est tapé à la télécommande. */
let tried: string[];
beforeEach(() => {
  tried = [];
  localStorage.clear();
  document.body.innerHTML = new DOMParser().parseFromString(readFileSync("tizen/index.html", "utf8"), "text/html").body.innerHTML;
  vi.stubGlobal("Image", class { set src(url: string) { if (url) tried.push(url.replace(/\?.*/, "")); } });
  window.eval(readFileSync("tizen/main.js", "utf8"));
});

function type(text: string) {
  document.querySelector("input")!.value = text;
  document.querySelector("form")!.dispatchEvent(new Event("submit", { cancelable: true }));
  return tried.map(url => url.replace("/tv/mark.svg", ""));
}

it.each([
  ["cinema.exemple.fr", ["https://cinema.exemple.fr", "http://cinema.exemple.fr"]],
  [" Cinema.Exemple.fr/tv.html ", ["https://cinema.exemple.fr", "http://cinema.exemple.fr"]],
  ["HTTPS://cinema.exemple.fr/", ["https://cinema.exemple.fr"]],
  ["http:/192.168.1.20:3000", ["http://192.168.1.20:3000"]],
  ["192.168.1.20", ["http://192.168.1.20:3000", "http://192.168.1.20", "https://192.168.1.20"]],
  ["nas.local:8080", ["http://nas.local:8080", "https://nas.local:8080"]],
])("essaie les bonnes adresses pour « %s »", (text, expected) => {
  expect(type(text)).toEqual(expected);
});

it("refuse ce qui n'est pas une adresse, sans rien demander au réseau", () => {
  for (const text of ["", "   ", "mon laterna"]) expect(type(text)).toEqual([]);
  expect(document.querySelector("#note")!.textContent).toContain("pas valide");
});

it("le serveur donne sans session le logo qui prouve qu'il est là", () => {
  expect(isPublicPath("/tv/mark.svg")).toBe(true);
  expect(readFileSync("public/tv/mark.svg", "utf8")).toBe(readFileSync("public/icon.svg", "utf8"));
});
