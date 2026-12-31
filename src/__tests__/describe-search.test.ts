import { describe, it, expect, vi, beforeEach } from "vitest";
import type { NextRequest } from "next/server";

// La recherche par description (07/11/2026) : la phrase va au modèle, ses titres sont retrouvés
// dans TMDB, et seules des cartes de recherche ordinaires ressortent — jamais un titre que TMDB n'a
// pas, jamais un titre caché au compte. Aucun appel réseau : le modèle est remplacé.

const settings = { enabled: true, provider: "anthropic", apiKey: "sk-test" };
vi.mock("@/lib/config", () => ({
  config: {
    describeSearch: { get enabled() { return settings.enabled; } },
    subtitleGen: { get provider() { return settings.provider; }, get apiKey() { return settings.apiKey; } },
  },
}));
const sessions: Record<string, { jfId: string; role: string }> = {
  libre: { jfId: "jf-libre", role: "user" },
  bloque: { jfId: "jf-bloque", role: "user" },
};
vi.mock("@/lib/session", () => ({
  verifySessionFull: vi.fn(async (token?: string) => (token ? sessions[token] ?? null : null)),
}));
vi.mock("@/lib/auth", () => ({ SESSION_COOKIE: "cine_session" }));
vi.mock("@/lib/i18n", () => ({ LOCALE_COOKIE: "cine-lang", getTmdbLocale: () => "fr-FR" }));
vi.mock("@/lib/catalogueMembers", () => ({
  catalogueMembers: async () => ({ movies: [{ id: 7 }], series: [] }),
}));
vi.mock("@/lib/blockedTags", () => ({
  hiddenTmdbKeysFor: async (jfId?: string | null) => new Set(jfId === "jf-bloque" ? ["movie:137"] : []),
}));
const logError = vi.fn();
vi.mock("@/lib/logger", () => ({ logError: (...args: unknown[]) => logError(...args) }));
const searchLog = vi.fn();
vi.mock("@/lib/eventLogs", () => ({ logDescribeSearch: (...args: unknown[]) => searchLog(...args) }));

const tmdbMock = {
  isEnabled: () => true,
  searchMovies: vi.fn(),
  searchTv: vi.fn(),
  searchMulti: vi.fn(),
};
vi.mock("@/lib/clients/tmdb", () => ({
  tmdb: tmdbMock,
  createTmdbClient: () => tmdbMock,
  TMDB_IMAGE_BASE: "https://image.tmdb.org/t/p",
}));
// Le cache disque des phrases : traversé d'office ; `persist.on` le fait garder (la borne du jour, 11/11/2026).
const persist = vi.hoisted(() => ({ on: false, kept: new Map<string, unknown>() }));
vi.mock("@/lib/server-cache", () => ({
  cachedMovies: async () => [{ tmdbId: 137, id: 7, hasFile: true }],
  cachedSeries: async () => [],
  withCache: async (_key: string, _ttl: number, fn: () => Promise<unknown>) => fn(),
  withPersistentCache: async (key: string, _ttl: number, fn: () => Promise<unknown>) => {
    if (persist.on && persist.kept.has(key)) return persist.kept.get(key);
    const value = await fn();
    if (persist.on) persist.kept.set(key, value);
    return value;
  },
}));

import { looksLikeDescription, describeKey } from "@/lib/describeQuery";
import { DESCRIBE_SYSTEM, nearTitles, parseDescribed, pickTmdbMatch, setDescribeModelForTests, foldTitle, type DescribedTitle } from "@/lib/describeSearch";
import { AI_CALLS_PER_DAY, aiDailyTake, resetAiDailyForTests } from "@/lib/aiFeatures";

const movie = (id: number, title: string, date: string, original = title) => ({
  id, title, original_title: original, release_date: date, overview: "", poster_path: null, backdrop_path: null, vote_average: 7, genre_ids: [],
});

function req(q: string | null, account = "libre"): NextRequest {
  const cookies: Record<string, string> = { cine_session: account };
  return {
    nextUrl: { searchParams: new URLSearchParams(q === null ? {} : { q }) },
    headers: new Headers({ "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X)" }),
    cookies: { get: (name: string) => (cookies[name] ? { value: cookies[name] } : undefined) },
  } as unknown as NextRequest;
}

async function call(q: string | null, account = "libre") {
  const { GET } = await import("@/app/api/search/describe/route");
  const res = await GET(req(q, account));
  return { status: res.status, body: await res.json() };
}

const model = vi.fn<(q: string) => Promise<DescribedTitle[]>>();

beforeEach(() => {
  settings.enabled = true;
  settings.provider = "anthropic";
  settings.apiKey = "sk-test";
  model.mockReset();
  persist.on = false;
  persist.kept.clear();
  resetAiDailyForTests();
  logError.mockReset();
  searchLog.mockReset();
  setDescribeModelForTests(model);
  tmdbMock.searchMovies.mockReset();
  tmdbMock.searchTv.mockReset();
  tmdbMock.searchTv.mockResolvedValue({ results: [] });
  tmdbMock.searchMulti.mockReset();
  tmdbMock.searchMulti.mockResolvedValue({ results: [] });
});

describe("looksLikeDescription — un appel payant ne part que pour une description", () => {
  it("reconnaît une description, dans les quatre langues", () => {
    expect(looksLikeDescription("le film où un type revit la même journée")).toBe(true);
    expect(looksLikeDescription("the movie where a guy lives in a fake show")).toBe(true);
    expect(looksLikeDescription("película del laberinto con un fauno")).toBe(true);
    expect(looksLikeDescription("Film über einen Mann, der rückwärts altert")).toBe(true);
  });

  it("laisse un titre à la recherche ordinaire", () => {
    expect(looksLikeDescription("dune")).toBe(false);
    expect(looksLikeDescription("le seigneur des anneaux")).toBe(false);
    expect(looksLikeDescription("film avec dicaprio")).toBe(false); // trois mots
  });

  it("une longue phrase est une description même sans mot repère", () => {
    expect(looksLikeDescription("un astronaute bloqué sur mars cultive des patates")).toBe(true);
  });

  it("une même phrase, à la ponctuation et aux accents près, est la même clé", () => {
    expect(describeKey("Le film où, un type…")).toBe(describeKey("le film ou un type"));
  });
});

describe("parseDescribed — la réponse du modèle n'est pas crue sur parole", () => {
  it("écarte ce qui est mal formé", () => {
    expect(parseDescribed("pas du json")).toEqual([]);
    expect(parseDescribed(JSON.stringify({ titles: "non" }))).toEqual([]);
    const out = parseDescribed(JSON.stringify({ titles: [
      { type: "movie", title: "Memento", original: "Memento", year: 2000 },
      { type: "poème", title: "x", original: "x", year: 2000 },
      { type: "series", title: "", original: "", year: 2008 },
      { type: "movie", title: "Sans année", original: "Sans année", year: 99999 },
    ] }));
    expect(out).toEqual([
      { type: "movie", title: "Memento", original: "Memento", year: 2000 },
      { type: "movie", title: "Sans année", original: "Sans année", year: 0 },
    ]);
  });

  it("ne garde pas plus de huit titres", () => {
    const titles = Array.from({ length: 20 }, (_, i) => ({ type: "movie", title: `T${i}`, original: `T${i}`, year: 2000 }));
    expect(parseDescribed(JSON.stringify({ titles }))).toHaveLength(8);
  });
});

describe("pickTmdbMatch — le bon titre, ou rien", () => {
  it("le titre exact passe devant un presque homonyme de la bonne année", () => {
    const boys: DescribedTitle = { type: "movie", title: "The Boys", original: "The Boys", year: 2020 };
    expect(pickTmdbMatch(boys, [movie(1, "Boys", "2020-01-01"), movie(2, "The Boys", "2019-07-25")])?.id).toBe(2);
  });

  const wanted: DescribedTitle = { type: "movie", title: "Groundhog Day", original: "Groundhog Day", year: 1993 };

  it("le même titre à l'année près", () => {
    const hits = [movie(1, "Un jour sans fin", "2022-01-01", "Groundhog Day"), movie(137, "Un jour sans fin", "1993-02-11", "Groundhog Day")];
    expect(pickTmdbMatch(wanted, hits)?.id).toBe(137);
    expect(pickTmdbMatch({ ...wanted, year: 1994 }, [movie(137, "x", "1993-02-11", "Groundhog Day")])?.id).toBe(137);
  });

  it("un titre traduit autrement : le premier résultat, s'il est de la même année", () => {
    const intouchables: DescribedTitle = { type: "movie", title: "The Intouchables", original: "Les Intouchables", year: 2011 };
    expect(pickTmdbMatch(intouchables, [movie(77338, "Intouchables", "2011-11-02")])?.id).toBe(77338);
  });

  it("un homonyme d'une autre époque n'est pas ce titre", () => {
    expect(pickTmdbMatch(wanted, [movie(9, "Groundhog Day", "2015-01-01")])).toBeNull();
    expect(pickTmdbMatch(wanted, [movie(9, "Autre chose", "2015-01-01")])).toBeNull();
    expect(pickTmdbMatch(wanted, [movie(9, "Groundhog Day", "1996-01-01")])).toBeNull();
  });

  // 30/12/2026 : à deux ans d'écart, un titre juste était écarté — aucun sur 126 ne passait.
  it("une année mal retenue de deux ans ; parmi les homonymes, la plus proche, pas la première", () => {
    expect(pickTmdbMatch({ ...wanted, year: 1995 }, [movie(137, "Un jour sans fin", "1993-02-11", "Groundhog Day")])?.id).toBe(137);
    const hits = [movie(1, "Groundhog Day", "1991-01-01"), movie(137, "Groundhog Day", "1994-02-11")];
    expect(pickTmdbMatch(wanted, hits)?.id).toBe(137);
  });

  it("une fiche sans date ne prend pas la place du titre, et ne se vérifie pas seule", () => {
    const undated = movie(9, "Groundhog Day", "");
    expect(pickTmdbMatch({ ...wanted, year: 1995 }, [undated, movie(137, "Groundhog Day", "1993-02-11")])?.id).toBe(137);
    expect(pickTmdbMatch(wanted, [undated])).toBeNull();
    // Le modèle n'a pas su l'année : le titre seul décide, comme avant.
    expect(pickTmdbMatch({ ...wanted, year: 0 }, [undated])?.id).toBe(9);
  });

  it("l'article de tête, oublié ou ajouté, ne perd pas le titre — l'identique passe devant", () => {
    const bell: DescribedTitle = { type: "movie", title: "Diving Bell and the Butterfly", original: "Scaphandre et le Papillon", year: 2008 };
    expect(pickTmdbMatch(bell, [movie(5, "Making of", "2008-01-01"), movie(6, "Le Scaphandre et le Papillon", "2007-05-23")])?.id).toBe(6);
    const oldboy: DescribedTitle = { type: "movie", title: "Oldboy", original: "Oldboy", year: 2003 };
    expect(pickTmdbMatch(oldboy, [movie(3, "Oldboy", "2013-11-27"), movie(4, "Old Boy", "2003-11-21", "올드보이")])?.id).toBe(4);
    const martian: DescribedTitle = { type: "movie", title: "The Martian", original: "The Martian", year: 2015 };
    expect(pickTmdbMatch(martian, [movie(1, "Martian", "2015-01-01"), movie(2, "The Martian", "2015-09-30")])?.id).toBe(2);
  });
});

/** TMDB comme il est : chaque mot cherché doit être dans le titre. */
const tmdbHolds = (catalogue: { id?: number; title?: string; name?: string }[]) => async (q: string) => ({
  results: catalogue.filter((h) => q.split(" ").every((w) => foldTitle(h.title ?? h.name ?? "").split(" ").includes(w))),
});
const RIVER = { ...movie(4271, "La vie est un long fleuve tranquille", "1988-02-03"), media_type: "movie" as const, popularity: 1 };

describe("nearTitles — un titre à un ou deux mots près, sans le modèle (30/12/2026)", () => {
  const ids = async (q: string, catalogue: { id: number; title?: string; name?: string }[]) => {
    tmdbMock.searchMulti.mockImplementation(tmdbHolds(catalogue));
    return (await nearTitles(q, tmdbMock, "fr-FR")).map((h) => h.id);
  };

  it("un mot faux, où qu'il soit ; un mot en trop", async () => {
    expect(await ids("La vie est un long fleuve paisible", [RIVER])).toEqual([4271]);
    expect(await ids("La vie est un grand fleuve tranquille", [RIVER])).toEqual([4271]);
    expect(await ids("La vie est vraiment un long fleuve tranquille", [RIVER])).toEqual([4271]);
  });

  it("un titre qui ne partage qu'un bout de la phrase ne ressemble pas assez", async () => {
    const other = { ...RIVER, id: 1, title: "La vie est un roman", original_title: "La vie est un roman" };
    expect(await ids("La vie est un long fleuve paisible", [other])).toEqual([]);
    expect(await ids("un homme qui vit sur un long fleuve", [RIVER])).toEqual([]);
  });

  it("le plus ressemblant d'abord ; ni personne, ni fiche sans date", async () => {
    const close = { ...RIVER, id: 2, title: "La vie est un petit fleuve", original_title: "La vie est un petit fleuve", popularity: 90 };
    const undated = { ...RIVER, id: 3, release_date: "" };
    const person = { id: 4, media_type: "person", name: "La vie est un long fleuve" };
    expect(await ids("La vie est un long fleuve paisible", [close, undated, person, RIVER])).toEqual([4271, 2]);
  });

  it("trop court ou trop long pour un titre mal retenu : TMDB n'est pas interrogé", async () => {
    expect(await ids("le film avec dicaprio", [RIVER])).toEqual([]);
    expect(await ids("c'est l'histoire d'un homme qui habite au bord d'un long fleuve très tranquille", [RIVER])).toEqual([]);
    expect(tmdbMock.searchMulti).not.toHaveBeenCalled();
  });

  it("un morceau en échec ne coûte que lui", async () => {
    const holds = tmdbHolds([RIVER]);
    tmdbMock.searchMulti.mockImplementation((q: string) => (q.startsWith("la vie") ? Promise.reject(new Error("500")) : holds(q)));
    expect((await nearTitles("La vie est un long fleuve bien paisible", tmdbMock, "fr-FR")).map((h) => h.id)).toEqual([4271]);
  });

  it("un morceau qui ne répond pas n'est pas attendu", async () => {
    vi.useFakeTimers();
    try {
      const holds = tmdbHolds([RIVER]);
      tmdbMock.searchMulti.mockImplementation((q: string) => (q.startsWith("la vie") ? new Promise(() => {}) : holds(q)));
      const near = nearTitles("La vie est un long fleuve si paisible", tmdbMock, "fr-FR");
      await vi.advanceTimersByTimeAsync(2500);
      expect((await near).map((h) => h.id)).toEqual([4271]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("la consigne et le cache", () => {
  it("dit au modèle qu'une phrase peut être un titre mal retenu, sans le recopier ni inventer", () => {
    expect(DESCRIBE_SYSTEM).toMatch(/title they remember badly/);
    expect(DESCRIBE_SYSTEM).toMatch(/Never give the viewer's wording back as a title/);
    expect(DESCRIBE_SYSTEM).toMatch(/Never invent/);
  });

  it("une réponse vide gardée sous l'ancienne consigne n'est plus lue", async () => {
    persist.on = true;
    const q = "le film où un type revit la même journée";
    persist.kept.set(`describe:v1:${describeKey(q)}`, []);
    model.mockResolvedValue([]);
    await call(q);
    expect(model).toHaveBeenCalledTimes(1);
  });
});

describe("/api/search/describe", () => {
  it("coupée ou sans clé : n'existe pas, et rien ne part — OpenAI et Gemini comptent depuis le 09/11/2026 (§140)", async () => {
    settings.enabled = false;
    expect((await call(null)).body).toEqual({ available: false, results: [] });
    expect((await call("le film où un type revit la même journée")).body.results).toEqual([]);
    settings.enabled = true;
    settings.provider = "openai";
    expect((await call(null)).body.available).toBe(true);
    settings.provider = "google";
    expect((await call(null)).body.available).toBe(true);
    settings.provider = "anthropic";
    settings.apiKey = " ";
    expect((await call(null)).body.available).toBe(false);
    expect(model).not.toHaveBeenCalled();
  });

  it("un titre tapé en entier n'appelle pas le modèle", async () => {
    expect((await call("dune")).body).toEqual({ available: true, results: [] });
    expect(model).not.toHaveBeenCalled();
  });

  it("rend des cartes ordinaires : dans la bibliothèque ou à demander, sans ce que TMDB n'a pas", async () => {
    model.mockResolvedValue([
      { type: "movie", title: "Groundhog Day", original: "Groundhog Day", year: 1993 },
      { type: "movie", title: "Palm Springs", original: "Palm Springs", year: 2020 },
      { type: "movie", title: "Inventé", original: "Inventé", year: 2001 },
    ]);
    tmdbMock.searchMovies.mockImplementation(async (q: string) => ({
      results: q === "Groundhog Day" ? [movie(137, "Un jour sans fin", "1993-02-11", "Groundhog Day")] : q === "Palm Springs" ? [movie(587792, "Palm Springs", "2020-07-10")] : [],
    }));
    const { status, body } = await call("le film où un type revit la même journée");
    expect(status).toBe(200);
    expect(body.results.map((r: { tmdbId: number; inLibrary: boolean; available: boolean; radarrId: number | null }) => [r.tmdbId, r.inLibrary, r.available, r.radarrId])).toEqual([
      [137, true, true, 7],
      [587792, false, false, null],
    ]);
    expect(body.results[0].title).toBe("Un jour sans fin");
    // Le journal : des chiffres, jamais la phrase.
    expect(searchLog).toHaveBeenCalledTimes(1);
    const line = searchLog.mock.calls[0][0];
    expect(line).toMatchObject({ status: "ok", words: 9, titles: 3, results: 2, inLibrary: 1 });
    expect(typeof line.ms).toBe("number");
    expect(typeof line.modelMs).toBe("number");
    expect(JSON.stringify(line)).not.toMatch(/journée|revit/);
  });

  it("le modèle recopie un titre mal retenu : le vrai sort quand même, une seule fois et devant", async () => {
    tmdbMock.searchMulti.mockImplementation(tmdbHolds([RIVER]));
    tmdbMock.searchMovies.mockResolvedValue({ results: [] });
    model.mockResolvedValue([{ type: "movie", title: "Life Is a Long Peaceful River", original: "La vie est un long fleuve paisible", year: 1988 }]);
    const ids = async () => (await call("La vie est un long fleuve paisible")).body.results.map((r: { type: string; tmdbId: number }) => `${r.type}:${r.tmdbId}`);
    expect(await ids()).toEqual(["movie:4271"]);
    // Reconnu des deux côtés, et un second titre du modèle : le proche d'abord, sans doublon.
    tmdbMock.searchMovies.mockImplementation(async (q: string) => ({ results: q === "Autre" ? [movie(8, "Autre", "2001-01-01")] : [RIVER] }));
    model.mockResolvedValue([
      { type: "movie", title: "Autre", original: "Autre", year: 2001 },
      { type: "movie", title: "Life Is a Long Quiet River", original: "La vie est un long fleuve tranquille", year: 1988 },
    ]);
    expect(await ids()).toEqual(["movie:4271", "movie:8"]);
  });

  it("un titre proche caché au compte ne sort pas non plus (§54), et TMDB en panne ne gêne pas le modèle", async () => {
    tmdbMock.searchMulti.mockImplementation(tmdbHolds([{ ...RIVER, id: 137 }]));
    model.mockResolvedValue([]);
    expect((await call("La vie est un long fleuve paisible", "bloque")).body.results).toEqual([]);
    expect((await call("La vie est un long fleuve paisible", "libre")).body.results).toHaveLength(1);
    tmdbMock.searchMulti.mockRejectedValue(new Error("TMDB 500"));
    model.mockResolvedValue([{ type: "movie", title: "Groundhog Day", original: "Groundhog Day", year: 1993 }]);
    tmdbMock.searchMovies.mockResolvedValue({ results: [movie(137, "Un jour sans fin", "1993-02-11", "Groundhog Day")] });
    const { status, body } = await call("La vie est un long fleuve paisible");
    expect([status, body.results.length]).toEqual([200, 1]);
  });

  it("un titre caché au compte ne sort pas (§54)", async () => {
    model.mockResolvedValue([{ type: "movie", title: "Groundhog Day", original: "Groundhog Day", year: 1993 }]);
    tmdbMock.searchMovies.mockResolvedValue({ results: [movie(137, "Un jour sans fin", "1993-02-11", "Groundhog Day")] });
    expect((await call("le film où un type revit la même journée", "bloque")).body.results).toEqual([]);
    expect((await call("le film où un type revit la même journée", "libre")).body.results).toHaveLength(1);
  });

  it("un échec du modèle est journalisé et ne rend rien", async () => {
    model.mockRejectedValue(new Error("529"));
    const { status, body } = await call("le film où un type revit la même journée");
    expect(status).toBe(502);
    expect(body.results).toEqual([]);
    expect(logError).toHaveBeenCalledWith("describe-search", expect.any(Error));
    expect(searchLog).toHaveBeenCalledWith(expect.objectContaining({ status: "erreur", words: 9 }));
  });

  it("un échec du modèle garde les titres proches trouvés sans lui", async () => {
    model.mockRejectedValue(new Error("529"));
    tmdbMock.searchMulti.mockImplementation(tmdbHolds([RIVER]));
    const { status, body } = await call("La vie est un tres long fleuve paisible");
    expect(status).toBe(200);
    expect(body.results).toHaveLength(1);
    expect(searchLog).toHaveBeenCalledTimes(1);
    expect(searchLog).toHaveBeenCalledWith(expect.objectContaining({ status: "erreur", results: 1 }));
  });
});

describe("la borne journalière commune aux appels payants (11/11/2026)", () => {
  it(`${AI_CALLS_PER_DAY} par compte et par jour, questions et « Jusqu'ici » compris : au-delà, « limite » et rien ne part ; une réponse du cache ne compte pas`, async () => {
    model.mockResolvedValue([]);
    persist.on = true;
    // Le compte a déjà fait le reste de ses appels du jour ailleurs (questions, « Jusqu'ici ») : il lui en reste deux.
    for (let i = 0; i < AI_CALLS_PER_DAY - 2; i++) expect(aiDailyTake("jf-libre")).toBe(true);
    expect((await call("le film où un type revit la même journée")).status).toBe(200);
    // La même phrase, servie par le cache : rien n'a coûté, la place est rendue.
    expect((await call("le film où un type revit la même journée")).status).toBe(200);
    expect(model).toHaveBeenCalledTimes(1);
    // La dernière place sert donc encore une phrase nouvelle…
    expect((await call("le film où une femme perd la mémoire chaque nuit")).status).toBe(200);
    expect(model).toHaveBeenCalledTimes(2);
    // …puis la borne est atteinte : « limite », le modèle n'est pas appelé.
    const over = await call("le film où un robot tombe amoureux dans l'espace");
    expect(over).toEqual({ status: 429, body: { available: true, results: [] } });
    expect(model).toHaveBeenCalledTimes(2);
    expect(searchLog).toHaveBeenLastCalledWith(expect.objectContaining({ status: "limite" }));
    // Un autre compte n'en est pas touché.
    expect((await call("le film où un robot tombe amoureux dans l'espace", "bloque")).status).toBe(200);
  });
});
