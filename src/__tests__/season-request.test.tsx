// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SWRConfig } from "swr";
import { afterEach, describe, expect, it, vi } from "vitest";

/** « Demander d'autres saisons » du cinéma (DECISIONS.md §215). */
vi.mock("@/components/TranslationProvider", () => ({ useT: () => (key: string) => key, useLocale: () => ({ locale: "fr" }) }));
vi.mock("@/components/Toast", () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }));

import { MoreSeasonsButton, useSeasonRequest } from "@/components/player/SeasonRequest";

function Sheet({ target }: { target: { tmdbId: number; title: string } | null }) {
  const request = useSeasonRequest(target);
  return (
    <>
      <MoreSeasonsButton request={request} variant="row" />
      {request.sheet}
    </>
  );
}

let role = "user";
let states: (number | null)[] = [];
const calls: string[] = [];
const sent: unknown[] = [];
function mount(target: { tmdbId: number; title: string } | null = { tmdbId: 7, title: "Série" }) {
  calls.length = sent.length = 0;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    calls.push(url);
    if (url === "/api/auth/me") return Response.json({ role });
    if (url.startsWith("/api/jellyseerr/media")) return Response.json({ status: 1, seasons: states.map((status, i) => ({ seasonNumber: i + 1, name: `S${i + 1}`, episodeCount: 8, status })) });
    if (url === "/api/jellyseerr/requests") {
      const { seasons } = JSON.parse(String(init!.body));
      sent.push(seasons);
      seasons.forEach((n: number) => { states[n - 1] = 3; });
    }
    return Response.json({});
  }));
  return render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <Sheet target={target} />
    </SWRConfig>
  );
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); role = "user"; });

describe("demander une série saison par saison", () => {
  it("n'envoie que la saison cochée, puis s'efface quand il n'en reste plus", async () => {
    states = [5, null];
    mount();
    fireEvent.click(await screen.findByText("cinema.requestSeasons"));
    const box = await screen.findByRole("checkbox");
    expect(box).toHaveAttribute("aria-checked", "false");
    const submit = screen.getByText("common.request") as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    fireEvent.click(box);
    fireEvent.click(submit);
    await waitFor(() => expect(sent).toEqual([[2]]));
    await waitFor(() => expect(screen.queryByText("cinema.requestSeasons")).toBeNull());
  });

  it("avertit dans une carte à partir de trois saisons, et laisse demander", async () => {
    states = [null, null, null];
    mount();
    fireEvent.click(await screen.findByText("cinema.requestSeasons"));
    for (const box of await screen.findAllByRole("checkbox")) fireEvent.click(box);
    fireEvent.click(screen.getByText("common.request"));
    await screen.findByText("modals.request.manySeasons");
    expect(sent).toEqual([]);

    // Échap ne ferme que l'avertissement : les saisons restent cochées.
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByText("modals.request.manySeasons")).toBeNull());
    expect(await screen.findAllByRole("checkbox", { checked: true })).toHaveLength(3);

    fireEvent.click(screen.getByText("common.request"));
    fireEvent.click(await screen.findByText("modals.request.requestAnyway"));
    await waitFor(() => expect(sent).toEqual([[1, 2, 3]]));
  });

  it("ne propose rien quand tout est là", async () => {
    states = [5, 4, 3, 2];
    mount();
    await waitFor(() => expect(calls.some((url) => url.startsWith("/api/jellyseerr/media"))).toBe(true));
    expect(screen.queryByText("cinema.requestSeasons")).toBeNull();
  });

  it("ne demande rien au serveur pour un invité, ni sans série", async () => {
    states = [null];
    role = "share";
    mount();
    await waitFor(() => expect(calls).toContain("/api/auth/me"));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(calls.filter((url) => url.startsWith("/api/jellyseerr"))).toEqual([]);
    cleanup();
    role = "user";
    mount(null);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(calls.filter((url) => url.startsWith("/api/jellyseerr"))).toEqual([]);
  });
});
