import type { Metadata } from "next";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { SESSION_COOKIE } from "@/lib/auth";
import { verifySessionFull } from "@/lib/session";
import { LabLazy } from "@/components/lab/LabLazy";
import { labTabOf } from "@/lib/labTabs";

/**
 * Le labo (28/12/2026) : tous les essais de l'administrateur derrière un seul bouton du panneau Compte. Une page à part, et
 * non un lot des « Tests divers » : certains essais la rechargent, comme la vraie bascule, et doivent s'y retrouver — l'essai
 * ouvert est dans l'adresse. Le proxy la refuse aux autres comptes (`ADMIN_ONLY_PAGES`) ; elle le vérifie aussi.
 */
export const metadata: Metadata = { robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

export default async function LabPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const session = await verifySessionFull((await cookies()).get(SESSION_COOKIE)?.value).catch(() => null);
  if (!session || session.role !== "admin") redirect("/");
  return <LabLazy first={labTabOf((await searchParams).essai)} />;
}
