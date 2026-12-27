import { describe, expect, it } from "vitest";
import type { SubtitleFrame, SubtitlePicture } from "@/lib/webcodecs/pgs/decode";
import { groupPictures, placeGroup } from "@/lib/webcodecs/pgs/place";

const picture = (x: number, y: number, width: number, height: number): SubtitlePicture => ({ x, y, width, height, rgba: new Uint8ClampedArray(0) });
const frame = (...pictures: SubtitlePicture[]): SubtitleFrame => ({ width: 1920, height: 1080, pictures });

const SCREENS = [
  { name: "téléphone couché", width: 844, height: 390 },
  { name: "téléphone debout", width: 390, height: 844 },
  { name: "tablette", width: 1180, height: 820 },
  { name: "ordinateur", width: 1920, height: 1080 },
  { name: "fenêtre basse", width: 700, height: 200 },
];
const VIDEOS = [{ width: 3840, height: 1600 }, { width: 1920, height: 1080 }, { width: 1440, height: 1080 }];

describe("la place d'un sous-titre en images (§208)", () => {
  it("jamais hors de l'écran, à toutes les tailles", () => {
    const shown = frame(picture(180, 850, 1560, 150), picture(20, 60, 700, 60), picture(1500, 500, 420, 60));
    for (const screen of SCREENS)
      for (const video of VIDEOS)
        for (const size of [0.75, 1, 1.45])
          for (const group of groupPictures(shown)) {
            const place = placeGroup(group, shown, screen, video, size);
            const at = `${screen.name} ${video.width}×${video.height} ×${size} ${group.edge}`;
            expect(place.left, at).toBeGreaterThanOrEqual(0);
            expect(place.left + place.width, at).toBeLessThanOrEqual(screen.width);
            expect(place.height, at).toBeLessThan(screen.height * 0.45);
            if (place.top !== null) expect(place.top + place.height, at).toBeLessThanOrEqual(screen.height);
            expect(place.width / place.height, at).toBeCloseTo(group.width / group.height, 3);
          }
  });

  it("en haut ce qui est prévu en haut, deux lignes d'un même bord ensemble", () => {
    const groups = groupPictures(frame(picture(700, 880, 500, 50), picture(650, 940, 600, 50), picture(800, 100, 300, 50)));
    expect(groups.map((g) => [g.edge, g.pictures.length])).toEqual([["bottom", 2], ["top", 1]]);
    expect(groups[0]).toMatchObject({ x: 650, y: 880, width: 600, height: 110 });
  });

  it("debout, agrandi jusqu'à la taille de nos lignes ; sinon la taille du disque", () => {
    const shown = frame(picture(860, 950, 200, 57));
    const [group] = groupPictures(shown);
    const video = { width: 3840, height: 1600 };
    expect(placeGroup(group, shown, { width: 390, height: 844 }, video, 1).height).toBeCloseTo(14, 0);
    expect(placeGroup(group, shown, { width: 1920, height: 1080 }, video, 1)).toMatchObject({ width: 200, height: 57, left: 860 });
    expect(placeGroup(group, shown, { width: 1920, height: 1080 }, video, 1.2).width).toBeCloseTo(240, 5);
  });
});
