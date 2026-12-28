import { markCataloguesDue } from "@/lib/catalogueRefresh";

/**
 * Côté écran : la version de la bibliothèque, reçue avec l'état d'exploitation (`useMaintenance`, toutes les 15 s
 * page visible), et qui prévenir quand elle change (28/12/2026, DECISIONS.md §211).
 *
 * Hors de React : l'accueil n'a pas à se redessiner pour une version, seulement pour un catalogue changé.
 */
let seen: string | null = null;
const listeners = new Set<() => void>();

/** Une réponse sans version (serveur qui démarre, lien de partage, écriture de l'administrateur) ne dit rien. */
export function noteLibraryVersion(version: string | undefined): void {
  if (!version || version === seen) return;
  const first = seen === null;
  seen = version;
  if (first) return;
  // Marqué même sans accueil monté : il relira en revenant de la gestion, ou à la fermeture du film.
  markCataloguesDue();
  for (const listener of [...listeners]) listener();
}

export function onLibraryChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** Pour les tests. */
export function resetLibraryArrivalForTests(): void {
  seen = null;
  listeners.clear();
}
