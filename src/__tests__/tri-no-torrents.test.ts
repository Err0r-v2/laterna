import { expect, it, vi } from "vitest";
import { planRemoval } from "@/lib/tri/plan";
import { TV_PATH } from "@/lib/media-paths";

const { qb, list } = vi.hoisted(() => ({
  qb: { url: "", password: "" },
  list: vi.fn().mockRejectedValue(new Error("unavailable")),
}));
vi.mock("@/lib/config", () => ({ config: { qbittorrent: qb } }));
vi.mock("@/lib/clients/qbittorrent", () => ({ qbittorrent: { getTorrents: list } }));
vi.mock("@/lib/clients/sonarr", () => ({
  sonarr: {
    getSeriesById: async () => ({ title: "Test", path: TV_PATH + "/Test" }),
    getSeriesHistory: async () => [],
  },
}));
vi.mock("@/lib/clients/radarr", () => ({ radarr: {} }));
vi.mock("@/lib/clients/jellyseerr", () => ({ jellyseerr: {} }));
vi.mock("node:fs/promises", () => ({ default: { readdir: async () => [] } }));

it("previews removal without a torrent client and propagates errors if configured", async () => {
  const preview = () => planRemoval("series", 19, { requests: 0, jellyseerrMediaId: null });
  expect((await preview()).torrents).toEqual([]);
  expect(list).not.toHaveBeenCalled();
  qb.url = "http://qbittorrent:8080";
  qb.password = "test";
  await expect(preview()).rejects.toThrow("unavailable");
});
