/**
 * Faire copier le son par Jellyfin dans une version allégée (DECISIONS.md §210).
 *
 * Aux petits débits, Jellyfin réserve 448 kb/s au son et ré-encode tout ce qui dépasse — un E-AC3 5.1 à 640 kb/s devenait de
 * l'AAC (mesuré le 28/12/2026). Le lecteur, qui copie déjà cette piste, aurait changé de codec au passage, ce que Safari ne
 * supporte pas. Le plafond du son monte donc à celui de la piste, et l'image rend la différence.
 */
const MARGIN = 1.05;
/** Au-delà de cette part du débit demandé, le son ne laisserait plus rien à l'image : la version allégée garde son plafond. */
const MAX_SHARE = 0.6;
const MIN_VIDEO_BPS = 800_000;

/** Faux : ce son pèse trop pour ce palier, Jellyfin le ré-encodera — dans un autre codec si la source est en E-AC3. */
export function keepAudioInUrl(params: URLSearchParams, sourceAudioBps: number | null | undefined, targetBps: number): boolean {
  const cap = Number(params.get("AudioBitrate"));
  const video = Number(params.get("VideoBitrate"));
  if (!sourceAudioBps || !cap || !video) return true;
  const wanted = Math.ceil(sourceAudioBps * MARGIN);
  if (wanted <= cap) return true;
  if (wanted > targetBps * MAX_SHARE) return false;
  params.set("AudioBitrate", String(wanted));
  params.set("VideoBitrate", String(Math.max(MIN_VIDEO_BPS, video - (wanted - cap))));
  return true;
}
