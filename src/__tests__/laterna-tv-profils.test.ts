import { expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";
import { GET, POST } from "@/app/api/auth/tv-profiles/route";
import { rememberTvLogin } from "@/lib/tvProfiles";
import { closeSessionToken } from "@/lib/sessionRevocation";

vi.mock("@/lib/config", () => ({ config: { app: { language: "fr", cookieSecure: true } } }));
vi.mock("@/lib/db", () => ({ userPrefsDb: { getLang: () => "en" } }));
vi.mock("@/lib/auth", () => ({ SESSION_COOKIE: "cine_session", SESSION_MAX_AGE: 604800 }));
vi.mock("@/lib/sessionRevocation", () => ({ closeSessionToken: vi.fn() }));
vi.mock("@/lib/session", () => ({
  verifySessionFull: async (token: string) => token === "dead" ? null : {
    jfId: token.slice(0, 1), jfUser: token.slice(0, 1).toUpperCase(), exp: Date.now() + 60000,
    role: token === "share" ? "share" : "user",
  },
}));

function request(cookie: string, action?: string, id?: string) {
  return new NextRequest("https://tv.test/api/auth/tv-profiles", {
    headers: { cookie }, method: action ? "POST" : "GET",
    body: action ? JSON.stringify({ action, id }) : undefined,
  });
}

it("ne divulgue ni jetons, ni profils expirés, ni comptes des liens de partage", async () => {
  const res = await GET(request("cine_session=alice; tv_profile_1=dead; tv_profile_2=share"));
  expect(await res.json()).toEqual({ profiles: [{ name: "A", id: "a", active: true }], canAdd: true });
  expect((await POST(request("cine_session=alice; tv_profile_1=dead", "select", "d"))).status).toBe(409);
});

it("garde le premier compte à la connexion, puis échange les cookies de cette TV", async () => {
  const login = NextResponse.json({});
  expect(await rememberTvLogin(request("cine_session=alice"), login, "b")).toBe(true);
  expect(login.cookies.get("tv_profile_1")).toMatchObject({ value: "alice", httpOnly: true, secure: true, path: "/api/auth" });
  const res = await POST(request("cine_session=bob; tv_profile_1=alice", "select", "a"));
  expect(res.cookies.get("cine_session")?.value).toBe("alice");
  expect(res.cookies.get("tv_profile_1")?.value).toBe("bob");
  expect(res.cookies.get("cine-lang")?.value).toBe("en");
});

it("retire seulement la session choisie et conserve l'autre profil", async () => {
  const res = await POST(request("cine_session=alice; tv_profile_1=bob", "remove", "b"));
  expect(closeSessionToken).toHaveBeenCalledWith("bob", expect.any(String));
  expect(res.cookies.has("cine_session")).toBe(false);
  expect(res.cookies.get("tv_profile_1")?.value).toBe("");
  const out = await POST(request("cine_session=alice; tv_profile_1=bob", "remove", "a"));
  expect(out.cookies.get("cine_session")?.value).toBe("");
  expect(out.cookies.has("tv_profile_1")).toBe(false);
});
