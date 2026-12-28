import { NextRequest, NextResponse } from "next/server";
import { SESSION_COOKIE } from "@/lib/auth";
import { verifySessionFull } from "@/lib/session";
import { isJellyfinId } from "@/lib/jellyfinPath";
import { playSessionIdOf } from "@/lib/playSessionId";
import { armLabRun, disarmLabRun, labRunOf } from "@/lib/switchLab/relay";

/**
 * Le labo de bascule (`/labo?essai=bascule`, DECISIONS.md §207) : inscrire la séance d'un essai auprès du relais de flux,
 * puis relire ce que Safari a demandé. Administrateur seul, vérifié ici et par la porte (`ADMIN_ONLY_READS`).
 * Rien n'est demandé à Jellyfin d'ici.
 */
async function isAdmin(req: NextRequest): Promise<boolean> {
  return (await verifySessionFull(req.cookies.get(SESSION_COOKIE)?.value))?.role === "admin";
}

const MAX_START_S = 24 * 3600;

export async function POST(req: NextRequest) {
  if (!(await isAdmin(req))) return new NextResponse(null, { status: 403 });
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const playSessionId = playSessionIdOf(typeof body?.playSessionId === "string" ? body.playSessionId : null);
  if (!playSessionId) return NextResponse.json({ error: "Paramètres invalides" }, { status: 400 });
  if (body?.done === true) {
    disarmLabRun(playSessionId);
    return new NextResponse(null, { status: 204 });
  }
  const itemId = body?.itemId;
  const startAt = body?.startAt ?? null;
  if (typeof itemId !== "string" || !isJellyfinId(itemId)) return NextResponse.json({ error: "Paramètres invalides" }, { status: 400 });
  if (startAt !== null && !(typeof startAt === "number" && startAt > 0 && startAt < MAX_START_S)) {
    return NextResponse.json({ error: "Paramètres invalides" }, { status: 400 });
  }
  armLabRun(playSessionId, itemId, startAt);
  return new NextResponse(null, { status: 204 });
}

export async function GET(req: NextRequest) {
  if (!(await isAdmin(req))) return new NextResponse(null, { status: 403 });
  const run = labRunOf(req.nextUrl.searchParams.get("playSessionId"), req.nextUrl.searchParams.get("itemId") ?? "");
  return NextResponse.json({ requests: run?.requests ?? [] }, { headers: { "Cache-Control": "private, no-store" } });
}
