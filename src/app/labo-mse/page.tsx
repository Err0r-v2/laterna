import type { Metadata } from "next";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { SESSION_COOKIE } from "@/lib/auth";
import { verifySessionFull } from "@/lib/session";
import { MseLabLazy } from "@/components/mseLab/MseLabLazy";

/**
 * Le labo « même lecteur, autre source » (27/12/2026) — `labRun.ts` dit ce qu'il fait. Administrateur seul, ouvert
 * depuis le compte, à côté de `/labo-bascule` et sous la même garde.
 */
export const metadata: Metadata = { robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

export default async function MseLabPage() {
  const session = await verifySessionFull((await cookies()).get(SESSION_COOKIE)?.value).catch(() => null);
  if (!session || session.role !== "admin") redirect("/");
  return <MseLabLazy />;
}
