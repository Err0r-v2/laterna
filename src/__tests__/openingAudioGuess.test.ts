import { describe, expect, it, vi } from "vitest";
import type { DirectPlayAudioTrack } from "@/app/api/jellyfin/direct/[itemId]/route";
import type { TrackPreferences } from "@/lib/trackPreferences";

// La piste d'ouverture prévue avant d'avoir lu le fichier (DECISIONS.md §210) : même choix que le lecteur, en index Jellyfin.

vi.mock("@/lib/webcodecs/remuxer", async (original) => ({ ...(await original<object>()), primeAudioDelivery: async () => {} }));
import { guessOpeningAudio } from "@/lib/openingAudioGuess";

const track = (index: number, language: string, over: Partial<DirectPlayAudioTrack> = {}) =>
  ({ index, codec: "ac3", language, displayTitle: language, channels: 2, isDefault: false, profile: null, ...over }) as DirectPlayAudioTrack;
const wants = (audioLanguage: string | null) => ({ audioLanguage, subtitleLanguage: null, subtitleMode: null, playDefaultAudioTrack: false }) satisfies TrackPreferences;

describe("la piste d'ouverture prévue", () => {
  const audio = [track(1, "eng", { isDefault: true }), track(4, "fra")];
  it("la langue du compte, par son index Jellyfin et non par son rang", async () => {
    expect(await guessOpeningAudio(audio, wants("fra"))).toBe(4);
    expect(await guessOpeningAudio(audio, wants("eng"))).toBe(1);
  });
  it("sans piste, aucune prévision", async () => {
    expect(await guessOpeningAudio([], wants("fra"))).toBeUndefined();
  });
});
