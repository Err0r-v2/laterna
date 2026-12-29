// Le décodé d'un MP3, rendu à l'encodeur par blocs d'une trame AAC.
//
// Une trame MP3 fait 1 152 échantillons, une trame AAC 1 024. L'encodeur AAC de WebKit sous Linux donne à
// chaque trame qu'il rend l'instant et la durée du bloc qu'il a reçu : nourri par 1 152, il annonçait 24 ms
// pour 21,3 ms de son, et le son allait et venait de 26 ms d'une seconde à l'autre (mesuré le 29/12/2026 ;
// le DTS, en blocs de 512, n'a pas ce défaut). Des blocs de 1 024 ne changent pas un échantillon.
import type { DecodedFrame } from "./audioDemux";

const BLOCK = 1024;

/** Un écart entre deux trames au-delà duquel ce qui suit n'est plus la suite : la grille repart de là. */
const JOIN_S = 0.001;

/** Les mêmes échantillons aux mêmes instants, par blocs de 1 024. Un trou, un silence ou un autre format vide ce qui reste. */
export async function* inAacBlocks(frames: AsyncIterable<DecodedFrame>): AsyncGenerator<DecodedFrame> {
  let held: DecodedFrame | null = null;
  for await (const frame of frames) {
    const heldLength: number = held?.planes[0]?.length ?? 0;
    const length = frame.planes[0]?.length ?? 0;
    const follows: boolean =
      held !== null &&
      length > 0 &&
      frame.sampleRate === held.sampleRate &&
      frame.planes.length === held.planes.length &&
      Math.abs(frame.timestampSeconds - held.timestampSeconds - heldLength / held.sampleRate) < JOIN_S;
    if (held && !follows) yield held;
    if (length === 0) {
      held = null;
      yield frame;
      continue;
    }
    const start: DecodedFrame = follows ? held! : frame;
    const planes: Float32Array[] = follows
      ? frame.planes.map((plane, c) => {
          const joined = new Float32Array(heldLength + length);
          joined.set(held!.planes[c]);
          joined.set(plane, heldLength);
          return joined;
        })
      : frame.planes;
    const total = planes[0].length;
    let at = 0;
    for (; at + BLOCK <= total; at += BLOCK) {
      yield { planes: planes.map((p) => p.slice(at, at + BLOCK)), sampleRate: frame.sampleRate, timestampSeconds: start.timestampSeconds + at / frame.sampleRate };
    }
    held = at < total ? { planes: planes.map((p) => p.slice(at)), sampleRate: frame.sampleRate, timestampSeconds: start.timestampSeconds + at / frame.sampleRate } : null;
  }
  if (held) yield held;
}
