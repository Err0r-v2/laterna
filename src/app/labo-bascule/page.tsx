import type { Metadata } from "next";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { SESSION_COOKIE } from "@/lib/auth";
import { verifySessionFull } from "@/lib/session";
import { SwitchLabLazy } from "@/components/switchLab/SwitchLabLazy";

/**
 * Le labo de bascule (27/12/2026, DECISIONS.md §207) — `phases.ts` dit ce qu'il refait. Administrateur seul, ouvert
 * depuis le panneau Compte. Une page à part, et non un lot des « Tests divers » : chaque essai recharge la page, comme
 * la vraie bascule, et doit se retrouver au même endroit.
 */
export const metadata: Metadata = { robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

export default async function SwitchLabPage() {
  const session = await verifySessionFull((await cookies()).get(SESSION_COOKIE)?.value).catch(() => null);
  if (!session || session.role !== "admin") redirect("/");
  return <SwitchLabLazy />;
}
