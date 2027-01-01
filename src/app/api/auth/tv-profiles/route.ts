import { NextRequest, NextResponse } from "next/server";
import { SESSION_COOKIE } from "@/lib/auth";
import { config } from "@/lib/config";
import { userPrefsDb } from "@/lib/db";
import { closeSessionToken } from "@/lib/sessionRevocation";
import { setLocaleCookie, setSignedInCookies } from "@/lib/sessionCookies";
import { storeProfiles, tvProfiles } from "@/lib/tvProfiles";

export async function GET(req: NextRequest) {
  const { active, unique, canAdd } = await tvProfiles(req);
  return NextResponse.json({
    profiles: unique.map(p => ({ id: p.id, name: p.name, active: p === active })),
    canAdd,
  }, { headers: { "Cache-Control": "private, no-store" } });
}

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const { active, all, unique } = await tvProfiles(req);
  const target = unique.find(p => p.id === body?.id);
  if (!target || !["select", "remove"].includes(body.action)) {
    return NextResponse.json({ error: "Profile unavailable" }, { status: 409 });
  }
  const res = NextResponse.json({ ok: true });
  if (body.action === "remove") {
    for (const p of all) {
      if (p.id === target.id) await closeSessionToken(p.token, "profil retiré de la TV");
    }
    if (target === active) res.cookies.set(SESSION_COOKIE, "", { path: "/", maxAge: 0 });
    storeProfiles(req, res, unique.filter(p => p !== active && p !== target));
  } else if (target === active) {
    setLocaleCookie(res, userPrefsDb.getLang(target.id, config.app.language));
  } else {
    storeProfiles(req, res, unique.filter(p => p !== target));
    setSignedInCookies(res, target.token, userPrefsDb.getLang(target.id, config.app.language));
  }
  return res;
}
