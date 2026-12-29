import type { NewsContentByLang } from "./content";

/**
 * La page « 10.83 » — les formats lus en plus par le lecteur natif (29/12/2026, §197, §214).
 * **Discrète** (`seedQuietNewsPage`, §73) : dans Compte → Nouveautés, sans que la fenêtre s'ouvre pour personne.
 */
export const NEWS_1083_VERSION = "10.83";
/** Le marqueur dans `migrations_done` : posé une fois, la page n'est plus jamais réécrite. */
export const NEWS_1083_SEED = "news-seed-10.83-discrete";

export const NEWS_1083_CONTENT: NewsContentByLang = {
  fr: {
    sections: [
      {
        title: "Lecture",
        entries: [
          { icon: "sparkles", title: "Plus de fichiers lus sur votre appareil", text: "les films en WebM ou en VP9, et les pistes audio en MP3, Vorbis ou PCM, se lisent désormais directement dans votre navigateur, s'il prend ces formats en charge.", badge: "" },
        ],
      },
    ],
    fixesSummary: "Cette mise à jour élargit les formats lus directement sur votre appareil.",
    fixes: [],
  },
  en: {
    sections: [
      {
        title: "Playback",
        entries: [
          { icon: "sparkles", title: "More files played on your device", text: "films in WebM or VP9, and audio tracks in MP3, Vorbis or PCM, now play directly in your browser, if it supports these formats.", badge: "" },
        ],
      },
    ],
    fixesSummary: "This update widens the formats played directly on your device.",
    fixes: [],
  },
  es: {
    sections: [
      {
        title: "Reproducción",
        entries: [
          { icon: "sparkles", title: "Más archivos reproducidos en su dispositivo", text: "las películas en WebM o VP9, y las pistas de audio en MP3, Vorbis o PCM, se reproducen ahora directamente en su navegador, si admite estos formatos.", badge: "" },
        ],
      },
    ],
    fixesSummary: "Esta actualización amplía los formatos que se reproducen directamente en su dispositivo.",
    fixes: [],
  },
  de: {
    sections: [
      {
        title: "Wiedergabe",
        entries: [
          { icon: "sparkles", title: "Mehr Dateien direkt auf Ihrem Gerät", text: "Filme in WebM oder VP9 und Tonspuren in MP3, Vorbis oder PCM laufen jetzt direkt in Ihrem Browser, sofern er diese Formate unterstützt.", badge: "" },
        ],
      },
    ],
    fixesSummary: "Dieses Update erweitert die Formate, die direkt auf Ihrem Gerät laufen.",
    fixes: [],
  },
};
