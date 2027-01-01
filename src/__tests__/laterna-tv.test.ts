// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { isPublicPath } from "@/lib/publicPaths";
import { GET } from "@/app/tv/hls.js/route";

describe("Laterna TV", () => {
  it("ouvre l'interface et le lecteur sans ouvrir les données", async () => {
    for (const path of ["/tv.html", "/tv/app.js", "/tv/link.js", "/tv/style.css", "/tv/hls.js"]) {
      expect(isPublicPath(path)).toBe(true);
    }
    for (const path of ["/api/cinema/movies", "/api/jellyfin/resume", "/api/jellyfin/playback/start"]) {
      expect(isPublicPath(path)).toBe(false);
    }
    const script = await GET();
    expect(script.headers.get("content-type")).toContain("javascript");
    expect(await script.text()).toContain("Hls");
  });

  it("borne les affiches et revient à la sélection avec Retour Samsung", async () => {
    const items = Array.from({ length: 5000 }, (_, i) => ({
      title: "Film " + i, jellyfinItemId: String(i), radarrId: i,
    }));
    let delayed = false;
    let version = "v1";
    const fetcher = vi.fn(async (url: string) => {
      if (url === "/api/maintenance") return Response.json({ library: version });
      if (url === "/api/auth/tv-profiles") return Response.json({ profiles: [{ id: "abc", name: "test", active: true }], canAdd: true });
      if (url === "/api/auth/me") return Response.json({ jfId: "abc", username: "test" });
      if (url === "/api/jellyfin/resume") return Response.json({ items: items.slice(0, 3).map((item, index) => ({ id: item.jellyfinItemId, name: item.title, type: "Movie", positionTicks: 1e7 * index })) });
      if (url === "/api/cinema/movies?view=tv") return Response.json({ items });
      if (url === "/api/cinema/series?view=tv") return Response.json({ items: [{ title: "Série", jellyfinItemId: "s", sonarrId: 1 }] });
      if (url.startsWith("/api/cinema/progress/")) return Response.json({ known: false });
      if (delayed && url.endsWith("/start")) await new Promise(resolve => setTimeout(resolve, 2000));
      if (url === "/api/jellyfin/playback/start") return Response.json({
        playSessionId: "session", mediaSourceId: "source", playbackInfo: { playMethod: "DirectPlay" },
        manifestUrl: "/demo.mp4", isDirectPlay: true,
      });
      if (url.startsWith("/api/jellyfin/playback/")) return Response.json({ ok: true });
      throw new Error(url);
    });
    vi.stubGlobal("fetch", fetcher);
    const images: HTMLImageElement[] = [];
    vi.stubGlobal("Image", function () {
      const img = document.createElement("img");
      images.push(img);
      return img;
    });
    // jsdom ne dessine pas : le prolongement flou du bandeau (`hazeOf`) reçoit un crayon sans effet.
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
      return { canvas: this, save() {}, restore() {}, translate() {}, scale() {}, drawImage() {}, fillRect() {}, createLinearGradient: () => ({ addColorStop() {} }) } as unknown as CanvasRenderingContext2D;
    } as never);
    vi.useFakeTimers();
    try {
      const html = readFileSync("public/tv.html", "utf8");
      document.body.innerHTML = new DOMParser().parseFromString(html, "text/html").body.innerHTML;
      window.eval(readFileSync("public/tv/app.js", "utf8"));
      await vi.advanceTimersByTimeAsync(500);
      document.querySelector<HTMLButtonElement>(".peopleRow button")!.click();
      await vi.advanceTimersByTimeAsync(500);
      const press = (keyCode: number) => document.dispatchEvent(new KeyboardEvent("keydown", { keyCode }));
      expect(document.activeElement?.textContent).toContain("Lecture");
      // Fond indisponible : montrer l'affiche, puis passer au voisin déjà décodé.
      const banner = (id: number | string) => images.find(img => img.src.endsWith("kind=backdrop&itemId=" + id))!;
      const neighbor = banner("s");
      expect(neighbor).toBeDefined();
      banner(0).dispatchEvent(new Event("error"));
      await vi.advanceTimersByTimeAsync(0);
      const fallback = images.find(img => img.src.endsWith("kind=poster&itemId=0"))!;
      for (const img of [fallback, neighbor]) {
        Object.defineProperty(img, "naturalWidth", { value: 500 });
        img.dispatchEvent(new Event("load"));
      }
      await vi.advanceTimersByTimeAsync(0);
      expect(document.querySelector("#scene")).toBe(fallback);
      expect(fallback.hidden).toBe(false);
      // Films : tous les titres dans la première rangée.
      document.querySelectorAll<HTMLElement>("nav button")[2].click();
      await vi.advanceTimersByTimeAsync(0);
      // Pas de bandeau hors de l'accueil : la sélection arrive droit sur la première affiche.
      expect(document.querySelector("main")).toHaveClass("browse");
      expect(document.activeElement?.textContent).toBe("Film 0");
      // Le prochain fond est prêt avant la touche répétée. Le précédent, arrivé
      // en retard, ne doit plus remplacer l'affiche verticale.
      await vi.advanceTimersByTimeAsync(80);
      const backdrop = (id: number) => images.filter(img => img.src.endsWith("kind=backdrop&itemId=" + id)).pop()!;
      const first = backdrop(0), second = backdrop(1);
      expect(second).toBeDefined();
      Object.defineProperties(second, { complete: { value: true }, naturalWidth: { value: 780 } });
      second.dispatchEvent(new Event("load"));
      document.dispatchEvent(new KeyboardEvent("keydown", { keyCode: 39, repeat: true }));
      expect(document.querySelector(".selected img")).toBe(second);
      Object.defineProperty(first, "naturalWidth", { value: 780 });
      first.dispatchEvent(new Event("load"));
      expect(first.isConnected).toBe(false);
      for (let i = 1; i < 17; i++) press(39);
      expect(document.querySelectorAll("#rails img")).toHaveLength(5);
      expect(document.querySelectorAll(".row button.selected")).toHaveLength(1);
      expect(document.activeElement).toHaveClass("selected");
      expect(document.activeElement?.textContent).toBe("Film 17");
      press(13);
      await vi.advanceTimersByTimeAsync(100);
      expect(document.querySelector("#name h1")?.textContent).toBe("Film 17");
      press(10009);
      expect(document.activeElement?.textContent).toBe("Film 17");
      // Changer de page ne redemande rien : liste et choix du profil, compte, deux catalogues, reprises, suite, Ma liste, tendances. Plus la fiche et la version de la bibliothèque.
      expect(fetcher).toHaveBeenCalledTimes(11);
      const reads = (path: string) => fetcher.mock.calls.filter(([url]) => url === path).length;
      expect(reads("/api/maintenance")).toBe(1);
      expect(reads("/api/cinema/movies?view=tv")).toBe(1);
      expect(reads("/api/auth/tv-profiles")).toBe(2);
      const video = document.querySelector("video")!;
      const play = vi.spyOn(video, "play").mockResolvedValue();
      vi.spyOn(video, "load").mockImplementation(() => {});
      Object.defineProperty(video, "readyState", { value: 4 });
      Object.defineProperty(video, "duration", { value: 10140 });
      press(13);
      await vi.advanceTimersByTimeAsync(100);
      press(13);
      await vi.advanceTimersByTimeAsync(100);
      // Du bouton à la première image : le rond seul, puis la barre arrive avec l'image.
      expect(document.querySelector<HTMLElement>("#waiting")!.hidden).toBe(false);
      video.dispatchEvent(new Event("playing"));
      expect(document.querySelector<HTMLElement>("#waiting")!.hidden).toBe(true);
      expect(document.querySelector("#elapsed")).toHaveTextContent("0:00");
      expect(document.querySelector("#timecode")).toHaveTextContent("2:49:00");
      video.dispatchEvent(new Event("pause"));
      await vi.advanceTimersByTimeAsync(19999);
      expect(video).not.toHaveClass("idle");
      await vi.advanceTimersByTimeAsync(1);
      expect(video).toHaveClass("idle");
      expect(reads("/api/maintenance")).toBe(1);
      expect(document.querySelector("#controls")).toHaveAttribute("hidden");
      press(39);
      expect(video).not.toHaveClass("idle");
      expect(video.currentTime).toBe(0);
      await vi.advanceTimersByTimeAsync(20000);
      // Le premier OK lève le voile, le second reprend.
      press(13);
      expect(play).toHaveBeenCalledTimes(1);
      expect(video).not.toHaveClass("idle");
      press(13);
      expect(play).toHaveBeenCalledTimes(2);
      const seek = vi.spyOn(video, "currentTime", "set");
      // Du bouton lecture, la première flèche va à la barre sans bouger le film. Une seule des deux est montrée.
      const row = document.querySelector<HTMLElement>("#seek")!;
      expect(row.dataset.at).toBe("play");
      press(39);
      expect(row.dataset.at).toBe("bar");
      await vi.advanceTimersByTimeAsync(400);
      expect(seek).not.toHaveBeenCalled();
      for (let i = 0; i < 6; i++) {
        press(39);
        await vi.advanceTimersByTimeAsync(60);
      }
      expect(seek).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(350);
      expect(seek).toHaveBeenCalledExactlyOnceWith(100);
      press(10009);
      expect(document.querySelector("aside")).toHaveAttribute("hidden");
      // Retour pendant la négociation. La réponse tardive doit libérer le flux.
      delayed = true;
      press(13);
      await vi.advanceTimersByTimeAsync(500);
      // Le rond dit déjà l'attente : pas de texte en plus.
      expect(document.querySelector<HTMLElement>("#waiting")!.hidden).toBe(false);
      expect(document.querySelector("#status")).toBeEmptyDOMElement();
      press(10009);
      expect(document.querySelector("#status")).toBeEmptyDOMElement();
      await vi.advanceTimersByTimeAsync(2000);
      expect(play).toHaveBeenCalledTimes(2);
      expect(fetcher.mock.calls.filter(([url]) => url.endsWith("/stop"))).toHaveLength(2);
      delayed = false;
      press(10009);
      press(40); // « Reprendre »
      expect(document.activeElement?.textContent).toBe("Film 0");
      press(13);
      await vi.advanceTimersByTimeAsync(100);
      Object.defineProperty(video, "ended", { value: true });
      video.dispatchEvent(new Event("ended"));
      await vi.advanceTimersByTimeAsync(100);
      expect(document.activeElement?.textContent).toBe("Film 1");
      press(13);
      await vi.advanceTimersByTimeAsync(100);
      expect(document.querySelector("#now strong")).toHaveTextContent("Film 1");
      press(10009);
      version = "v2";
      await vi.advanceTimersByTimeAsync(31000);
      expect(reads("/api/cinema/movies?view=tv")).toBe(2);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });
});
