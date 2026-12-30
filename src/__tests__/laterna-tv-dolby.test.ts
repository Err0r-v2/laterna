import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/** Le son Dolby que la TV annonce puis refuse avec l'image (Harry Potter, 27/12/2026). */
const app = readFileSync("public/tv/app.js", "utf8");
const memory = app.slice(app.indexOf('  const DOLBY_KEY'), app.indexOf("  const soundOf"));
const start = (kept: unknown, agent = "TV") => {
  const dolby: Record<string, boolean> = { ac3: true, eac3: true };
  const localStorage = { getItem: () => (typeof kept === "string" ? kept : JSON.stringify(kept)) };
  new Function("dolby", "localStorage", "navigator", memory)(dolby, localStorage, { userAgent: agent });
  return dolby;
};

describe("le Dolby refusé par la TV", () => {
  it("ne redemande pas le format refusé, et garde l'autre", () => {
    expect(start({ agent: "TV", codecs: ["eac3"] })).toEqual({ ac3: true, eac3: false });
  });
  it("oublie quand la TV change de moteur, et survit à une valeur illisible", () => {
    expect(start({ agent: "ancienne", codecs: ["eac3"] })).toEqual({ ac3: true, eac3: true });
    expect(start("{")).toEqual({ ac3: true, eac3: true });
    expect(start(null)).toEqual({ ac3: true, eac3: true });
  });
  it("envoie des événements que le journal accepte", async () => {
    const { isPlayerEventKind } = await import("@/lib/playerLog");
    const kinds = [...app.matchAll(/\bnote\("([a-z]+)"/g)].map(match => match[1]);
    expect(kinds).toEqual(expect.arrayContaining(["error", "stall"]));
    kinds.forEach(kind => expect(isPlayerEventKind(kind)).toBe(true));
  });
});
