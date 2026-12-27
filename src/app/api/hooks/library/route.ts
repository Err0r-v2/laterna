import { NextRequest, NextResponse } from "next/server";
import { refreshLibraryNow } from "@/lib/libraryEvents";
import { timingSafeEquals } from "@/lib/timingSafeEquals";

export const dynamic = "force-dynamic";

/**
 * Radarr et Sonarr disent qu'un import est fini — voir `libraryEvents.ts`.
 *
 * Sans session (`/api/hooks` est dans `PUBLIC_PATHS`) : le jeton `LIBRARY_HOOK_TOKEN` ouvre la route.
 * Non défini, la route n'existe pas.
 */
export async function POST(req: NextRequest) {
  const expected = process.env.LIBRARY_HOOK_TOKEN;
  if (!expected) return NextResponse.json({ error: "introuvable" }, { status: 404 });
  if (!timingSafeEquals(req.headers.get("authorization") ?? "", `Bearer ${expected}`)) {
    return NextResponse.json({ error: "jeton" }, { status: 401 });
  }
  await refreshLibraryNow();
  return NextResponse.json({ ok: true });
}
