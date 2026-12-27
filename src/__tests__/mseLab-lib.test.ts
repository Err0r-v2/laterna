import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SegmentRemuxer } from "@/components/mseLab/segmentRemuxer";
import type { LightSession } from "@/lib/webcodecs/lightSession";
import { continuity, longestAround } from "@/lib/mseLab/continuity";
import { simulate } from "@/lib/mseLab/policy";
import { firstVariantUrl, laneChunk, laneInit, readInit, readPlaylist, readSamples, segmentIndexAt, stretchFirst } from "@/lib/webcodecs/lightSegments";

// Le labo « même lecteur, autre source » : lire les morceaux allégés, les raccorder, décider quand changer.

const M = 1e6;
const RUNGS = [{ name: "original", bps: 56 * M }, { name: "1080p", bps: 5.4 * M }, { name: "720p", bps: 2.4 * M }];

describe("quand descendre, quand remonter", () => {
  it("ne quitte pas l'original quand le lien le porte, ni quand il oscille autour du besoin", () => {
    expect(simulate(() => 100 * M, RUNGS)).toMatchObject({ switches: 0, stalls: 0 });
    const around = (t: number) => (56 + 6 * Math.sin(t / 7)) * M;
    expect(simulate(around, RUNGS).switches).toBe(0);
    expect(simulate(around, RUNGS, { naive: true }).switches).toBeGreaterThan(10);
  });
  it("descend quand le lien tombe et revient à l'original quand il se rétablit", () => {
    const { path, switches } = simulate((t) => (t < 60 || t > 200 ? 120 : 8) * M, RUNGS);
    expect(switches).toBe(2);
    expect(path).toMatch(/^original → \d+s 1080p → 2\d\ds original$/);
  });
  it("un lien en dents de scie ne fait pas l'aller-retour", () => {
    expect(simulate((t) => (Math.floor(t / 20) % 2 ? 10 : 90) * M, RUNGS).switches).toBe(1);
  });
  it("une coupure n'est pas une lenteur", () => {
    expect(simulate((t) => (t > 100 && t < 120 ? 0 : 100) * M, RUNGS).switches).toBe(0);
  });
});

describe("les morceaux de Jellyfin", () => {
  it("lit la liste et trouve le segment d'une position", () => {
    const list = readPlaylist('#EXTM3U\n#EXT-X-MAP:URI="init.mp4?a=1"\n#EXTINF:3.003, nodesc\n0.mp4\n#EXTINF:3.003, nodesc\n1.mp4\n#EXT-X-ENDLIST', "http://h/x/main.m3u8");
    expect(list.init).toBe("http://h/x/init.mp4?a=1");
    expect(list.segments.map((s) => [s.url, s.at])).toEqual([["http://h/x/0.mp4", 0], ["http://h/x/1.mp4", 3.003]]);
    expect([0, 3, 3.003, 99].map((t) => segmentIndexAt(list.segments, t))).toEqual([0, 0, 1, 1]);
    expect(() => readPlaylist("#EXTM3U\n#EXTINF:3,\n0.ts", "http://h/")).toThrow();
    expect(firstVariantUrl("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nmain.m3u8?b=2\n", "http://h/x/master.m3u8")).toBe("http://h/x/main.m3u8?b=2");
  });

  // Un film Dolby Vision arrêtait le labo sur iPhone (« piste dvh1 non prévue », 27/12/2026).
  it("lit l'en-tête Dolby Vision du moteur comme le HEVC qu'il est", () => {
    const hvcC = Uint8Array.from([1, 2, 0x20, 0, 0, 0, 0x90, 0, 0, 0, 0, 0, 153, 0xf0, 0, 0xfc, 0xfd, 0xfa, 0xfa, 0, 0, 0x0f, 0]);
    const entry = new Uint8Array(86 + 8 + hvcC.length);
    const v = new DataView(entry.buffer);
    v.setUint32(0, entry.length);
    entry.set(Buffer.from("dvh1"), 4);
    v.setUint32(86, 8 + hvcC.length);
    entry.set(Buffer.from("hvcC"), 90);
    entry.set(hvcC, 94);
    const info = { id: 1, kind: "video" as const, timescale: 24000, sampleEntry: entry, width: 3840, height: 2160, language: "und" };
    const lane = readInit(laneInit({ kind: "video", codec: "", mime: "", mediaStart: 0, info }, 10)).video!;
    expect(lane.info.timescale).toBe(24000);
    expect(lane.codec).toMatch(/^hvc1\.2\./);
  });

  it("réécrit chaque piste seule, décalée, sans toucher aux octets", () => {
    const file = new Uint8Array(readFileSync("src/__tests__/fixtures/mp4/d-fragmented.mp4"));
    const { video, audio } = readInit(file);
    for (const lane of [video, audio]) {
      if (!lane) continue;
      const before = readSamples(file, lane);
      const chunk = laneChunk(file, lane, 1, 2)!;
      const again = readInit(laneInit(lane, 10))[lane.kind]!;
      const after = readSamples(chunk.bytes, again);
      expect(after).toHaveLength(before.length);
      after.forEach((s, i) => expect(Buffer.from(s.data).equals(Buffer.from(before[i].data))).toBe(true));
      expect(after[1].decodeTime - after[0].decodeTime).toBe(before[1].decodeTime - before[0].decodeTime);
      expect(chunk.start).toBeGreaterThan(1.9);
    }
    expect(video).not.toBeNull();
  });

  it("étire la première image vers l'arrière, et elle seule", () => {
    const at = (decodeTime: number) => ({ decodeTime, duration: 10, compositionOffset: 5, isKeyframe: false, data: new Uint8Array() });
    const [first, second] = stretchFirst([at(100), at(110)], 30);
    expect([first.decodeTime, first.duration, first.compositionOffset, second.decodeTime]).toEqual([70, 40, 5, 110]);
  });
});

describe("le moteur du lecteur, nourri de segments", () => {
  it("avance d'un segment à l'autre, saute, et s'arrête au dernier", async () => {
    const asked: number[] = [];
    const segments = [0, 3, 6].map((at, index) => ({ index, url: "", at, duration: 3 }));
    const session = {
      segments, video: { kind: "video" }, audio: null, durationS: 9,
      chunk: async (index: number) => {
        asked.push(index);
        return { bytes: new Uint8Array([index]), start: segments[index].at, end: segments[index].at + 3 };
      },
    } as unknown as LightSession;
    const remuxer = new SegmentRemuxer(session);
    remuxer.seekTo(4);
    expect((await remuxer.nextSegment())?.endSeconds).toBe(6);
    // Un saut pendant l'attente : la suite part de là, pas du segment suivant.
    const pending = remuxer.nextSegment();
    remuxer.seekTo(0);
    await pending;
    await remuxer.nextSegment();
    remuxer.seekTo(8);
    await remuxer.nextSegment();
    expect(await remuxer.nextSegment()).toBeNull();
    expect(asked).toEqual([1, 2, 0, 2]);
    expect([remuxer.keyframeAtOrBefore(4), remuxer.keyframeAfter(4), remuxer.keyframeAfter(7)]).toEqual([3, 6, null]);
  });
});

describe("ce que les images montrées disent", () => {
  it("compte le trou, le recul et la plus longue attente", () => {
    const seen = [0, 1, 2, 5, 4, 5].map((n, i) => ({ at: i * 40 + (i > 3 ? 200 : 0), media: n * 0.04 }));
    expect(continuity(seen)).toEqual({ frames: 6, missed: 2, back: 1, longestMs: 240 });
    expect(continuity([])).toEqual({ frames: 0, missed: 0, back: 0, longestMs: 0 });
  });
  it("dit la coupure autour du raccord, et ne prend pas « rien vu » pour « aucune coupure »", () => {
    const seen = [{ at: 0, media: 5 }, { at: 40, media: 5.04 }, { at: 3000, media: 9 }, { at: 3040, media: 9.04 }];
    expect(longestAround(seen, 7)).toBe(2960);
    expect(longestAround(seen, 20)).toBeNull();
  });
});
