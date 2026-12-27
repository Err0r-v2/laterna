"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import useSWR from "swr";
import { ArrowLeft } from "lucide-react";
import type { CinemaMoviesPayload } from "@/app/api/cinema/movies/route";
import { useT } from "@/components/TranslationProvider";
import { clearLab, emptyLabView, labView, launchLab, resumeLab, stopLab, subscribeLab } from "@/components/switchLab/labStore";
import { catalogueTitles, cinemaFetcher } from "@/lib/cinemaPayload";
import { MOVIES_CATALOGUE_KEY } from "@/lib/catalogueKeys";
import { formatTime } from "@/lib/playerClock";
import { summarize, VARIANTS, type LabResult, type Variant } from "@/lib/switchLab/plan";
import { playsHlsNatively } from "@/lib/webkitEngine";

/**
 * L'écran du labo de bascule (DECISIONS.md §207), pensé pour un iPhone tenu en main : un film, un endroit, un grand
 * bouton, puis des chiffres. Le déroulé est dans `labStore.ts`, hors de React : la page se recharge à chaque essai.
 */

const RATES = [1.5, 2.5, 5];
const LIST_MAX = 60;

const seconds = (ms: number | null | undefined) => (typeof ms === "number" ? (ms / 1000).toFixed(1) : null);

interface Draft {
  itemId: string;
  at: number;
  mbps: number;
  prewarm: boolean;
}

export function SwitchLab() {
  const t = useT();
  const video = useRef<HTMLVideoElement>(null);
  const view = useSyncExternalStore(subscribeLab, labView, emptyLabView);
  const running = view.step !== "idle";
  const { data } = useSWR<CinemaMoviesPayload>(MOVIES_CATALOGUE_KEY, cinemaFetcher);
  const [search, setSearch] = useState("");
  const [draft, setDraft] = useState<Partial<Draft>>({});
  const [blocked, setBlocked] = useState(false);

  // L'essai qu'un rechargement a laissé en route repart d'ici.
  useEffect(() => {
    if (video.current) resumeLab(video.current);
  }, []);

  const movies = (data ? catalogueTitles(data) : []).filter((m) => m.jellyfinItemId);
  const wanted = search.trim().toLocaleLowerCase();
  const matching = movies.filter((m) => m.title.toLocaleLowerCase().includes(wanted)).sort((a, b) => a.title.localeCompare(b.title));
  // Après un rechargement le formulaire repart des réglages du dernier essai : on recommence d'un seul geste.
  const last = view.results.at(-1);
  const kept = draft.itemId ?? last?.itemId;
  const chosen = matching.find((m) => m.jellyfinItemId === kept) ?? matching[0];
  // Le film choisi reste dans la liste même au-delà de la coupe : sinon le menu montrerait un autre titre que celui joué.
  const listed = matching.filter((m, i) => i < LIST_MAX || m === chosen);
  const itemId = chosen?.jellyfinItemId ?? "";
  const lengthS = (chosen?.runtimeMinutes || 90) * 60;
  const maxAt = Math.max(120, lengthS - 300);
  const at = Math.min(maxAt, draft.at ?? last?.at ?? Math.round(lengthS / 120) * 60);
  const mbps = draft.mbps ?? last?.mbps ?? 2.5;
  const prewarm = draft.prewarm ?? last?.prewarm ?? true;

  const launch = (only?: Variant) => {
    if (!video.current || !chosen || !itemId) return;
    setBlocked(!launchLab(video.current, { itemId, title: chosen.title, at, mbps, prewarm }, only));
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
        <h1 className="text-xl font-semibold">{t("switchLab.title")}</h1>
        <p className="text-sm text-muted">{t("switchLab.intro")}</p>
        {!playsHlsNatively() && <p className="text-sm text-warning">{t("switchLab.notSafari")}</p>}
      </header>

      <div className="relative">
        <video ref={video} muted playsInline className="aspect-video w-full rounded-lg bg-black" />
        {view.tap && (
          <button type="button" className="btn btn-primary absolute inset-0 m-auto h-fit w-fit" onClick={() => void video.current?.play().catch(() => {})}>
            {t("switchLab.tap")}
          </button>
        )}
      </div>

      {running ? (
        <section className="flex flex-col gap-3" aria-live="polite">
          <p className="font-medium">{view.variant && t(`switchLab.v_${view.variant}`)}</p>
          <p className="text-sm text-muted">
            {t(`switchLab.s_${view.step}`)} {t("switchLab.left", { n: view.left })}
          </p>
          <button type="button" className="btn btn-ghost" onClick={stopLab}>
            {t("switchLab.stop")}
          </button>
        </section>
      ) : (
        <section className="flex flex-col gap-4">
          <ol className="list-decimal space-y-1 pl-5 text-sm text-muted">
            <li>{t("switchLab.how1")}</li>
            <li>{t("switchLab.how2")}</li>
            <li>{t("switchLab.how3")}</li>
          </ol>
          <input className="input" type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t("switchLab.search")} aria-label={t("switchLab.search")} />
          <select className="select" value={itemId} onChange={(e) => setDraft((d) => ({ ...d, itemId: e.target.value, at: undefined }))} aria-label={t("switchLab.film")}>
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
          <div className="flex flex-wrap items-center gap-2 text-sm" role="group" aria-label={t("switchLab.quality")}>
            <span>{t("switchLab.quality")}</span>
            {RATES.map((n) => (
              <button key={n} type="button" aria-pressed={n === mbps} className={`chip ${n === mbps ? "chip-on" : ""}`} onClick={() => setDraft((d) => ({ ...d, mbps: n }))}>
                {t("switchLab.mbps", { n })}
              </button>
            ))}
          </div>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={prewarm} onChange={(e) => setDraft((d) => ({ ...d, prewarm: e.target.checked }))} />
            <span>
              {t("switchLab.prewarm")}
              <span className="block text-muted">{t("switchLab.prewarmHint")}</span>
            </span>
          </label>
          {blocked && <p className="text-sm text-warning">{t("switchLab.storage")}</p>}
          <button type="button" className="btn btn-primary" disabled={!itemId} onClick={() => launch()}>
            {t("switchLab.runAll")}
          </button>
          <div className="flex flex-col gap-2">
            <span className="text-sm text-muted">{t("switchLab.runOne")}</span>
            {VARIANTS.map((v) => (
              <button key={v} type="button" className="btn btn-ghost btn-sm justify-start" disabled={!itemId} onClick={() => launch(v)}>
                {t(`switchLab.v_${v}`)}
              </button>
            ))}
          </div>
        </section>
      )}

      {view.results.length > 0 && <Results results={view.results} canClear={!running} />}
    </main>
  );
}

function Results({ results, canClear }: { results: LabResult[]; canClear: boolean }) {
  const t = useT();
  const inSeconds = (ms: number | null | undefined) => {
    const n = seconds(ms);
    return n === null ? "—" : t("switchLab.seconds", { n });
  };
  return (
    <section className="flex flex-col gap-4">
      <h2 className="font-semibold">{t("switchLab.summary")}</h2>
      <p className="text-sm text-muted">{t("switchLab.summaryHint")}</p>
      <ul className="flex flex-col gap-2">
        {summarize(results)
          .filter((s) => s.runs > 0)
          .map((s) => (
            <li key={s.variant} className="rounded-lg border border-white/10 p-3 text-sm">
              <p className="font-medium">{t(`switchLab.v_${s.variant}`)}</p>
              <dl className="mt-1 grid grid-cols-2 gap-x-4 gap-y-0.5 tabular-nums">
                <dt className="text-muted">{t("switchLab.exact")}</dt>
                <dd>{inSeconds(s.exactMs)}</dd>
                <dt className="text-muted">{t("switchLab.first")}</dt>
                <dd>{inSeconds(s.firstPictureMs)}</dd>
                <dt className="text-muted">{t("switchLab.landing")}</dt>
                <dd>{s.worstLandingS === null ? "—" : t("switchLab.seconds", { n: s.worstLandingS.toFixed(2) })}</dd>
                <dt className="text-muted">{t("switchLab.tries")}</dt>
                <dd>
                  {s.counted}/{s.runs}
                </dd>
              </dl>
            </li>
          ))}
      </ul>
      <details>
        <summary className="cursor-pointer text-sm">{t("switchLab.details")}</summary>
        <ul className="mt-2 flex flex-col gap-2">
          {results.map((r, i) => (
            <RunLine key={i} run={r} inSeconds={inSeconds} />
          ))}
        </ul>
      </details>
      {canClear && (
        <button type="button" className="btn btn-ghost btn-sm self-start" onClick={clearLab}>
          {t("switchLab.clear")}
        </button>
      )}
    </section>
  );
}

function RunLine({ run, inSeconds }: { run: LabResult; inSeconds: (ms: number | undefined) => string }) {
  const t = useT();
  const why = (error: string) => {
    if (error === "timeout" || error === "frozen" || error === "direct") return t(`switchLab.e_${error}`);
    return error.startsWith("media ") ? t("switchLab.e_media", { code: error.slice(6) }) : error;
  };
  const gap = run.landingS ?? run.clockGapS;
  return (
    <li className="rounded-lg border border-white/10 p-3 text-sm tabular-nums">
      <p className="font-medium">{t(`switchLab.v_${run.variant}`)}</p>
      <p className="text-muted">
        {run.title} · {formatTime(run.at)} · {t("switchLab.mbps", { n: run.mbps })}
      </p>
      {run.error && <p className="text-warning">{t("switchLab.failed", { why: why(run.error) })}</p>}
      <p>
        {t("switchLab.first")} {inSeconds(run.firstPictureMs)} · {t("switchLab.exact")} {inSeconds(run.exactMs)} · {t("switchLab.landing")}{" "}
        {gap === undefined ? "—" : t("switchLab.seconds", { n: gap.toFixed(2) })}
      </p>
      <p className="text-muted">
        {t("switchLab.segments")} {run.segments.slice(0, 12).join(", ") || "—"}
      </p>
      {run.segments.length > 0 && (
        <p className="text-muted">
          {run.fromZero ? t("switchLab.fromZero") : run.backs > 0 ? t("switchLab.backs", { n: run.backs }) : t("switchLab.straight")}
        </p>
      )}
      {run.hidden && <p className="text-warning">{t("switchLab.redoHidden")}</p>}
      {run.tapped && <p className="text-warning">{t("switchLab.redoTap")}</p>}
      {run.nativeS <= 0 && <p className="text-warning">{t("switchLab.redoNative")}</p>}
      {run.prewarm && !run.prewarmUsed && <p className="text-muted">{t("switchLab.prewarmMissed")}</p>}
    </li>
  );
}
