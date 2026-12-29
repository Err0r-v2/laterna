import type { DirectPlayAudioTrack } from "@/app/api/jellyfin/direct/[itemId]/route";
import type { TrackPreferences } from "@/lib/trackPreferences";
import type { MatroskaFile, MatroskaTrack } from "@/lib/webcodecs/matroska";
import { preferredAudio } from "@/lib/webcodecs/remuxPlayback";
import { primeAudioDelivery } from "@/lib/webcodecs/remuxer";

/** Les noms de Jellyfin (ffmpeg), dans ceux du conteneur : de quoi dire si ce navigateur copie la piste ou la ré-encode. */
const CODEC_IDS: Record<string, string> = {
  aac: "A_AAC",
  ac3: "A_AC3",
  eac3: "A_EAC3",
  dts: "A_DTS",
  truehd: "A_TRUEHD",
  flac: "A_FLAC",
  opus: "A_OPUS",
  mp3: "A_MPEG/L3",
  vorbis: "A_VORBIS",
};

/**
 * La piste sur laquelle le lecteur s'ouvrira, en index Jellyfin, avant d'avoir lu un octet du fichier (DECISIONS.md §210). Une version
 * allégée préparée pendant une ouverture lente portait sinon la piste par défaut de Jellyfin, et ne servait pas à un compte qui en
 * écoute une autre. La règle est celle du lecteur (`preferredAudio`), sur ce que Jellyfin décrit : une prévision, que le lecteur
 * ouvert vérifie avant de reprendre cette version.
 */
export async function guessOpeningAudio(audio: readonly DirectPlayAudioTrack[], preferences: TrackPreferences | null): Promise<number | undefined> {
  try {
    const tracks = audio.map(
      (a, i): MatroskaTrack => ({
        number: i + 1,
        type: "audio",
        codecId: CODEC_IDS[a.codec.toLowerCase()] ?? a.codec,
        codecPrivate: null,
        language: a.language,
        name: a.displayTitle,
        isDefault: a.isDefault,
        isForced: false,
        isHearingImpaired: false,
        isEnabled: true,
        defaultDurationNs: null,
        audio: { sampleRate: 48000, channels: a.channels ?? 2 },
      })
    );
    const file = { tracks } as unknown as MatroskaFile;
    await primeAudioDelivery(file);
    const chosen = preferredAudio(file, preferences);
    return chosen ? audio[chosen.number - 1]?.index : undefined;
  } catch {
    return undefined;
  }
}
