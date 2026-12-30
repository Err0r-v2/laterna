// @vitest-environment jsdom
import { act, cleanup, fireEvent, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { STILL_MS, useWideBanner } from "@/lib/trailers/useWideBanner";

/** Un écran de 1512 × 861 : la bannière en prend 379, les rangées 482. */
const TOP = 379;
let translated = 0;
const rows = { offsetHeight: 482, offsetTop: TOP, getBoundingClientRect: () => ({ top: TOP + translated }) } as unknown as HTMLElement;
const video = (bars: number) => ({ offsetHeight: 850, dataset: { bars: String(bars) } }) as unknown as HTMLVideoElement;
const mount = (preview: boolean, bars = 0, playing: string | null = "f1") => {
  const refs = [{ current: rows }, { current: video(bars) }] as const;
  return renderHook(({ key }) => {
    const shift = useWideBanner(key, preview, ...refs);
    translated = shift;
    return shift;
  }, { initialProps: { key: playing } });
};
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const point = (type: "pointerMove" | "pointerDown", y: number) => fireEvent(window, new MouseEvent(type.toLowerCase(), { clientY: y }));

beforeEach(() => { vi.useFakeTimers(); translated = 0; });
afterEach(() => { cleanup(); vi.useRealTimers(); });

it("descend les rangées une fois qu'on ne touche plus à rien, en gardant leur haut à l'écran", async () => {
  const { result } = mount(false);
  await wait(STILL_MS - 50);
  expect(result.current).toBe(0);
  await wait(60);
  expect(result.current).toBe(482 - 136);
});

it("s'arrête au bas de l'image d'un film en 2.39", async () => {
  const { result } = mount(false, 0.128);
  await wait(STILL_MS);
  expect(result.current).toBe(Math.round(850 * (1 - 0.256)) - TOP);
});

it("« À la une » : la souris va aux boutons sans rien ramener, et ramène tout en touchant les rangées", async () => {
  const { result } = mount(false);
  await wait(STILL_MS);
  point("pointerMove", 500);
  expect(result.current).toBeGreaterThan(0);
  point("pointerMove", 800);
  expect(result.current).toBe(0);
  await wait(STILL_MS);
  expect(result.current).toBeGreaterThan(0);
});

it("une affiche choisie : le moindre mouvement ramène les rangées", async () => {
  const { result } = mount(true);
  await wait(STILL_MS);
  point("pointerMove", 100);
  expect(result.current).toBe(0);
});

it.each(["wheel", "keydown"])("%s ramène les rangées, et chaque geste repousse la descente", async (type) => {
  const { result } = mount(false);
  await wait(STILL_MS - 100);
  act(() => { window.dispatchEvent(new Event(type)); });
  await wait(200);
  expect(result.current).toBe(0);
  await wait(STILL_MS);
  expect(result.current).toBeGreaterThan(0);
  act(() => { window.dispatchEvent(new Event(type)); });
  expect(result.current).toBe(0);
});

it("la bande-annonce finie, l'accueil reprend sa place et n'écoute plus rien", async () => {
  const { result, rerender } = mount(false);
  await wait(STILL_MS);
  rerender({ key: null });
  expect(result.current).toBe(0);
  await wait(10_000);
  expect(result.current).toBe(0);
});
