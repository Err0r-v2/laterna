"use client";

import { useEffect, useRef, useState } from "react";
import { usePlayback } from "@/components/PlaybackProvider";
import { useT } from "@/components/TranslationProvider";
import { LabFilmPicker, useLabFilm } from "@/components/lab/LabFilmPicker";
import { WeakLinkBar } from "@/components/lab/WeakLinkBar";
import {
  endWeakLink,
  fluidTrialMode,
  holdWeakLink,
  resumeWeakLink,
  setFluidTrial,
  WEAK_LINKS,
  weakLinkChoice,
  type WeakLinkChoice,
} from "@/lib/fluidTrial";
import { setTimedTrial, timedTrialMode } from "@/lib/labTimedTrial";
import { forgetLighterCarry, usePlaybackQuality, writePlaybackQuality } from "@/lib/playbackQuality";

/**
 * Le vrai lecteur sur un lien bridé (DECISIONS.md §210) : choisir le lien, lancer un film, lire le palier à l'écran, rétablir le
 * lien. Le film s'ouvre par-dessus cette page, qui tient le lien (`fluidTrial.ts`) jusqu'à sa fermeture.
 */

// `minuterie` : l'essai à heure fixe (`labTimedTrial.ts`).
type Choice = WeakLinkChoice | "minuterie";
const CHOICES: readonly Choice[] = [...WEAK_LINKS, "minuterie"];
const keyOf = (choice: Choice) => choice.replace(".", "_");

/** Allume l'essai choisi, ou l'éteint. */
function light(link: Choice | null): void {
  setTimedTrial(link === "minuterie");
  if (!link || link === "minuterie") setFluidTrial(null);
  else setFluidTrial("faible", link);
}

export function WeakLinkLab() {
  const t = useT();
  const film = useLabFilm();
  const { session, play } = usePlayback();
  const original = usePlaybackQuality() === "original";
  const [choice, setChoice] = useState<Choice>(() => timedTrialMode() ?? (fluidTrialMode() ? weakLinkChoice() : "0.5"));

  // L'essai ne vaut que pour le film lancé d'ici : il s'éteint avec lui, ou en quittant la page. Le reste du cinéma garde la
  // bascule de tout le monde. Un rechargement (Safari) ne passe pas par ce nettoyage : l'essai y survit.
  useEffect(() => {
    holdWeakLink(true);
    return () => {
      holdWeakLink(false);
      light(null);
    };
  }, []);
  // Un film s'ouvre : après un rechargement de la page (Safari), le lien reprend où il en était. Il se ferme : la vraie connexion.
  const playing = useRef(false);
  const open = session !== null;
  const reloaded = session?.fromReload === true;
  useEffect(() => {
    if (open && reloaded) resumeWeakLink();
    if (!open && playing.current) {
      endWeakLink();
      light(null);
    }
    playing.current = open;
  }, [open, reloaded]);

  const launch = () => {
    if (!film.itemId) return;
    endWeakLink();
    light(choice);
    // Un essai fini il y a moins de deux minutes ferait partir celui-ci en version allégée, au lecteur de secours.
    forgetLighterCarry();
    // Une scène : rien n'est noté sur le compte pendant dix minutes de lecture (§91).
    play({ itemId: film.itemId, title: film.title, resumeAt: film.at, scene: true });
  };

  return (
    <section className="flex flex-col gap-5">
      <p className="text-sm text-muted">{t("lab.weakIntro")}</p>

      <div className="flex flex-col gap-2">
        <h2 className="text-sm font-semibold">{t("lab.link")}</h2>
        <div className="flex flex-wrap gap-2" role="group" aria-label={t("lab.link")}>
          {CHOICES.map((c) => (
            <button key={c} type="button" aria-pressed={c === choice} className={`chip py-2 ${c === choice ? "chip-on" : ""}`} onClick={() => setChoice(c)}>
              {t(`lab.link_${keyOf(c)}`)}
            </button>
          ))}
        </div>
        <p className="text-sm text-muted" aria-live="polite">
          {t(choice === "minuterie" || choice === "remontee" || choice === "scenario" ? `lab.how_${choice}` : "lab.how_fixed")}
        </p>
      </div>

      <div className="flex flex-col gap-2">
        <h2 className="text-sm font-semibold">{t("lab.film")}</h2>
        <LabFilmPicker film={film} />
      </div>

      {original && (
        <div className="flex flex-col gap-2 text-sm">
          <p className="text-warning">{t("lab.originalQuality")}</p>
          <button type="button" className="btn btn-ghost btn-sm self-start" onClick={() => writePlaybackQuality("auto")}>
            {t("lab.setAuto")}
          </button>
        </div>
      )}

      <div className="flex flex-col gap-2">
        <button type="button" className="btn btn-primary" disabled={!film.itemId} onClick={launch}>
          {t("lab.launch")}
        </button>
        <p className="text-xs text-subtle">{t("lab.notRecorded")}</p>
      </div>

      {open && <WeakLinkBar />}
    </section>
  );
}
