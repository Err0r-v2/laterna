import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { castMasterPlaylist } from "@/lib/castMaster";
import { segmentAt } from "@/lib/hlsLists";
import { LinkMeter, slowLinkVerdict, type LinkMeasure } from "@/lib/slowLink";
import { LinkRecovery, nextLighter, openingAdvice, playbackLinkSlow, playbackLinkStarved, StutterWatch, type LighterStep } from "@/lib/slowLinkPolicy";

/**
 * La TV ne peut pas importer les règles du réseau (§78) : son moteur date de 2017 et sa page n'est pas
 * compilée. `public/tv/link.js` les réécrit. Ce fichier passe les mêmes mesures dans les deux versions :
 * un seuil changé d'un seul côté le fait échouer.
 */
interface Link {
  meter(clock: () => number): { open(): { headers(): void; received(n: number): void; end(): void }; recent(ms: number): LinkMeasure };
  next(measured: number | null, need: number, previous: LighterStep | null): LighterStep | null;
  opening(measure: LinkMeasure, need: number, elapsed: number, cut: boolean): { hint: boolean; prewarm: boolean; switchNow: boolean };
  proven(measure: LinkMeasure, need: number): boolean;
  slow(measure: LinkMeasure, need: number): boolean;
  starved(measure: LinkMeasure, need: number): boolean;
  stutter(): { ended(now: number, ms: number, weak?: boolean): string };
  recovery(): { check(now: number, measure: LinkMeasure, need: number): boolean };
  segmentAt(list: string, base: string, seconds: number): string | null;
  tidy(text: string, vision: boolean): string;
}
const world: { LaternaLink?: Link; URL: typeof URL } = { URL };
runInNewContext(readFileSync("public/tv/link.js", "utf8"), world);
const link = world.LaternaLink!;
const plain = <T,>(value: T): T => JSON.parse(JSON.stringify(value));

const measures: LinkMeasure[] = [0, 1000, 5000, 9999, 10_000, 20_000].flatMap(receivingMs =>
  [0, 100_000, 262_144, 1_000_000, 4_000_000, 20_000_000].map(bytes => ({ receivingMs, bytes })));
const needs = [300_000, 1_000_000, 4_000_000, 16_000_000, 80_000_000];

describe("le réseau sur la TV suit les règles du site", () => {
  it("choisit les mêmes paliers", () => {
    for (const measured of [null, 300_000, 700_000, 900_000, 1_400_000, 2_000_000, 5_000_000, 10_000_000, 60_000_000])
      for (const need of needs)
        for (const previous of [null, { targetBps: 350_000, tier: 4 }, { targetBps: 600_000, tier: 3 }, { targetBps: 1_000_000, tier: 3 }, { targetBps: 1_500_000, tier: 2 }, { targetBps: 2_500_000, tier: 1 }, { targetBps: 8_000_000, tier: 1 }])
          expect(plain(link.next(measured, need, previous))).toEqual(nextLighter(measured, need, previous));
  });

  it("dit la même chose d'une ouverture, d'une lenteur et d'une saccade", () => {
    for (const measure of measures) for (const need of needs) {
      expect(link.proven(measure, need)).toBe(slowLinkVerdict(measure, need) !== null);
      expect(link.slow(measure, need)).toBe(playbackLinkSlow(measure, need));
      expect(link.starved(measure, need)).toBe(playbackLinkStarved(measure, need));
      for (const elapsed of [4000, 8000, 10_000, 20_000]) for (const cut of [true, false]) {
        const { hint, prewarm, switchNow } = openingAdvice(measure, need, elapsed, cut);
        expect(plain(link.opening(measure, need, elapsed, cut))).toEqual({ hint, prewarm, switchNow });
      }
    }
    for (const weak of [false, true]) {
      const tv = link.stutter(), web = new StutterWatch();
      for (const [now, ms] of [[0, 900], [1000, 1500], [60_000, 2000], [70_000, 3000], [80_000, 1200], [400_000, 1200], [410_000, 1200], [420_000, 1200]])
        expect(tv.ended(now, ms, weak)).toBe(web.waitEndedSignal(now, ms, true, weak));
    }
  });

  it("mesure le même débit pour des requêtes parallèles", () => {
    let now = 0;
    const clock = () => now, tv = link.meter(clock), web = new LinkMeter(clock);
    const requests = [0, 1].map(() => [tv.open(), web.open()]);
    const each = (i: number, act: (request: ReturnType<LinkMeter["open"]>) => void) => requests[i].forEach(act);
    each(0, r => r.headers());
    now = 500; each(1, r => r.headers()); each(0, r => r.received(300_000));
    now = 2000; each(0, r => r.end()); each(1, r => r.received(700_000));
    now = 9000; each(1, r => r.end());
    now = 12_000;
    for (const span of [5000, 11_000, 30_000]) expect(plain(tv.recent(span))).toEqual(web.recentMeasure(span));
  });

  it("reconnaît le même retour du réseau", () => {
    const tv = link.recovery(), web = new LinkRecovery();
    const good = { bytes: 30_000_000, receivingMs: 2000 }, bad = { bytes: 3_000_000, receivingMs: 2000 };
    [good, good, bad, ...Array<LinkMeasure>(12).fill(good)].some((measure, i) => {
      const seen = web.check(i * 1000, measure, 80_000_000);
      expect(tv.check(i * 1000, measure, 80_000_000)).toBe(seen);
      return seen;
    });
    expect(web.recovered).toBe(true);
  });

  it("vise le même segment", () => {
    const list = "#EXTM3U\n#EXTINF:3.0,\na.mp4\n#EXTINF:3.0,\nb.mp4\n#EXTINF:2.5,\nc.mp4\n";
    for (const at of [0, 2.9, 3, 7, 99]) expect(link.segmentAt(list, "http://x/hls/main.m3u8", at)).toBe(segmentAt(list, "http://x/hls/main.m3u8", at)!.url);
  });

  it("garde la copie HDR et retire ce qui arrête hls.js sur une TV sans Dolby Vision", () => {
    const master = [
      "#EXTM3U",
      '#EXT-X-STREAM-INF:BANDWIDTH=9,VIDEO-RANGE=PQ,CODECS="hvc1.2.4.L153.B0,ec-3",SUPPLEMENTAL-CODECS="dvh1.08.06/db1p",RESOLUTION=3840x2160',
      "main.m3u8?a=1",
      '#EXT-X-STREAM-INF:BANDWIDTH=9,VIDEO-RANGE=SDR,CODECS="hvc1.1.6.L153.B0,ec-3"',
      "main.m3u8?b=1",
      '#EXT-X-STREAM-INF:BANDWIDTH=9,CODECS="avc1.640033,ec-3"',
      "main.m3u8?c=1",
      "",
    ].join("\n");
    const sdr = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=9,CODECS="avc1.640028"\nmain.m3u8\n';
    expect(link.tidy(master, true)).toBe(castMasterPlaylist(master));
    expect(link.tidy(master, false)).toBe(castMasterPlaylist(master).replace(',SUPPLEMENTAL-CODECS="dvh1.08.06/db1p"', ""));
    expect(link.tidy(master, false)).toContain("RESOLUTION=3840x2160");
    expect(link.tidy(sdr, false)).toBe(sdr);
  });
});
