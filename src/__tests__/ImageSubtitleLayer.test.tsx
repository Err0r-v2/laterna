// @vitest-environment jsdom
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ImageSubtitleLayer } from "@/components/playerNative/ImageSubtitleLayer";
import { ImageSubtitleFeed } from "@/lib/imageSubtitles";
import { MemoryByteSource } from "@/lib/webcodecs/byteSource";
import { PgsBlocks } from "@/lib/webcodecs/pgs/blocks";
import { line } from "./fixtures/pgsSynthetic";

const S = 1_000_000;
const sample = (seconds: number, data: Uint8Array) => ({ trackNumber: 9, timestampUs: seconds * S, durationUs: 2 * S, isKey: true, data });
const FILE = { timestampScaleNs: 1_000_000, durationSeconds: 100, tracks: [], cues: [], segmentDataStart: 0, segmentEnd: 1, firstClusterOffset: 0 };

describe("le calque des sous-titres en images (§208)", () => {
  let video: HTMLVideoElement;
  let feed: ImageSubtitleFeed;
  const edges = () => [...document.querySelectorAll<HTMLElement>("[data-image-subtitle]")].map((e) => e.dataset.imageSubtitle);
  const layer = (over: { offset?: number; hidden?: boolean; delay?: number } = {}) => (
    <ImageSubtitleLayer
      feed={feed}
      track={9}
      offset={over.offset ?? 0}
      size={1}
      hidden={over.hidden ?? false}
      chromeEdges={null}
      videoRef={{ current: video }}
      remuxRef={{ current: { presentationDelay: over.delay ?? 0 } as never }}
    />
  );
  const goTo = async (seconds: number) => {
    Object.defineProperty(video, "currentTime", { value: seconds, configurable: true });
    await act(async () => void video.dispatchEvent(new Event("timeupdate")));
  };

  beforeEach(() => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(private readonly tell: () => void) {}
        observe() {
          this.tell();
        }
        disconnect() {}
      }
    );
    HTMLCanvasElement.prototype.getContext = vi.fn(() => null) as never;
    video = document.createElement("video");
    feed = new ImageSubtitleFeed();
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });
  const ready = () => {
    const blocks = new PgsBlocks();
    blocks.attach(FILE, new MemoryByteSource(new Uint8Array(0)));
    feed.adopt(blocks);
  };

  it("suit l'horloge, en bas ou en haut, et s'efface à la fin de la réplique", async () => {
    ready();
    feed.push(sample(10, line(700, 900, 500, 40)));
    feed.push(sample(20, line(700, 80, 500, 40)));
    render(layer());
    await goTo(11);
    expect(edges()).toEqual(["bottom"]);
    await goTo(13);
    expect(edges()).toEqual([]);
    await goTo(21);
    expect(edges()).toEqual(["top"]);
    await goTo(10.5);
    expect(edges()).toEqual(["bottom"]);
  });

  it("compte le décalage du spectateur et celui du lecteur", async () => {
    ready();
    feed.push(sample(10, line(700, 900, 500, 40)));
    const view = render(layer({ offset: 5, delay: 0.25 }));
    await goTo(11);
    expect(edges()).toEqual([]);
    await goTo(15.2);
    expect(edges()).toEqual([]);
    await goTo(15.3);
    expect(edges()).toEqual(["bottom"]);
    view.rerender(layer({ offset: 0, delay: 0.25 }));
    await waitFor(() => expect(edges()).toEqual([]));
  });

  it("les blocs lus avant l'arrivée du module ne sont pas perdus", async () => {
    feed.push(sample(0, line(700, 900, 500, 40)));
    render(layer());
    await goTo(1);
    expect(edges()).toEqual([]);
    ready();
    await waitFor(() => expect(edges()).toEqual(["bottom"]));
  });

  it("laisse la place à une ligne de texte, et un bloc illisible ne casse rien", async () => {
    ready();
    feed.push(sample(10, line(700, 900, 500, 40)));
    feed.push(sample(20, Uint8Array.from([0x78, 0x9c, 1, 2, 3])));
    const view = render(layer());
    await goTo(11);
    view.rerender(layer({ hidden: true }));
    expect(edges()).toEqual([]);
    view.rerender(layer());
    await goTo(21);
    expect(edges()).toEqual([]);
    await goTo(11);
    expect(edges()).toEqual(["bottom"]);
  });
});
