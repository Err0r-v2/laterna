import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryByteSource } from "@/lib/webcodecs/byteSource";
import { audioPacketsFrom, type DecodedFrame } from "@/lib/webcodecs/audioDemux";
import { audioDecoderExists, transcodableAudio } from "@/lib/webcodecs/audioTranscode";
import { parseMatroska, type MatroskaTrack } from "@/lib/webcodecs/matroska";
import { inAacBlocks } from "@/lib/webcodecs/mp3Blocks";
import { __testing } from "@/lib/webcodecs/ownAudio";
import { audioDelivery } from "@/lib/webcodecs/remuxer";

afterEach(() => vi.unstubAllGlobals());

const track = (codecId: string): MatroskaTrack => ({
  number: 2,
  type: "audio",
  codecId,
  codecPrivate: null,
  language: null,
  name: null,
  isDefault: true,
  isForced: false,
  isHearingImpaired: false,
  isEnabled: true,
  defaultDurationNs: null,
  audio: { sampleRate: 48000, channels: 2 },
});

describe("une piste MP3", () => {
  it("se ré-encode là où le navigateur a un AudioDecoder, et reste refusée ailleurs", () => {
    vi.stubGlobal("AudioDecoder", undefined);
    expect(audioDelivery(track("A_MPEG/L3"))).toBe("none");
    vi.stubGlobal("AudioDecoder", class {});
    expect(audioDelivery(track("A_MPEG/L3"))).toBe("transcode");
  });

  it("le MP2 reste refusé, sans décodeur", () => {
    vi.stubGlobal("AudioDecoder", class {});
    expect(transcodableAudio(track("A_MPEG/L2"))).toBe(false);
    expect(audioDecoderExists(track("A_MPEG/L2"))).toBe(false);
  });
});

/** Un élément EBML, taille sur quatre octets. */
const el = (id: number[], ...body: (number[] | Uint8Array)[]): Uint8Array => {
  const data = body.flatMap((b) => [...b]);
  return Uint8Array.from([...id, 0x10 | (data.length >>> 24), (data.length >>> 16) & 255, (data.length >>> 8) & 255, data.length & 255, ...data]);
};
const text = (s: string) => new TextEncoder().encode(s);
const u32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];

/** Trois paquets son à 0, 24 et 48 ms, derrière un `CodecDelay` en nanosecondes. */
async function firstPackets(codecId: string, delayNs: number): Promise<number[]> {
  const entry = el([0xae], el([0xd7], [2]), el([0x83], [2]), el([0x56, 0xaa], u32(delayNs)), el([0x86], text(codecId)));
  const block = (ms: number) => el([0xa3], [0x82, 0, ms, 0x80, 1, 2, 3]);
  const bytes = Uint8Array.from([
    ...el([0x1a, 0x45, 0xdf, 0xa3], el([0x42, 0x86], [1])),
    ...el([0x18, 0x53, 0x80, 0x67], el([0x15, 0x49, 0xa9, 0x66], el([0x2a, 0xd7, 0xb1], u32(1_000_000))), el([0x16, 0x54, 0xae, 0x6b], entry), el([0x1f, 0x43, 0xb6, 0x75], el([0xe7], [0]), block(0), block(24), block(48))),
  ]);
  const source = new MemoryByteSource(bytes);
  const out: number[] = [];
  for await (const packet of audioPacketsFrom(source, await parseMatroska(source), 2, 0)) out.push(Math.round(packet.timestamp * 1e6));
  return out;
}

describe("le retard d'encodeur d'un Matroska (CodecDelay)", () => {
  it("est retranché des instants d'un MP3", async () => {
    // À partir de 0 : le paquet qui le contient (celui de 0,979 ms est déjà après), puis les suivants.
    expect(await firstPackets("A_MPEG/L3", 23_020_833)).toEqual([-23_021, 979, 24_979]);
  });

  it("pas de ceux d'un autre codec, ni quand il est absurde", async () => {
    expect(await firstPackets("A_AC3", 23_020_833)).toEqual([0, 24_000, 48_000]);
    expect(await firstPackets("A_MPEG/L3", 3_000_000_000)).toEqual([0, 24_000, 48_000]);
  });
});

describe("inAacBlocks", () => {
  const run = async (frames: DecodedFrame[]) => {
    const out: DecodedFrame[] = [];
    for await (const f of inAacBlocks((async function* () { yield* frames; })())) out.push(f);
    return out;
  };
  const frame = (at: number, length: number, first: number): DecodedFrame => ({
    planes: [Float32Array.from({ length }, (_, i) => first + i), Float32Array.from({ length }, (_, i) => -first - i)],
    sampleRate: 48000,
    timestampSeconds: at,
  });

  it("rend les mêmes échantillons aux mêmes instants, par 1 024", async () => {
    const out = await run([0, 1, 2, 3].map((k) => frame(1 + (k * 1152) / 48000, 1152, k * 1152)));
    expect(out.map((f) => f.planes[0].length)).toEqual([1024, 1024, 1024, 1024, 512]);
    expect(out.flatMap((f) => [...f.planes[0]])).toEqual(Array.from({ length: 4608 }, (_, i) => i));
    for (const f of out) expect(f.timestampSeconds).toBeCloseTo(1 + f.planes[0][0] / 48000, 9);
    expect(out[1].planes[1][0]).toBe(-1024);
  });

  it("un trou ou un silence vide le reste, et la grille repart de l'instant suivant", async () => {
    const silence: DecodedFrame = { planes: [new Float32Array(0), new Float32Array(0)], sampleRate: 48000, timestampSeconds: 5 };
    const out = await run([frame(0, 1152, 0), frame(1, 1152, 0), silence, frame(6, 1152, 0)]);
    expect(out.map((f) => [Math.round(f.timestampSeconds * 48000), f.planes[0].length])).toEqual([
      [0, 1024], [1024, 128], [48000, 1024], [49024, 128], [240000, 0], [288000, 1024], [289024, 128],
    ]);
  });
});

describe("les instants donnés à l'AudioDecoder", () => {
  /** Un décodeur qui rend une trame à l'instant du paquet, et note ce qu'on lui donne. */
  async function decode(codec: string, timestamps: number[]) {
    const given: number[] = [];
    vi.stubGlobal("EncodedAudioChunk", class { timestamp: number; constructor(init: { timestamp: number }) { this.timestamp = init.timestamp; } });
    vi.stubGlobal("AudioDecoder", class {
      state = "configured";
      decodeQueueSize = 0;
      constructor(private readonly init: { output: (data: unknown) => void }) {}
      addEventListener() {}
      configure() {}
      decode(chunk: { timestamp: number }) {
        given.push(chunk.timestamp);
        this.init.output({ timestamp: chunk.timestamp, numberOfChannels: 1, numberOfFrames: 1152, sampleRate: 48000, copyTo() {}, close() {} });
      }
    });
    const out: number[] = [];
    const decoder = await __testing.webCodecsOpener({ codec, sampleRate: 48000, numberOfChannels: 1 })((f) => out.push(Math.round(f.timestamp * 1e6)), (e) => { throw e; });
    for (const timestamp of timestamps) await decoder.decode({ data: new Uint8Array(1), timestamp, duration: 0.024 });
    return { given, out };
  }

  it("ne sont jamais négatifs pour un MP3, et le son garde les siens", async () => {
    expect(await decode("mp3", [-0.023, 0.001, 0.025])).toEqual({ given: [0, 24_000, 48_000], out: [-23_000, 1_000, 25_000] });
    expect(await decode("mp3", [19.2, 19.224])).toEqual({ given: [19_200_000, 19_224_000], out: [19_200_000, 19_224_000] });
  });

  it("restent ceux d'avant pour un autre codec", async () => {
    expect((await decode("opus", [-0.007, 0.013])).given).toEqual([-7_000, 13_000]);
  });
});
