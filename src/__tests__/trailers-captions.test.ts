import { describe, expect, it } from "vitest";
import { parseCaptions, pickCaptions } from "@/lib/trailers/captions";
import { readReply } from "@/lib/trailers/subtitles";

describe("quels sous-titres de YouTube", () => {
  const info = { language: "en", subtitles: { live_chat: 1, "en-US-eEY6OEpapPo": 1, fr: 1 }, automatic_captions: { "en-orig": 1, fr: 1 } };
  it("ceux écrits à la main, dans la langue voulue d'abord, puis dans celle de la vidéo", () => {
    expect(pickCaptions(info, "fr")).toEqual({ tag: "fr", language: "fr", automatic: false });
    expect(pickCaptions(info, "de")).toEqual({ tag: "en-US-eEY6OEpapPo", language: "en", automatic: false });
  });
  it("sinon ce qu'il a entendu — jamais ses traductions, jamais par-dessus des sous-titres dans l'image", () => {
    expect(pickCaptions({ ...info, subtitles: {} }, "fr")).toEqual({ tag: "en-orig", language: "en", automatic: true });
    expect(pickCaptions({ language: "en", automatic_captions: { fr: 1 } }, "fr")).toBeNull();
    expect(pickCaptions({ ...info, title: "Inception - Bande-annonce VOST" }, "fr")).toBeNull();
  });
  it("les mots entendus se rassemblent par quatre au plus, coupés aux silences", () => {
    const raw = JSON.stringify({ events: [
      { tStartMs: 0, dDurationMs: 9000, segs: [["let", 0], [" me", 200], [" ask", 400], [" you", 600], [" something", 800]].map(([utf8, tOffsetMs]) => ({ utf8, tOffsetMs })) },
      { tStartMs: 900, segs: [{ utf8: "\n" }] },
      { tStartMs: 5000, dDurationMs: 2000, segs: [{ utf8: "no" }] },
    ] });
    expect(parseCaptions(raw, true)).toEqual([
      { start: 0, end: 0.8, text: "let me ask you" }, { start: 0.8, end: 1.8, text: "something" }, { start: 5, end: 6, text: "no" },
    ]);
  });
});

describe("la réponse de l'IA", () => {
  const fragments = ["[MUSIQUE]", "I have a", "purpose.", "JOE: Okay."].map((text, i) => ({ start: i * 2, end: i * 2 + 1.5, text }));
  it("reprend l'heure des morceaux qu'elle cite, et ignore ce qui n'est pas une ligne", () => {
    expect(readReply("Voici :\n1-2|J'ai un but.\n3-3|D'accord.", fragments)).toEqual([
      { start: 2, end: 5.5, text: "J'ai un but." }, { start: 6, end: 7.5, text: "D'accord." },
    ]);
  });
  it("se refuse en entier : en désordre, hors du texte, ou à moitié oubliée", () => {
    for (const reply of ["3-3|a\n1-2|b", "1-9|a", "", "Je ne peux pas."]) expect(readReply(reply, fragments), reply).toBeNull();
  });
  it("tient en deux lignes", () => {
    const [{ text }] = readReply("1-3|Une phrase bien trop longue pour tenir sur une seule ligne au bas de l'écran.", fragments)!;
    expect(text.split("\n")).toHaveLength(2);
  });
});
