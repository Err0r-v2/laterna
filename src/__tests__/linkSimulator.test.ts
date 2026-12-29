// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi, afterEach } from "vitest";
import {
  armLinkSimulator,
  disarmLinkSimulator,
  resetLinkSimulator,
  setSimulatedLink,
  simulateRequestGate,
  simulateTransfer,
  simulatorActive,
} from "@/lib/linkSimulator";

// Le simulateur de connexion de la page de test (DECISIONS.md §78) : inerte hors de la page, et quand
// il est armé, un débit respecté à ±20 %, des coupures qui échouent comme le réseau.

beforeEach(() => resetLinkSimulator());
afterEach(() => vi.useRealTimers());

describe("le simulateur de connexion", () => {
  it("inactif par défaut — et même avec l'indicateur d'onglet seul, sans la page qui l'arme", () => {
    expect(simulatorActive()).toBe(false);
    sessionStorage.setItem("cine:link-simulator", "1");
    expect(simulatorActive()).toBe(false);
    armLinkSimulator();
    expect(simulatorActive()).toBe(true);
    disarmLinkSimulator();
    expect(simulatorActive()).toBe(false);
    expect(sessionStorage.getItem("cine:link-simulator")).toBeNull();
  });

  it("respecte le débit choisi à ±20 % : 1 Mo à 8 Mbit/s ≈ 1 s", async () => {
    vi.useFakeTimers();
    armLinkSimulator();
    setSimulatedLink({ mbps: 8 });
    let done = false;
    const transfer = simulateTransfer(1_000_000, performance.now()).then(() => (done = true));
    await vi.advanceTimersByTimeAsync(800);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(400);
    await transfer;
    expect(done).toBe(true);
  });

  it("dit ce qui arrive à mesure, et pas un octet de trop à la fin", async () => {
    vi.useFakeTimers();
    armLinkSimulator();
    setSimulatedLink({ mbps: 8 });
    let got = 0;
    const transfer = simulateTransfer(1_000_000, performance.now(), null, (bytes) => (got += bytes));
    await vi.advanceTimersByTimeAsync(500);
    expect(got).toBeGreaterThan(300_000);
    expect(got).toBeLessThan(700_000);
    await vi.advanceTimersByTimeAsync(1000);
    await transfer;
    expect(got).toBe(1_000_000);
  });

  it("coupure totale : la requête échoue comme un réseau tombé ; coupure de 5 s : rétablie seule", () => {
    vi.useFakeTimers();
    armLinkSimulator();
    setSimulatedLink({ cut: true });
    expect(() => simulateRequestGate()).toThrow(TypeError);
    setSimulatedLink({ cut: false, cutForMs: 5000 });
    expect(() => simulateRequestGate()).toThrow(TypeError);
    vi.advanceTimersByTime(5001);
    expect(() => simulateRequestGate()).not.toThrow();
  });
});

// Erreur React #185 à l'ouverture du lot « Connexion simulée » (12/10/2026) : l'instantané lu par
// `useSyncExternalStore` était un objet neuf à chaque appel, et la page se redessinait en boucle.
describe("simulatedLink, instantané stable", () => {
  it("rend le même objet tant que rien ne change, un autre après un réglage", async () => {
    const sim = await import("@/lib/linkSimulator");
    const a = sim.simulatedLink();
    expect(sim.simulatedLink()).toBe(a);
    sim.setSimulatedLink({ mbps: 3 });
    const b = sim.simulatedLink();
    expect(b).not.toBe(a);
    expect(sim.simulatedLink()).toBe(b);
  });
});

// « À 1 Mbit/s tout se lit » (Victor, 12/10/2026) : bridées requête par requête, les lectures en
// parallèle cumulaient leur débit. Un seul lien : deux réponses simultanées se partagent le débit.
describe("un seul lien pour toutes les requêtes", () => {
  it("le débit change pendant un transfert : la suite va au nouveau débit, ceux de la file aussi", async () => {
    vi.useFakeTimers();
    armLinkSimulator();
    setSimulatedLink({ mbps: 0.3 });
    const done: number[] = [];
    const from = performance.now();
    for (let i = 0; i < 2; i++) void simulateTransfer(375_000, from).then(() => done.push(performance.now() - from));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(done).toEqual([]);
    // Il reste 4,5 Mbit : 0,45 s à 10 Mb/s, contre 15 s de plus au débit d'avant.
    setSimulatedLink({ mbps: 10 });
    await vi.advanceTimersByTimeAsync(700);
    expect(done).toHaveLength(2);
    expect(done[1]).toBeGreaterThanOrEqual(5_440);
  });

  it("deux transferts lancés ensemble prennent le temps de deux, pas d'un", async () => {
    vi.useFakeTimers();
    const sim = await import("@/lib/linkSimulator");
    sim.armLinkSimulator();
    sim.setSimulatedLink({ mbps: 8 }); // 1 Mo/s
    const now = performance.now();
    let done = 0;
    void sim.simulateTransfer(1_000_000, now).then(() => done++);
    void sim.simulateTransfer(1_000_000, now).then(() => done++);
    await vi.advanceTimersByTimeAsync(1100);
    expect(done).toBe(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(done).toBe(2);
  });
});

describe("un silence", () => {
  it("rien n'échoue et rien n'arrive tant qu'il dure", async () => {
    vi.useFakeTimers();
    armLinkSimulator();
    setSimulatedLink({ mbps: 8, silent: true });
    let done = false;
    void simulateTransfer(1_000_000, performance.now()).then(() => (done = true));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(done).toBe(false);
    setSimulatedLink({ silent: false });
    await vi.advanceTimersByTimeAsync(1_300);
    expect(done).toBe(true);
  });
});

describe("un saut pendant la simulation (24/12/2026)", () => {
  it("les morceaux abandonnés rendent leur place : le suivant ne les attend plus, et ils ne comptent pas comme livrés", async () => {
    vi.useFakeTimers();
    armLinkSimulator();
    setSimulatedLink({ mbps: 8 });
    const seek = new AbortController();
    const dropped = [0, 1, 2].map(() => simulateTransfer(1_000_000, performance.now(), seek.signal));
    const outcomes = Promise.allSettled(dropped);
    await vi.advanceTimersByTimeAsync(500);
    seek.abort();
    expect((await outcomes).map((o) => o.status === "rejected" && (o.reason as Error).name)).toEqual(["AbortError", "AbortError", "AbortError"]);
    let done = false;
    void simulateTransfer(1_000_000, performance.now()).then(() => (done = true));
    await vi.advanceTimersByTimeAsync(900);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(200);
    expect(done).toBe(true);
    expect((await import("@/lib/linkSimulator")).deliveredMbps(10_000)).toBe(0.8);
  });
});
