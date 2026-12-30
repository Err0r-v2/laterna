// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TrailerSettings } from "@/lib/trailers/useTrailerSettings";
import type { TrailerReady } from "@/lib/trailers/ready";

const lab = vi.hoisted(() => ({ settings: undefined as TrailerSettings | undefined, answer: null as unknown, asked: [] as string[] }));
vi.mock("@/components/TranslationProvider", () => ({ useT: () => (key: string) => key }));
vi.mock("@/lib/trailers/useTrailerSettings", () => ({ useTrailerSettings: () => lab.settings }));
vi.mock("@/lib/trailers/ready", () => ({
  requestTrailer: (itemId: string) => {
    lab.asked.push(itemId);
    return lab.answer;
  },
}));
// Le vrai lecteur a ses propres tests ; ici, qu'il soit celui des films, et branché sur cette vidéo.
vi.mock("next/dynamic", () => ({
  default: () => function PlayerControls(props: { trailer?: boolean; title: string; videoRef: { current: HTMLVideoElement | null } }) {
    return <div data-testid="commandes" data-trailer={String(props.trailer)} data-title={props.title} />;
  },
}));

const { TrailerModal } = await import("@/components/TrailerModal");

const READY: TrailerReady = { state: "ready", src: "/api/cinema/trailer/film?v=abc", start: 6.33, bars: 0 };
const play = vi.fn(async () => {});
const open = async (props: Partial<Parameters<typeof TrailerModal>[0]> = {}) => {
  const onClose = vi.fn();
  render(<TrailerModal itemId="film" youtubeKey="abc" title="Inception" onClose={onClose} {...props} />);
  await act(async () => {});
  return onClose;
};
const video = () => document.querySelector("video")!;
const youtube = () => document.querySelector("iframe");

beforeEach(() => {
  vi.useFakeTimers();
  lab.settings = { enabled: true, banner: true, fallback: true };
  lab.answer = Promise.resolve(READY);
  lab.asked = [];
  play.mockReset().mockResolvedValue(undefined);
  Object.assign(HTMLMediaElement.prototype, { play, load: vi.fn(), pause: vi.fn() });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("la bande-annonce, dans le popup", () => {
  it("se lit sous les commandes du lecteur de films, après le carton", async () => {
    await open();
    expect(video().getAttribute("src")).toBe(`${READY.src}#t=6.33`);
    expect(screen.getByRole("status")).toBeTruthy();
    expect(screen.queryByTestId("commandes")).toBeNull();
    fireEvent.playing(video());
    expect(screen.getByTestId("commandes").dataset).toMatchObject({ trailer: "true", title: "Inception — cinema.trailer" });
    expect(screen.queryByRole("status")).toBeNull();
    expect(youtube()).toBeNull();
  });

  it("reprend où la bannière en était", async () => {
    await open({ startAt: 21.5 });
    expect(video().getAttribute("src")).toBe(`${READY.src}#t=21.5`);
  });

  it("se referme à la fin, à Échap et au clic à côté — jamais au clic dans l'image", async () => {
    for (const leave of [() => fireEvent.ended(video()), () => fireEvent.keyDown(window, { key: "Escape" }), () => fireEvent.click(screen.getByRole("dialog"))]) {
      const onClose = await open();
      fireEvent.click(video());
      act(() => vi.advanceTimersByTime(400));
      expect(onClose).not.toHaveBeenCalled();
      leave();
      act(() => vi.advanceTimersByTime(400));
      expect(onClose).toHaveBeenCalledTimes(1);
      cleanup();
    }
  });

  it("part muette quand le navigateur refuse le son sans geste", async () => {
    play.mockRejectedValueOnce(new DOMException("", "NotAllowedError"));
    await open();
    expect(video().muted).toBe(true);
    expect(play).toHaveBeenCalledTimes(2);
  });
});

describe("quand yt-dlp ne la lit pas", () => {
  it("ouvre le lecteur de YouTube, dans la même fenêtre", async () => {
    lab.answer = Promise.resolve({ state: "unavailable", gone: false });
    await open();
    expect(youtube()?.src).toContain("/embed/abc?");
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("l'ouvre aussi quand la vidéo casse, ou quand elle tarde trop", async () => {
    await open();
    fireEvent.error(video());
    expect(youtube()).not.toBeNull();
    cleanup();
    lab.answer = new Promise(() => {});
    await open();
    act(() => vi.advanceTimersByTime(11_000));
    expect(youtube()).toBeNull();
    act(() => vi.advanceTimersByTime(2_000));
    expect(youtube()).not.toBeNull();
  });

  it("le dit simplement si le repli est coupé, ou si la vidéo n'existe plus", async () => {
    lab.settings = { enabled: true, banner: true, fallback: false };
    lab.answer = Promise.resolve({ state: "unavailable", gone: false });
    await open();
    expect(screen.getByText("cinema.trailerUnavailable")).toBeTruthy();
    expect(youtube()).toBeNull();
    cleanup();
    lab.settings = { enabled: true, banner: true, fallback: true };
    lab.answer = Promise.resolve({ state: "unavailable", gone: true });
    await open();
    expect(screen.getByText("cinema.trailerUnavailable")).toBeTruthy();
  });

  it("ne demande rien au serveur, option coupée ou titre sans fichier", async () => {
    lab.settings = { enabled: false, banner: false, fallback: true };
    await open();
    expect(youtube()).not.toBeNull();
    cleanup();
    lab.settings = { enabled: true, banner: true, fallback: true };
    await open({ itemId: undefined });
    expect(youtube()).not.toBeNull();
    expect(lab.asked).toEqual([]);
  });

  it("attend de connaître les réglages avant de choisir", async () => {
    lab.settings = undefined;
    await open();
    expect(lab.asked).toEqual([]);
    expect(youtube()).toBeNull();
  });
});
