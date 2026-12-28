"use client";

import { useEffect, useRef, useState } from "react";
import useSWR from "swr";
import { ArrowLeft } from "lucide-react";
import type { CinemaMoviesPayload } from "@/app/api/cinema/movies/route";
import { useT } from "@/components/TranslationProvider";
import { MseLabRun, type LabStep, type Mode, type ModeResult } from "@/components/mseLab/labRun";
import { catalogueTitles, cinemaFetcher } from "@/lib/cinemaPayload";
import { MOVIES_CATALOGUE_KEY } from "@/lib/catalogueKeys";
import { fluidTrialMode, setFluidTrial, type FluidTrialMode } from "@/lib/fluidTrial";
import { formatTime } from "@/lib/playerClock";

/** L'écran du labo « même lecteur, autre source » : un film, un endroit, un bouton. Le déroulé est dans `labRun.ts`. */

const LIST_MAX = 60;

/** `playMs` : seulement pour le banc, dont les extraits sont trop courts pour les cinq secondes ordinaires. */
export function MseLab({ playMs }: { playMs?: number }) {
  const t = useT();
  const video = useRef<HTMLVideoElement>(null);
  const still = useRef<HTMLCanvasElement>(null);
  const run = useRef<MseLabRun | null>(null);
  const [doing, setDoing] = useState<{ mode: Mode; to: LabStep["to"] | null } | null>(null);
  const [running, setRunning] = useState(false);
  const [results, setResults] = useState<ModeResult[]>([]);
  const { data } = useSWR<CinemaMoviesPayload>(MOVIES_CATALOGUE_KEY, cinemaFetcher);
  const [search, setSearch] = useState("");
  const [draft, setDraft] = useState<{ itemId?: string; at?: number }>({});

  // La page quittée en plein essai : les encodages s'arrêtent avec elle.
  useEffect(() => () => run.current?.stop(), []);

  const wanted = search.trim().toLocaleLowerCase();
  const matching = (data ? catalogueTitles(data) : [])
    .filter((m) => m.jellyfinItemId && m.title.toLocaleLowerCase().includes(wanted))
    .sort((a, b) => a.title.localeCompare(b.title));
  const chosen = matching.find((m) => m.jellyfinItemId === draft.itemId) ?? matching[0];
  // Le film choisi reste dans la liste même au-delà de la coupe : sinon le menu montrerait un autre titre que celui joué.
  const listed = matching.filter((m, i) => i < LIST_MAX || m === chosen);
  const itemId = chosen?.jellyfinItemId ?? "";
  const lengthS = (chosen?.runtimeMinutes || 90) * 60;
  const maxAt = Math.max(120, lengthS - 300);
  const at = Math.min(maxAt, draft.at ?? Math.round(lengthS / 120) * 60);

  const launch = () => {
    if (run.current || !video.current || !still.current || !chosen || !itemId) return;
    setResults([]);
    setRunning(true);
    const lab = new MseLabRun(video.current, still.current, { itemId, title: chosen.title, at }, {
      onMode: (mode, to) => setDoing({ mode, to }),
      onResult: (result) => setResults((all) => [...all, result]),
    }, playMs);
    run.current = lab;
    void lab.run().finally(() => {
      run.current = null;
      setRunning(false);
      setDoing(null);
    });
  };

  return (
    <main className="mx-auto flex w-full max-w-xl flex-col gap-5 px-4 pb-16 pt-[max(1rem,env(safe-area-inset-top))]">
      {/* Navigation pleine : la page suivante repart d'un document neuf, sans rien de l'essai. */}
      {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
      <a href="/" className="btn btn-ghost btn-sm self-start">
        <ArrowLeft size={16} />
        {t("switchLab.back")}
      </a>
      <header className="flex flex-col gap-2">
        <h1 className="text-xl font-semibold">{t("mseLab.title")}</h1>
        <p className="text-sm text-muted">{t("mseLab.intro")}</p>
      </header>

      <LiveTrial />

      <div className="relative">
        <video ref={video} playsInline className="aspect-video w-full rounded-lg bg-black" />
        <canvas ref={still} hidden className="pointer-events-none absolute inset-0 h-full w-full rounded-lg bg-black object-contain" />
      </div>

      {running ? (
        <section className="flex flex-col gap-3" aria-live="polite">
          <p className="font-medium">{doing && t(`mseLab.m_${doing.mode}`)}</p>
          <p className="text-sm text-muted">{doing?.to ? t(`mseLab.to_${doing.to}`) : t("mseLab.opening")}</p>
          <button type="button" className="btn btn-ghost" onClick={() => run.current?.stop()}>
            {t("switchLab.stop")}
          </button>
        </section>
      ) : (
        <section className="flex flex-col gap-4">
          <input className="input" type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t("switchLab.search")} aria-label={t("switchLab.search")} />
          <select className="select" value={itemId} onChange={(e) => setDraft({ itemId: e.target.value })} aria-label={t("switchLab.film")}>
            {listed.map((m) => (
              <option key={m.jellyfinItemId} value={m.jellyfinItemId ?? ""}>
                {m.title}
              </option>
            ))}
          </select>
          <label className="flex flex-col gap-1 text-sm">
            {t("switchLab.position", { time: formatTime(at) })}
            <input type="range" min={60} max={maxAt} step={1} value={at} onChange={(e) => setDraft((d) => ({ ...d, at: Number(e.target.value) }))} />
          </label>
          <p className="text-sm text-muted">{t("mseLab.how")}</p>
          <button type="button" className="btn btn-primary" disabled={!itemId} onClick={launch}>
            {t("mseLab.run")}
          </button>
        </section>
      )}

      {results.length > 0 && (
        <ul className="flex flex-col gap-2">
          {results.map((r) => (
            <ModeCard key={r.mode} result={r} />
          ))}
        </ul>
      )}
    </main>
  );
}

/** L'essai dans le vrai lecteur (§210) : ce que ce labo ne montre pas — les sous-titres, les sauts, plusieurs allers-retours. */
function LiveTrial() {
  const t = useT();
  const [on, setOn] = useState(() => fluidTrialMode());
  const choose = (mode: FluidTrialMode | null) => {
    setFluidTrial(mode);
    setOn(mode);
  };
  return (
    <section className="flex flex-col gap-3 rounded-lg border border-white/10 p-3">
      <h2 className="font-medium">{t("mseLab.live_title")}</h2>
      {on ? (
        <>
          <p className="text-sm text-muted">{t(on === "faible" ? "mseLab.weak_on" : "mseLab.live_on")}</p>
          <button type="button" className="btn btn-ghost self-start" onClick={() => choose(null)}>
            {t("mseLab.live_stop")}
          </button>
        </>
      ) : (
        <>
          <p className="text-sm text-muted">{t("mseLab.weak_how")}</p>
          <button type="button" className="btn btn-primary self-start" onClick={() => choose("faible")}>
            {t("mseLab.weak_start")}
          </button>
          <p className="text-sm text-muted">{t("mseLab.live_how")}</p>
          <button type="button" className="btn btn-ghost self-start" onClick={() => choose("minuterie")}>
            {t("mseLab.live_start")}
          </button>
        </>
      )}
    </section>
  );
}

function ModeCard({ result }: { result: ModeResult }) {
  const t = useT();
  const why = (error: string) => (["timeout", "direct", "hidden", "stop"].includes(error) ? t(`mseLab.e_${error}`) : error);
  return (
    <li className="rounded-lg border border-white/10 p-3 text-sm tabular-nums">
      <p className="font-medium">{t(`mseLab.m_${result.mode}`)}</p>
      {result.skipped && <p className="text-muted">{t("mseLab.skipped")}</p>}
      {result.steps
        .filter((s) => s.cutMs !== undefined)
        .map((s) => (
          <p key={s.to}>
            {t(`mseLab.to_${s.to}`)} {t("mseLab.cut", { n: ((s.cutMs ?? 0) / 1000).toFixed(2) })}
          </p>
        ))}
      {result.error && <p className="text-warning">{t("switchLab.failed", { why: why(result.error) })}</p>}
    </li>
  );
}
