import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/** Le son Dolby donné à la TV dans sa propre piste (`apart`, link.js) : rien n'est perdu ni déplacé. */
const world: { LaternaLink?: { splitter(): (b: Uint8Array) => { sound: Uint8Array; picture: Uint8Array }; apart(source: unknown): void } } = {};
new Function("window", readFileSync("public/tv/link.js", "utf8"))(world);
const link = world.LaternaLink!;

const u32 = (...values: number[]) => values.flatMap(v => [v >>> 24, (v >>> 16) & 255, (v >>> 8) & 255, v & 255]);
const box = (type: string, ...parts: number[][]) => { const body = parts.flat(); return [...u32(8 + body.length), ...Buffer.from(type), ...body]; };
const trak = (id: number, kind: string) => box("trak", box("tkhd", u32(0, 0, 0, id)), box("mdia", box("hdlr", u32(0, 0), [...Buffer.from(kind)])));
const init = box("moov", trak(1, "vide"), trak(2, "soun"), box("mvex", box("trex", u32(0, 1, 1, 0, 0, 0)), box("trex", u32(0, 2, 1, 0, 0, 0))));
/** L'image a une taille par échantillon, le son une taille commune, comme les morceaux de Jellyfin. */
const fragment = (soundAt: number, pictureAt: number) => box("moof", box("mfhd", u32(0, 7)),
  box("traf", box("tfhd", u32(0x020000, 1)), box("tfdt", u32(0, 5)), box("trun", u32(0x201, 2, pictureAt, 3, 2))),
  box("traf", box("tfhd", u32(0x020010, 2, 4)), box("tfdt", u32(0, 9)), box("trun", u32(0x1, 2, soundAt))));
const size = fragment(0, 0).length;
const data = [1, 2, 3, 4, 5, 91, 92, 93, 94, 95, 96, 97, 98];
const segment = [...fragment(size + 13, size + 8), ...box("mdat", data)];
const text = (b: Uint8Array) => Buffer.from(b).toString("latin1");

describe("le son Dolby dans sa propre piste", () => {
  it("partage l'en-tête et les données sans en changer un octet", () => {
    const divide = link.splitter(), head = divide(Uint8Array.from(init)), part = divide(Uint8Array.from(segment));
    expect(text(head.sound)).toContain("soun");
    expect(text(head.sound)).not.toContain("vide");
    expect(text(head.picture)).not.toContain("soun");
    for (const [bytes, wanted] of [[part.picture, data.slice(0, 5)], [part.sound, data.slice(5)]] as const) {
      const b = Buffer.from(bytes), trun = b.indexOf("trun");
      expect([...b.subarray(b.indexOf("mdat") + 4)]).toEqual(wanted);
      // L'adresse mène au premier octet, comptée depuis le début du fragment.
      expect([...b.subarray(b.readInt32BE(trun + 12))]).toEqual(wanted);
    }
  });

  it("ne sépare que le Dolby mêlé à l'image", () => {
    const asked: string[] = [];
    const source = { addSourceBuffer: (type: string) => { asked.push(type); return { addEventListener() {} }; }, removeSourceBuffer() {} };
    link.apart(source);
    source.addSourceBuffer("video/mp4;codecs=mp4a.40.2,hvc1.2.4.L150.90");
    source.addSourceBuffer("video/mp4;codecs=ec-3,hvc1.2.4.L150.90");
    expect(asked).toEqual(["video/mp4;codecs=mp4a.40.2,hvc1.2.4.L150.90", 'video/mp4; codecs="hvc1.2.4.L150.90"', 'audio/mp4; codecs="ec-3"']);
  });
});
