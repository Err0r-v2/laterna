"use client";

import { useState } from "react";
import { ArrowLeft } from "lucide-react";
import { useT } from "@/components/TranslationProvider";
import { OtherTests } from "@/components/lab/OtherTests";
import { WeakLinkLab } from "@/components/lab/WeakLinkLab";
import { MseLab } from "@/components/mseLab/MseLab"; // Labo à retirer (§207)
import { stopLab } from "@/components/switchLab/labStore"; // Labo à retirer (§207)
import { SwitchLab } from "@/components/switchLab/SwitchLab"; // Labo à retirer (§207)
import { LAB_TABS, labHref, type LabTab } from "@/lib/labTabs";

/** Le labo de l'administrateur (`/labo`) : un essai à la fois, pensé pour un iPhone tenu en main. */
export function Lab({ first }: { first: LabTab }) {
  const t = useT();
  const [tab, setTab] = useState(first);
  const open = (next: LabTab) => {
    if (next === tab) return;
    // Labo à retirer (§207) : l'essai avec rechargement vit hors de React : quitté en route, il rechargerait la page sous l'autre.
    stopLab();
    window.history.replaceState(window.history.state, "", labHref(next));
    setTab(next);
  };
  return (
    <main className="mx-auto flex w-full max-w-xl flex-col gap-5 px-4 pb-[max(4rem,env(safe-area-inset-bottom))] pt-[max(1rem,env(safe-area-inset-top))]">
      {/* Navigation pleine : la page suivante repart d'un document neuf, sans rien de l'essai. */}
      {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
      <a href="/#compte=1" className="btn btn-ghost btn-sm self-start">
        <ArrowLeft size={16} />
        {t("lab.back")}
      </a>
      <h1 className="text-xl font-semibold">{t("lab.title")}</h1>
      <div className="grid grid-cols-2 gap-2" role="group" aria-label={t("lab.tests")}>
        {LAB_TABS.map((name) => (
          <button key={name} type="button" aria-pressed={name === tab} className={`chip justify-center py-2.5 ${name === tab ? "chip-on" : ""}`} onClick={() => open(name)}>
            {t(`lab.tab_${name}`)}
          </button>
        ))}
      </div>
      {/* Labo à retirer (§207) : `source` et `bascule`. */}
      {tab === "faible" ? <WeakLinkLab /> : tab === "source" ? <MseLab /> : tab === "bascule" ? <SwitchLab /> : <OtherTests />}
    </main>
  );
}
