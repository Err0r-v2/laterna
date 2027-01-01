import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { preparedJson } from "@/lib/cachedJson";
import { tvCatalogue } from "@/lib/tvCatalogue";

const world = { window: {} as Record<string, Record<string, string>> };
runInNewContext(readFileSync("public/tv/en.js", "utf8"), world);
const english = world.window.LaternaEnglish;
for (const lang of ["es", "de"]) runInNewContext(readFileSync("public/tv/" + lang + ".js", "utf8"), world);
const app = readFileSync("public/tv/app.js", "utf8"), page = readFileSync("public/tv.html", "utf8");

/** Les mots passés à `T(…)`, ceux de `plural(n, "…")`, et ceux que `tv.html` montre. */
const inApp = [...app.matchAll(/\bT\("([^"]*)"\)/g), ...app.matchAll(/plural\([^,]+, "([^"]*)"\)/g)].map(m => m[1]);
const inPage = [...page.matchAll(/>([^<>]*\p{L}[^<>]*)</gu), ...page.matchAll(/(?:aria-label|placeholder)="([^"]*)"/g)].map(m => m[1].trim());
// Les mêmes mots dans les deux langues.
const shared = ["Laterna TV", "Laterna", "Audio", "Options"];

describe("Langues de Laterna TV", () => {
  it.each(Object.entries(world.window))("%s traduit toutes les clés et conserve les paramètres", (_, dictionary) => {
    const words = new Set([...inApp, ...inPage.filter(word => !shared.includes(word))]);
    expect([...words].filter(word => !dictionary[word] || word.includes("{}") !== dictionary[word].includes("{}"))).toEqual([]);
    expect(Object.keys(dictionary).filter(word => !words.has(word))).toEqual([]);
  });

  it("ne laisse pas de texte français hors de T", () => {
    const code = app.split("\n").filter(line => !line.trim().startsWith("//")).join("\n").replace(/\bT\("[^"]*"\)/g, "");
    const left = [...code.matchAll(/"([^"\n]*)"/g)].map(m => m[1]).filter(text => /[éèàêçôûî’]/.test(text));
    // Les messages d'erreur internes, et le nom de l'autre langue dans le profil.
    expect(left.filter(text => !["abandonné", "Français", "Español"].includes(text) && !english[text])).toEqual([]);
  });

  it("sert les genres dans la langue de l'appareil", () => {
    const input = { spotlight: [], top10: [], recentlyAdded: [], items: [{ title: "Dune", genres: ["Science Fiction"] }] };
    const genres = (locale: "fr" | "en") => JSON.parse(tvCatalogue(preparedJson(`essai-${locale}`, { ...input, locale }), input, locale).json).items[0].genres[0];
    expect(genres("en")).toMatch(/^sci/i);
    expect(genres("fr")).not.toBe(genres("en"));
  });
});
