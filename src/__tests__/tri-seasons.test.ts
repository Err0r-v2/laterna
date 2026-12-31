import { beforeEach, describe, expect, it, vi } from "vitest";
import path from "node:path";
import { SEEDS_PATH, TV_PATH } from "@/lib/media-paths";

/**
 * Le tri par saison (DECISIONS.md §198), services et disque factices : ce qui part, ce qui reste, et l'ordre
 * des gestes. La série tient dans un seul dossier, sans dossier par saison : c'est le cas le plus piégeux.
 */
const m = vi.hoisted(() => ({
  disk: new Map<string, { ino: number; size: number }>(),
  torrents: [] as { hash: string; name: string; category: string; size: number; content_path: string; save_path: string }[],
  history: [] as { downloadId?: string; episodeId?: number }[],
  queue: [] as { episodeId?: number; seasonNumber?: number }[],
  requests: [] as { id: number; seasons?: { seasonNumber: number }[] }[],
  historyDown: false,
  gone: [] as number[],
  calls: [] as string[],
  put: vi.fn(),
  monitor: vi.fn(),
  deleteFiles: vi.fn(),
  deleteSeries: vi.fn(),
  deleteMedia: vi.fn(),
  record: vi.fn(),
}));
const S = `${TV_PATH}/Serie`;

vi.mock("@/lib/config", () => ({ config: { qbittorrent: { url: "http://qb", password: "x" }, sonarr: {}, jellyseerr: {} } }));
vi.mock("@/lib/clients/qbittorrent", () => ({ qbittorrent: { getTorrents: async () => m.torrents, remove: async (h: string[]) => void m.calls.push(`qbit ${h.map((x) => x[0]).join("")}`) } }));
vi.mock("@/lib/clients/radarr", () => ({ radarr: {} }));
vi.mock("@/lib/clients/sonarr", () => ({
  sonarr: {
    getSeriesById: async () => ({ id: 5, title: "Serie", path: S, tmdbId: 8, monitored: true, seasons: [1, 2, 3].map((seasonNumber) => ({ seasonNumber, monitored: true })) }),
    getSeriesHistory: async () => {
      if (m.historyDown) throw new Error("historique illisible");
      return m.history;
    },
    getEpisodeFiles: async () =>
      [1, 2, 3].filter((s) => !m.gone.includes(s)).flatMap((s) => [1, 2].map((e) => ({ id: s * 10 + e, seriesId: 5, seasonNumber: s, relativePath: "", path: `${S}/S0${s}E0${e}.mkv`, size: 100 }))),
    getEpisodes: async () => [1, 2, 3].flatMap((s) => [1, 2].map((e) => ({ id: s * 100 + e, seasonNumber: s, monitored: e === 1 }))),
    getQueueForSeries: async () => m.queue,
    updateSeries: m.put,
    monitorEpisodes: m.monitor,
    deleteEpisodeFiles: m.deleteFiles,
    deleteSeriesWithFiles: m.deleteSeries,
  },
}));
vi.mock("@/lib/clients/jellyseerr", () => ({
  jellyseerr: { getTvMedia: async () => ({ mediaInfo: { id: 12, requests: m.requests } }), deleteMedia: m.deleteMedia, deleteRequest: async (id: number) => void m.calls.push(`demande ${id}`) },
}));
vi.mock("@/lib/clients/jellyfin", () => ({ jellyfin: { refreshLibrary: async () => void m.calls.push("jellyfin") } }));
vi.mock("@/lib/server-cache", () => ({ invalidateLibrary: vi.fn(), invalidateJellyfinLibrary: vi.fn(), invalidateByPrefix: vi.fn(), cachedSeries: async () => [] }));
vi.mock("@/lib/tri/collect", () => ({ forgetTriPayload: vi.fn() }));
vi.mock("@/lib/tri/removals", () => ({ recordRemoval: m.record }));
vi.mock("@/lib/taskLog", () => ({ taskLog: vi.fn() }));
vi.mock("@/lib/diskUsage", () => ({ dfStatsAsync: async () => ({ total: -1 }) }));
vi.mock("node:fs/promises", () => ({
  default: {
    readdir: async (root: string) => {
      const names = new Map<string, boolean>();
      for (const p of m.disk.keys()) if (p.startsWith(`${root}/`)) names.set(p.slice(root.length + 1).split("/")[0], m.disk.has(`${root}/${p.slice(root.length + 1).split("/")[0]}`));
      return [...names].map(([name, isFile]) => ({ name, isDirectory: () => !isFile, isFile: () => isFile }));
    },
    stat: async (p: string) => {
      const f = m.disk.get(p)!;
      return { dev: 1, ino: f.ino, size: f.size, nlink: [...m.disk.values()].filter((x) => x.ino === f.ino).length };
    },
  },
}));

import { planRemoval } from "@/lib/tri/plan";
import { executeRemoval, PlanChangedError } from "@/lib/tri/execute";

const meta = { requests: 3, jellyseerrMediaId: 12 };
const plan = (seasons: number[]) => planRemoval("series", 5, meta, true, seasons);
const remove = (seasons: number[], fingerprint: string) =>
  executeRemoval({ ...meta, kind: "series", id: 5, seasons, fingerprint, year: 2020, requestedBy: [], sizeBytes: 600, by: "admin" });

/** Un torrent, ses fichiers liés (même inode) à ceux de la bibliothèque, ou à rien (`null`). */
function torrent(letter: string, name: string, files: Record<string, string | null>, size = 1) {
  const content = `${SEEDS_PATH}/tv/${name}`;
  m.torrents.push({ hash: letter.repeat(40), name, category: "tv", size, content_path: content, save_path: path.dirname(content) });
  for (const [file, library] of Object.entries(files)) m.disk.set(`${content}/${file}`, library ? m.disk.get(`${S}/${library}`)! : { ino: 900 + m.disk.size, size: 100 });
}

beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(m, { torrents: [], history: [], queue: [], requests: [], calls: [], historyDown: false, gone: [] });
  m.put.mockImplementation(async (_id, body: { seasons: { seasonNumber: number; monitored: boolean }[] }) => void m.calls.push(`suivi ${body.seasons.filter((s) => s.monitored).map((s) => s.seasonNumber)}`));
  m.monitor.mockImplementation(async (ids: number[], on: boolean) => void m.calls.push(`episodes ${ids} ${on}`));
  m.deleteFiles.mockImplementation(async (ids: number[]) => void m.calls.push(`fichiers ${ids}`));
  m.disk.clear();
  let ino = 1;
  for (const s of [1, 2, 3]) for (const e of [1, 2]) m.disk.set(`${S}/S0${s}E0${e}.mkv`, { ino: ino++, size: 100 });
  m.disk.set(`${S}/S01E01.fr.srt`, { ino: ino++, size: 1 });
});

describe("le plan de quelques saisons", () => {
  it("ne prend que leurs fichiers, et compte leur place", async () => {
    const p = await plan([1, 3]);
    expect(p.libraryFiles.map((f) => path.basename(f.path))).toEqual(["S01E01.mkv", "S01E02.mkv", "S03E01.mkv", "S03E02.mkv"]);
    expect(p).toMatchObject({ seasons: [1, 3], episodeFileIds: [11, 12, 31, 32], freedBytesEstimate: 400, jellyseerrMediaId: null });
  });

  it("emporte le torrent de la saison, sous-titre lié compris, et garde celui qui contient une autre saison", async () => {
    torrent("a", "S01", { "1.mkv": "S01E01.mkv", "2.mkv": "S01E02.mkv", "1.srt": "S01E01.fr.srt" });
    torrent("b", "S02-S03", { "1.mkv": "S02E01.mkv", "2.mkv": "S03E01.mkv" });
    const one = await plan([1]);
    expect(one.torrents.map((t) => t.hash[0])).toEqual(["a"]);
    expect(one.skipped).toEqual([]);
    expect(one.freedBytesEstimate).toBe(200);
    const two = await plan([2]);
    expect(two.torrents).toEqual([]);
    expect(two.skipped).toMatchObject([{ name: "S02-S03", reason: "autre saison" }]);
    // S02E01 vit encore dans le torrent gardé.
    expect(two.freedBytesEstimate).toBe(100);
    expect((await plan([2, 3])).torrents.map((t) => t.hash[0])).toEqual(["b"]);
  });

  it("sans fichier commun, l'historique décide : un pack qui a servi une autre saison reste", async () => {
    torrent("c", "Pack", { "1.mkv": null });
    torrent("d", "Saison 1", { "1.mkv": null });
    const line = (letter: string, seasonNumber: number) => ({ downloadId: letter.repeat(40).toUpperCase(), episodeId: seasonNumber * 100 + 1 });
    m.history = [line("c", 1), line("c", 2), line("d", 1)];
    const p = await plan([1]);
    expect(p.torrents.map((t) => [t.hash[0], t.why])).toEqual([["d", "historique"]]);
    expect(p.skipped).toMatchObject([{ name: "Pack", reason: "autre saison" }]);
  });

  it("un torrent par épisode : tous ceux de la saison partent, remplacés compris, et aucun d'une autre", async () => {
    const line = (letter: string, episodeId: number) => ({ downloadId: letter.repeat(40).toUpperCase(), episodeId });
    // Le contenu d'un torrent d'un seul épisode est le fichier lui-même, sans dossier.
    const single = (letter: string, name: string, library: string | null) => {
      const content = `${SEEDS_PATH}/tv/${name}`;
      m.torrents.push({ hash: letter.repeat(40), name, category: "tv", size: 1, content_path: content, save_path: path.dirname(content) });
      m.disk.set(content, library ? m.disk.get(`${S}/${library}`)! : { ino: 900 + m.disk.size, size: 100 });
    };
    single("a", "x.S01E01.mkv", "S01E01.mkv");
    single("b", "x.S01E02.mkv", "S01E02.mkv");
    single("c", "x.S01E02.vieux.mkv", null);
    single("d", "x.S02E01.mkv", "S02E01.mkv");
    m.history = [line("a", 101), line("b", 102), line("c", 102), line("d", 201)];
    const p = await plan([1]);
    expect(p.torrents.map((t) => t.hash[0]).sort()).toEqual(["a", "b", "c"]);
    expect(p.skipped).toEqual([]);
    expect(p.freedBytesEstimate).toBe(300);
  });

  it("les saisons d'un même pack supprimées l'une après l'autre : la dernière l'emporte", async () => {
    torrent("a", "S01-S02", { "1.mkv": "S01E01.mkv", "2.mkv": "S02E01.mkv" });
    m.history = [101, 201].map((episodeId) => ({ downloadId: "A".repeat(40), episodeId }));
    expect((await plan([1])).skipped).toMatchObject([{ reason: "autre saison" }]);
    // La saison 1 est partie de la bibliothèque ; ses octets vivent encore dans le pack.
    m.gone = [1];
    for (const e of [1, 2]) m.disk.delete(`${S}/S01E0${e}.mkv`);
    const p = await plan([2]);
    expect(p.torrents.map((t) => t.hash[0])).toEqual(["a"]);
    expect(p.freedBytesEstimate).toBe(300);
  });

  it("un épisode que Sonarr ne connaît plus retient le torrent ; sans historique lisible, rien n'est proposé", async () => {
    torrent("a", "S01", { "1.mkv": null });
    m.history = [101, 999].map((episodeId) => ({ downloadId: "A".repeat(40), episodeId }));
    expect((await plan([1])).torrents).toEqual([]);
    m.historyDown = true;
    await expect(plan([1])).rejects.toThrow(/historique/);
  });

  it("une vidéo au nom voisin n'est jamais prise pour un accompagnement", async () => {
    // Un lien de S01E01 rangé à côté sous un nom qui commence pareil : une autre vidéo de la bibliothèque.
    m.disk.set(`${S}/S01E01-bonus.mkv`, m.disk.get(`${S}/S01E01.mkv`)!);
    torrent("a", "S01", { "1.mkv": "S01E01.mkv" });
    const p = await plan([1]);
    expect(p.torrents).toEqual([]);
    expect(p.skipped).toHaveLength(1);
  });

  it("ne retire que les demandes qui ne portent que sur elles", async () => {
    m.requests = [{ id: 1, seasons: [{ seasonNumber: 1 }] }, { id: 2, seasons: [{ seasonNumber: 1 }, { seasonNumber: 2 }] }, { id: 3 }];
    expect((await plan([1])).jellyseerrRequestIds).toEqual([1]);
  });

  it("refuse des saisons sans fichier", async () => {
    await expect(plan([4])).rejects.toThrow(/aucun fichier/);
  });
});

describe("la suppression de quelques saisons", () => {
  it("arrête le suivi d'abord, puis torrents, fichiers et demandes ; la série reste", async () => {
    torrent("a", "S01", { "1.mkv": "S01E01.mkv" });
    m.requests = [{ id: 7, seasons: [{ seasonNumber: 1 }] }];
    const entry = await remove([1], (await plan([1])).fingerprint);
    expect(m.calls).toEqual(["suivi 2,3", "episodes 101 false", "qbit a", "fichiers 11,12", "demande 7", "jellyfin"]);
    expect(entry).toMatchObject({ seasons: [1], sizeBytes: 200 });
    expect(entry.steps.every((s) => s.ok)).toBe(true);
    expect(m.record).toHaveBeenCalledWith(entry);
    expect(m.deleteSeries).not.toHaveBeenCalled();
    expect(m.deleteMedia).not.toHaveBeenCalled();
  });

  it("Sonarr refuse d'arrêter le suivi : rien n'est effacé", async () => {
    torrent("a", "S01", { "1.mkv": "S01E01.mkv" });
    const { fingerprint } = await plan([1]);
    m.put.mockRejectedValueOnce(new Error("500"));
    await expect(remove([1], fingerprint)).rejects.toThrow("500");
    expect(m.calls).toEqual([]);
    expect(m.deleteFiles).not.toHaveBeenCalled();
  });

  it("un aperçu vaut pour ses saisons, et pour elles seules", async () => {
    const { fingerprint } = await plan([1]);
    await expect(remove([1, 2], fingerprint)).rejects.toBeInstanceOf(PlanChangedError);
    await expect(executeRemoval({ ...meta, kind: "series", id: 5, fingerprint, year: null, requestedBy: [], sizeBytes: 0, by: "admin" })).rejects.toBeInstanceOf(PlanChangedError);
    expect(m.calls).toEqual([]);
    expect(m.deleteSeries).not.toHaveBeenCalled();
  });

  it("un téléchargement en cours de ces saisons bloque, celui d'une autre non", async () => {
    m.queue = [{ episodeId: 201 }];
    expect((await plan([1])).downloading).toEqual([]);
    const p = await plan([2]);
    expect(p.downloading).toEqual([2]);
    await expect(remove([2], p.fingerprint)).rejects.toThrow(/en cours/);
    expect(m.calls).toEqual([]);
  });
});
