// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";

/**
 * Les vignettes d'épisodes gardent l'empreinte (`tag`) donnée par le serveur. Demandées sans elle, elles restaient
 * un jour ou plus dans le navigateur : La casa de papel montrait encore la version coréenne (28/12/2026).
 */
it("demande la vignette d'un épisode avec l'empreinte de son image", async () => {
  const thumbnailUrl = "/api/jellyfin/image?itemId=e1&tag=nouvelle";
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (url === "/api/auth/tv-profiles") return Response.json({ profiles: [{ id: "abc", name: "test", active: true }], canAdd: true });
    if (url === "/api/auth/me") return Response.json({ jfId: "abc", username: "test" });
    if (url === "/api/cinema/series?view=tv") return Response.json({ items: [{ title: "Série", jellyfinItemId: "s", sonarrId: 1 }] });
    if (url === "/api/cinema/series/s/episodes") return Response.json({
      seasons: [{ seasonNumber: 1, episodes: [{ jellyfinItemId: "e1", seasonNumber: 1, episodeNumber: 1, title: "Un", thumbnailUrl }] }],
      nextEpisode: null,
    });
    return Response.json({ items: [] });
  }));
  const images: HTMLImageElement[] = [];
  vi.stubGlobal("Image", function () { const img = document.createElement("img"); images.push(img); return img; });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  vi.useFakeTimers();
  try {
    document.body.innerHTML = new DOMParser().parseFromString(readFileSync("public/tv.html", "utf8"), "text/html").body.innerHTML;
    window.eval(readFileSync("public/tv/app.js", "utf8"));
    await vi.advanceTimersByTimeAsync(500);
    document.querySelector<HTMLButtonElement>(".peopleRow button")!.click();
    await vi.advanceTimersByTimeAsync(500);
    const click = async (text: string) => {
      const button = [...document.querySelectorAll<HTMLElement>("button")].find((b) => !b.hidden && (b.getAttribute("aria-label") || b.textContent || "").startsWith(text));
      expect(button, text).toBeDefined();
      button!.click();
      await vi.advanceTimersByTimeAsync(500);
    };
    if (!document.querySelector(".detail")) await click("Plus d");
    await click("Épisodes");
    const asked = [...images, ...document.querySelectorAll("img")].map((img) => img.getAttribute("src") ?? "").filter((src) => src.includes("itemId=e1"));
    expect(asked.length).toBeGreaterThan(0);
    expect(new Set(asked)).toEqual(new Set([thumbnailUrl + "&kind=tile"]));
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
