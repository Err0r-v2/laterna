/**
 * Ce navigateur prend-il un AAC à PCE tel quel dans MediaSource ? Demandé une fois, par un vrai
 * envoi, la réponse gardée — DECISIONS.md §62, couche 4.
 *
 * `isTypeSupported('audio/mp4; codecs="mp4a.40.2"')` ne répond pas à cette question : Chromium dit
 * oui et refuse le segment d'initialisation qui porte un PCE (« Elle s'appelle Ruby » sur une Fire
 * TV, 10/10/2026). La seule réponse vraie est un envoi : un segment d'initialisation audio portant
 * le PCE de Ruby, puis une trame AAC silencieuse au même PCE, et la plage tamponnée qui en résulte.
 * Accepté (Safari, peut-être), la piste se copie avec tous ses canaux, sans perte ; refusé ou
 * inconnu, elle se décode (voir `aacPlan`).
 *
 * Jamais sur le chemin d'une ouverture : la réponse se lit dans `localStorage`, et la question ne se
 * pose qu'en tâche de fond (`primePceProbe`) quand une piste à PCE se présente sans réponse connue
 * — cette ouverture-là prend le chemin sûr, les suivantes la réponse. Tout ici est gardé : une
 * sonde qui échoue ne répond rien, elle ne lève jamais.
 */
import { audioSampleEntryFor } from "./mp4SampleEntries";
import { initSegment, mediaSegment, type MuxTrackInfo } from "./mp4Muxer";
import { sourceConstructor } from "./mseSupport";
import { isChromiumEngine } from "./bufferBudget";
import { APP_BUILD } from "@/lib/appBuild";

/**
 * Le PCE de « Ruby » à 48 kHz, tel que l'encodeur de FFmpeg l'écrit pour un 5.1 (`-aac_pce 1`) :
 * avant [paire, mono], côté [mono], arrière [paire]. Et une trame AAC silencieuse encodée avec ce
 * même PCE (FFmpeg 7, `anullsrc=r=48000:cl=5.1`, 192 kbit/s), sans son en-tête ADTS.
 */
export const PROBE_ASC = Uint8Array.from([
  0x11, 0x80, 0x04, 0xc8, 0x44, 0x00, 0x20, 0x00, 0xc4, 0x0d, 0x4c, 0x61, 0x76, 0x63, 0x36, 0x32, 0x2e, 0x32, 0x38, 0x2e, 0x31,
  0x30, 0x33, 0x56, 0xe5, 0x00,
]);
export const PROBE_FRAME = Uint8Array.from([
  0x21, 0x10, 0x04, 0x60, 0x8c, 0x00, 0x23, 0x04, 0x00, 0x03, 0x18, 0x20, 0x01, 0x18, 0x80, 0x23, 0x04, 0x60, 0xe0,
]);

// v2 (11/10/2026) : la v1 (« cine-aac-pce-mse:v1 ») gardait une réponse par NAVIGATEUR, que la
// sonde de 8.34.0 avait écrite à `false` sur l'iPhone de Victor — Ruby et la piste anglaise 7.1 de
// Forrest Gump s'y décodaient depuis (échec CoreAudio pour l'un, L R C seulement pour l'autre), là
// où tout AAC se copiait avant le 10/10. La v1 n'est plus lue ; la v2 ne sert qu'à Chromium.
const STORAGE_KEY = "cine-aac-pce-mse:v2";
const LEGACY_KEYS = ["cine-aac-pce-mse:v1"];
/** Les refus de copie, par FORME de PCE (les octets de l'AudioSpecificConfig), valables pour ce build. */
const REFUSALS_KEY = "cine-aac-pce-refus:v1";
const PROBE_TIMEOUT_MS = 1500;

/** La réponse gardée pour ce navigateur, ou `null` si la question n'a jamais été posée ici. */
export function pceCopyAccepted(): boolean | null {
  try {
    if (typeof localStorage === "undefined" || typeof navigator === "undefined") return null;
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const stored = JSON.parse(raw) as { ua?: string; ok?: unknown };
    // Une réponse vaut pour ce navigateur, à cette version : une mise à jour peut la changer.
    if (stored.ua !== navigator.userAgent || typeof stored.ok !== "boolean") return null;
    return stored.ok;
  } catch {
    return null;
  }
}

/**
 * La réponse à suivre pour cette ouverture : la réponse gardée, sinon celle du moteur.
 *
 * Sans réponse gardée, Chromium (Chrome, Edge, Silk sur Fire TV) décode : son refus du PCE est
 * prouvé (« Elle s'appelle Ruby » sur une Fire TV, 10/10/2026). Tout autre moteur COPIE, comme
 * avant le 10/10 — c'était le comportement de toujours pour un AAC, validé à l'oreille, et le
 * « chemin sûr » du décodage ne l'est pas sur WebKit : le décodeur de Safari (CoreAudio) échoue sur
 * ce même PCE (« InternalAudioDecoderCocoa decoding failed », iPhone de Victor, 10/10/2026, 21:52),
 * ce qui envoyait au lecteur serveur un film que Safari aurait peut-être copié. Si la copie est
 * refusée à l'envoi, `takePceCopyRefusal` le retient et l'hôte reconstruit une fois en décodant.
 */
export function effectivePceAnswer(asc?: Uint8Array | null): boolean | null {
  dropLegacyKeys();
  try {
    if (typeof navigator === "undefined") return null;
    // Chromium (Chrome, Edge, Silk) : refus prouvé — la réponse de la sonde, réécriture ou décodage
    // sinon, comme en 8.34.0.
    // Un refus constaté pour CETTE forme prime sur la sonde, ici aussi : une sonde qui a dit
    // « accepté » pour le PCE de Ruby ne dit rien d'une autre forme, et sans cela un refus réel
    // recopiait à chaque reconstruction (chasse du 11/10/2026, B2).
    if (isChromiumEngine(navigator.userAgent ?? "")) return asc && shapeRefused(asc) ? false : pceCopyAccepted();
  } catch {
    return null;
  }
  // Tout autre moteur COPIE, comme avant le 10/10 — sans jamais lire la réponse globale de la sonde :
  // l'acceptation dépend de la FORME du PCE (CoreAudio décode le 7.1 de Forrest Gump, pas le 5.1 de
  // Ruby), et une sonde à un seul PCE ne dit rien des autres. Seul un refus constaté à l'envoi, pour
  // CETTE forme et ce build, fait décoder (`takePceCopyRefusal`).
  return asc && shapeRefused(asc) ? false : true;
}

function shapeKey(asc: Uint8Array): string {
  let hex = "";
  for (const byte of asc) hex += byte.toString(16).padStart(2, "0");
  return hex;
}

function readRefusals(): string[] {
  try {
    if (typeof localStorage === "undefined") return [];
    const raw = localStorage.getItem(REFUSALS_KEY);
    if (!raw) return [];
    const stored = JSON.parse(raw) as { build?: string; shapes?: unknown };
    // Un refus vaut pour ce build : une mise à jour du lecteur (ou du navigateur) peut le lever.
    if (stored.build !== APP_BUILD || !Array.isArray(stored.shapes)) return [];
    return stored.shapes.filter((x): x is string => typeof x === "string");
  } catch {
    return [];
  }
}

/**
 * Les refus de cette page, en mémoire : lus avant le stockage, et seuls à compter quand il refuse
 * d'écrire (navigation privée, quota) — sans eux, la reconstruction recopiait la forme qu'on venait
 * de voir refusée (chasse du 11/10/2026, B1).
 */
const refusedHere = new Set<string>();

/**
 * Les codecs copiés sur la foi de `isTypeSupported`, et que la chaîne sait décoder si le navigateur a
 * menti (29/12/2026). L'AAC ordinaire et l'Opus n'en sont pas : rien ici ne les décode à la place.
 */
const CODEC_COPIES = new Set(["A_AC3", "A_EAC3", "A_FLAC"]);
type CopiedTrack = { codecId: string; audio?: { channels: number; sampleRate: number } };
const codecKey = (track: CopiedTrack) => `${track.codecId}/${track.audio?.channels ?? 0}/${track.audio?.sampleRate ?? 0}`;

/** La piste AC-3, E-AC-3 ou FLAC que le pipeline qui s'ouvre copie, jusqu'à sa première image. */
let codecCopy: string | null = null;
/** Le navigateur a refusé son tampon audio, ou ce qu'on y mettait — voir `noteAudioRefused`. */
let audioRefused = false;
/** Lu une fois par page : la question est posée à chaque classement de pistes. */
let storedRefusals: string[] | null = null;

/** Cette piste, que le navigateur dit prendre, a-t-elle déjà été refusée ici (même codec, canaux, fréquence, même build) ? */
export function codecCopyRefused(track: CopiedTrack): boolean {
  if (!CODEC_COPIES.has(track.codecId)) return false;
  return refusedHere.has(codecKey(track)) || (storedRefusals ??= readRefusals()).includes(codecKey(track));
}

/** Ce que copie le pipeline qui s'ouvre ; `null` quand son son est ré-encodé, ou absent. */
export function noteCodecCopy(track: CopiedTrack | null): void {
  codecCopy = track && CODEC_COPIES.has(track.codecId) ? codecKey(track) : null;
  audioRefused = false;
}

/**
 * Le tampon audio vient d'être refusé, à sa création ou à un envoi. Dit par `MseSource`, qui sait de quel
 * tampon il s'agit : la phrase de l'erreur ne le nomme pas, et ne change pas.
 */
export function noteAudioRefused(): void {
  audioRefused = true;
}

/**
 * La panne désigne-t-elle le son ? Le tampon audio refusé, ou le message que l'élément cite « … » quand il
 * nomme le décodeur audio (Chrome, Firefox). Le « Media failed to decode » de Safari ne nomme personne :
 * rien n'est alors reproché au son, et un message qui parle de vidéo l'innocente toujours.
 */
function blamesAudio(message: string | undefined): boolean {
  const said = /élément code \d+ « ([^»]*)/.exec(message ?? "")?.[1] ?? "";
  if (/video/i.test(said)) return false;
  return audioRefused || /audio/i.test(said);
}

function shapeRefused(asc: Uint8Array): boolean {
  const key = shapeKey(asc);
  return refusedHere.has(key) || readRefusals().includes(key);
}

function rememberRefusal(key: string): void {
  refusedHere.add(key);
  try {
    const shapes = readRefusals();
    if (!shapes.includes(key)) shapes.push(key);
    localStorage.setItem(REFUSALS_KEY, JSON.stringify({ build: APP_BUILD, shapes: shapes.slice(-32) }));
  } catch {
    // Stockage refusé : la copie sera retentée, puis décodée à nouveau — rien de pire qu'avant.
  }
}

let legacyDropped = false;
function dropLegacyKeys(): void {
  if (legacyDropped) return;
  legacyDropped = true;
  try {
    for (const key of LEGACY_KEYS) localStorage.removeItem(key);
  } catch {
    // Sans stockage, rien à effacer.
  }
}

/** Un AAC à PCE est-il copié tel quel par le pipeline qui s'ouvre ? Posé par le remultiplexeur. */
let pceCopyInEffect = false;
/** La configuration de ce PCE copié — pour retenir un refus de CETTE forme. */
let pceCopyAsc: Uint8Array | null = null;
/** Le repli d'une reconstruction après refus, porté sur la décision suivante. */
let pendingFallback: string | null = null;
/** La dernière décision AAC à PCE de ce navigateur, pour la ligne `start` du journal. */
let lastPceDecision: { plan: string; answer: boolean | null; fallback: string | null } | null = null;

export function notePceDecision(plan: "copy" | "rewrite" | "decode", copiedAsIs: boolean, asc?: Uint8Array | null): void {
  lastPceDecision = { plan, answer: effectivePceAnswer(asc), fallback: pendingFallback };
  pendingFallback = null;
  if (copiedAsIs) {
    pceCopyInEffect = true;
    pceCopyAsc = asc ?? null;
  }
}

/** Ce qui est écrit sur la ligne `start` : le plan AAC à PCE retenu, la réponse suivie, le repli. */
export function pceDecisionFacts(): Record<string, unknown> {
  if (!lastPceDecision) return {};
  return {
    aacPcePlan: lastPceDecision.plan,
    aacPceAnswer: lastPceDecision.answer ?? "inconnue",
    ...(lastPceDecision.fallback ? { aacPceFallback: lastPceDecision.fallback } : {}),
  };
}

/**
 * Une panne qui dit « le navigateur a refusé ce qu'on lui envoyait » : la source fermée, l'élément
 * en erreur 4 (format refusé), un envoi au tampon refusé. Pas une panne de décodage (code 3) ni
 * rien d'autre : une image HEVC qui échoue pendant qu'un PCE est copié ne dit rien du son, et la
 * retenir comme refus faisait décoder pour tout le build une piste que Safari copiait (chasse du
 * 11/10/2026, B4).
 */
export function isPceRefusalMessage(message: string): boolean {
  const code = /élément code (\d+)/.exec(message)?.[1];
  if (code !== undefined) return code === "4";
  return /MediaSource closed|refusé une opération sur le tampon/.test(message);
}

/**
 * La copie d'un PCE vient d'être refusée par le navigateur avant la première image : vrai une seule
 * fois — le refus est gardé pour CETTE forme (et ce build), et la reconstruction qui suit décode.
 * `message`, la panne : seul un refus de source ou d'envoi compte (`isPceRefusalMessage`).
 *
 * Même réponse, depuis le 29/12/2026, pour un AC-3, un E-AC-3 ou un FLAC copié — un nom gardé, pour qu'un
 * hôte qui l'appelle déjà en profite sans rien changer. La panne doit alors désigner le son (`blamesAudio`).
 */
export function takePceCopyRefusal(message?: string): boolean {
  if (codecCopy) {
    const copied = codecCopy;
    const blamed = blamesAudio(message);
    noteCodecCopy(null);
    if (blamed) rememberRefusal(copied);
    return blamed;
  }
  if (!pceCopyInEffect) return false;
  pceCopyInEffect = false;
  if (message !== undefined && !isPceRefusalMessage(message)) {
    pceCopyAsc = null;
    return false;
  }
  if (pceCopyAsc) rememberRefusal(shapeKey(pceCopyAsc));
  pceCopyAsc = null;
  pendingFallback = "copie refusée → décodage";
  return true;
}

/** La copie d'un PCE a donné une image : rien à retenir hors Chromium — c'est le comportement par défaut. */
export function notePceCopyWorked(): void {
  noteCodecCopy(null);
  if (!pceCopyInEffect) return;
  pceCopyInEffect = false;
  pceCopyAsc = null;
  try {
    if (typeof navigator !== "undefined" && isChromiumEngine(navigator.userAgent ?? "")) remember(true);
  } catch {
    // Rien à garder.
  }
}

/** Un nouveau pipeline s'ouvre : l'état de la copie précédente ne le concerne plus. */
export function resetPceCopyState(): void {
  pceCopyInEffect = false;
  pceCopyAsc = null;
  lastPceDecision = null;
}

function remember(ok: boolean): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ ua: navigator.userAgent, ok }));
  } catch {
    // Stockage refusé (navigation privée) : la question sera reposée, le chemin sûr pris d'ici là.
  }
}

let pending: Promise<boolean | null> | null = null;

/**
 * Pose la question si personne ne l'a encore fait pour ce navigateur, sans l'attendre. À appeler
 * quand une piste à PCE se présente ; ne bloque rien, ne lève rien.
 */
export function primePceProbe(): void {
  if (pceCopyAccepted() !== null || pending) return;
  pending = probePceCopy()
    .catch(() => null)
    .finally(() => {
      pending = null;
    });
}

/** Le vrai envoi. `null` quand la question ne peut pas être posée ici (pas de MediaSource, pas de document). */
export async function probePceCopy(): Promise<boolean | null> {
  if (typeof document === "undefined") return null;
  const Source = sourceConstructor();
  if (!Source) return null;
  const mime = 'audio/mp4; codecs="mp4a.40.2"';
  try {
    if (!Source.isTypeSupported(mime)) {
      remember(false);
      return false;
    }
  } catch {
    return null;
  }
  const track: MuxTrackInfo = {
    id: 1,
    kind: "audio",
    timescale: 48000,
    sampleEntry: audioSampleEntryFor({ codecId: "A_AAC", codecPrivate: PROBE_ASC, channels: 6, sampleRate: 48000, firstFrame: null }),
    width: 0,
    height: 0,
    language: "und",
  };
  const init = initSegment(track, 0);
  const media = mediaSegment(track, 1, [
    { data: PROBE_FRAME, decodeTime: 0, duration: 1024, compositionOffset: 0, isKeyframe: true },
    { data: PROBE_FRAME, decodeTime: 1024, duration: 1024, compositionOffset: 0, isKeyframe: true },
  ]);
  const answer = await new Promise<boolean | null>((resolve) => {
    const element = document.createElement("audio");
    // Exigé par Safari pour attacher une source gérée (voir MseSource.open).
    (element as HTMLMediaElement & { disableRemotePlayback?: boolean }).disableRemotePlayback = true;
    const source = new Source();
    let url: string | null = null;
    let settled = false;
    const finish = (result: boolean | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        element.removeAttribute("src");
        if (url) URL.revokeObjectURL(url);
        element.load();
      } catch {
        // L'élément est jeté de toute façon.
      }
      resolve(result);
    };
    // Une sonde qui n'aboutit pas ne dit rien : `null`, la question sera reposée.
    const timer = setTimeout(() => finish(null), PROBE_TIMEOUT_MS);
    source.addEventListener(
      "sourceopen",
      () => {
        try {
          const buffer = source.addSourceBuffer(mime);
          // Chromium refuse au segment d'initialisation : `error`, puis la source passe à `ended`.
          buffer.addEventListener("error", () => finish(false), { once: true });
          source.addEventListener("sourceended", () => finish(false), { once: true });
          buffer.addEventListener(
            "updateend",
            () => {
              try {
                buffer.addEventListener(
                  "updateend",
                  () => finish(source.readyState === "open" && buffer.buffered.length > 0),
                  { once: true }
                );
                buffer.appendBuffer(media as BufferSource);
              } catch {
                finish(false);
              }
            },
            { once: true }
          );
          buffer.appendBuffer(init as BufferSource);
        } catch {
          finish(false);
        }
      },
      { once: true }
    );
    // Comme MseSource.open : l'objet directement d'abord (seule voie d'une source gérée sur iPhone),
    // une URL sinon (Chromium refuse `srcObject = MediaSource`).
    try {
      (element as unknown as { srcObject: unknown }).srcObject = source;
    } catch {
      // Repli ci-dessous.
    }
    if (!(element as unknown as { srcObject: unknown }).srcObject) {
      try {
        url = URL.createObjectURL(source as MediaSource);
        element.src = url;
      } catch {
        finish(null);
      }
    }
  });
  if (answer !== null) remember(answer);
  return answer;
}

export const __testing = {
  reset: () => {
    pending = null;
    pceCopyInEffect = false;
    pceCopyAsc = null;
    pendingFallback = null;
    lastPceDecision = null;
    legacyDropped = false;
    refusedHere.clear();
    noteCodecCopy(null);
    storedRefusals = null;
  },
  STORAGE_KEY,
  REFUSALS_KEY,
  LEGACY_KEYS,
};
