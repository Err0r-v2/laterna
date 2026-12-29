"use client";

import { PictureInPicture2, Sparkles, Tablet } from "lucide-react";
import { useT } from "@/components/TranslationProvider";
import { BenchSection } from "@/components/player/BenchSection";
import { useIpadSimulator } from "@/components/player/IpadSimulatorBadge";
import { setIpadSimulator } from "@/lib/ipadSimulator";

/** Ce que l'onglet Compte montrait à côté des essais de lecture : le banc, les tests divers, l'iPad simulé, l'image dans l'image. */
export function OtherTests() {
  const t = useT();
  const ipad = useIpadSimulator();
  return (
    <div className="flex flex-col gap-3">
      {/* Navigation pleine : le cinéma repart d'un document neuf, sans rien du labo. */}
      {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
      <a href="/#activite=animations" className="btn btn-ghost w-full justify-center">
        <Sparkles size={16} />
        {t("player.account.openAnimLab")}
      </a>
      {/* L'image dans l'image, pour un rapport à Apple (16/11/2026) : une mire lue de trois façons (`PipTest.tsx`). */}
      <a href="/pip-test" className="btn btn-ghost w-full justify-center">
        <PictureInPicture2 size={16} />
        {t("player.account.openPipTest")}
      </a>
      {/* L'interface large au doigt sur un iPhone, pour en juger sans iPad (16/10/2026) : elle se voit dans le cinéma. */}
      <button
        type="button"
        className="btn btn-ghost w-full justify-center"
        onClick={() => {
          // `setIpadSimulator` recharge la page : l'adresse d'abord, pour revenir dans le cinéma.
          window.history.replaceState(null, "", "/");
          setIpadSimulator(!ipad);
        }}
      >
        <Tablet size={16} />
        {t(ipad ? "player.account.ipadSimQuit" : "player.account.ipadSim")}
      </button>
      <BenchSection />
    </div>
  );
}
