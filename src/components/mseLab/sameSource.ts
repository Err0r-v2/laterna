import { readInit, readSamples, stretchFirst, type LaneInit } from "@/lib/webcodecs/lightSegments";
import { BufferQueue } from "@/lib/webcodecs/bufferQueue";
import { mediaSegment } from "@/lib/webcodecs/mp4Muxer";
import { sourceConstructor } from "@/lib/webcodecs/mseSupport";
import type { ChosenPath } from "@/lib/webcodecs/pathSelector";
import type { LightSession } from "@/lib/webcodecs/lightSession";

/**
 * Degré 2 : une seule MediaSource du début à la fin. Le tampon image reçoit tour à tour les morceaux de l'original
 * (le vrai remultiplexeur) et ceux de la version allégée ; le tampon son garde la piste d'origine, sauf quand le
 * changement la demande aussi (`sound: "light"`), le seul cas où la règle « un tampon vivant ne change pas de piste » se discute.
 *
 * Le raccord se fait à une image clé **allégée**, soit près de la tête (`near`, l'image change tout de suite et ce
 * qui était d'avance est remplacé), soit au bout de l'avance (`tail`, rien de déjà reçu n'est jeté).
 * Labo seulement : ni saut, ni reprise après une éviction, ni source perdue — `MseSource` sait le faire, pas ceci.
 */

const LEAD_S = 12;
const BEHIND_S = 12;
/** Un iPhone refuse au-delà d'environ 105 Mio par tampon : au débit d'un 4K, ces deux parts comptent avant les secondes. */
const LEAD_BYTES = 45e6;
const BEHIND_BYTES = 25e6;
/** Le raccord le plus proche de la tête : de quoi envoyer et décoder l'image clé avant qu'elle soit due. */
const JOIN_MARGIN_S = 1.5;
const TICK_MS = 120;
/**
 * Une trame de son au plus (AC-3 : 32 ms). Les deux sons ne découpent pas aux mêmes instants : reprendre à la première
 * trame entière laissait un trou de 15 ms ; la norme, elle, accepte un recouvrement et coupe la trame d'avant.
 */
const SOUND_OVERLAP_S = 0.032;

export interface JoinReport {
  to: string;
  /** Horloge du lecteur. */
  joinAt: number;
  headAt: number;
  /** Le trou que la norme a ouvert devant le raccord, et comment il a été fermé. */
  holeS: number;
  stretched: boolean;
  /** Le trou resté après l'envoi, vu dans le tampon, et refermé de même. */
  gapS?: number;
  codecChange: "changeType" | "init";
  removeMs: number;
  appendMs: number;
}

type Feed = { kind: "original"; from: number } | { kind: "light"; session: LightSession; next: number };

export class SameSource {
  private readonly source: MediaSource | ManagedMediaSource;
  private videoOps!: BufferQueue;
  private audioOps: BufferQueue | null = null;
  private picture: Feed = { kind: "original", from: 0 };
  private sound: Feed = { kind: "original", from: 0 };
  private originalLane!: LaneInit;
  private originalEnd = 0;
  private busy: Promise<void> = Promise.resolve();
  private timer: ReturnType<typeof setInterval> | null = null;
  private pumping = false;
  private finished = false;
  private url: string | null = null;
  private leadS = LEAD_S;
  private behindS = BEHIND_S;
  /** Le dernier raccord : derrière lui, les images clés sont celles de la source d'avant. */
  private joinedAt = 0;
  delay = 0;
  error: string | null = null;
  originalBytes = 0;

  private constructor(
    private readonly video: HTMLVideoElement,
    private readonly chosen: ChosenPath,
    /** Fermer le trou d'un raccord. À faux : la norme nue, pour la mesurer. */
    private readonly fillHoles: boolean
  ) {
    const Source = sourceConstructor();
    if (!Source) throw new Error("pas de MediaSource");
    this.source = new Source();
  }

  static async open(video: HTMLVideoElement, chosen: ChosenPath, at: number, fillHoles = true, originalBps = 0): Promise<SameSource> {
    const self = new SameSource(video, chosen, fillHoles);
    if (originalBps > 0) {
      self.leadS = Math.min(LEAD_S, (LEAD_BYTES * 8) / originalBps);
      self.behindS = Math.min(BEHIND_S, (BEHIND_BYTES * 8) / originalBps);
    }
    await self.start(at);
    return self;
  }

  private async start(at: number): Promise<void> {
    const { plan, remuxer } = this.chosen;
    this.video.disableRemotePlayback = true;
    const opened = new Promise<void>((resolve, reject) => {
      this.source.addEventListener("sourceopen", () => resolve(), { once: true });
      setTimeout(() => reject(new Error("MediaSource jamais ouverte")), 15_000);
    });
    if ("ManagedMediaSource" in window) (this.video as unknown as { srcObject: unknown }).srcObject = this.source;
    else this.video.src = this.url = URL.createObjectURL(this.source as MediaSource);
    await opened;
    this.originalLane = readInit(plan.videoInit).video!;
    this.videoOps = new BufferQueue(this.source.addSourceBuffer(plan.videoMimeType));
    if (plan.audioMimeType) this.audioOps = new BufferQueue(this.source.addSourceBuffer(plan.audioMimeType));
    await this.append(this.videoOps, plan.videoInit);
    if (this.audioOps && plan.audioInit) await this.append(this.audioOps, plan.audioInit);
    this.source.duration = plan.durationSeconds + 1;
    if (at > 0) remuxer.seekTo(at);
    // Un premier morceau : il dit l'écart entre l'horloge du fichier et celle du lecteur.
    await this.readOriginal();
    this.delay = remuxer.diagnostics().presentationDelaySeconds;
    while (this.end(this.videoOps) < at + this.delay + 0.5) await this.readOriginal();
    this.video.currentTime = at + this.delay;
    this.timer = setInterval(() => void this.pump(), TICK_MS);
  }

  /** La fin de la plage sous la tête, tampon par tampon. */
  private end(ops: BufferQueue): number {
    const ranges = ops.buffer.buffered;
    let end = this.video.currentTime;
    for (let i = 0; i < ranges.length; i++) if (ranges.start(i) <= end + 0.2 && ranges.end(i) > end) end = ranges.end(i);
    return this.video.currentTime === 0 && ranges.length ? ranges.end(ranges.length - 1) : end;
  }

  private append(ops: BufferQueue, bytes: Uint8Array): Promise<void> {
    return ops.enqueue(() => ops.buffer.appendBuffer(bytes as BufferSource));
  }

  private async readOriginal(): Promise<void> {
    const segment = await this.chosen.remuxer.nextSegment();
    if (!segment) {
      this.finished = true;
      return;
    }
    this.originalBytes += segment.video.reduce((n, f) => n + f.byteLength, 0) + (segment.audio?.byteLength ?? 0);
    if (this.picture.kind === "original") {
      for (const fragment of segment.video) {
        const { from } = this.picture;
        if (from > 0) {
          // On remonte à l'original : rien avant l'image clé convenue.
          const samples = readSamples(fragment, this.originalLane);
          const shown = (samples[0].decodeTime + samples[0].compositionOffset) / this.originalLane.info.timescale;
          if (!samples[0].isKeyframe || shown < from - 0.01) continue;
          this.picture.from = 0;
          await this.joinOriginal(fragment, samples, shown);
          continue;
        }
        await this.append(this.videoOps, fragment);
      }
    }
    this.originalEnd = segment.endSeconds + this.delay;
    if (segment.audio && this.audioOps && this.sound.kind === "original") await this.append(this.audioOps, segment.audio);
  }

  private async readLight(feed: Extract<Feed, { kind: "light" }>, ops: BufferQueue, lane: "video" | "audio"): Promise<void> {
    const info = feed.session[lane];
    if (!info || feed.next >= feed.session.segments.length) return;
    const chunk = await feed.session.chunk(feed.next, info, this.delay, lane === "audio" ? this.end(ops) - SOUND_OVERLAP_S : undefined);
    feed.next += 1;
    if (chunk) await this.append(ops, chunk.bytes);
  }

  private pump(): Promise<void> {
    if (this.pumping || this.error) return this.busy;
    this.pumping = true;
    this.busy = (async () => {
      try {
        const managed = this.source as ManagedMediaSource;
        const allowed = typeof managed.streaming === "boolean" ? managed.streaming : true;
        const wanted = this.video.currentTime + (allowed ? this.leadS : Math.min(4, this.leadS));
        if (this.picture.kind === "light" && this.end(this.videoOps) < wanted) await this.readLight(this.picture, this.videoOps, "video");
        if (this.audioOps && this.sound.kind === "light" && this.end(this.audioOps) < wanted) await this.readLight(this.sound, this.audioOps, "audio");
        const needsOriginal = this.picture.kind === "original" || this.sound.kind === "original";
        const originalAt = this.picture.kind === "original" && this.picture.from === 0 ? this.end(this.videoOps) : this.originalEnd;
        if (needsOriginal && !this.finished && originalAt < wanted) await this.readOriginal();
        await this.trim();
      } catch (error) {
        this.error = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
      } finally {
        this.pumping = false;
      }
    })();
    return this.busy;
  }

  /**
   * Libère ce qui est joué, jusqu'à une image clé exactement : `remove` va de lui-même à l'image clé suivante, et sur un
   * fichier dont elles sont espacées de dix secondes elle est devant la tête — l'image en cours partait avec.
   */
  private async trim(): Promise<void> {
    const wanted = this.video.currentTime - this.behindS;
    if (wanted <= this.joinedAt) return;
    const file = wanted - this.delay;
    const key =
      this.picture.kind === "light"
        ? this.picture.session.segments.findLast((s) => s.at <= file)?.at
        : this.chosen.remuxer.keyframeAtOrBefore(file);
    if (key == null) return;
    const cut = key + this.delay - 0.002;
    for (const ops of [this.videoOps, this.audioOps]) {
      const ranges = ops?.buffer.buffered;
      if (ops && ranges?.length && ranges.start(0) < cut - 1) await ops.enqueue(() => ops.buffer.remove(0, cut));
    }
  }

  /** Rien d'autre n'écrit dans les tampons pendant un raccord. */
  private async alone<T>(work: () => Promise<T>): Promise<T> {
    while (this.pumping) await this.busy;
    this.pumping = true;
    try {
      return await work();
    } finally {
      this.pumping = false;
    }
  }

  private async describe(ops: BufferQueue, mime: string, init: Uint8Array): Promise<"changeType" | "init"> {
    const buffer = ops.buffer as SourceBuffer & { changeType?: (type: string) => void };
    const change = typeof buffer.changeType === "function";
    if (change) await ops.enqueue(() => buffer.changeType!(mime));
    await this.append(ops, init);
    return change ? "changeType" : "init";
  }

  /** Vide à partir du raccord, et dit le trou que la norme laisse devant : les images qui dépendaient de ce qui part. */
  private async clearFrom(joinAt: number): Promise<{ holeS: number; removeMs: number }> {
    const began = performance.now();
    await this.videoOps.enqueue(() => this.videoOps.buffer.remove(joinAt - 0.002, Infinity));
    const ranges = this.videoOps.buffer.buffered;
    let before = joinAt;
    for (let i = 0; i < ranges.length; i++) if (ranges.start(i) < joinAt) before = ranges.end(i);
    return { holeS: Math.max(0, joinAt - before), removeMs: performance.now() - began };
  }

  /**
   * Safari retire, à l'envoi, des images d'avant le raccord que son `remove` avait laissées : 40 à 170 ms de trou au retour
   * à l'original, trois films sur trois façons (iPhone, 27/12/2026). On regarde donc aussi après, et on étire d'autant.
   */
  private async closeGap(joinAt: number, lane: LaneInit, samples: ReturnType<typeof readSamples>): Promise<number> {
    const ranges = this.videoOps.buffer.buffered;
    let before = -1;
    let after = Infinity;
    for (let i = 0; i < ranges.length; i++) {
      if (ranges.end(i) > joinAt) after = Math.min(after, ranges.start(i));
      else before = Math.max(before, ranges.end(i));
    }
    const gapS = before >= 0 && Number.isFinite(after) ? Math.max(0, after - before) : 0;
    // Au-delà d'une demi-seconde, ce n'est plus un raccord : la tenir figerait l'image.
    if (this.fillHoles && gapS > 0.001 && gapS < 0.5) {
      const ticks = Math.ceil((joinAt - before) * lane.info.timescale);
      await this.append(this.videoOps, mediaSegment(lane.info, 1, stretchFirst(samples, ticks)));
    }
    return gapS;
  }

  last: JoinReport | null = null;

  private async joinOriginal(fragment: Uint8Array, samples: ReturnType<typeof readSamples>, joinAt: number): Promise<void> {
    const began = performance.now();
    const headAt = this.video.currentTime;
    const { holeS, removeMs } = await this.clearFrom(joinAt);
    const how = await this.describe(this.videoOps, this.chosen.plan.videoMimeType, this.chosen.plan.videoInit);
    const ticks = Math.round(holeS * this.originalLane.info.timescale);
    const stretched = this.fillHoles && ticks > 0;
    await this.append(this.videoOps, stretched ? mediaSegment(this.originalLane.info, 1, stretchFirst(samples, ticks)) : fragment);
    const gapS = await this.closeGap(joinAt, this.originalLane, samples);
    this.joinedAt = joinAt;
    this.last = { to: "original", joinAt, headAt, holeS, stretched, gapS, codecChange: how, removeMs, appendMs: performance.now() - began };
  }

  /** Passe à une version allégée. Rend ce que le raccord a fait ; la tête l'atteint à `joinAt`. */
  async toLight(session: LightSession, label: string, where: "near" | "tail", sound: "original" | "light"): Promise<JoinReport> {
    // Le segment est chargé avant de toucher au tampon : jusque-là, l'image d'avant continue.
    const target = () => (where === "near" ? this.video.currentTime + JOIN_MARGIN_S : Math.max(this.video.currentTime + JOIN_MARGIN_S, this.end(this.videoOps) - session.segments[0].duration));
    const indexFor = () => {
      const index = session.segments.findIndex((s) => s.at + this.delay >= target());
      if (index < 0) throw new Error("trop près de la fin");
      return index;
    };
    let index = indexFor();
    await session.bytes(index);
    return this.alone(async () => {
      if (session.segments[index].at + this.delay < this.video.currentTime + 0.3) index = indexFor();
      const began = performance.now();
      const headAt = this.video.currentTime;
      const bytes = await session.bytes(index);
      const lane = session.video;
      const shift = Math.round(this.delay * lane.info.timescale) - lane.mediaStart;
      const samples = readSamples(bytes, lane).map((s) => ({ ...s, decodeTime: s.decodeTime + shift }));
      const joinAt = (samples[0].decodeTime + samples[0].compositionOffset) / lane.info.timescale;
      const { holeS, removeMs } = await this.clearFrom(joinAt);
      const codecChange = await this.describe(this.videoOps, lane.mime, session.init(lane));
      const ticks = Math.round(holeS * lane.info.timescale);
      const stretched = this.fillHoles && ticks > 0;
      await this.append(this.videoOps, mediaSegment(lane.info, 1, stretched ? stretchFirst(samples, ticks) : samples));
      const gapS = await this.closeGap(joinAt, lane, samples);
      this.picture = { kind: "light", session, next: index + 1 };
      this.joinedAt = joinAt;
      if (sound === "light" && session.audio && this.audioOps) {
        const audioEnd = this.end(this.audioOps);
        await this.describe(this.audioOps, session.audio.mime, session.init(session.audio));
        this.sound = { kind: "light", session, next: session.segments.findIndex((s) => s.at + s.duration + this.delay > audioEnd) };
      }
      return (this.last = { to: label, joinAt, headAt, holeS, stretched, gapS, codecChange, removeMs, appendMs: performance.now() - began });
    });
  }

  /** Demande l'original : il reprend à la première image clé du fichier après la tête et sa marge. */
  async toOriginal(): Promise<void> {
    await this.alone(async () => {
      this.last = null;
      const { remuxer } = this.chosen;
      const wanted = this.video.currentTime + JOIN_MARGIN_S;
      const key = remuxer.keyframeAfter(wanted - this.delay);
      if (key === null) throw new Error("pas d'image clé après la tête");
      if (this.sound.kind === "light" && this.audioOps && this.chosen.plan.audioInit) {
        await this.describe(this.audioOps, this.chosen.plan.audioMimeType!, this.chosen.plan.audioInit);
        this.sound = { kind: "original", from: 0 };
      }
      // Lu bien plus loin que la tête quand seul le son en venait : on y revient.
      remuxer.seekTo(key);
      this.finished = false;
      this.originalEnd = 0;
      this.picture = { kind: "original", from: key + this.delay };
    });
  }

  spans(): string {
    const text = (ops: BufferQueue | null) => {
      try {
        const r = ops?.buffer.buffered;
        return r ? Array.from({ length: r.length }, (_, i) => `${r.start(i).toFixed(3)}–${r.end(i).toFixed(3)}`).join(" ") : "—";
      } catch {
        // Le navigateur a fermé la source : le tampon ne répond plus.
        return `fermé (${this.source.readyState})`;
      }
    };
    return `image ${text(this.videoOps)} | son ${text(this.audioOps)}`;
  }

  destroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.videoOps?.close();
    this.audioOps?.close();
    this.chosen.remuxer.close();
    this.video.removeAttribute("src");
    if (this.url) URL.revokeObjectURL(this.url);
    try {
      (this.video as unknown as { srcObject: unknown }).srcObject = null;
    } catch {
      this.video.load();
    }
  }
}
