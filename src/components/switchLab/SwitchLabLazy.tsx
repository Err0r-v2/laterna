"use client";

import dynamic from "next/dynamic";

// Le labo appelle le moteur du lecteur (décodeurs en WebAssembly) : jamais rendu côté serveur, comme `PlayerHostLazy`.
export const SwitchLabLazy = dynamic(() => import("@/components/switchLab/SwitchLab").then((m) => m.SwitchLab), { ssr: false });
