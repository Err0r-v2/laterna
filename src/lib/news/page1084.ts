import type { NewsContentByLang } from "./content";

/**
 * La page « 10.84 » — une série se demande saison par saison (29/12/2026, §215).
 * **Discrète** (`seedQuietNewsPage`, §73) : dans Compte → Nouveautés, sans que la fenêtre s'ouvre pour personne.
 */
export const NEWS_1084_VERSION = "10.84";
/** Le marqueur dans `migrations_done` : posé une fois, la page n'est plus jamais réécrite. */
export const NEWS_1084_SEED = "news-seed-10.84-discrete";

export const NEWS_1084_CONTENT: NewsContentByLang = {
  fr: {
    sections: [
      {
        title: "Séries",
        entries: [
          { icon: "sparkles", title: "Choisissez vos saisons", text: "une série se demande maintenant saison par saison : cochez celles qui vous intéressent, ou « Toutes les saisons ». Vous voyez aussi ce qui est déjà là, ce qui arrive et les épisodes qui manquent.", badge: "" },
        ],
      },
    ],
    fixesSummary: "Cette mise à jour simplifie les demandes de séries, et « Mes demandes » suit l'avancée des saisons que vous avez choisies.",
    fixes: [],
  },
  en: {
    sections: [
      {
        title: "Series",
        entries: [
          { icon: "sparkles", title: "Choose your seasons", text: "you now request a series season by season: tick the ones you want, or “All seasons”. You also see what is already here, what is on its way and which episodes are missing.", badge: "" },
        ],
      },
    ],
    fixesSummary: "This update makes series requests simpler, and your requests now follow the seasons you chose.",
    fixes: [],
  },
  es: {
    sections: [
      {
        title: "Series",
        entries: [
          { icon: "sparkles", title: "Elija sus temporadas", text: "ahora las series se piden temporada por temporada: marque las que le interesen, o «Todas las temporadas». También ve lo que ya está disponible, lo que está en camino y los episodios que faltan.", badge: "" },
        ],
      },
    ],
    fixesSummary: "Esta actualización simplifica las peticiones de series, y sus peticiones siguen ahora las temporadas que ha elegido.",
    fixes: [],
  },
  de: {
    sections: [
      {
        title: "Serien",
        entries: [
          { icon: "sparkles", title: "Wählen Sie Ihre Staffeln", text: "Serien werden jetzt Staffel für Staffel angefragt: Wählen Sie die gewünschten aus, oder „Alle Staffeln“. Sie sehen auch, was schon da ist, was unterwegs ist und welche Folgen fehlen.", badge: "" },
        ],
      },
    ],
    fixesSummary: "Dieses Update vereinfacht Serienanfragen, und Ihre Anfragen folgen jetzt den gewählten Staffeln.",
    fixes: [],
  },
};
