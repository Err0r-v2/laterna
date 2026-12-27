import { attachLight } from "@/components/mseLab/segmentRemuxer";
import { LightSession } from "@/components/mseLab/lightSession";
import { SameSource } from "@/components/mseLab/sameSource";
import { jellyfinAudioIndex } from "@/components/player/nativeHostHelpers";
import { negotiationBody } from "@/components/player/server/negotiationBody";
import { stopLabStream, type LabStream } from "@/components/switchLab/phases";
import { detectCodecSupport } from "@/lib/codecSupport";
import { touchHintHeaders } from "@/lib/deviceLabel";
import { fetchDirectInfo } from "@/lib/directInfo";
import { continuity, longestAround, type Continuity, type FrameSeen } from "@/lib/mseLab/continuity";
import type { MseSource } from "@/lib/webcodecs/mseSource";
import { probePlaybackPath, type RemuxPlayback } from "@/lib/webcodecs/remuxPlayback";

/**
 * Le labo « même lecteur, autre source » : le même film passe de l'original à deux versions allégées puis revient, sans
 * liste HLS et sans recharger la page, de trois façons — du plus sûr au plus fluide.
 *
 * - `fresh` : une MediaSource **neuve** sur le même élément à chaque passage. Coupure courte, rien à raccorder.
 * - `picture` : une seule MediaSource, l'image change, le son reste celui du fichier.
 * - `sound` : une seule MediaSource, l'image et le son changent — ce qu'un lien vraiment lent demande.
 *
 * Rien n'est annoncé à Jellyfin (`prewarm`), ni position, ni « vu ». Les deux séances allégées servent aux trois façons,
 * et le film avance de l'une à l'autre : revenir en arrière ferait repartir l'encodage.
 */

export const MODES = ["fresh", "picture", "sound"] as const;
export type Mode = (typeof MODES)[number];
export type Rung = "high" | "low";

/** Tout l'essai tient là-dedans, arrêt compris ; une façon qui n'aurait plus la place n'est pas commencée. */
const TOTAL_MS = 170_000;
const MODE_NEEDS_MS = 35_000;
/** Ce qui joue avant le premier passage, et après chacun. */
const PLAY_MS = 5_000;
const STEP_LIMIT_MS = 25_000;
/** L'avance donnée à l'ouverture de l'original pendant que la version allégée joue encore. */
const MEET_S = 2.5;
const RUNGS: Record<Rung, { mbps: number; h264: boolean }> = { high: { mbps: 5, h264: false }, low: { mbps: 2.5, h264: true } };

export interface LabStep {
  to: "original" | Rung;
  /** Ce qui joue après : codec et largeur, relevés, pas supposés. */
  codec?: string;
  width?: number;
  /** Attendu avant de pouvoir passer, pendant que l'image d'avant continue. */
  preparedMs?: number;
  /** Le plus long temps sans image nouvelle autour du passage. */
  cutMs?: number;
  picture?: Continuity;
  join?: SameSource["last"];
  /** Écart entre la dernière image d'avant et la première d'après, en secondes de film. */
  jumpS?: number;
  soundBytes?: number;
  /** La piste demandée à Jellyfin (son index) et ce qu'il en a fait. Sans index, il a pris sa piste par défaut. */
  sound?: string;
  waits?: number;
  spans?: string;
  error?: string;
}

export interface ModeResult {
  mode: Mode;
  steps: LabStep[];
  error?: string;
  skipped?: boolean;
}

export interface LabHooks {
  onMode: (mode: Mode, to: LabStep["to"] | null) => void;
  onResult: (result: ModeResult) => void;
}

type LabVideo = HTMLVideoElement & {
  requestVideoFrameCallback?: (callback: (now: number, frame: { mediaTime: number }) => void) => number;
  webkitAudioDecodedByteCount?: number;
};

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 160);
const soundOf = (video: LabVideo) => video.webkitAudioDecodedByteCount ?? 0;

export class MseLabRun {
  private readonly deadline = Date.now() + TOTAL_MS;
  private readonly abort = new AbortController();
  private readonly runId = `mse-${Date.now().toString(36)}`;
  private readonly sessions = new Map<Rung, Promise<LightSession>>();
  private readonly streams: LabStream[] = [];
  private readonly frames: FrameSeen[] = [];
  private watching = 0;
  private waits = 0;
  private failure: string | null = null;
  private muted = false;
  private at: number;
  /**
   * La piste son de l'original, en index Jellyfin. Sans elle, Jellyfin prenait la piste par défaut — une stéréo — quand
   * Lumen avait ouvert le 5.1 : le niveau du son changeait à chaque bascule (27/12/2026).
   */
  private audioIndex: number | undefined;

  constructor(
    private readonly video: LabVideo,
    /** La dernière image d'avant, posée par-dessus pendant qu'une MediaSource neuve s'ouvre. */
    private readonly still: HTMLCanvasElement,
    private readonly film: { itemId: string; title: string; at: number },
    private readonly hooks: LabHooks,
    private readonly playMs = PLAY_MS
  ) {
    this.at = film.at;
  }

  stop(why = "stop"): void {
    this.failure ??= why;
    this.abort.abort();
  }

  /** À appeler dans le geste : Safari n'accorde le son qu'à un élément qu'on a lancé du doigt. */
  async run(): Promise<ModeResult[]> {
    const { video } = this;
    video.muted = false;
    void video.play().catch(() => {});
    const off = new AbortController();
    const on = (target: EventTarget, type: string, handler: () => void) => target.addEventListener(type, handler, { signal: off.signal });
    on(video, "waiting", () => (this.waits += 1));
    // Page quittée ou écran éteint : iOS arrête la vidéo, plus rien de mesurable, et un encodage qui tournerait pour rien.
    on(document, "visibilitychange", () => document.visibilityState === "hidden" && this.stop("hidden"));
    on(window, "pagehide", () => {
      this.stop("hidden");
      this.release();
    });
    const results: ModeResult[] = [];
    try {
      for (const mode of MODES) {
        const result: ModeResult = { mode, steps: [] };
        if (this.abort.signal.aborted) break;
        if (Date.now() + MODE_NEEDS_MS > this.deadline) result.skipped = true;
        else {
          this.failure = null;
          this.hooks.onMode(mode, null);
          try {
            await (mode === "fresh" ? this.fresh(result.steps) : this.same(result.steps, mode));
          } catch (error) {
            result.error = this.failure ?? messageOf(error);
          }
        }
        results.push(result);
        this.hooks.onResult(result);
        this.log(result);
      }
    } finally {
      off.abort();
      this.watching += 1;
      this.still.hidden = true;
      this.release();
    }
    return results;
  }

  private release(): void {
    for (const session of this.sessions.values()) void session.then((s) => s.close(), () => {});
    this.sessions.clear();
    for (const stream of this.streams.splice(0)) void stopLabStream(stream);
  }

  // ——— les trois façons ———

  private async fresh(steps: LabStep[]): Promise<void> {
    const { video } = this;
    let original: RemuxPlayback | null = null;
    let light: MseSource | null = null;
    const onError = (message: string) => (this.failure ??= message);
    /** L'horloge du lecteur, moins l'avance que le remultiplexage lui donne sur le fichier. */
    const position = () => video.currentTime - (original?.presentationDelay ?? 0);
    try {
      original = await this.bounded((await this.probe(this.at)).start(video), (late) => late.destroy());
      await this.playing();
      // Préparées pendant que l'original joue, comme le ferait le lecteur.
      const plan: LabStep["to"][] = ["high", "low", "original"];
      await this.wait(() => false, this.playMs);
      const delay = original.presentationDelay;
      for (const to of plan) {
        this.hooks.onMode("fresh", to);
        const step: LabStep = { to };
        steps.push(step);
        const began = performance.now();
        // L'original s'ouvre à un endroit fixé d'avance : on y laisse arriver le film, sinon il sauterait de ce qui manque.
        // Le moteur prend cet endroit sur l'horloge du lecteur : sans son avance sur le fichier, cinq images repasseraient.
        const meetAt = position() + MEET_S;
        const probe = to === "original" ? await this.probe(meetAt + delay) : null;
        const session = to === "original" ? null : await this.bounded(this.session(to, position() + 0.5));
        if (session) await this.bounded(session.bytes(indexAt(session, position())));
        step.preparedMs = Math.round(performance.now() - began);
        if (probe) await this.wait(() => position() >= meetAt - 0.02, STEP_LIMIT_MS);
        this.check();
        const from = position();
        const before = this.frames.at(-1);
        const beforeS = before ? before.media - (original?.presentationDelay ?? 0) : from;
        this.watching += 1;
        this.hold();
        const sound = soundOf(video);
        this.waits = 0;
        const cutAt = this.frames.length;
        original?.destroy();
        light?.destroy();
        original = null;
        light = null;
        if (probe) original = await this.bounded(probe.start(video), (late) => late.destroy());
        else light = await this.bounded(attachLight(video, session!, from, { onError }), (late) => late.destroy());
        this.watch();
        await this.playing();
        if (!(await this.wait(() => this.frames.length > cutAt, STEP_LIMIT_MS))) throw new Error("timeout");
        this.still.hidden = true;
        const first = this.frames[cutAt];
        if (before) step.cutMs = Math.round(first.at - before.at);
        step.jumpS = round(first.media - (original?.presentationDelay ?? 0) - beforeS);
        await this.wait(() => false, this.playMs);
        step.picture = continuity(this.frames.slice(cutAt));
        if (session) step.sound = `piste ${this.audioIndex ?? "par défaut"} · ${session.audio?.mime ?? "aucun son"}`;
        this.finish(step, sound, session?.video.mime);
        this.at = position();
      }
    } finally {
      this.still.hidden = true;
      original?.destroy();
      light?.destroy();
    }
  }

  private async same(steps: LabStep[], mode: "picture" | "sound"): Promise<void> {
    const { video } = this;
    const probe = await this.probe(this.at);
    const { sizeBytes } = await this.bounded(fetchDirectInfo(this.film.itemId));
    const seconds = probe.chosen.plan.durationSeconds;
    const opening = SameSource.open(video, probe.chosen, this.at, true, sizeBytes && seconds ? (sizeBytes * 8) / seconds : 0);
    const source = await this.bounded(opening, (late) => late.destroy()).catch((error: unknown) => {
      probe.discard();
      throw error;
    });
    try {
      this.watch();
      await this.playing();
      await this.wait(() => source.error !== null, this.playMs);
      const plan: LabStep["to"][] = mode === "picture" ? ["high", "low", "original"] : ["high", "original"];
      for (const to of plan) {
        this.hooks.onMode(mode, to);
        const step: LabStep = { to };
        steps.push(step);
        this.waits = 0;
        const sound = soundOf(video);
        const from = this.frames.length;
        const began = performance.now();
        let session: LightSession | null = null;
        if (to === "original") {
          await this.bounded(source.toOriginal());
          await this.wait(() => source.last !== null || source.error !== null, STEP_LIMIT_MS);
        } else {
          session = await this.bounded(this.session(to, video.currentTime - source.delay));
          await this.bounded(source.toLight(session, to, "near", mode === "sound" ? "light" : "original"));
        }
        step.preparedMs = Math.round(performance.now() - began);
        step.join = source.last;
        if (source.error) throw new Error(source.error);
        if (!source.last) throw new Error("timeout");
        const { joinAt } = source.last;
        const passed = await this.wait(() => source.error !== null || video.currentTime > joinAt + this.playMs / 1000, STEP_LIMIT_MS);
        const seen = this.frames.slice(from);
        step.picture = continuity(seen);
        step.cutMs = longestAround(seen, joinAt) ?? undefined;
        step.spans = source.spans();
        if (session) step.sound = `piste ${this.audioIndex ?? "par défaut"} · ${session.audio?.mime ?? "aucun son"}`;
        this.finish(step, sound, session?.video.mime);
        if (source.error || !passed) throw new Error(source.error ?? "timeout");
        this.at = video.currentTime - source.delay;
      }
    } finally {
      this.watching += 1;
      source.destroy();
    }
  }

  // ——— les pièces ———

  private async probe(startSeconds: number) {
    const info = await this.bounded(fetchDirectInfo(this.film.itemId));
    if (info.refusedReason) throw new Error(info.refusedReason);
    this.check();
    const probing = probePlaybackPath({
      streamUrl: info.streamUrl,
      knownSize: info.sizeBytes,
      fileVersion: info.fileVersion ?? null,
      videoRangeType: info.video?.rangeType ?? null,
      startSeconds,
      onError: (message) => (this.failure ??= message),
    });
    const probe = await this.bounded(probing, (late) => late.discard());
    this.audioIndex = jellyfinAudioIndex(probe.chosen.remuxer.audioTracks(), info.audio, probe.audioTrackNumber ?? -1);
    return probe;
  }

  private session(rung: Rung, at: number): Promise<LightSession> {
    let opened = this.sessions.get(rung);
    if (!opened) {
      opened = this.open(rung, at);
      this.sessions.set(rung, opened);
      opened.catch(() => this.sessions.delete(rung));
    }
    return opened;
  }

  private async open(rung: Rung, at: number): Promise<LightSession> {
    const { mbps, h264 } = RUNGS[rung];
    const body = negotiationBody({
      itemId: this.film.itemId,
      cap: { maxBitrate: mbps * 1e6, step: { targetBps: mbps * 1e6, tier: 1 } },
      opts: { resumeAt: at, audioStreamIndex: this.audioIndex, ...(h264 ? { videoH264Only: true } : {}) },
      codecSupport: await detectCodecSupport(),
      disableAudioCodecs: [],
      castSession: false,
      // C'est la page qui tire les segments : la liste n'a pas à être chauffée pour Safari.
      nativeHls: false,
      bench: undefined,
      scene: false,
    });
    const res = await fetch("/api/jellyfin/playback/start", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...touchHintHeaders() },
      body: JSON.stringify({ ...body, prewarm: true }),
    });
    if (!res.ok) throw new Error(`start ${res.status}`);
    const data = (await res.json()) as { isDirectPlay?: boolean; manifestUrl?: string; playSessionId?: string; mediaSourceId?: string };
    if (data.isDirectPlay || !data.manifestUrl) throw new Error("direct");
    const stream: LabStream = {
      itemId: this.film.itemId,
      playSessionId: String(data.playSessionId ?? ""),
      mediaSourceId: String(data.mediaSourceId ?? ""),
      deviceId: new URL(data.manifestUrl, location.href).searchParams.get("DeviceId") ?? "",
    };
    // Arrêté pendant la négociation : la séance vient de naître, personne d'autre ne la refermera.
    if (this.abort.signal.aborted) void stopLabStream(stream);
    this.check();
    this.streams.push(stream);
    return LightSession.open(data.manifestUrl, at);
  }

  private check(): void {
    if (this.failure) throw new Error(this.failure);
    if (this.abort.signal.aborted) throw new Error("stop");
  }

  /** Attend un fait, sans dépasser ni son délai ni celui de l'essai entier. Une panne ou un arrêt lève. */
  private async wait(done: () => boolean, limitMs: number): Promise<boolean> {
    const end = Math.min(Date.now() + limitMs, this.deadline);
    while (!done()) {
      this.check();
      if (this.video.error) throw new Error(`media ${this.video.error.code}`);
      if (Date.now() > end) return false;
      await sleep(50);
    }
    return true;
  }

  /**
   * Une réponse du serveur ou du navigateur, tenue aux mêmes délais : un encodage qui ne vient pas ne prolonge pas l'essai,
   * ni un `play()` ou une ouverture que WebKit laisse en suspens (27/12/2026 : l'essai ne finissait jamais).
   */
  private async bounded<T>(work: Promise<T>, late?: (value: T) => void): Promise<T> {
    let settled = false;
    const mark = () => void (settled = true);
    work.then(mark, mark);
    try {
      if (!(await this.wait(() => settled, STEP_LIMIT_MS))) throw new Error("timeout");
    } catch (error) {
      // Abandonnée, elle peut encore aboutir : ce qu'elle ouvrirait n'aurait plus personne pour le fermer.
      if (late) void work.then(late, () => {});
      throw error;
    }
    return work;
  }

  private async playing(): Promise<void> {
    const { video } = this;
    if (this.watching === 0) this.watch();
    video.muted = this.muted;
    await this.bounded(video.play()).catch(async (error: unknown) => {
      // Une panne, un arrêt ou le délai lèvent ; une demande que le navigateur interrompt se juge à l'image.
      if (!(error instanceof DOMException)) throw error;
      if (error.name !== "NotAllowedError") return;
      // Le geste n'a pas porté jusqu'ici : l'image d'abord, et le relevé le dit.
      this.muted = video.muted = true;
      await this.bounded(video.play().catch(() => {}));
    });
  }

  private watch(): void {
    const id = ++this.watching;
    const next = (now: number, frame: { mediaTime: number }) => {
      if (id !== this.watching) return;
      this.frames.push({ at: now, media: frame.mediaTime });
      this.video.requestVideoFrameCallback?.(next);
    };
    this.video.requestVideoFrameCallback?.(next);
  }

  private hold(): void {
    const { still, video } = this;
    try {
      still.width = Math.min(1280, video.videoWidth);
      still.height = Math.round((still.width * video.videoHeight) / Math.max(1, video.videoWidth));
      still.getContext("2d")?.drawImage(video, 0, 0, still.width, still.height);
      still.hidden = false;
    } catch {
      // Sans image tenue, la coupure se voit en noir : la mesure est la même.
    }
  }

  private finish(step: LabStep, soundBefore: number, codec: string | undefined): void {
    step.width = this.video.videoWidth;
    step.codec = codec ?? "original";
    step.waits = this.waits;
    const sound = soundOf(this.video);
    // Le compteur repart de zéro avec une source neuve.
    step.soundBytes = sound >= soundBefore ? sound - soundBefore : sound;
  }

  /** Une ligne par façon au journal du banc (`bench.log`, `facts.essai: "mse"`). */
  private log(result: ModeResult): void {
    const failed = result.error ?? result.steps.find((s) => s.error)?.error;
    void fetch("/api/player/bench", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      keepalive: true,
      body: JSON.stringify({
        kind: "item",
        runId: this.runId,
        itemId: this.film.itemId,
        title: this.film.title,
        verdict: failed ? "fail" : result.skipped ? "warn" : "pass",
        checks: failed ? [{ id: "mse", verdict: "fail", detail: failed }] : [],
        facts: {
          essai: "mse",
          ...result,
          at: this.film.at,
          muted: this.muted,
          managed: "ManagedMediaSource" in window,
          changeType: ["ManagedSourceBuffer", "SourceBuffer"].some((name) => "changeType" in ((window as unknown as Record<string, { prototype: object } | undefined>)[name]?.prototype ?? {})),
          leftMs: this.deadline - Date.now(),
        },
      }),
    }).catch(() => {});
  }
}

const round = (seconds: number) => Math.round(seconds * 1000) / 1000;
const indexAt = (session: LightSession, at: number) => Math.max(0, session.segments.findLastIndex((s) => s.at <= at));
