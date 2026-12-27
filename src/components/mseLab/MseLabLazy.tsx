"use client";

import dynamic from "next/dynamic";

// Comme `SwitchLabLazy` : le moteur du lecteur ne se rend pas côté serveur.
export const MseLabLazy = dynamic(() => import("@/components/mseLab/MseLab").then((m) => m.MseLab), { ssr: false });
