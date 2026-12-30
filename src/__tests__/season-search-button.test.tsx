// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor, act } from "@testing-library/react";
import { SWRConfig } from "swr";

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("@/components/Toast", () => ({ useToast: () => toast }));
vi.mock("@/components/TranslationProvider", () => ({
  useT: () => (key: string) => key,
  useLocale: () => ({ locale: "fr", setLocale: vi.fn() }),
}));

import { CinemaMissingEpisodes } from "@/components/cinema/CinemaMissingEpisodes";

/** Relancer la recherche d'une saison depuis le cinéma : l'administrateur seulement (DECISIONS.md §215). */
const posts: string[] = [];
let refuse = false;
function mount(role: string, searchable = true) {
  posts.length = 0;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url === "/api/auth/me") return Response.json({ role });
    if (init?.method === "POST") {
      posts.push(url);
      return refuse ? Response.json({ error: "non" }, { status: 502 }) : Response.json({});
    }
    return Response.json({});
  }));
  const card = (n: number, can = searchable) => (
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <CinemaMissingEpisodes
        sonarrId={12}
        season={{
          seasonNumber: n, requestable: true, searchable: can,
          episodes: [{ id: n, seasonNumber: n, episodeNumber: 1, title: "E", airDate: "2020-01-01", released: true, downloading: null }],
        }}
      />
    </SWRConfig>
  );
  const view = render(card(2));
  return { show: (n: number, can?: boolean) => view.rerender(card(n, can)) };
}
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); refuse = false; toast.success.mockClear(); toast.error.mockClear(); });

describe("relancer la recherche d'une saison", () => {
  it("n'existe ni pour un spectateur, ni pour un lien de partage, ni quand rien ne se cherche", async () => {
    for (const [role, can] of [["user", true], ["share", true], ["admin", false]] as const) {
      mount(role, can);
      await settle();
      expect(screen.queryByRole("button"), role).toBeNull();
      cleanup();
    }
  });

  it("cherche cette saison une seule fois, le dit, et garde le focus", async () => {
    const view = mount("admin");
    const button = await screen.findByRole("button");
    button.focus();
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(button).toHaveTextContent("cinema.missing.searching"));
    fireEvent.click(button);
    expect(posts).toEqual(["/api/sonarr/series/12/search?seasonNumber=2"]);
    expect(toast.success).toHaveBeenCalledWith("cinema.missing.searchLaunched");
    // Tout est en route : le bouton focalisé ne disparaît pas sous les doigts.
    view.show(2, false);
    expect(document.activeElement).toBe(screen.getByRole("button"));
    // La saison d'à côté n'a rien lancé.
    view.show(3);
    expect(await screen.findByText("cinema.missing.search")).toBeTruthy();
  });

  it("un refus se dit, et le bouton se propose de nouveau", async () => {
    refuse = true;
    mount("admin");
    fireEvent.click(await screen.findByRole("button"));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(screen.getByRole("button")).toHaveTextContent("cinema.missing.search");
    expect(toast.success).not.toHaveBeenCalled();
  });
});
