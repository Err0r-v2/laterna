import Anthropic from "@anthropic-ai/sdk";
import { config } from "@/lib/config";
import { DEFAULT_MODELS } from "@/lib/subtitleGen/pricing";
import { withCache, withPersistentCache } from "@/lib/server-cache";
import type { TmdbMultiResult, TmdbTrendingMovie, TmdbTrendingTv } from "@/lib/clients/tmdb";
import { describeKey } from "@/lib/describeQuery";
import { aiBudgetReached, anthropicTimed, anthropicUsage, featureComplete, featureProviderReady, featureSettings, recordAiSpend } from "@/lib/aiFeatures";
import { ProviderError } from "@/lib/subtitleGen/providers";

/**
 * La recherche par description (07/11/2026) : « le film où un type revit la même journée » →
 * *Un jour sans fin*, qu'on l'ait ou non.
 *
 * Deux temps, et seul le premier passe par le modèle :
 * 1. **Reconnaître** — Claude Haiku lit la phrase et rend des titres réels (titre anglais, titre
 *    original, année, film ou série) dans un schéma JSON imposé (`output_config.format`). Rien de
 *    ce qu'il écrit n'est jamais montré : ses titres ne sont que des clés de recherche.
 * 2. **Retrouver** — chaque titre est cherché dans TMDB (`pickTmdbMatch`) et n'est gardé que si
 *    TMDB a ce titre à deux ans près. Un titre que le modèle aurait inventé ne trouve rien et
 *    disparaît ; la carte affichée est celle de TMDB, dans la langue de l'interface.
 *
 * Le prompt a été choisi sur banc le 07/11/2026 : 48 descriptions en quatre langues (intrigue,
 * acteur, souvenirs flous, détails faux, fautes de frappe, demandes larges), trois prompts
 * comparés — tous trouvent les descriptions nettes, celui-ci ne rend que le bon titre quand la
 * description en désigne un, là où les autres ajoutaient des « alternatives » sans rapport.
 * 46/48 sur les cas durs (la série belge *Into the Night* lui est inconnue), ~0,9 s médian, ~1,3 s
 * au 90e centile, ~650 jetons d'entrée et ~55 de sortie : moins d'un dixième de centime la recherche.
 *
 * Depuis le 30/12/2026, la consigne dit aussi qu'une phrase peut être un vrai titre mal retenu (« La vie
 * est un long fleuve paisible ») : elle ne parlait que de descriptions, et ces phrases-là restaient souvent
 * sans résultat. TMDB ne les rattrape pas — 39 titres déformés sur 43 n'y trouvent rien tels quels.
 *
 * Même fournisseur et même clé que les sous-titres générés (§69) ; Haiku toujours chez Anthropic —
 * la réponse doit arriver pendant qu'on regarde l'écran, le modèle réglé pour les sous-titres peut
 * être plus lent. Depuis le 09/11/2026 (§140), OpenAI et Gemini aussi, par la couche commune, avec
 * leur modèle rapide (`featureSettings`) ; seul Haiku a passé le banc. Chaque appel compte dans le
 * plafond mensuel commun. Une même phrase n'est demandée qu'une fois par semaine
 * (cache disque, `describeKey`) : l'historique de recherche relance souvent la même.
 */

export interface DescribedTitle {
  type: "movie" | "series";
  /** Le titre anglais. */
  title: string;
  /** Le titre dans sa langue d'origine. */
  original: string;
  year: number;
}

export const DESCRIBE_MODEL = DEFAULT_MODELS.anthropic;
/** Au-delà, la recherche ordinaire reste seule : une réponse qui tarde n'est plus attendue. */
export const DESCRIBE_TIMEOUT_MS = 12_000;
/** Au plus, ce que le modèle peut rendre (le prompt en demande 8 pour une demande large). */
export const DESCRIBE_MAX_TITLES = 8;

/**
 * L'option allumée, un fournisseur prêt (clé et prix connu, les trois depuis le 09/11/2026, §140) et le
 * plafond mensuel pas atteint — sinon l'écran n'essaie pas, et la recherche ordinaire reste seule.
 */
export function describeSearchAvailable(): boolean {
  return config.describeSearch.enabled && featureProviderReady() && !aiBudgetReached();
}

export const DESCRIBE_SYSTEM = `You are the search engine of a home streaming app. A viewer typed a description, or a title they remember badly. Work out which films or series they mean.

Rules:
1. The words may be a real title gone wrong, in any language: a word or two replaced, words swapped or missing, cut off before the end, misspelled, written as it sounds, or translated literally. If they clearly point to a real title, give that title, corrected. Never give the viewer's wording back as a title unless a film or series really has that exact name.
2. A precise description (plot, character, actor, scene) means one title: put it first. Add up to 2 alternatives only if they truly fit as well.
3. A broad request (genre, theme, mood) means several titles: up to 8 well-known, well-rated ones that fit closely.
4. Respect every constraint given (decade, country, language, actor, movie vs series, animation).
5. Only titles that exist and have been released. Never invent. Nothing fits, or the words are not about a film or series: empty list.
6. type: "movie" or "series" (anime series and mini-series are series). title: English title. original: original-language title. year: release year, or first air year for a series. Exactness matters: they are looked up in TMDB.`;

const SCHEMA = {
  type: "object",
  properties: {
    titles: {
      type: "array",
      items: {
        type: "object",
        properties: {
          type: { type: "string", enum: ["movie", "series"] },
          title: { type: "string" },
          original: { type: "string" },
          year: { type: "integer" },
        },
        required: ["type", "title", "original", "year"],
        additionalProperties: false,
      },
    },
  },
  required: ["titles"],
  additionalProperties: false,
} as const;

/** Ce que le modèle a rendu, relu sans lui faire confiance : un titre mal formé est écarté. */
export function parseDescribed(text: string): DescribedTitle[] {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return [];
  }
  const list = (raw as { titles?: unknown })?.titles;
  if (!Array.isArray(list)) return [];
  const out: DescribedTitle[] = [];
  for (const item of list) {
    const t = item as Partial<DescribedTitle>;
    if (t.type !== "movie" && t.type !== "series") continue;
    const title = typeof t.title === "string" ? t.title.trim().slice(0, 200) : "";
    const original = typeof t.original === "string" ? t.original.trim().slice(0, 200) : "";
    if (!title && !original) continue;
    const year = typeof t.year === "number" && Number.isInteger(t.year) && t.year > 1870 && t.year < 2200 ? t.year : 0;
    out.push({ type: t.type, title: title || original, original: original || title, year });
    if (out.length >= DESCRIBE_MAX_TITLES) break;
  }
  return out;
}

/**
 * OpenAI ou Gemini (§140) : le même prompt, le même schéma (sortie structurée chez les trois), la plus
 * basse réflexion, la même borne de temps. Un refus ou une réponse coupée : rien, comme chez Anthropic.
 */
async function askOtherProvider(query: string): Promise<DescribedTitle[]> {
  try {
    const reply = await featureComplete(
      {
        system: DESCRIBE_SYSTEM,
        stable: [],
        cache: false,
        user: query,
        schema: SCHEMA as unknown as Record<string, unknown>,
        schemaName: "described_titles",
        maxOutputTokens: 800,
        signal: AbortSignal.timeout(DESCRIBE_TIMEOUT_MS),
      },
      "describe"
    );
    return parseDescribed(reply.text);
  } catch (error) {
    if (error instanceof ProviderError && (error.kind === "refusal" || error.kind === "truncated" || error.kind === "invalid")) return [];
    throw error;
  }
}

async function askModel(query: string): Promise<DescribedTitle[]> {
  if (featureSettings().provider !== "anthropic") return askOtherProvider(query);
  const client = new Anthropic({ apiKey: config.subtitleGen.apiKey.trim(), maxRetries: 0, timeout: DESCRIBE_TIMEOUT_MS });
  const res = await anthropicTimed(client, DESCRIBE_SYSTEM, query, "describe", {
    model: DESCRIBE_MODEL,
    max_tokens: 800,
    system: DESCRIBE_SYSTEM,
    messages: [{ role: "user", content: query }],
    // Haiku 5.5 : sans réflexion (acceptée à l'effort bas) — reconnaître un film n'en a pas besoin,
    // et elle doublait le temps de réponse.
    thinking: { type: "disabled" },
    output_config: { effort: "low", format: { type: "json_schema", schema: SCHEMA } },
  });
  // Compté dans le plafond mensuel commun (§140), réponse utilisable ou non : elle se paie.
  recordAiSpend(anthropicUsage(res.usage), featureSettings().price, "describe");
  // Un refus ou une réponse coupée ne suivent pas le schéma : rien plutôt qu'une moitié de JSON.
  if (res.stop_reason !== "end_turn") return [];
  return parseDescribed(res.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join(""));
}

let identify: (query: string) => Promise<DescribedTitle[]> = askModel;

/** Remplace le modèle dans les tests — aucun appel réseau réel n'y part. */
export function setDescribeModelForTests(fn: ((query: string) => Promise<DescribedTitle[]>) | null): void {
  identify = fn ?? askModel;
}

/**
 * Les titres qu'une phrase désigne. Gardés une semaine sur disque par phrase normalisée — la langue
 * de l'interface n'y entre pas, le modèle rend les mêmes titres. Une erreur n'est pas gardée.
 * v2 (30/12/2026) : la consigne a changé, les réponses vides de l'ancienne ne doivent pas rester.
 */
export function describedTitles(query: string, onModel?: (ms: number) => void): Promise<DescribedTitle[]> {
  return withPersistentCache(`describe:v2:${describeKey(query)}`, 7 * 24 * 3600_000, async () => {
    // Appelé seulement quand le cache n'a rien : le journal compte ainsi les appels payants.
    const started = Date.now();
    const titles = await identify(query);
    onModel?.(Date.now() - started);
    return titles;
  });
}

/** Un titre pour comparer : minuscules, sans accents ni ponctuation. */
export function foldTitle(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9Ѐ-ӿ぀-ヿ一-鿿가-힯]+/g, " ")
    .trim();
}

type TmdbHit = TmdbTrendingMovie | TmdbTrendingTv;

function hitYear(hit: TmdbHit): number | null {
  const date = "release_date" in hit ? hit.release_date : hit.first_air_date;
  const year = date ? Number(date.slice(0, 4)) : NaN;
  return Number.isFinite(year) ? year : null;
}

/**
 * Sans son article de tête, que le modèle oublie ou ajoute (« The Diving Bell… » / « Diving Bell… »), ni les
 * espaces : TMDB écrit « Oldboy » en anglais et « Old Boy » en français.
 */
function looseTitle(folded: string): string {
  return folded.replace(/^(?:the|an?|les?|la|l|une?|el|los|las|der|die|das|eine?) (?=.)/, "").replace(/ /g, "");
}

/** L'écart d'années admis entre le modèle et TMDB pour un même titre. */
const YEAR_SLACK = 2;

/**
 * Le résultat TMDB qui est bien ce titre, ou `null`.
 *
 * Le même titre (anglais ou original, à la casse, aux accents, aux espaces et à l'article de tête près), le plus
 * proche de l'année donnée et à deux ans au plus : une sortie en festival puis en salle, une série
 * datée de son pilote, une année mal retenue par le modèle. Un an ne suffisait pas : sur 126 titres
 * justes donnés avec deux ans d'écart, aucun ne passait (30/12/2026). Une fiche sans date ne se
 * vérifie pas : elle passait pour « de la bonne année », et prenait la place de *Memento*.
 *
 * À défaut de titre identique, le premier résultat de TMDB s'il est exactement de l'année : un titre
 * traduit autrement (« Intouchables » / « The Intouchables »). Rien d'autre : mieux vaut aucune
 * carte qu'un homonyme d'une autre époque.
 */
export function pickTmdbMatch(wanted: DescribedTitle, hits: TmdbHit[]): TmdbHit | null {
  const exact = new Set([foldTitle(wanted.title), foldTitle(wanted.original)].filter(Boolean));
  const loose = new Set([...exact].map(looseTitle));
  const candidates = hits.flatMap((hit) => {
    const own = ("title" in hit ? [hit.title, hit.original_title] : [hit.name, hit.original_name]).map((n) => foldTitle(n ?? ""));
    if (!own.some((n) => loose.has(looseTitle(n)))) return [];
    const year = hitYear(hit);
    const gap = wanted.year === 0 ? 0 : year === null ? Infinity : Math.abs(year - wanted.year);
    return gap > YEAR_SLACK ? [] : [{ hit, gap, loose: own.some((n) => exact.has(n)) ? 0 : 1 }];
  });
  // Le titre exact d'abord, même un an plus loin (« The Boys » 2019, pas « Boys » 2020) ; tri stable : à égalité, l'ordre de TMDB.
  const best = candidates.sort((a, b) => a.loose - b.loose || a.gap - b.gap)[0];
  if (best) return best.hit;
  const first = hits[0];
  return first && wanted.year !== 0 && hitYear(first) === wanted.year ? first : null;
}

export interface TmdbSearcher {
  searchMovies(query: string): Promise<{ results: TmdbTrendingMovie[] }>;
  searchTv(query: string): Promise<{ results: TmdbTrendingTv[] }>;
  searchMulti(query: string): Promise<{ results: TmdbMultiResult[] }>;
}

/** Les mots communs à deux titres, dans le même ordre. */
function sharedWords(a: string[], b: string[]): number {
  const row = new Array<number>(b.length + 1).fill(0);
  for (const word of a) {
    let diagonal = 0;
    for (let j = 1; j <= b.length; j++) {
      const above = row[j];
      row[j] = word === b[j - 1] ? diagonal + 1 : Math.max(above, row[j - 1]);
      diagonal = above;
    }
  }
  return row[b.length];
}

/** Au-delà, la phrase raconte : aucun titre mal retenu n'est si long. */
const NEAR_MAX_WORDS = 12;
/** Ce qu'une phrase et un titre partagent au moins : quatre mots dans l'ordre, et sept dixièmes du plus long. */
const NEAR_MIN_SHARED = 4;
const NEAR_MIN_RATIO = 0.7;
const NEAR_MAX_TITLES = 3;
/** L'attente d'un morceau chez TMDB, d'ordinaire bien plus court que le modèle ; arrivé après, il sert la fois suivante. */
const NEAR_WAIT_MS = 2500;

/** Ce que `work` rend, ou rien s'il échoue ou tarde. */
async function orNothing<T>(work: Promise<T[]>, ms: number): Promise<T[]> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<T[]>((resolve) => (timer = setTimeout(() => resolve([]), ms)));
  try {
    return await Promise.race([work.catch(() => []), late]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Les titres dont la phrase est presque le nom, à un ou deux mots près — sans le modèle (30/12/2026).
 *
 * TMDB veut tous les mots justes, et le modèle recopie souvent un titre mal retenu comme s'il existait, année
 * comprise : la consigne lui dit de ne pas le faire, il le fait quand même. Des morceaux de la phrase évitent le
 * mot faux ; ce que TMDB rend n'est gardé que s'il ressemble à la phrase **entière**. Une description ne ressemble
 * à aucun titre et ne rend rien.
 *
 * Lancé pendant que le modèle répond : l'attente ne change pas. Chaque morceau est gardé à part et borné à
 * `NEAR_WAIT_MS` : un seul en échec ou lent ne coûte que lui, jamais les autres ni les cartes du modèle.
 */
export async function nearTitles(query: string, client: Pick<TmdbSearcher, "searchMulti">, locale: string): Promise<TmdbMultiResult[]> {
  const words = foldTitle(query).split(" ").filter(Boolean);
  if (words.length <= NEAR_MIN_SHARED || words.length > NEAR_MAX_WORDS) return [];
  const likeness = (hit: TmdbMultiResult) =>
    Math.max(
      ...[hit.title ?? hit.name, hit.original_title ?? hit.original_name].map((name) => {
        const own = foldTitle(name ?? "").split(" ").filter(Boolean);
        const shared = sharedWords(words, own);
        return shared < NEAR_MIN_SHARED ? 0 : shared / Math.max(words.length, own.length);
      })
    );
  const size = words.length >= 8 ? 4 : 3;
  const pieces = words.slice(0, words.length - size + 1).map((_, i) => words.slice(i, i + size).join(" "));
  const found = await Promise.all(
    pieces.map((piece) =>
      orNothing(
        withCache(`describe:near:v1:${locale}:${words.join(" ")}:${piece}`, 24 * 3600_000, async () =>
          (await client.searchMulti(piece)).results
            // Ni les personnes, ni les fiches sans date : oubliées de TMDB, souvent le double d'un vrai titre.
            .filter((hit) => hit.media_type !== "person" && (hit.release_date || hit.first_air_date))
            .map((hit) => ({ hit, ratio: likeness(hit) }))
            .filter((near) => near.ratio >= NEAR_MIN_RATIO)
        ),
        NEAR_WAIT_MS
      )
    )
  );
  const near = new Map(found.flat().map((n) => [`${n.hit.media_type}:${n.hit.id}`, n]));
  return [...near.values()]
    .sort((a, b) => b.ratio - a.ratio || (b.hit.popularity ?? 0) - (a.hit.popularity ?? 0))
    .slice(0, NEAR_MAX_TITLES)
    .map((n) => n.hit);
}

/**
 * Un titre reconnu, retrouvé dans TMDB dans la langue de `client` : par son titre original, puis
 * par son titre anglais. Gardé un jour par langue — TMDB est la même clé pour toute la maison.
 */
export function findOnTmdb(wanted: DescribedTitle, client: Pick<TmdbSearcher, "searchMovies" | "searchTv">, locale: string): Promise<TmdbHit | null> {
  const key = `describe:tmdb:v2:${locale}:${wanted.type}:${wanted.year}:${foldTitle(wanted.original)}:${foldTitle(wanted.title)}`;
  return withCache(key, 24 * 3600_000, async () => {
    const search = (q: string) =>
      (wanted.type === "movie" ? client.searchMovies(q) : client.searchTv(q)).then((r) => r.results as TmdbHit[]);
    for (const q of [...new Set([wanted.original, wanted.title])]) {
      if (!q) continue;
      const hit = pickTmdbMatch(wanted, await search(q));
      if (hit) return hit;
    }
    return null;
  });
}
