/** Ce que les images réellement affichées disent d'un passage. Pur : la page donne les relevés de `requestVideoFrameCallback`. */

export interface FrameSeen {
  /** Horloge de la page, ms. */
  at: number;
  /** Horloge du film, s. */
  media: number;
}

export interface Continuity {
  frames: number;
  /** Images du film jamais montrées, entre deux relevés. */
  missed: number;
  /** Fois où le film a reculé. */
  back: number;
  longestMs: number;
}

/**
 * La cadence est celle des relevés eux-mêmes (l'écart médian) : ni le fichier ni Jellyfin ne sont crus sur parole.
 * `missed` compte aussi ce que la page n'a pas eu le temps de relever : c'est un maximum, pas une perte prouvée.
 */
export function continuity(seen: readonly FrameSeen[]): Continuity {
  const result: Continuity = { frames: seen.length, missed: 0, back: 0, longestMs: 0 };
  const deltas = seen.slice(1).map((f, i) => f.media - seen[i].media);
  const forward = deltas.filter((d) => d > 0).sort((a, b) => a - b);
  const frame = forward[Math.floor(forward.length / 2)] ?? 0;
  deltas.forEach((d, i) => {
    if (d < 0) result.back += 1;
    if (frame > 0 && d > frame * 1.5) result.missed += Math.round(d / frame) - 1;
    result.longestMs = Math.max(result.longestMs, Math.round(seen[i + 1].at - seen[i].at));
  });
  return result;
}

/**
 * Le plus long temps sans image nouvelle à moins d'une seconde de film de `media`. `null` : aucune image relevée de part
 * et d'autre — « rien vu » n'est pas « aucune coupure » (un Firefox à bout de souffle affichait 0,00 s).
 */
export function longestAround(seen: readonly FrameSeen[], media: number): number | null {
  let longest: number | null = null;
  for (let i = 1; i < seen.length; i++) {
    const [from, to] = [seen[i - 1], seen[i]];
    if (Math.max(from.media, to.media) < media - 1 || Math.min(from.media, to.media) > media + 1) continue;
    longest = Math.max(longest ?? 0, Math.round(to.at - from.at));
  }
  return longest;
}
