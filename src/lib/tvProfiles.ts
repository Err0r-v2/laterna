import type { NextRequest, NextResponse } from "next/server";
import { SESSION_COOKIE } from "@/lib/auth";
import { config } from "@/lib/config";
import { verifySessionFull } from "@/lib/session";
import { closeSessionToken } from "@/lib/sessionRevocation";

// Une session active et quatre autres sur cette TV. Même expiration et révocation
// que sur le site. Les cookies en attente ne partent pas avec les flux vidéo.
const slots = ["tv_profile_1", "tv_profile_2", "tv_profile_3", "tv_profile_4"];
async function read(req: NextRequest, key: string) {
  const token = req.cookies.get(key)?.value;
  if (!token) return null;
  const session = await verifySessionFull(token);
  if (!session?.jfId || session.role === "share") return null;
  return { token, id: session.jfId, name: session.jfUser || session.u, exp: session.exp };
}

export async function tvProfiles(req: NextRequest) {
  const [active, ...saved] = await Promise.all([SESSION_COOKIE, ...slots].map(key => read(req, key)));
  const all = [active, ...saved].filter(p => p !== null);
  const unique = all.filter((p, i) => all.findIndex(other => other.id === p.id) === i);
  return { active, all, unique, canAdd: unique.length <= slots.length };
}

type Profiles = Awaited<ReturnType<typeof tvProfiles>>;
export function storeProfiles(req: NextRequest, res: NextResponse, held: Profiles["unique"]) {
  slots.forEach((key, i) => {
    const p = held[i];
    if (p?.token === req.cookies.get(key)?.value) return;
    res.cookies.set(key, p?.token ?? "", {
      path: "/api/auth", httpOnly: true, secure: config.app.cookieSecure, sameSite: "strict",
      expires: new Date(p?.exp ?? 0),
    });
  });
}

// Seulement après une authentification réussie, jamais sur une erreur de mot de passe.
export async function rememberTvLogin(req: NextRequest, res: NextResponse, id: string) {
  const { active, all, unique } = await tvProfiles(req);
  const held = unique.filter(p => p.id !== id);
  if (held.length > slots.length) return false;
  storeProfiles(req, res, held);
  for (const p of all) {
    if (!held.includes(p)) await closeSessionToken(p.token, "profil TV remplacé");
  }
  return !!active;
}
