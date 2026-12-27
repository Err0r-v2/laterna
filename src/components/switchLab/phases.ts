import { noteNativeHlsOpened } from "@/lib/nativeHlsOpened";
import { releaseHlsElement, withStartFragment } from "@/components/player/server/serverElement";
import { negotiationBody } from "@/components/player/server/negotiationBody";
import { detectCodecSupport } from "@/lib/codecSupport";
import { touchHintHeaders } from "@/lib/deviceLabel";
import { fetchDirectInfo } from "@/lib/directInfo";
import { carryPrewarmAcrossReload, cancelPrewarm, startPrewarm, takePrewarm, type PrewarmedStart } from "@/lib/lighterPrewarm";
import type { LighterStep } from "@/lib/slowLinkPolicy";
import { graceOf, readDetour, segmentsAsked, startsByTag, type LabPlan, type LabResult, type Variant } from "@/lib/switchLab/plan";
import type { LabRequest } from "@/lib/switchLab/relay";
import { probePlaybackPath, type RemuxPlayback } from "@/lib/webcodecs/remuxPlayback";

/**
 * Les deux moitiés d'un essai du labo de bascule (DECISIONS.md §207), de part et d'autre du rechargement.
 *
 * Elles refont la bascule de production avec ses propres pièces (préchauffage, corps de la négociation, `#t=`, attente
 * de 3 s, saut exact au `loadeddata`), sans passer par les hôtes du lecteur : rien d'eux n'est modifié. Deux écarts
 * voulus : la vidéo est muette, pour que Safari la lance sans geste dans la page rechargée ; et la négociation est
 * toujours marquée `prewarm`, donc **jamais annoncée à Jellyfin** — ni position, ni « vu », ni séance.
 */

/** Le lecteur natif joue ce temps-là avant la bascule. */
const NATIVE_PLAY_S = 12;
const NATIVE_LIMIT_MS = 40_000;
/** La bascule n'attend pas plus la préparation d'avance. */
const PREWARM_LIMIT_MS = 25_000;
const SERVER_LIMIT_MS = 45_000;
/** Après l'arrivée, la version allégée joue encore un peu : une image figée ne serait pas une réussite. */
const AFTER_MS = 5_000;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const stepOf = (plan: LabPlan): LighterStep => ({ targetBps: Math.round(plan.mbps * 1e6), tier: 1 });

async function until(done: () => boolean, limitMs: number, signal: AbortSignal): Promise<boolean> {
  const end = Date.now() + limitMs;
  while (!done()) {
    if (signal.aborted || Date.now() > end) return false;
    await sleep(100);
  }
  return true;
}

/**
 * Avant la bascule : le vrai moteur du lecteur natif, par MediaSource, jusqu'à la position demandée. Rend les secondes
 * jouées. Le moteur n'est pas refermé : en production non plus, c'est le rechargement qui l'emporte.
 */
export async function playNative(video: HTMLVideoElement, plan: LabPlan, signal: AbortSignal): Promise<number> {
  const from = Math.max(0, plan.at - NATIVE_PLAY_S);
  // Préparée là où le lecteur en est quand la lenteur se voit, donc avant la position de la bascule.
  const prewarm = plan.prewarm ? startPrewarm({ itemId: plan.itemId, step: stepOf(plan), startSeconds: from }) : null;
  let playback: RemuxPlayback | null = null;
  let failed = false;
  video.muted = true;
  try {
    const info = await fetchDirectInfo(plan.itemId);
    if (info.refusedReason) throw new Error(info.refusedReason);
    const probe = await probePlaybackPath({
      streamUrl: info.streamUrl,
      knownSize: info.sizeBytes,
      fileVersion: info.fileVersion ?? null,
      videoRangeType: info.video?.rangeType ?? null,
      startSeconds: from,
      onError: () => (failed = true),
    });
    if (signal.aborted) {
      probe.discard();
    } else {
      playback = await probe.start(video);
      await video.play().catch(() => {});
      await until(() => failed || video.currentTime >= from + NATIVE_PLAY_S, NATIVE_LIMIT_MS, signal);
    }
  } catch {
    // Ce titre ne passe pas par le lecteur natif : l'essai continue, et le dit (`nativeS` à zéro).
  }
  if (prewarm) await Promise.race([prewarm.ready, until(() => false, PREWARM_LIMIT_MS, signal)]);
  if (signal.aborted) {
    cancelPrewarm();
    playback?.destroy();
    return 0;
  }
  return playback ? Math.max(0, Math.round((video.currentTime - from) * 10) / 10) : 0;
}

/** Juste avant de recharger, comme `handOver` (PlayerHost) : la préparation prête passe la page, toute autre s'arrête. */
export function leaveNative(plan: LabPlan): void {
  if (!carryPrewarmAcrossReload(plan.itemId)) cancelPrewarm();
}

/** La séance Jellyfin d'un essai, de quoi l'arrêter. */
export interface LabStream {
  itemId: string;
  playSessionId: string;
  mediaSourceId: string;
  deviceId: string;
}

/** Arrête le transcodage chez Jellyfin par la route des préchauffages : ni rapport, ni position. */
export async function stopLabStream(stream: LabStream): Promise<boolean> {
  const post = (url: string, body: unknown) =>
    fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), keepalive: true }).then(
      (res) => res.ok,
      () => false
    );
  void post("/api/lab/switch", { playSessionId: stream.playSessionId, done: true });
  return post("/api/jellyfin/playback/stop", { ...stream, prewarm: true });
}

async function negotiate(plan: LabPlan): Promise<PrewarmedStart> {
  const step = stepOf(plan);
  const body = negotiationBody({
    itemId: plan.itemId,
    cap: { maxBitrate: step.targetBps, step },
    opts: { resumeAt: plan.at },
    codecSupport: await detectCodecSupport(),
    disableAudioCodecs: [],
    castSession: false,
    nativeHls: true,
    bench: undefined,
    scene: false,
  });
  const res = await fetch("/api/jellyfin/playback/start", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...touchHintHeaders() },
    body: JSON.stringify({ ...body, prewarm: true }),
  });
  if (!res.ok) throw new Error(`start ${res.status}`);
  return (await res.json()) as PrewarmedStart;
}

type FrameVideo = HTMLVideoElement & {
  requestVideoFrameCallback?: (callback: (now: number, frame: { mediaTime: number }) => void) => number;
};
const round = (seconds: number) => Math.round(seconds * 1000) / 1000;

/**
 * Après le rechargement : la version allégée, en HLS natif, comme la page rechargée du lecteur. `onStream` dit la séance
 * dès qu'elle existe, pour qu'une page fermée en route l'arrête ; `onTap`, que Safari attend un geste.
 */
export async function playServer(
  video: HTMLVideoElement,
  plan: LabPlan,
  variant: Variant,
  hooks: { onStream: (stream: LabStream) => void; onTap: (waiting: boolean) => void },
  signal: AbortSignal
): Promise<LabResult> {
  const decidedAt = plan.decidedAt ?? Date.now();
  const since = () => Date.now() - decidedAt;
  const result: LabResult = {
    variant, itemId: plan.itemId, title: plan.title, at: plan.at, mbps: plan.mbps, prewarm: plan.prewarm, prewarmUsed: false,
    nativeS: plan.nativeS ?? 0, pageMs: since(), segments: [], fromZero: false, backs: 0,
  };
  const onHidden = () => {
    if (document.visibilityState === "hidden") result.hidden = true;
  };
  document.addEventListener("visibilitychange", onHidden);
  const off = new AbortController();
  let stream: LabStream | null = null;
  try {
    await sleep(graceOf(variant));
    const warmed = plan.prewarm ? takePrewarm(plan.itemId) : null;
    result.prewarmUsed = !!warmed?.data;
    if (!warmed?.data && signal.aborted) throw new Error("abort");
    const data = warmed?.data ?? (await negotiate(plan));
    const url = String(data.castUrl ?? data.manifestUrl ?? "");
    stream = {
      itemId: plan.itemId,
      playSessionId: String(data.playSessionId ?? ""),
      mediaSourceId: String(data.mediaSourceId ?? ""),
      deviceId: new URL(url, location.href).searchParams.get("DeviceId") ?? "",
    };
    hooks.onStream(stream);
    if (data.isDirectPlay) throw new Error("direct");
    // Inscrit pour les quatre essais : le relevé des segments vient du relais, et l'aller-retour est le même pour tous.
    const armed = await fetch("/api/lab/switch", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ playSessionId: stream.playSessionId, itemId: plan.itemId, startAt: startsByTag(variant) ? plan.at : null }),
    });
    if (!armed.ok) throw new Error(`lab ${armed.status}`);
    if (signal.aborted) throw new Error("abort");

    let failure: string | null = null;
    let sought = false;
    const on = (type: string, handler: () => void) => video.addEventListener(type, handler, { signal: off.signal });
    on("error", () => (failure ??= `media ${video.error?.code ?? "?"}`));
    on("loadeddata", () => {
      if (sought) return;
      sought = true;
      result.firstPictureMs = since();
      result.firstPictureGapS = round(video.currentTime - plan.at);
      // Le saut exact, toujours : c'est lui qui pose le film à la seconde demandée, quel que soit le départ.
      on("seeked", () => {
        if (result.exactMs !== undefined) return;
        result.exactMs = since();
        result.clockGapS = round(video.currentTime - plan.at);
        (video as FrameVideo).requestVideoFrameCallback?.((_now, frame) => (result.landingS ??= round(frame.mediaTime - plan.at)));
      });
      video.currentTime = plan.at;
    });
    on("timeupdate", () => {
      if (result.exactMs !== undefined && video.currentTime > plan.at + 0.5) result.playingMs ??= since();
    });
    video.muted = true;
    result.sourceMs = since();
    noteNativeHlsOpened();
    video.src = startsByTag(variant) ? url : withStartFragment(url, plan.at);
    video.load();
    video.play().catch((error: unknown) => {
      if (error instanceof DOMException && error.name === "NotAllowedError") {
        result.tapped = true;
        hooks.onTap(true);
      }
    });
    on("playing", () => hooks.onTap(false));

    const arrived = await until(() => failure !== null || result.exactMs !== undefined, SERVER_LIMIT_MS, signal);
    if (signal.aborted) throw new Error("abort");
    if (failure) throw new Error(failure);
    if (!arrived) throw new Error("timeout");
    await until(() => failure !== null, AFTER_MS, signal);
    if (failure) throw new Error(failure);
    if (result.playingMs === undefined) result.error = "frozen";
  } catch (error) {
    result.error = error instanceof Error ? error.message.slice(0, 120) : "error";
  } finally {
    off.abort();
    document.removeEventListener("visibilitychange", onHidden);
    hooks.onTap(false);
  }
  if (stream) {
    const requests = await fetch(`/api/lab/switch?${new URLSearchParams({ playSessionId: stream.playSessionId, itemId: plan.itemId })}`)
      .then((res) => (res.ok ? (res.json() as Promise<{ requests: LabRequest[] }>) : { requests: [] }))
      .catch(() => ({ requests: [] as LabRequest[] }));
    result.segments = segmentsAsked(requests.requests).slice(0, 40);
    Object.assign(result, readDetour(result.segments, plan.at));
    logRun(plan, result, requests.requests);
    try {
      releaseHlsElement(video);
    } catch {
      // L'élément est déjà parti avec la page.
    }
    await stopLabStream(stream);
  } else {
    logRun(plan, result, []);
  }
  return result;
}

/** Une ligne au journal du banc d'essai (`bench.log`) : le relevé entier, pour le lire à côté des chiffres de l'écran. */
function logRun(plan: LabPlan, result: LabResult, requests: LabRequest[]): void {
  void fetch("/api/player/bench", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    keepalive: true,
    body: JSON.stringify({
      kind: "item",
      runId: plan.runId,
      itemId: plan.itemId,
      title: plan.title,
      verdict: result.error ? "fail" : "pass",
      checks: result.error ? [{ id: "bascule", verdict: "fail", detail: result.error }] : [],
      facts: { essai: "bascule", ...result, requests: requests.slice(0, 80) },
    }),
  }).catch(() => {});
}
