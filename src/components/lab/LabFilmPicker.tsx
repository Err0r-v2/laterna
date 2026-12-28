"use client";

import { useState } from "react";
import useSWR from "swr";
import type { CinemaMoviesPayload } from "@/app/api/cinema/movies/route";
import { useT } from "@/components/TranslationProvider";
import { catalogueTitles, cinemaFetcher } from "@/lib/cinemaPayload";
import { MOVIES_CATALOGUE_KEY } from "@/lib/catalogueKeys";
import { formatTime } from "@/lib/playerClock";

/** Le film et l'endroit d'un essai — le même choix pour tous les onglets du labo, et après un rechargement de la page. */

const KEY = "cine:labo-film";
const LIST_MAX = 60;

interface Pick {
  itemId?: string;
  at?: number;
}

function kept(): Pick {
  try {
    return (JSON.parse(sessionStorage.getItem(KEY) ?? "{}") as Pick | null) ?? {};
  } catch {
    return {};
  }
}

/** `last` : le dernier essai joué, quand rien n'a encore été choisi dans cet onglet. */
export function useLabFilm(last?: Pick) {
  const { data } = useSWR<CinemaMoviesPayload>(MOVIES_CATALOGUE_KEY, cinemaFetcher);
  const [search, setSearch] = useState("");
  const [pick, setPick] = useState(kept);
  const choose = (next: Pick) => {
    setPick(next);
    try {
      sessionStorage.setItem(KEY, JSON.stringify(next));
    } catch {
      // Le choix tient alors le temps de l'onglet ouvert.
    }
  };

  const wanted = search.trim().toLocaleLowerCase();
  const matching = (data ? catalogueTitles(data) : [])
    .filter((m) => m.jellyfinItemId && m.title.toLocaleLowerCase().includes(wanted))
    .sort((a, b) => a.title.localeCompare(b.title));
  const wantedId = pick.itemId ?? last?.itemId;
  const chosen = matching.find((m) => m.jellyfinItemId === wantedId) ?? matching[0];
  // Le film choisi reste dans la liste même au-delà de la coupe : sinon le menu montrerait un autre titre que celui joué.
  const listed = matching.filter((m, i) => i < LIST_MAX || m === chosen);
  const itemId = chosen?.jellyfinItemId ?? "";
  const lengthS = (chosen?.runtimeMinutes || 90) * 60;
  const maxAt = Math.max(120, lengthS - 300);
  // L'endroit retenu est celui de ce film-là, pas du suivant dans la liste.
  const wantedAt = pick.at ?? (pick.itemId === undefined || pick.itemId === last?.itemId ? last?.at : undefined);
  const at = Math.min(maxAt, wantedAt ?? Math.round(lengthS / 120) * 60);
  return { itemId, title: chosen?.title ?? "", at, maxAt, listed, search, setSearch, choose };
}

export function LabFilmPicker({ film }: { film: ReturnType<typeof useLabFilm> }) {
  const t = useT();
  const { itemId, at, maxAt, listed, search, setSearch, choose } = film;
  return (
    <div className="flex flex-col gap-3">
      <input className="input" type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t("switchLab.search")} aria-label={t("switchLab.search")} />
      <select className="select" value={itemId} onChange={(e) => choose({ itemId: e.target.value })} aria-label={t("switchLab.film")}>
        {listed.map((m) => (
          <option key={m.jellyfinItemId} value={m.jellyfinItemId ?? ""}>
            {m.title}
          </option>
        ))}
      </select>
      <label className="flex flex-col gap-1 text-sm">
        {t("switchLab.position", { time: formatTime(at) })}
        <input type="range" min={60} max={maxAt} step={1} value={at} onChange={(e) => choose({ itemId, at: Number(e.target.value) })} />
      </label>
    </div>
  );
}
