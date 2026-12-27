import { firstVariantUrl, laneChunk, laneInit, readInit, readPlaylist, segmentIndexAt, type LaneChunk, type LaneInit, type PlaylistSegment } from "@/lib/mseLab/segments";
import { NetworkUnavailable } from "@/lib/webcodecs/byteSource";

/**
 * Une version allégée de Jellyfin, tirée par la page : la liste, l'en-tête et les segments, chacun demandé quand nous
 * le voulons. Le **segment** d'abord, l'en-tête ensuite : l'en-tête demandé seul fait partir ffmpeg au début du film.
 */

const RETRY_MS = [500, 1000, 2000];
/** Ce que la page garde en mémoire : de quoi basculer et rejouer un retour, pas davantage. */
const KEPT_SEGMENTS = 6;

export class LightSession {
  private readonly held = new Map<number, Promise<Uint8Array>>();
  private sequence = 1;
  readonly timings: { listMs: number; firstSegmentMs: number; initMs: number; firstBytes: number };

  private constructor(
    readonly segments: PlaylistSegment[],
    readonly video: LaneInit,
    readonly audio: LaneInit | null,
    timings: LightSession["timings"],
    private readonly abort: AbortController
  ) {
    this.timings = timings;
  }

  static async open(manifestUrl: string, at: number, onBytes: (bytes: number, ms: number) => void = () => {}): Promise<LightSession> {
    const abort = new AbortController();
    const began = performance.now();
    const text = async (url: string) => new TextDecoder().decode(await fetchBytes(url, abort.signal));
    const master = new URL(manifestUrl, location.href).href;
    let list = await text(master);
    let base = master;
    const variant = firstVariantUrl(list, master);
    if (variant) {
      base = variant;
      list = await text(variant);
    }
    const { init, segments } = readPlaylist(list, base);
    const listMs = performance.now() - began;
    const index = segmentIndexAt(segments, at);
    const segmentAt = performance.now();
    const first = await fetchBytes(segments[index].url, abort.signal);
    const firstSegmentMs = performance.now() - segmentAt;
    onBytes(first.byteLength, firstSegmentMs);
    const initAt = performance.now();
    const lanes = readInit(await fetchBytes(init, abort.signal));
    if (!lanes.video) throw new Error("version allégée sans image");
    const session = new LightSession(segments, lanes.video, lanes.audio, { listMs, firstSegmentMs, initMs: performance.now() - initAt, firstBytes: first.byteLength }, abort);
    session.held.set(index, Promise.resolve(first));
    return session;
  }

  bytes(index: number): Promise<Uint8Array> {
    let held = this.held.get(index);
    if (!held) {
      held = fetchBytes(this.segments[index].url, this.abort.signal);
      // Un échec n'est pas gardé : la demande suivante repart.
      held.catch(() => this.held.delete(index));
    }
    this.held.delete(index);
    this.held.set(index, held);
    while (this.held.size > KEPT_SEGMENTS) this.held.delete(this.held.keys().next().value!);
    return held;
  }

  /** Une piste du segment, sur l'horloge du lecteur (`shiftS` : son avance sur celle du fichier). */
  async chunk(index: number, lane: LaneInit, shiftS = 0, from?: number): Promise<LaneChunk | null> {
    return laneChunk(await this.bytes(index), lane, this.sequence++, shiftS, from);
  }

  get durationS(): number {
    const last = this.segments[this.segments.length - 1];
    return last ? last.at + last.duration : 0;
  }

  init(lane: LaneInit): Uint8Array {
    return laneInit(lane, this.durationS);
  }

  close(): void {
    this.abort.abort();
    this.held.clear();
  }
}

async function fetchBytes(url: string, signal: AbortSignal): Promise<Uint8Array> {
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(url, { signal });
      if (res.ok) return new Uint8Array(await res.arrayBuffer());
      if (res.status < 500 || attempt >= RETRY_MS.length) throw new Error(`segment allégé ${res.status}`);
    } catch (error) {
      if (signal.aborted) throw error;
      const answered = error instanceof Error && error.message.startsWith("segment allégé");
      if (answered) throw error;
      if (attempt >= RETRY_MS.length) throw new NetworkUnavailable(error instanceof Error ? error.message : String(error));
    }
    await new Promise((resolve) => setTimeout(resolve, RETRY_MS[attempt]));
  }
}
