/** Débit du média livré, en temps vidéo. Le débit du réseau, lui, dépend du temps de téléchargement.
 * Une instance par lecture HLS. Les segments Jellyfin contiennent la vidéo et le son multiplexés. */
export class TranscodeRate {
  private samples: { bytes: number; duration: number }[] = [];
  private last: { sn: number; level: number; cc: number } | null = null;

  add(frag: { type: string; sn: number | string; level: number; cc: number; duration: number }, bytes: number): number | null {
    const { type, sn, level, cc, duration } = frag;
    if (type !== "main" || typeof sn !== "number" || !Number.isSafeInteger(sn) ||
        !Number.isFinite(duration) || duration <= 0 || !Number.isSafeInteger(bytes) || bytes <= 0) return null;
    const prev = this.last;
    if (prev && prev.level === level && prev.cc === cc && prev.sn === sn) return null;
    // Après un saut, une discontinuité ou un changement de variante, repartir sur une fenêtre neuve.
    if (prev && (prev.level !== level || prev.cc !== cc || prev.sn + 1 !== sn)) this.samples = [];
    this.last = { sn, level, cc };
    this.samples.push({ bytes, duration });
    let seconds = this.samples.reduce((sum, s) => sum + s.duration, 0);
    while (this.samples.length > 2 && (seconds - this.samples[0].duration >= 18 || this.samples.length > 32)) {
      seconds -= this.samples.shift()!.duration;
    }
    if (this.samples.length < 2 || seconds < 6) return null;
    return Math.round(8 * this.samples.reduce((sum, s) => sum + s.bytes, 0) / seconds);
  }
}
