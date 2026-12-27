import { config } from "@/lib/config";
import { jellyfin } from "@/lib/clients/jellyfin";
import { firstVariant, indexedAt, listSegments, type ListedSegment } from "@/lib/hlsLists";
import { jellyfinAuthHeaders } from "@/lib/jellyfinAuth";
import { filterStreamQuery } from "@/lib/streamQuery";
import { admitTranscode, forgetTranscode } from "@/lib/transcodeBudget";

/**
 * « La version allégée existe-t-elle autour de cette position ? » — la seule question de la bascule, posée et
 * tenue par le serveur (27/12/2026, DECISIONS.md §209).
 *
 * Le téléphone préparait lui-même : négociation, deux listes et un segment d'un mégaoctet, sur le lien que le
 * fichier d'origine occupait déjà. Prêt en 13 à 52 s, quand Jellyfin sort ce segment en 1 à 8 s. Ici tout se
 * passe à côté de Jellyfin, et le téléphone ne reçoit qu'une petite réponse.
 *
 * Une opération, rejouable : la même clé rejoint la même préparation, jamais un second ffmpeg. Elle sert trois
 * fois — préparer pendant que l'original joue, vérifier dans la page rechargée, réparer après une erreur.
 *
 * Trois faits de Jellyfin (12.4, `DynamicHlsController`, mesurés le 27/12/2026) la dessinent :
 * - l'en-tête demandé avant tout segment lance ffmpeg **au début du film** ; Safari le demande en même temps que
 *   son segment, et l'ordre d'arrivée décidait (17 s au lieu de 12 sur un remux). Le segment d'abord, toujours ;
 * - un segment d'avant le départ de ffmpeg le relance en arrière. Un vrai saut de Safari redemande 5 à 6 segments
 *   avant sa cible (sept sauts sur sept) : la préparation part donc `LEAD_SEGMENTS` avant ;
 * - une séance sans demande pendant 60 s est tuée et ses fichiers effacés : tenue en vie, puis arrêtée par nous.
 */

export const LEAD_SEGMENTS = 8;
/** La réponse part au plus tard à ce délai : un relais inverse coupe une requête tenue trop longtemps. */
export const ANSWER_WITHIN_MS = 25_000;
/**
 * Sans nouvelles de la page, la préparation est arrêtée chez Jellyfin. Au-delà des deux attentes que la page peut
 * enchaîner : une minute pour que la règle de bascule suive le 2e blocage, une minute de film en pause.
 */
export const ABANDON_MS = 130_000;
/** Un segment existant redemandé à ce rythme garde la séance en vie (Jellyfin la tue à 60 s). */
const KEEP_ALIVE_MS = 25_000;
/** Produire un segment : au-delà, ffmpeg ne viendra plus. */
const PRODUCE_LIMIT_MS = 45_000;
/** La balise `EXT-X-START` n'est posée que juste après le rechargement — ni pour un téléviseur, ni au retour de veille. */
const START_TAG_MS = 20_000;
const MAX_ENTRIES = 40;
const MAX_NOTED = 60;

export type ReadyState = "ready" | "running" | "failed";

export interface Readiness {
  state: ReadyState;
  /** Le temps passé chez Jellyfin depuis le lancement — l'écart avec ce que voit le téléphone est ce que le lien coûte. */
  serverMs: number;
  segment?: number;
  first?: number;
  /** Déjà là quand la question a été posée. */
  hit?: boolean;
  cause?: string;
}

/** Une requête de Safari vue par le relais, pour comprendre une erreur. */
export interface SeenRequest {
  kind: string;
  n?: number;
  status: number;
  ms: number;
  bytes: number;
  /** Le corps est allé au bout. `ms` à 0 : la requête attend encore. */
  whole: boolean;
}

export interface LighterTarget {
  account: string;
  itemId: string;
  playSessionId: string;
  deviceId: string;
  mediaSourceId: string;
  /** L'adresse du maître sur notre relais (`manifestUrl`). */
  manifestUrl: string;
}

interface Entry {
  target: LighterTarget;
  createdAt: number;
  touchedAt: number;
  list: { segments: ListedSegment[]; duration: number } | null;
  /** Les segments produits pour cette séance : du premier au dernier que nous avons vu entiers. */
  first: number | null;
  last: number | null;
  work: Promise<Readiness> | null;
  workFor: number | null;
  lastProducedAt: number;
  timer: ReturnType<typeof setInterval> | null;
  /** Prise par la page rechargée : c'est une lecture, Safari la garde en vie et sa fin l'arrête. */
  playing: boolean;
  tag: { seconds: number; until: number } | null;
  seen: SeenRequest[];
  /** Coupé avec la séance : une production restée en route relançait un ffmpeg que plus rien ne suivait. */
  over: AbortController;
}

const KEY = Symbol.for("cine-app.lighterReadiness");

function entries(): Map<string, Entry> {
  const holder = globalThis as unknown as Record<symbol, Map<string, Entry> | undefined>;
  return (holder[KEY] ??= new Map());
}

const jellyfinUrl = (target: LighterTarget): string => {
  const parsed = new URL(target.manifestUrl, "http://internal");
  const path = parsed.pathname.replace(/^\/api\/jellyfin\/stream\/[0-9a-f]+\//i, "");
  return `${config.jellyfin.url}/videos/${target.itemId}/${path}${filterStreamQuery(parsed.search).search}`;
};

async function get(url: string, limitMs: number, over: AbortSignal): Promise<Response> {
  const res = await fetch(url, { headers: jellyfinAuthHeaders(config.jellyfin.apiKey), signal: AbortSignal.any([over, AbortSignal.timeout(limitMs)]) });
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    throw new Error(`jellyfin ${res.status}`);
  }
  return res;
}

/** Un segment, lu jusqu'au bout : Jellyfin ne répond qu'une fois le suivant commencé, il est donc complet. */
async function produce(segment: ListedSegment, over: AbortSignal, limitMs = PRODUCE_LIMIT_MS): Promise<void> {
  over.throwIfAborted();
  const body = await (await get(segment.url, limitMs, over)).arrayBuffer();
  if (body.byteLength === 0) throw new Error("segment vide");
}

async function readList(target: LighterTarget, over: AbortSignal): Promise<NonNullable<Entry["list"]>> {
  const url = jellyfinUrl(target);
  const variant = firstVariant(await (await get(url, 15_000, over)).text(), url);
  if (!variant) throw new Error("maître sans variante");
  const list = listSegments(await (await get(variant.url, 15_000, over)).text(), variant.url);
  if (list.segments.length === 0) throw new Error("variante sans segment");
  return list;
}

function stop(key: string, entry: Entry): void {
  if (entry.timer) clearInterval(entry.timer);
  entry.timer = null;
  entry.over.abort();
  if (entries().get(key) === entry) entries().delete(key);
}

/** Arrête chez Jellyfin, puis rend la place — dans cet ordre (`transcodeBudget.ts`, F8). */
async function abandon(key: string, entry: Entry): Promise<void> {
  stop(key, entry);
  await stopSession(entry.target.account, entry.target.playSessionId, entry.target.deviceId);
}

async function stopSession(account: string, playSessionId: string, deviceId: string): Promise<void> {
  try {
    await jellyfin.stopTranscode(deviceId, playSessionId);
    forgetTranscode(account, playSessionId);
  } catch {
    // Jellyfin tue de lui-même une séance muette ; la place s'éteint seule.
  }
}

function keep(key: string, entry: Entry): void {
  entry.timer = setInterval(() => {
    const now = Date.now();
    if (entry.playing) return void (entry.timer && clearInterval(entry.timer));
    if (now - entry.touchedAt > ABANDON_MS) return void abandon(key, entry);
    const alive = entry.last !== null && !entry.work ? entry.list?.segments[entry.last] : undefined;
    if (alive) void produce(alive, entry.over.signal, 10_000).catch(() => {});
  }, KEEP_ALIVE_MS);
  entry.timer.unref?.();
}

async function work(entry: Entry, seconds: number): Promise<Readiness> {
  const startedAt = Date.now();
  const spent = () => Date.now() - startedAt;
  try {
    entry.list ??= await readList(entry.target, entry.over.signal);
    const wanted = indexedAt(entry.list.segments, seconds);
    if (!wanted) throw new Error("position hors du film");
    // Au-delà de 24 s devant ce que ffmpeg écrit, Jellyfin le relance : la marge ne dépasse jamais ce saut.
    const length = entry.list.duration / entry.list.segments.length;
    const first = Math.max(0, wanted.index - Math.min(LEAD_SEGMENTS, Math.max(1, Math.floor(24 / length))));
    const covered = entry.first !== null && entry.last !== null && first >= entry.first && first <= entry.last;
    if (!covered) {
      // D'abord le plus ancien : c'est lui qui place ffmpeg, une seule fois.
      await produce(entry.list.segments[first], entry.over.signal);
      entry.first = first;
      entry.last = first;
    }
    await produce(wanted, entry.over.signal);
    entry.last = Math.max(entry.last ?? wanted.index, wanted.index);
    entry.lastProducedAt = Date.now();
    return { state: "ready", serverMs: spent(), segment: wanted.index, first: entry.first ?? first, ...(spent() < 400 ? { hit: true } : {}) };
  } catch (error) {
    // Ce que nous croyions produit ne l'est peut-être plus : la prochaine demande replace ffmpeg.
    entry.first = null;
    entry.last = null;
    return { state: "failed", serverMs: spent(), cause: error instanceof Error ? error.message.slice(0, 120) : "inconnue" };
  }
}

const within = (promise: Promise<Readiness>, startedAt: number, limitMs: number): Promise<Readiness> =>
  new Promise((resolve) => {
    const timer = setTimeout(() => resolve({ state: "running", serverMs: Date.now() - startedAt }), limitMs);
    void promise.then((value) => {
      clearTimeout(timer);
      resolve(value);
    });
  });

const keyOf = (account: string, playSessionId: string) => `${account}\n${playSessionId}`;

/** Cette séance est-elle suivie ? Faux : inconnue, abandonnée, ou le serveur a redémarré — il faut renégocier. */
export function knowsLighter(account: string, playSessionId: string): boolean {
  return entries().has(keyOf(account, playSessionId));
}

/**
 * Fait exister les segments autour de `seconds`, et répond au plus tard à `limitMs`. Ne lève jamais. `reloaded` : la
 * page rechargée va lire — la balise de départ est armée, et la séance devient une lecture.
 */
export async function ensureLighter(target: LighterTarget, seconds: number, options: { reloaded?: boolean; limitMs?: number } = {}): Promise<Readiness> {
  const all = entries();
  const key = keyOf(target.account, target.playSessionId);
  const now = Date.now();
  let entry = all.get(key);
  if (!entry) {
    // La place du compte est prise ici : comptée à la première demande de Safari, une sixième lecture était refusée
    // après que le téléphone a quitté l'original.
    if (!admitTranscode(target.account, target)) {
      // Les préparations que ce même appareil a laissées pour ce titre d'abord : lui seul les tenait.
      await Promise.all([...all].filter(([, old]) => old.target.account === target.account && old.target.itemId === target.itemId && old.target.deviceId === target.deviceId).map(([oldKey, old]) => abandon(oldKey, old)));
      if (!admitTranscode(target.account, target)) return { state: "failed", serverMs: 0, cause: "limite" };
    }
    entry = {
      target, createdAt: now, touchedAt: now, list: null, first: null, last: null, work: null, workFor: null,
      lastProducedAt: 0, timer: null, playing: false, tag: null, seen: [], over: new AbortController(),
    };
    all.set(key, entry);
    keep(key, entry);
    for (const [oldKey, old] of all) {
      if (all.size <= MAX_ENTRIES) break;
      if (old !== entry) (old.playing ? stop : abandon)(oldKey, old);
    }
  }
  entry.touchedAt = now;
  const current = entry;
  // Armée d'abord : une réponse « en cours » laisse Safari partir tout de suite, balise et statut déjà en place.
  const arm = () => {
    if (!options.reloaded) return;
    current.playing = true;
    current.tag = { seconds, until: Date.now() + START_TAG_MS };
  };
  if (options.reloaded) current.seen = [];
  arm();
  // Une demande à la fois : deux positions en même temps se relanceraient ffmpeg l'une l'autre.
  while (current.work && current.workFor !== seconds) {
    const before = await within(current.work, now, Math.max(0, (options.limitMs ?? ANSWER_WITHIN_MS) - (Date.now() - now)));
    if (before.state === "running") {
      arm();
      return before;
    }
  }
  if (!current.work) {
    current.workFor = seconds;
    const running = work(current, seconds).finally(() => {
      current.work = null;
      current.workFor = null;
    });
    current.work = running;
  }
  const answer = await within(current.work, now, Math.max(0, (options.limitMs ?? ANSWER_WITHIN_MS) - (Date.now() - now)));
  current.touchedAt = Date.now();
  arm();
  return answer;
}

/** La position d'`EXT-X-START` pour ce maître — `null` pour toute autre lecture, et passé vingt secondes. */
export function lighterStartFor(account: string, playSessionId: string | null | undefined, now = Date.now()): number | null {
  if (entries().size === 0 || !playSessionId) return null;
  const entry = entries().get(keyOf(account, playSessionId));
  if (!entry?.tag || now > entry.tag.until) return null;
  // Au-delà de la durée, un lecteur part à la fin (RFC 8216 §4.3.5.2) : le film se terminait aussitôt.
  const end = entry.list?.duration ?? 0;
  return end > 0 ? Math.min(entry.tag.seconds, Math.max(0, end - 10)) : entry.tag.seconds;
}

export interface SeenStream {
  end(status: number, bytes: number, whole: boolean): void;
  /** Le corps, compté au passage : un segment coupé en route ressemble sinon à une réponse 200. */
  watch(body: ReadableStream<Uint8Array>, status: number): ReadableStream<Uint8Array>;
}

/** Note une requête de Safari pour une séance de bascule ; `null` pour toute autre lecture, sans rien d'autre qu'une recherche. */
export function noteLighterStream(account: string, playSessionId: string, shape: string, file: string): SeenStream | null {
  if (entries().size === 0) return null;
  const entry = entries().get(keyOf(account, playSessionId));
  if (!entry) return null;
  // Nos propres demandes ne passent pas par le relais : une requête ici est un lecteur, quel que soit son chemin.
  // Sans cela, une préparation reprise sans rechargement était arrêtée en pleine lecture par `ABANDON_MS`.
  entry.playing = true;
  const startedAt = Date.now();
  const n = shape === "segment" ? Number.parseInt(file, 10) : Number.NaN;
  const seen: SeenRequest = {
    kind: Number.isNaN(n) ? shape : n < 0 ? "init" : "segment",
    ...(n >= 0 ? { n } : {}),
    status: 0, ms: 0, bytes: 0, whole: false,
  };
  entry.seen.push(seen);
  if (entry.seen.length > MAX_NOTED) entry.seen.shift();
  const end = (status: number, bytes: number, whole: boolean) => void Object.assign(seen, { status, bytes, whole, ms: Date.now() - startedAt });
  return {
    end,
    watch(body, status) {
      let bytes = 0;
      const reader = body.getReader();
      return new ReadableStream<Uint8Array>({
        async pull(controller) {
          try {
            const { done, value } = await reader.read();
            if (done) {
              end(status, bytes, true);
              return controller.close();
            }
            bytes += value.byteLength;
            seen.status = status;
            seen.bytes = bytes;
            controller.enqueue(value);
          } catch (error) {
            end(status, bytes, false);
            controller.error(error);
          }
        },
        cancel(reason) {
          end(status, bytes, false);
          return reader.cancel(reason);
        },
      });
    },
  };
}

export function lighterRequests(account: string, playSessionId: string): SeenRequest[] {
  return entries().get(keyOf(account, playSessionId))?.seen ?? [];
}

/** Une séance perdue ou remplacée : arrêtée chez Jellyfin, sa place rendue. `deviceId` : même une séance non suivie ici. */
export async function dropLighter(account: string, playSessionId: string, deviceId?: string): Promise<void> {
  const key = keyOf(account, playSessionId);
  const entry = entries().get(key);
  if (entry) return abandon(key, entry);
  if (deviceId) await stopSession(account, playSessionId, deviceId);
}

/** La séance est arrêtée ailleurs (route d'arrêt) : plus rien à tenir ici. */
export function forgetLighter(account: string, playSessionId: string): void {
  const key = keyOf(account, playSessionId);
  const entry = entries().get(key);
  if (entry) stop(key, entry);
}

/** Pour les tests. */
export function resetLighterReadiness(): void {
  for (const [key, entry] of entries()) stop(key, entry);
}
