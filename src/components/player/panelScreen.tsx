"use client";

import { useEffect, useState, type ComponentType } from "react";

/**
 * Un écran de la coquille chargé à la demande — Recherche, Ma liste, Compte, et ceux qu'on ouvre
 * depuis eux — dont la première ouverture est la même que les suivantes (30/12/2026, DECISIONS §32).
 *
 * Ils passaient par `next/dynamic`, donc par `React.lazy` et `Suspense`. Or le premier rendu d'un
 * `lazy` suspend toujours, même quand son code est déjà dans la page, et React ne remplace un écran
 * d'attente que 300 ms après l'avoir montré (`FALLBACK_THROTTLE_MS`). Chaque première ouverture
 * coûtait donc 300 ms de noir ; l'onglet d'avant, gardé 200 ms, était parti entre-temps, et l'écran
 * arrivait en fondu sur l'accueil au lieu d'un échange direct.
 *
 * Ici, le code une fois chargé est retenu et rendu dans l'image même de l'appui. S'il manque encore,
 * l'écran arrive dès qu'il est là, sans attente imposée.
 *
 * Pendant cette attente, un fond noir entre en fondu, à toutes les tailles : sur l'accueil comme sur
 * l'onglet qui part, un code arrivé en quelques images ne laisse voir aucun éclair. Il reste sous
 * l'écran jusqu'à son départ, sans quoi l'entrée de celui-ci laisserait revoir l'accueil.
 *
 * `load` est le chargeur même de l'écran, à donner tel quel à `scheduleWarmPanels` : Turbopack
 * découpe un morceau par endroit d'import (voir `warmPanels.ts`).
 */
export function panelScreen<P extends { leaving?: boolean }>(importScreen: () => Promise<ComponentType<P>>) {
  let ready: ComponentType<P> | null = null;
  const load = async () => (ready = await importScreen());

  function PanelScreen(props: P) {
    const { leaving = false } = props;
    const [Screen, setScreen] = useState<ComponentType<P> | null>(() => ready);
    const [cameLate, setCameLate] = useState(Screen === null);
    if (leaving && cameLate) setCameLate(false);

    // Reparti avant l'arrivée du code : rien ne se monte, sinon l'écran jouerait sa sortie sans
    // jamais être entré.
    useEffect(() => {
      if (Screen || leaving) return;
      let wanted = true;
      load().then(
        (loaded) => {
          if (wanted) setScreen(() => loaded);
        },
        (error) => {
          // Relancé pendant le rendu, comme le faisait `lazy` : c'est l'écran d'erreur qui répond.
          if (wanted)
            setScreen(() => {
              throw error;
            });
        }
      );
      return () => {
        wanted = false;
      };
    }, [Screen, leaving]);

    return (
      <>
        {!leaving && (cameLate || !Screen) && (
          <div aria-hidden data-panel-wait className="animate-fade-in fixed inset-0 bg-ink" style={{ zIndex: 46 }} />
        )}
        {Screen && <Screen {...props} />}
      </>
    );
  }

  return Object.assign(PanelScreen, { load });
}
