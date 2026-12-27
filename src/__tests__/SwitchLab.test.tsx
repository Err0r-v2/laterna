// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

// L'écran du labo de bascule (DECISIONS.md §207).

const movies = Array.from({ length: 80 }, (_, i) => ({ jellyfinItemId: `id${i}`, title: `Film ${String(i).padStart(2, "0")}`, runtimeMinutes: 100 }));
vi.mock("swr", () => ({ default: () => ({ data: { items: movies, rows: {}, spotlight: [] } }) }));
vi.mock("@/components/TranslationProvider", () => ({ useT: () => (key: string) => key }));
const last = { variant: "now", itemId: "id75", title: "Film 75", at: 900, mbps: 5, prewarm: false, prewarmUsed: false, nativeS: 12, segments: [0, 295], fromZero: true, backs: 0, exactMs: 6000, firstPictureMs: 4000, landingS: 0.01 };
const view = { step: "idle", variant: null, left: 0, tap: false, results: [last] };
const launchLab = vi.fn((..._args: unknown[]) => true);
vi.mock("@/components/switchLab/labStore", () => ({
  subscribeLab: () => () => {}, labView: () => view, emptyLabView: () => view, resumeLab: vi.fn(), stopLab: vi.fn(), clearLab: vi.fn(), launchLab: (...a: unknown[]) => launchLab(...a),
}));

afterEach(cleanup);

describe("l'écran du labo de bascule", () => {
  it("après un rechargement, repart des réglages du dernier essai, même pour un film loin dans la liste", async () => {
    const { SwitchLab } = await import("@/components/switchLab/SwitchLab");
    render(<SwitchLab />);
    expect((screen.getByRole("combobox") as HTMLSelectElement).value).toBe("id75");
    fireEvent.click(screen.getByText("switchLab.runAll"));
    expect(launchLab).toHaveBeenCalledWith(expect.anything(), { itemId: "id75", title: "Film 75", at: 900, mbps: 5, prewarm: false }, undefined);
    expect(screen.getByText("switchLab.fromZero")).toBeTruthy();
  });
});
