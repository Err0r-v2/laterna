import { beforeEach, expect, it, vi } from "vitest";
import { MOVIES_PATH, TV_PATH } from "@/lib/media-paths";
import { planRemoval } from "@/lib/tri/plan";
import { executeRemoval, PlanChangedError } from "@/lib/tri/execute";

const m = vi.hoisted(() => ({
  qb: { url: "", password: "" },
  list: vi.fn().mockResolvedValue([]),
  history: vi.fn().mockResolvedValue([]),
  remove: vi.fn(),
  movie: vi.fn(),
  series: vi.fn(),
  media: vi.fn(),
  links: 1,
}));
vi.mock("@/lib/config", () => ({ config: { qbittorrent: m.qb } }));
vi.mock("@/lib/clients/qbittorrent", () => ({ qbittorrent: { getTorrents: m.list, remove: m.remove } }));
vi.mock("@/lib/clients/radarr", () => ({
  radarr: {
    getMovie: async () => ({ title: "Film", path: MOVIES_PATH + "/Film", tmdbId: 7 }),
    getMovieHistory: m.history,
    deleteMovieWithFiles: m.movie,
  },
}));
vi.mock("@/lib/clients/sonarr", () => ({
  sonarr: {
    getSeriesById: async () => ({ title: "Test", path: TV_PATH + "/Test", tmdbId: 8 }),
    getSeriesHistory: m.history,
    deleteSeriesWithFiles: m.series,
  },
}));
vi.mock("@/lib/clients/jellyseerr", () => ({
  jellyseerr: {
    getMovieMedia: async () => ({ mediaInfo: { id: 11 } }),
    getTvMedia: async () => ({ mediaInfo: { id: 12 } }),
    deleteMedia: m.media,
  },
}));
vi.mock("@/lib/clients/jellyfin", () => ({ jellyfin: { refreshLibrary: vi.fn() } }));
vi.mock("@/lib/server-cache", () => ({ invalidateLibrary: vi.fn(), invalidateJellyfinLibrary: vi.fn(), invalidateByPrefix: vi.fn() }));
vi.mock("@/lib/tri/collect", () => ({ forgetTriPayload: vi.fn() }));
vi.mock("@/lib/tri/removals", () => ({ recordRemoval: vi.fn() }));
vi.mock("@/lib/taskLog", () => ({ taskLog: vi.fn() }));
vi.mock("@/lib/diskUsage", () => ({ dfStatsAsync: async () => ({ total: -1 }) }));
vi.mock("node:fs/promises", () => ({
  default: {
    readdir: async (root: string) => {
      const dir = root === MOVIES_PATH ? "Film" : root === TV_PATH ? "Test" : null;
      if (dir) return [{ name: dir, isDirectory: () => true, isFile: () => false }];
      if (root === MOVIES_PATH + "/Film" || root === TV_PATH + "/Test") {
        return [{ name: "video.mkv", isDirectory: () => false, isFile: () => true }];
      }
      return [];
    },
    stat: async (file: string) => ({ dev: 1, ino: file.startsWith(MOVIES_PATH) ? 1 : 2, nlink: m.links, size: 100 }),
  },
}));

const meta = { requests: 0, jellyseerrMediaId: null };
const confirm = (kind: "movie" | "series", fingerprint: string) =>
  executeRemoval({ ...meta, kind, id: 19, fingerprint, year: null, requestedBy: [], sizeBytes: 100, by: "admin" });

beforeEach(() => {
  vi.clearAllMocks();
  m.qb.url = m.qb.password = "";
  m.links = 1;
});

it.each(["movie", "series"] as const)("sans qBittorrent, prépare et confirme la suppression (%s)", async (kind) => {
  m.links = kind === "movie" ? 1 : 2;
  const plan = await planRemoval(kind, 19, meta, true);
  expect(plan.torrents).toEqual([]);
  expect(plan.libraryFiles).toHaveLength(1);
  expect(plan.freedBytesEstimate).toBe(kind === "movie" ? 100 : 0);
  const entry = await confirm(kind, plan.fingerprint);
  expect(entry.steps.every((step) => step.ok)).toBe(true);
  expect(kind === "movie" ? m.movie : m.series).toHaveBeenCalledWith(19);
  expect(m.media).toHaveBeenCalledWith(kind === "movie" ? 11 : 12);
  expect(m.list).not.toHaveBeenCalled();
  expect(m.history).not.toHaveBeenCalled();
  expect(m.remove).not.toHaveBeenCalled();
});

it("refuse la confirmation si un lien physique est apparu depuis l'aperçu", async () => {
  const plan = await planRemoval("movie", 19, meta, true);
  m.links = 2;
  await expect(confirm("movie", plan.fingerprint)).rejects.toBeInstanceOf(PlanChangedError);
  expect(m.movie).not.toHaveBeenCalled();
  expect(m.media).not.toHaveBeenCalled();
});

it.each([["http://qb", ""], ["", "secret"]])("refuse une configuration incomplète (%#)", async (url, password) => {
  Object.assign(m.qb, { url, password });
  await expect(planRemoval("series", 19, meta)).rejects.toThrow(/QBITTORRENT/);
  expect(m.list).not.toHaveBeenCalled();
});

it("consulte le client configuré et bloque la confirmation en cas de panne", async () => {
  Object.assign(m.qb, { url: "http://qb", password: "secret" });
  const plan = await planRemoval("movie", 19, meta, true);
  expect(m.history).toHaveBeenCalledWith(19);
  m.list.mockRejectedValueOnce(new Error("indisponible"));
  await expect(confirm("movie", plan.fingerprint)).rejects.toThrow("indisponible");
  expect(m.movie).not.toHaveBeenCalled();
});
