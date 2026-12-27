import { describe, expect, it } from "vitest";
import { LighterRepairs, REPAIR_WINDOW_MS, classifyTrouble, type Signs } from "@/lib/lighterRepair";
import type { SeenRequest } from "@/lib/lighterReadiness";

// Réparer une bascule d'après ce que le relais a vraiment servi à Safari (DECISIONS.md §209).

const req = (kind: string, n: number | undefined, over: Partial<SeenRequest> = {}): SeenRequest => ({ kind, n, status: 200, ms: 40, bytes: 1000, whole: true, ...over });
const base: Signs = { code: 4, online: true, status: 200, requests: [] };
const served = [req("master", undefined), req("variant", undefined), req("init", undefined), req("segment", 10)];

describe("classer la panne", () => {
  it.each([
    ["rien demandé", base],
    ["session", { ...base, status: 403 }],
    ["session", { ...base, requests: [req("segment", 3, { status: 403 })] }],
    ["place", { ...base, requests: [req("master", undefined, { status: 429 })] }],
    ["fichier absent", { ...base, requests: [...served, req("segment", 11, { status: 502, whole: false })] }],
    ["corps coupé", { ...base, code: 3, requests: [...served, req("segment", 11, { whole: false })] }],
    ["décodage", { ...base, code: 3, requests: served }],
    ["décodage", { ...base, code: 4, requests: served }],
    ["lien", { ...base, code: 2, requests: served }],
    ["lien", { ...base, online: false }],
    ["lien", { ...base, status: null }],
    ["sans image", { ...base, code: null, requests: [req("master", undefined), req("init", undefined, { ms: 0, status: 0, bytes: 0, whole: false })] }],
    ["trop lent", { ...base, code: null, requests: [req("segment", 10, { ms: 0, whole: false, bytes: 90_000 })] }],
    ["inconnue", { ...base, requests: [req("master", undefined)] }],
  ] as const)("%s", (trouble, signs) => expect(classifyTrouble(signs)).toBe(trouble));

  it("un fichier refusé puis servi est servi", () => {
    expect(classifyTrouble({ ...base, code: 3, requests: [req("segment", 10, { status: 500, whole: false }), ...served] })).toBe("décodage");
  });
});

describe("réparer sans boucler", () => {
  it("la même panne ne rejoue jamais la même réparation, et la quatrième s'arrête", () => {
    const repairs = new LighterRepairs();
    const next = () => repairs.next("fichier absent", 0, 0, false);
    expect([next(), next(), next(), next()]).toEqual(["même séance", "nouvelle séance", "son ré-encodé", "fini"]);
  });
  it("le décodage : le son, puis l'image", () => {
    const repairs = new LighterRepairs();
    expect(repairs.next("décodage", 0, 0, false)).toBe("son ré-encodé");
    expect(repairs.next("décodage", 0, 2, false)).toBe("image en H.264");
    expect(repairs.next("décodage", 0, 2, false)).toBe("fini");
  });
  it("une image de deux secondes ne remet pas le compteur à zéro, trente secondes de film si", () => {
    const repairs = new LighterRepairs();
    for (let i = 0; i < 3; i++) repairs.next("inconnue", 0, 2, false);
    expect(repairs.next("inconnue", 0, 2, false)).toBe("fini");
    expect(repairs.next("inconnue", 0, 31, false)).toBe("même séance");
  });
  it("au-delà de la fenêtre : fini ; l'attente du réseau n'y compte pas", () => {
    const repairs = new LighterRepairs();
    repairs.next("inconnue", 0, 0, false);
    expect(repairs.next("lien", 1_000, 0, false)).toBe("attendre le réseau");
    repairs.waited(50_000);
    expect(repairs.next("inconnue", 60_000, 0, false)).toBe("nouvelle séance");
    expect(repairs.next("inconnue", 60_000 + REPAIR_WINDOW_MS, 0, false)).toBe("fini");
  });
  it("trop lent : le palier le plus bas, sauf si on y est déjà", () => {
    expect(new LighterRepairs().next("trop lent", 0, 0, false)).toBe("palier le plus bas");
    expect(new LighterRepairs().next("trop lent", 0, 0, true)).toBe("fini");
  });
});
