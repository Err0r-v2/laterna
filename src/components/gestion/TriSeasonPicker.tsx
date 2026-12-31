"use client";

import { Check, Trash2 } from "lucide-react";
import { fmtSize } from "@/lib/format";
import { useLocale, useT } from "@/components/TranslationProvider";
import type { TriSeason } from "@/lib/tri/types";

/** Ce que l'administrateur veut supprimer d'une série : elle entière, ou des saisons. */
export type SeriesChoice = "whole" | ReadonlySet<number>;

/** « Saison 1, Saison 3 » se lit mal : « Saisons 1 et 3 », et les épisodes spéciaux par leur nom. */
export function useSeasonNames(): (seasons: readonly number[]) => string {
  const t = useT();
  const { locale } = useLocale();
  return (seasons) => {
    const numbered = seasons.filter((n) => n > 0).map(String);
    const names = numbered.length ? [t("tri.season.names", { n: numbered.length, list: new Intl.ListFormat(locale).format(numbered) })] : [];
    if (seasons.includes(0)) names.push(t("tri.season.specials"));
    return names.join(" + ");
  };
}

/**
 * Le choix de ce qui part d'une série (DECISIONS.md §198). Rien n'est coché d'avance. « Toute la série » est un
 * choix à part, et non le raccourci de toutes les cases : lui seul la retire aussi de Sonarr.
 */
export function TriSeasonPicker({
  seasons,
  sizeBytes,
  choice,
  onChange,
  onPrepare,
}: {
  seasons: readonly TriSeason[];
  sizeBytes: number;
  choice: SeriesChoice;
  onChange: (choice: SeriesChoice) => void;
  onPrepare: () => void;
}) {
  const t = useT();
  const { locale } = useLocale();
  const day = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric" });
  const whole = choice === "whole";
  const picked = seasons.filter((s) => whole || choice.has(s.number));
  const pickedBytes = whole ? sizeBytes : picked.reduce((n, s) => n + s.sizeBytes, 0);

  const toggle = (n: number) => {
    const next = new Set(whole ? seasons.map((s) => s.number) : choice);
    if (!next.delete(n)) next.add(n);
    onChange(next);
  };
  const seen = (s: TriSeason) => {
    if (s.viewers === null) return null;
    if (s.viewers.length === 0) return <span className="text-warning">{t("tri.season.neverOpened")}</span>;
    const last = s.viewers[0].lastPlayed;
    return (
      <>
        {t("tri.season.seenBy", { who: s.viewers.map((v) => v.user).join(", ") })}
        {last ? ` · ${day.format(new Date(last))}` : ""}
      </>
    );
  };

  return (
    <div className="overflow-hidden rounded-xl bg-white/4" data-testid="tri-seasons">
      <Row checked={whole} onClick={() => onChange(whole ? new Set() : "whole")} name={t("tri.season.whole")} detail={t("tri.season.wholeHint")} size={fmtSize(sizeBytes, locale)} />
      <div className="scrollbar-thin max-h-80 divide-y divide-white/5 overflow-y-auto overscroll-contain border-y border-white/10">
        {seasons.map((s) => {
          const note = seen(s);
          return (
            <Row
              key={s.number}
              checked={whole || choice.has(s.number)}
              onClick={() => toggle(s.number)}
              name={s.number === 0 ? t("tri.season.specials") : t("tri.season.name", { n: s.number })}
              detail={
                <>
                  {t("tri.season.episodes", { n: s.total, files: s.files })}
                  {note && <> · {note}</>}
                </>
              }
              size={fmtSize(s.sizeBytes, locale)}
            />
          );
        })}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
        <p className="text-xs text-muted" aria-live="polite">
          {picked.length === 0 ? t("tri.season.pick") : whole ? t("tri.season.pickedWhole", { size: fmtSize(pickedBytes, locale) }) : t("tri.season.picked", { n: picked.length, size: fmtSize(pickedBytes, locale) })}
        </p>
        <button type="button" className="btn btn-sm btn-danger" disabled={picked.length === 0} onClick={onPrepare}>
          <Trash2 size={14} /> {t("tri.remove.prepare")}
        </button>
      </div>
    </div>
  );
}

function Row({ checked, onClick, name, detail, size }: { checked: boolean; onClick: () => void; name: string; detail: React.ReactNode; size: string }) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      onClick={onClick}
      className={`flex w-full items-center gap-3 px-3 py-2.5 text-left transition-colors hover:bg-white/5 ${checked ? "bg-white/[0.06]" : ""}`}
    >
      <span className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full ${checked ? "bg-white text-black" : "border border-white/35"}`}>
        {checked && <Check size={13} strokeWidth={3} />}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium text-white">{name}</span>
        <span className="block text-xs text-subtle">{detail}</span>
      </span>
      <span className="shrink-0 text-sm text-muted">{size}</span>
    </button>
  );
}
