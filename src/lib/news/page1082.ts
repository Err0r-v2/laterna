import type { NewsContentByLang } from "./content";

/**
 * La page « 10.82 » — la bascule fluide ouverte à tous (29/12/2026, §210).
 * **Discrète** (`seedQuietNewsPage`, §73) : dans Compte → Nouveautés, sans que la fenêtre s'ouvre pour personne.
 */
export const NEWS_1082_VERSION = "10.82";
/** Le marqueur dans `migrations_done` : posé une fois, la page n'est plus jamais réécrite. */
export const NEWS_1082_SEED = "news-seed-10.82-discrete";

export const NEWS_1082_CONTENT: NewsContentByLang = {
  fr: {
    sections: [
      {
        title: "Lecture",
        entries: [
          { icon: "speed", title: "La qualité suit votre connexion", text: "quand la connexion faiblit, le film passe de lui-même à une version allégée, sans s'arrêter, puis retrouve sa qualité d'origine dès que possible. Pour garder toujours l'originale : menu ⋮ → Qualité.", badge: "" },
          { icon: "audio", title: "La langue change sans attendre l'original", text: "pendant une version allégée, une autre piste audio arrive sans relancer le lecteur. Un fin trait indique qu'elle est en route.", badge: "" },
        ],
      },
    ],
    fixesSummary: "Cette mise à jour adapte la qualité à votre connexion sans arrêter le film.",
    fixes: [],
  },
  en: {
    sections: [
      {
        title: "Playback",
        entries: [
          { icon: "speed", title: "Quality follows your connection", text: "when the connection weakens, the film moves to a lighter version by itself, without stopping, then gets its original quality back as soon as possible. To always keep the original: ⋮ menu → Quality.", badge: "" },
          { icon: "audio", title: "Change language without waiting for the original", text: "during a lighter version, another audio track arrives without restarting the player. A thin line shows it is on its way.", badge: "" },
        ],
      },
    ],
    fixesSummary: "This update adapts quality to your connection without stopping the film.",
    fixes: [],
  },
  es: {
    sections: [
      {
        title: "Reproducción",
        entries: [
          { icon: "speed", title: "La calidad sigue su conexión", text: "cuando la conexión se debilita, la película pasa sola a una versión aligerada, sin detenerse, y recupera su calidad original en cuanto es posible. Para mantener siempre la original: menú ⋮ → Calidad.", badge: "" },
          { icon: "audio", title: "Cambiar de idioma sin esperar a la original", text: "durante una versión aligerada, otra pista de audio llega sin reiniciar el reproductor. Una línea fina indica que está en camino.", badge: "" },
        ],
      },
    ],
    fixesSummary: "Esta actualización adapta la calidad a su conexión sin detener la película.",
    fixes: [],
  },
  de: {
    sections: [
      {
        title: "Wiedergabe",
        entries: [
          { icon: "speed", title: "Die Qualität folgt Ihrer Verbindung", text: "wird die Verbindung schwächer, wechselt der Film von selbst zu einer leichteren Version, ohne anzuhalten, und kehrt so bald wie möglich zur Originalqualität zurück. Um immer das Original zu behalten: Menü ⋮ → Qualität.", badge: "" },
          { icon: "audio", title: "Sprache wechseln, ohne auf das Original zu warten", text: "während einer leichteren Version kommt eine andere Tonspur, ohne den Player neu zu starten. Eine feine Linie zeigt, dass sie unterwegs ist.", badge: "" },
        ],
      },
    ],
    fixesSummary: "Dieses Update passt die Qualität an Ihre Verbindung an, ohne den Film anzuhalten.",
    fixes: [],
  },
};
