/**
 * Labo à retirer (§207), avec `TrialPolicy` : l'essai à heure fixe (DECISIONS.md §210). Le lecteur change de source à intervalles réguliers,
 * pour voir et entendre les raccords là où un simulateur ne prouve rien — Safari. Allumé depuis `/labo`, dans cet onglet, deux
 * heures. Le lien bridé, qui reste, est dans `fluidTrial.ts`.
 */
const KEY = "cine:bascule-heure-fixe";
const LASTS_MS = 2 * 3600_000;

export function timedTrialMode(now = Date.now()): "minuterie" | null {
  try {
    const since = Number(sessionStorage.getItem(KEY));
    return since > 0 && now - since < LASTS_MS ? "minuterie" : null;
  } catch {
    return null;
  }
}

export function setTimedTrial(on: boolean): void {
  try {
    if (on) sessionStorage.setItem(KEY, String(Date.now()));
    else sessionStorage.removeItem(KEY);
  } catch {
    // Sans stockage, pas d'essai : le lecteur reste celui de tous les jours.
  }
}
