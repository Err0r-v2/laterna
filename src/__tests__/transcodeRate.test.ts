import { expect, it } from "vitest";
import { TranscodeRate } from "@/lib/transcodeRate";

const frag = (sn: number, duration = 6) => ({ type: "main", sn, duration, level: 0, cc: 0 });

it("pondère les segments par leur durée et oublie les anciens pics", () => {
  const meter = new TranscodeRate();
  expect(meter.add(frag(0, 3), 45_000_000)).toBeNull();
  expect(meter.add(frag(1, 9), 105_000_000)).toBe(100_000_000);
  meter.add(frag(2), 3_000_000);
  meter.add(frag(3), 3_000_000);
  expect(meter.add(frag(4), 3_000_000)).toBe(4_000_000);
});

it("ignore init, doublons, sous-titres et durées invalides, repart après un saut ou un changement de niveau", () => {
  const meter = new TranscodeRate();
  meter.add(frag(0), 750_000);
  expect(meter.add({ ...frag(1), sn: "initSegment" }, 500)).toBeNull();
  expect(meter.add(frag(0), 500)).toBeNull();
  expect(meter.add({ ...frag(1), type: "subtitle" }, 500)).toBeNull();
  expect(meter.add(frag(1, 0), 500)).toBeNull();
  expect(meter.add(frag(1), 750_000)).toBe(1_000_000);
  expect(meter.add(frag(9), 750_000)).toBeNull();
  expect(meter.add({ ...frag(10), level: 1 }, 750_000)).toBeNull();
});
