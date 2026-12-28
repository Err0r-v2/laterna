"use client";

import { useEffect, useRef, useState } from "react";
import { useT } from "@/components/TranslationProvider";
import { LabFilmPicker, useLabFilm } from "@/components/lab/LabFilmPicker";
import { MseLabRun, type LabStep, type Mode, type ModeResult } from "@/components/mseLab/labRun";

/** L'écran du labo « même lecteur, autre source » : un film, un endroit, un bouton. Le déroulé est dans `labRun.ts`. */

/** `playMs` : seulement pour le banc, dont les extraits sont trop courts pour les cinq secondes ordinaires. */
export function MseLab({ playMs }: { playMs?: number }) {
  const t = useT();
  const video = useRef<HTMLVideoElement>(null);
  const still = useRef<HTMLCanvasElement>(null);
  const run = useRef<MseLabRun | null>(null);
  const [doing, setDoing] = useState<{ mode: Mode; to: LabStep["to"] | null } | null>(null);
  const [running, setRunning] = useState(false);
  const [results, setResults] = useState<ModeResult[]>([]);
  const film = useLabFilm();

  // La page quittée en plein essai : les encodages s'arrêtent avec elle.
  useEffect(() => () => run.current?.stop(), []);

  const launch = () => {
    if (run.current || !video.current || !still.current || !film.itemId) return;
    setResults([]);
    setRunning(true);
    const lab = new MseLabRun(video.current, still.current, { itemId: film.itemId, title: film.title, at: film.at }, {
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
    <section className="flex flex-col gap-5">
      <p className="text-sm text-muted">{t("mseLab.intro")}</p>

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
          <LabFilmPicker film={film} />
          <p className="text-sm text-muted">{t("mseLab.how")}</p>
          <button type="button" className="btn btn-primary" disabled={!film.itemId} onClick={launch}>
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
