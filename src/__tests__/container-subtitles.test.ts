import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { subtitleMatroska } from "./helpers/subtitleMatroska";

/**
 * Une piste de sous-titres du conteneur lue par nous (DECISIONS.md §212) : la bonne piste quand des sous-titres en
 * images la précèdent, le fichier retrouvé à sa taille, et Jellyfin gardé pour tout ce qui n'est pas certain.
 */

const jf = vi.hoisted(() => ({ items: [] as unknown[], calls: 0 }));
vi.mock("@/lib/clients/jellyfin", () => ({
  jellyfin: {
    getItemsWithStreams: async () => {
      jf.calls++;
      return jf.items;
    },
  },
}));
const roots = await vi.hoisted(async () => {
  const f = await import("node:fs");
  const o = await import("node:os");
  const p = await import("node:path");
  const root = f.mkdtempSync(p.join(o.tmpdir(), "conteneur-st-"));
  process.env.MEDIA_ROOT = root;
  process.env.MOVIES_PATH = p.join(root, "movies");
  process.env.TV_PATH = p.join(root, "tv");
  return { root };
});

const { containerSubtitleVtt, localFileOf, textTrackFor } = await import("@/lib/containerSubtitles");
const { toWebVtt } = await import("@/lib/subtitleVtt");
const { parseSubtitles } = await import("@/lib/webcodecs/externalSubtitles");

const FORCED: [number, number, string][] = [[3, 1000, "MER DE BÉRING"]];
const FULL: [number, number, string][] = [
  [2, 1500, "<i>Vous & moi</i>"],
  [5, 2000, "{\\an8}En haut\nde l'image"],
  [9, 1800, "Fin."],
];

let n = 0;
/** Un film au disque, et ce que Jellyfin en dit — sous sa racine à lui. */
function film(tracks: Parameters<typeof subtitleMatroska>[1], streams: Record<string, unknown>[], over: Record<string, unknown> = {}) {
  const name = `Film ${++n}`;
  const local = path.join(roots.root, "movies", name, `${name}.mkv`);
  fs.mkdirSync(path.dirname(local), { recursive: true });
  const bytes = subtitleMatroska(30, tracks);
  fs.writeFileSync(local, bytes);
  jf.items = [{ Id: "i", MediaSources: [{ Id: "s", Path: `/media/movies/${name}/${name}.mkv`, Size: bytes.length, MediaStreams: streams, ...over }] }];
  return local;
}
const sub = (Index: number, over: Record<string, unknown> = {}) => ({ Type: "Subtitle", Codec: "subrip", Index, Language: "fre", ...over });
const texts = (vtt: string | null) => (vtt === null ? null : parseSubtitles(vtt).map((c) => [c.startSeconds, c.endSeconds, c.text]));

beforeEach(() => {
  (globalThis as unknown as { __containerSubtitles: { files: Map<string, unknown> } }).__containerSubtitles.files.clear();
});
afterAll(() => fs.rmSync(roots.root, { recursive: true, force: true }));

describe("containerSubtitleVtt", () => {
  const withImages = [
    { number: 7, codec: "S_TEXT/UTF8", language: "fre", name: "Forcés", forced: true, lines: FORCED },
    { number: 8, codec: "S_HDMV/PGS", language: "fre", lines: [[4, 500, "image"]] as [number, number, string][] },
    { number: 10, codec: "S_TEXT/UTF8", language: "fre", lines: FULL },
  ];

  it("rend la bonne piste quand une piste en images, tue par Jellyfin, la précède", async () => {
    film(withImages, [sub(0, { IsExternal: true, Path: "/x.srt" }), sub(7), sub(10)]);
    expect(texts(await containerSubtitleVtt("i", "s", 7))).toEqual([[3.25, 4.25, "MER DE BÉRING"]]);
    expect(texts(await containerSubtitleVtt("i", "s", 10))).toEqual([
      [2.25, 3.75, "Vous & moi"],
      [5.25, 7.25, "{\\an8}En haut\nde l'image"],
      [9.25, 11.05, "Fin."],
    ]);
  });

  it("n'écrit aucune balise de position en toutes lettres : un réglage WebVTT", async () => {
    film(withImages, [sub(7), sub(10)]);
    const vtt = (await containerSubtitleVtt("i", "s", 10))!;
    expect(vtt).toMatch(/^WEBVTT\n/);
    expect(vtt).not.toContain("\\an8");
    expect(vtt).toContain("00:00:05.250 --> 00:00:07.250 line:5%");
    expect(vtt).toContain("Vous &amp; moi");
  });

  it("garde les pistes lues, et a déjà lu les autres", async () => {
    const local = film(withImages, [sub(7), sub(10)]);
    expect(await containerSubtitleVtt("i", "s", 7)).not.toBeNull();
    await new Promise((r) => setTimeout(r, 100));
    // Le fichier parti : seule la mémoire peut encore répondre.
    fs.rmSync(local);
    expect(await containerSubtitleVtt("i", "s", 10)).not.toBeNull();
  });

  it("laisse à Jellyfin ce qui n'est pas certain", async () => {
    film(withImages, [sub(7), sub(10), sub(11)]);
    expect(await containerSubtitleVtt("i", "s", 7)).toBeNull(); // une piste de plus chez lui
    film(withImages, [sub(7), sub(10, { Language: "eng" })]);
    expect(await containerSubtitleVtt("i", "s", 10)).toBeNull(); // deux langues qui se contredisent
    film(withImages, [sub(7), sub(10)], { Size: 12 });
    expect(await containerSubtitleVtt("i", "s", 10)).toBeNull(); // un autre fichier
    film(withImages, [sub(0, { IsExternal: true }), sub(7), sub(10)]);
    expect(await containerSubtitleVtt("i", "s", 0)).toBeNull(); // posé à côté
    expect(await containerSubtitleVtt("i", "autre", 7)).toBeNull(); // une source d'un autre titre
    film([{ number: 2, codec: "S_TEXT/UTF8", language: "fre", lines: FULL, unindexed: true }], [sub(2)]);
    expect(await containerSubtitleVtt("i", "s", 2)).toBeNull(); // sans index : il faudrait relire tout le film
  });
});

describe("toWebVtt", () => {
  it("retire l'octet nul final et les lignes vides, et jette une réplique vide", () => {
    const vtt = toWebVtt([{ startMs: 3_661_005, endMs: 3_662_000, text: "Un\n\nDeux\0" }, { startMs: 5, endMs: 9, text: "\0" }]);
    expect(vtt).toBe("WEBVTT\n\n01:01:01.005 --> 01:01:02.000\nUn\nDeux\n");
  });
});

describe("localFileOf", () => {
  it("retrouve le fichier sous nos racines, à la même taille, et refuse de remonter", async () => {
    const local = film([{ number: 2, codec: "S_TEXT/UTF8", language: "fre", lines: FULL }], [sub(2)]);
    const size = fs.statSync(local).size;
    const tail = path.relative(path.join(roots.root, "movies"), local);
    expect(await localFileOf(`/ailleurs/films/${tail}`, size)).toBe(local);
    expect(await localFileOf(`/ailleurs/films/${tail}`, size + 1)).toBeNull();
    expect(await localFileOf(`/media/../${tail}`, size)).toBeNull();
  });
});

describe("textTrackFor", () => {
  const track = (number: number, language: string | null) => ({ number, codecId: "S_TEXT/UTF8", language, name: null, forced: false, hearingImpaired: false, indexed: 1 });
  it("une langue inconnue d'un côté ne contredit rien", () => {
    const source = { MediaStreams: [sub(4, { Language: undefined }), sub(6)] } as never;
    expect(textTrackFor(source, 6, [track(1, "en"), track(2, null)])?.number).toBe(2);
  });
});
