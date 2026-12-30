// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SWRConfig } from "swr";
import { afterEach, describe, expect, it, vi } from "vitest";

/** « Demander d'autres saisons » du cinéma (DECISIONS.md §215). */
vi.mock("@/components/TranslationProvider", () => ({ useT: () => (key: string) => key, useLocale: () => ({ locale: "fr" }) }));
vi.mock("@/components/Toast", () => ({ useToast: () => ({ success: vi.fn(), error: toastError }) }));

const toastError = vi.hoisted(() => vi.fn());
import { SHEET_UNMOUNT_MS } from "@/components/ActionSheet";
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
let refusal: { error: string; code: string } | null = null;
let states: string[] = [];
let missed: number[] | undefined;
const calls: string[] = [];
const sent: unknown[] = [];
function mount(target: { tmdbId: number; title: string } | null = { tmdbId: 7, title: "Série" }) {
  calls.length = sent.length = 0;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    calls.push(url);
    if (url === "/api/auth/me") return Response.json({ role });
    if (url.startsWith("/api/jellyseerr/media")) return Response.json({ status: 1, seasons: states.map((state, i) => ({ seasonNumber: i + 1, episodeCount: 8, files: 0, missing: 8, airDate: null, state })) });
    if (url === "/api/jellyseerr/requests") {
      if (refusal) return Response.json(refusal, { status: 409 });
      const { seasons } = JSON.parse(String(init!.body));
      sent.push(seasons);
      seasons.forEach((n: number) => { if (!missed?.includes(n)) states[n - 1] = "requested"; });
      return Response.json({ seasons, missed: missed ?? [] });
    }
    return Response.json({});
  }));
  return render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <Sheet target={target} />
    </SWRConfig>
  );
}

// La carte met un instant à sortir après une demande : démonter avant laissait son dernier geste sans écran.
afterEach(async () => { await new Promise((r) => setTimeout(r, SHEET_UNMOUNT_MS + 20)); cleanup(); vi.unstubAllGlobals(); role = "user"; refusal = null; missed = undefined; toastError.mockClear(); });

describe("demander une série saison par saison", () => {
  it("n'envoie que la saison cochée, puis s'efface quand il n'en reste plus", async () => {
    states = ["available", "requestable"];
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

  it("« Toutes les saisons » coche ce qui manque et rien d'autre, puis le décoche", async () => {
    states = ["available", "requestable", "requestable", "requestable"];
    mount();
    fireEvent.click(await screen.findByText("cinema.requestSeasons"));
    const all = (await screen.findByText("modals.request.allSeasons")).closest("button")!;
    expect(screen.queryAllByRole("checkbox", { checked: true })).toHaveLength(0);
    fireEvent.click(all);
    expect(screen.getAllByRole("checkbox", { checked: true })).toHaveLength(4);
    fireEvent.click(all);
    expect(screen.queryAllByRole("checkbox", { checked: true })).toHaveLength(0);
    fireEvent.click(all);
    fireEvent.click(screen.getByText("common.request"));
    await waitFor(() => expect(sent).toEqual([[2, 3, 4]]));
  });

  it("une série d'une seule saison : la fenêtre est sa confirmation", async () => {
    states = ["requestable"];
    mount();
    fireEvent.click(await screen.findByText("cinema.requestSeasons"));
    expect(await screen.findByRole("checkbox")).toBeChecked();
    fireEvent.click(screen.getByText("common.request"));
    await waitFor(() => expect(sent).toEqual([[1]]));
  });

  it("dit la saison qui n'est pas partie", async () => {
    states = ["requestable", "requestable"];
    missed = [2];
    mount();
    fireEvent.click(await screen.findByText("cinema.requestSeasons"));
    fireEvent.click(await screen.findByText("modals.request.allSeasons"));
    fireEvent.click(screen.getByText("common.request"));
    await waitFor(() => expect(toastError).toHaveBeenCalledWith("modals.request.partlySent"));
  });

  it("dit un refus dans la langue du compte, et garde la fenêtre et le choix", async () => {
    states = ["requestable", "available"];
    refusal = { error: "409 Conflict: Request for this media already exists.", code: "request_duplicate" };
    mount();
    fireEvent.click(await screen.findByText("cinema.requestSeasons"));
    fireEvent.click(await screen.findByRole("checkbox"));
    fireEvent.click(screen.getByText("common.request"));
    await waitFor(() => expect(toastError).toHaveBeenCalledWith("errors.codes.request_duplicate"));
    expect(screen.getByRole("checkbox")).toBeChecked();

    // Demandée par quelqu'un d'autre entre-temps : la liste relue le montre, sans rouvrir la fenêtre.
    states = ["requested", "available"];
    fireEvent.click(screen.getByText("common.request"));
    await screen.findByText("modals.request.allCovered");
  });

  it("ne propose rien quand tout est là", async () => {
    states = ["available", "partial", "searching", "requested", "downloading", "upcoming"];
    mount();
    await waitFor(() => expect(calls.some((url) => url.startsWith("/api/jellyseerr/media"))).toBe(true));
    expect(screen.queryByText("cinema.requestSeasons")).toBeNull();
  });

  it("ne demande rien au serveur pour un invité, ni sans série", async () => {
    states = ["requestable"];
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
