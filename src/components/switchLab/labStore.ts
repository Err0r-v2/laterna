import { leaveNative, playNative, playServer, stopLabStream } from "@/components/switchLab/phases";
import type { LabStream } from "@/components/lab/labStream";
import { cancelPrewarm } from "@/lib/lighterPrewarm";
import { reloadPage } from "@/lib/serverReload";
import { parsePlan, seriesOrder, type LabPlan, type LabResult, type Variant } from "@/lib/switchLab/plan";

/**
 * Le déroulé du labo de bascule (DECISIONS.md §207), à travers les rechargements : le plan, les résultats et la séance
 * Jellyfin ouverte vivent dans `sessionStorage`. Hors de React : une page, un seul essai à la fois.
 */

const PLAN_KEY = "cine:switch-lab-plan";
const RESULTS_KEY = "cine:switch-lab-results";
const STREAM_KEY = "cine:switch-lab-stream";
const ROUND_KEY = "cine:switch-lab-round";
const MAX_RESULTS = 40;
/** Entre deux essais : Jellyfin finit d'arrêter ffmpeg, et Safari de rendre la session HLS d'avant. */
const REST_MS = 5_000;

export interface LabView {
  step: "idle" | "native" | "server" | "rest";
  variant: Variant | null;
  /** Essais restants, celui en cours compris. */
  left: number;
  tap: boolean;
  results: LabResult[];
}

function read<T>(key: string, fallback: T): T {
  try {
    const raw = sessionStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}
function write(key: string, value: unknown): boolean {
  try {
    if (value === null) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

const IDLE: LabView = { step: "idle", variant: null, left: 0, tap: false, results: [] };
let view: LabView = IDLE;
let abort: AbortController | null = null;
/** Cette page a déjà lu une vidéo : WebKit n'y rouvrirait pas un HLS, l'essai suivant part d'une page neuve. */
let used = false;
const listeners = new Set<() => void>();

function set(next: Partial<LabView>): void {
  view = { ...view, ...next };
  for (const listener of listeners) listener();
}

export const labView = (): LabView => view;
export const emptyLabView = (): LabView => IDLE;
export function subscribeLab(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

const savePlan = (plan: LabPlan): boolean => write(PLAN_KEY, { ...plan, savedAt: Date.now() });

/** Un transcodage laissé par une page fermée en plein essai : arrêté dès que la page revient. */
function stopLeftover(): void {
  const stream = read<LabStream | null>(STREAM_KEY, null);
  if (!stream) return;
  write(STREAM_KEY, null);
  void stopLabStream(stream);
}

/** Au chargement de la page : les résultats déjà là, et l'essai qu'un rechargement a laissé en route. */
export function resumeLab(video: HTMLVideoElement): void {
  if (abort) return;
  stopLeftover();
  set({ results: read<LabResult[]>(RESULTS_KEY, []) });
  let raw: string | null = null;
  try {
    raw = sessionStorage.getItem(PLAN_KEY);
  } catch {
    // Stockage refusé : le labo ne peut pas passer un rechargement, `launchLab` le dira.
  }
  const plan = parsePlan(raw);
  write(PLAN_KEY, null);
  if (plan) void run(video, plan);
}

export type LabSettings = Pick<LabPlan, "itemId" | "title" | "at" | "mbps" | "prewarm">;

/** Lance un essai seul, ou les quatre dans l'ordre de la série. Faux : le stockage est refusé, rien n'est possible. */
export function launchLab(video: HTMLVideoElement, settings: LabSettings, only?: Variant): boolean {
  if (abort) return true;
  const round = read<number>(ROUND_KEY, 0);
  const queue = only ? [only] : seriesOrder(round);
  if (!only) write(ROUND_KEY, round + 1);
  const plan: LabPlan = { ...settings, runId: `bascule-${Date.now().toString(36)}`, queue, phase: "native", savedAt: Date.now() };
  if (!savePlan(plan)) return false;
  if (used) {
    reloadPage();
    return true;
  }
  write(PLAN_KEY, null);
  void run(video, plan);
  return true;
}

export function stopLab(): void {
  abort?.abort();
}

export function clearLab(): void {
  write(RESULTS_KEY, null);
  set({ results: [] });
}

async function run(video: HTMLVideoElement, plan: LabPlan): Promise<void> {
  const controller = new AbortController();
  abort = controller;
  used = true;
  const variant = plan.queue[0];
  set({ step: plan.phase, variant, left: plan.queue.length, tap: false });
  // La page fermée ou quittée en plein essai : le transcodage est arrêté tout de suite. Un rechargement voulu n'a plus
  // rien à arrêter ici — sa séance est refermée, ou sa préparation déjà passée à la page suivante.
  const leave = () => {
    cancelPrewarm();
    stopLeftover();
  };
  window.addEventListener("pagehide", leave);
  try {
    if (plan.phase === "native") {
      const nativeS = await playNative(video, plan, controller.signal);
      if (controller.signal.aborted) return;
      if (savePlan({ ...plan, phase: "server", nativeS, decidedAt: Date.now() })) {
        leaveNative(plan);
        reloadPage();
      }
      return;
    }
    const result = await playServer(
      video, plan, variant,
      { onStream: (stream) => write(STREAM_KEY, stream), onTap: (tap) => set({ tap }) },
      controller.signal
    );
    write(STREAM_KEY, null);
    if (controller.signal.aborted) return;
    const results = [...view.results, result].slice(-MAX_RESULTS);
    write(RESULTS_KEY, results);
    set({ results });
    const queue = plan.queue.slice(1);
    if (queue.length === 0) return;
    set({ step: "rest", left: queue.length, variant: queue[0] });
    await new Promise((resolve) => setTimeout(resolve, REST_MS));
    if (controller.signal.aborted) return;
    if (savePlan({ ...plan, queue, phase: "native", decidedAt: undefined, nativeS: undefined })) reloadPage();
  } finally {
    window.removeEventListener("pagehide", leave);
    abort = null;
    set({ step: "idle", variant: null, left: 0, tap: false });
    if (controller.signal.aborted) {
      cancelPrewarm();
      video.pause();
      video.removeAttribute("src");
      video.load();
    }
  }
}
