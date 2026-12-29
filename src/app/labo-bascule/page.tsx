import { redirect } from "next/navigation";
import { labHref } from "@/lib/labTabs";

/** Réuni dans le labo le 28/12/2026 ; l'ancienne adresse y mène, et c'est lui qui vérifie le compte. */
export default function MovedLabPage() {
  redirect(labHref("bascule"));
}
