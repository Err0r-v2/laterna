"use client";

import dynamic from "next/dynamic";

// Les essais appellent le moteur du lecteur (décodeurs en WebAssembly) : jamais rendu côté serveur, comme `PlayerHostLazy`.
export const LabLazy = dynamic(() => import("@/components/lab/Lab").then((m) => m.Lab), { ssr: false });
