/** Les essais du labo (`/labo?essai=…`). L'adresse les porte : l'un d'eux recharge la page à chaque passage. */
// Labo à retirer (§207) : `source` et `bascule`, avec leurs anciennes adresses.
export const LAB_TABS = ["faible", "source", "bascule", "autres"] as const;
export type LabTab = (typeof LAB_TABS)[number];

export const labTabOf = (asked: unknown): LabTab => LAB_TABS.find((tab) => tab === asked) ?? "faible";
export const labHref = (tab: LabTab): string => (tab === "faible" ? "/labo" : `/labo?essai=${tab}`);
