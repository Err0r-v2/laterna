/**
 * L'essai de la bascule fluide sur un bon lien (DECISIONS.md §210) : le vrai lecteur change de source à intervalles réguliers,
 * pour voir et entendre les raccords là où un simulateur ne prouve rien — Safari. Allumé depuis le labo, dans cet onglet, deux heures.
 */
const KEY = "cine:bascule-essai";
const LASTS_MS = 2 * 3600_000;

export function fluidTrialActive(now = Date.now()): boolean {
  try {
    const since = Number(sessionStorage.getItem(KEY));
    return since > 0 && now - since < LASTS_MS;
  } catch {
    return false;
  }
}

export function setFluidTrial(on: boolean): void {
  try {
    if (on) sessionStorage.setItem(KEY, String(Date.now()));
    else sessionStorage.removeItem(KEY);
  } catch {
    // Sans stockage, pas d'essai : le lecteur reste celui de tous les jours.
  }
}
