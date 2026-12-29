"use client";

import { useState } from "react";
import { ArrowLeft } from "lucide-react";
import { useT } from "@/components/TranslationProvider";
import { OtherTests } from "@/components/lab/OtherTests";
import { WeakLinkLab } from "@/components/lab/WeakLinkLab";
import { LAB_TABS, labHref, type LabTab } from "@/lib/labTabs";

/** Le labo de l'administrateur (`/labo`) : un essai à la fois, pensé pour un iPhone tenu en main. */
export function Lab({ first }: { first: LabTab }) {
  const t = useT();
  const [tab, setTab] = useState(first);
  const open = (next: LabTab) => {
    if (next === tab) return;
    window.history.replaceState(window.history.state, "", labHref(next));
    setTab(next);
  };
  return (
    // La coquille du cinéma, comme `OfflineEntryScreen` : la page qui défilait elle-même laissait à l'iPhone installé une fenêtre
    // trop courte de 59 px une fois le clavier de la recherche refermé, et une bande sur la barre de lecture du film (29/12/2026).
    <div className="app-viewport overflow-hidden bg-ink">
      <main className="h-full overflow-y-auto overscroll-contain">
        <div className="mx-auto flex w-full max-w-xl flex-col gap-5 px-4 pb-[max(4rem,env(safe-area-inset-bottom))] pt-[max(1rem,env(safe-area-inset-top))]">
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
          {tab === "faible" ? <WeakLinkLab /> : <OtherTests />}
        </div>
      </main>
    </div>
  );
}
