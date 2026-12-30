/** Les essais du labo (`/labo?essai=…`). L'adresse les porte : un rechargement rouvre le même. */
export const LAB_TABS = ["faible", "autres"] as const;
export type LabTab = (typeof LAB_TABS)[number];

export const labTabOf = (asked: unknown): LabTab => LAB_TABS.find((tab) => tab === asked) ?? "faible";
export const labHref = (tab: LabTab): string => (tab === "faible" ? "/labo" : `/labo?essai=${tab}`);
