/**
 * Lire les listes HLS de Jellyfin : la première variante d'un maître, et le segment qui contient une position.
 * Partagé par la page (`lighterPrewarm.ts`) et le serveur (`lighterReadiness.ts`) : la page y tenait ces deux
 * fonctions sous `"use client"`, que le serveur ne peut pas appeler (27/12/2026).
 */

/** Une ligne `#EXT-X-STREAM-INF` et l'adresse qui la suit. */
export function firstVariant(master: string, base: string): { url: string; codecs: string | null; resolution: string | null } | null {
  const lines = master.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].startsWith("#EXT-X-STREAM-INF")) continue;
    const next = lines.slice(i + 1).find((l) => l.trim() && !l.startsWith("#"));
    if (!next) return null;
    return {
      url: new URL(next.trim(), base).href,
      codecs: /CODECS="([^"]+)"/.exec(lines[i])?.[1] ?? null,
      resolution: /RESOLUTION=([0-9x]+)/.exec(lines[i])?.[1] ?? null,
    };
  }
  return null;
}

export interface ListedSegment {
  url: string;
  index: number;
  startsAt: number;
}

/** Tous les segments d'une variante, avec la seconde où chacun commence (les `#EXTINF` cumulés), et la durée totale. */
export function listSegments(variant: string, base: string): { segments: ListedSegment[]; duration: number } {
  const segments: ListedSegment[] = [];
  let at = 0;
  let pending: number | null = null;
  for (const raw of variant.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith("#EXTINF:")) {
      pending = Number.parseFloat(line.slice(8));
      continue;
    }
    if (!line || line.startsWith("#") || pending === null) continue;
    segments.push({ url: new URL(line, base).href, index: segments.length, startsAt: at });
    at += pending;
    pending = null;
  }
  return { segments, duration: at };
}

/** Le segment qui contient `seconds` ; le dernier au-delà de la fin. */
export function segmentAt(variant: string, base: string, seconds: number): ListedSegment | null {
  const { segments } = listSegments(variant, base);
  return indexedAt(segments, seconds);
}

export function indexedAt(segments: readonly ListedSegment[], seconds: number): ListedSegment | null {
  let found: ListedSegment | null = null;
  for (const segment of segments) {
    if (segment.startsAt > seconds && found) break;
    found = segment;
  }
  return found;
}
