import { segmentIndexAt } from "@/lib/webcodecs/lightSegments";
import { MseSource } from "@/lib/webcodecs/mseSource";
import type { MseCallbacks } from "@/lib/webcodecs/mseTypes";
import type { Remuxer, RemuxPlan, RemuxSegment } from "@/lib/webcodecs/remuxer";
import type { LightSession } from "@/lib/webcodecs/lightSession";

/**
 * Degré 1 : la version allégée jouée par le **moteur du lecteur** (`MseSource`, inchangé), dans une MediaSource neuve
 * sur le même élément. Cet objet a la forme du remultiplexeur que `MseSource` interroge ; il lui tend les segments de
 * Jellyfin au lieu de ceux du fichier. Reprises, sauts, budget de tampon et chien de garde sont donc ceux de la production.
 */
export class SegmentRemuxer {
  private index = 0;
  private startS = 0;
  private seeks = 0;
  constructor(private readonly session: LightSession) {}

  readonly seekable = true;
  readonly stopAhead = false;
  readonly stoppedShort = false;
  readonly copiedSoundMissing = false;
  readonly missingSoundFillable = false;
  rememberMissingSound(): void {}
  openingSettled(): void {}
  seekSettled(): void {}
  prepareSeek(): void {}
  networkSinceSeek(): null {
    return null;
  }
  networkSilentMs(): number {
    return 0;
  }
  resumeAfterByte(): null {
    return null;
  }
  diagnostics() {
    return { presentationDelaySeconds: 0, clampedSamples: 0, transcodedAudio: false, transcodedCodec: null, segmentStartSeconds: this.startS };
  }

  seekTo(seconds: number): void {
    this.seeks += 1;
    this.index = segmentIndexAt(this.session.segments, seconds);
  }
  keyframeAtOrBefore(seconds: number): number | null {
    return this.session.segments[segmentIndexAt(this.session.segments, seconds)]?.at ?? null;
  }
  keyframeAfter(seconds: number): number | null {
    return this.session.segments.find((s) => s.at > seconds)?.at ?? null;
  }

  async nextSegment(): Promise<RemuxSegment | null> {
    const index = this.index;
    const seeks = this.seeks;
    if (index >= this.session.segments.length) return null;
    const [video, audio] = await Promise.all([
      this.session.chunk(index, this.session.video),
      this.session.audio ? this.session.chunk(index, this.session.audio) : null,
    ]);
    // Un saut pendant l'attente a déplacé la lecture : ce morceau reste juste, la suite repart d'ailleurs.
    if (this.seeks === seeks) this.index += 1;
    this.startS = video?.start ?? this.startS;
    return { video: video ? [video.bytes] : [], audio: audio?.bytes ?? null, subtitles: [], endSeconds: video?.end ?? this.session.segments[index].at + this.session.segments[index].duration };
  }

  plan(): RemuxPlan {
    const { video, audio } = this.session;
    return {
      videoMimeType: video.mime,
      audioMimeType: audio?.mime ?? null,
      videoInit: this.session.init(video),
      audioInit: audio ? this.session.init(audio) : null,
      durationSeconds: this.session.durationS,
    };
  }
}

export function attachLight(video: HTMLVideoElement, session: LightSession, at: number, callbacks: MseCallbacks): Promise<MseSource> {
  const remuxer = new SegmentRemuxer(session);
  // `Remuxer` est une classe à membres privés : la forme lue par `MseSource` est la même, le type ne peut pas le savoir.
  return MseSource.attach(video, remuxer as unknown as Remuxer, remuxer.plan(), callbacks, at);
}
