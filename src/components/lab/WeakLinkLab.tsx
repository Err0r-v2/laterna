"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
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
  subscribeWeakLink,
  WEAK_LINKS,
  weakLinkChoice,
  type WeakLinkChoice,
} from "@/lib/fluidTrial";
import { setTimedTrial, timedTrialMode } from "@/lib/labTimedTrial"; // Labo à retirer (§207)
import { forgetLighterCarry, usePlaybackQuality, writePlaybackQuality } from "@/lib/playbackQuality";

/**
 * Le vrai lecteur sur un lien bridé (DECISIONS.md §210) : choisir le lien, lancer un film, lire le palier à l'écran, rétablir le
 * lien. Le film s'ouvre par-dessus cette page, qui tient le lien (`fluidTrial.ts`) jusqu'à sa fermeture.
 */

// Labo à retirer (§207) : `minuterie`, ici et plus bas, l'essai à heure fixe (`labTimedTrial.ts`).
type Choice = WeakLinkChoice | "minuterie";
const CHOICES: readonly Choice[] = [...WEAK_LINKS, "minuterie"];
const keyOf = (choice: Choice) => choice.replace(".", "_");

const trialMode = () => timedTrialMode() ?? fluidTrialMode();

export function WeakLinkLab() {
  const t = useT();
  const film = useLabFilm();
  const { session, play } = usePlayback();
  const original = usePlaybackQuality() === "original";
  const mode = useSyncExternalStore(subscribeWeakLink, trialMode, () => null);
  const [choice, setChoice] = useState<Choice>(() => timedTrialMode() ?? (fluidTrialMode() ? weakLinkChoice() : "0.5"));

  useEffect(() => {
    holdWeakLink(true);
    return () => holdWeakLink(false);
  }, []);
  // Un film s'ouvre : après un rechargement de la page (Safari), le lien reprend où il en était. Il se ferme : la vraie connexion.
  const playing = useRef(false);
  /** Allumé par « Lancer le film » : éteint avec lui. Allumé pour tout le cinéma : il reste. */
  const forThisFilm = useRef(false);
  const open = session !== null;
  const reloaded = session?.fromReload === true;
  useEffect(() => {
    if (open && reloaded) forThisFilm.current = resumeWeakLink();
    if (!open && playing.current) {
      endWeakLink();
      if (forThisFilm.current) {
        setTimedTrial(false); // Labo à retirer (§207)
        setFluidTrial(null);
      }
      forThisFilm.current = false;
    }
    playing.current = open;
  }, [open, reloaded]);

  const light = (link: Choice | null) => {
    // Avant l'autre, qui prévient la page.
    setTimedTrial(link === "minuterie");
    if (!link || link === "minuterie") setFluidTrial(null);
    else setFluidTrial("faible", link);
  };
  const pick = (link: Choice) => {
    setChoice(link);
    // Déjà allumé pour tout le cinéma : c'est ce lien-là que le prochain film suivra.
    if (mode) light(link);
  };
  const launch = () => {
    if (!film.itemId) return;
    endWeakLink();
    forThisFilm.current = mode === null;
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
            <button key={c} type="button" aria-pressed={c === choice} className={`chip py-2 ${c === choice ? "chip-on" : ""}`} onClick={() => pick(c)}>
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

      {/* Une série, ou un film ouvert depuis le cinéma : le même essai, sans ce panneau pendant la lecture. */}
      <div className="flex flex-col gap-2 border-t border-white/8 pt-4">
        <p className="text-sm text-muted">{t(mode ? "lab.everywhereOn" : "lab.everywhere")}</p>
        <button type="button" className="btn btn-ghost btn-sm self-start" onClick={() => light(mode ? null : choice)}>
          {t(mode ? "lab.stopTrial" : "lab.everywhereStart")}
        </button>
      </div>

      {open && <WeakLinkBar />}
    </section>
  );
}
