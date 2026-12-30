import { subtitlePlacement } from "@/lib/webcodecs/subtitleMarkup";
import { TOP_CUE_SETTING } from "@/lib/webcodecs/externalSubtitles";

/**
 * Des répliques écrites en WebVTT. Le texte est déjà nettoyé (`subtitleText`) ; sa position voulue, `{\an8}` en tête,
 * devient un réglage de la réplique : un `<track>` du navigateur ou un téléviseur l'afficherait en toutes lettres.
 */
export function toWebVtt(cues: readonly { startMs: number; endMs: number; text: string }[]): string {
  let out = "WEBVTT\n";
  for (const cue of cues) {
    const { text, top } = subtitlePlacement(cue.text);
    // Une ligne vide au milieu d'une réplique la terminerait. Et des fichiers ASS finissent chaque bloc par un octet nul.
    const body = text.replace(/[\r\0]/g, "").replace(/\n[ \t]*(?=\n)/g, "").trim();
    if (!body || cue.endMs <= cue.startMs) continue;
    out += `\n${stamp(cue.startMs)} --> ${stamp(cue.endMs)}${top ? ` ${TOP_CUE_SETTING}` : ""}\n${escapeText(body)}\n`;
  }
  return out;
}

const escapeText = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function stamp(ms: number): string {
  const t = Math.max(0, Math.round(ms));
  const two = (n: number) => String(n).padStart(2, "0");
  return `${two(Math.floor(t / 3_600_000))}:${two(Math.floor(t / 60_000) % 60)}:${two(Math.floor(t / 1000) % 60)}.${String(t % 1000).padStart(3, "0")}`;
}
