import { beforeEach, describe, expect, it } from "vitest";
import { armLabRun, disarmLabRun, labRunOf, noteLabRequest, resetLabRuns, type LabRequest } from "@/lib/switchLab/relay";
import { withStartTag } from "@/lib/switchLab/startTag";
import { graceOf, median, parsePlan, PLAN_KEEP_MS, readDetour, segmentsAsked, seriesOrder, startsByTag, summarize, VARIANTS, type LabPlan, type LabResult } from "@/lib/switchLab/plan";

// Le labo de bascule (DECISIONS.md §207), sans navigateur ni réseau.

describe("EXT-X-START dans la liste maître", () => {
  const master = "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nmain.m3u8?x=1\n";

  it("se pose juste après l'en-tête, et ne change rien d'autre", () => {
    const out = withStartTag(master, 757.4);
    expect(out).toBe("#EXTM3U\n#EXT-X-START:TIME-OFFSET=757.4,PRECISE=YES\n#EXT-X-STREAM-INF:BANDWIDTH=1\nmain.m3u8?x=1\n");
    expect(out.replace(/#EXT-X-START.*\n/, "")).toBe(master);
  });

  it("garde les fins de ligne de la liste", () => {
    expect(withStartTag("#EXTM3U\r\nx\r\n", 5)).toBe("#EXTM3U\r\n#EXT-X-START:TIME-OFFSET=5,PRECISE=YES\r\nx\r\n");
  });

  it("rend le texte tel quel sans position utile, déjà marqué, ou qui n'est pas une liste", () => {
    for (const at of [null, undefined, 0, -3, NaN, Infinity]) expect(withStartTag(master, at)).toBe(master);
    expect(withStartTag("<html>", 5)).toBe("<html>");
    const marked = withStartTag(master, 5);
    expect(withStartTag(marked, 9)).toBe(marked);
  });
});

describe("le registre du relais", () => {
  beforeEach(resetLabRuns);

  it("ne répond que pour la séance et le titre inscrits, et un quart d'heure au plus", () => {
    expect(labRunOf("s1", "film")).toBeNull();
    armLabRun("s1", "film", 60, 1000);
    expect(labRunOf("s1", "film", 1000)?.startAt).toBe(60);
    expect(labRunOf("s2", "film", 1000)).toBeNull();
    expect(labRunOf("s1", "autre", 1000)).toBeNull();
    expect(labRunOf("s1", "film", 1000 + 16 * 60_000)).toBeNull();
    disarmLabRun("s1");
    expect(labRunOf("s1", "film", 1000)).toBeNull();
  });

  it("note le numéro de chaque segment, l'en-tête à part, et s'arrête à trois cents", () => {
    armLabRun("s1", "film", null);
    const run = labRunOf("s1", "film")!;
    noteLabRequest(run, { kind: "master" } as never, ["master.m3u8"])(200);
    noteLabRequest(run, { kind: "segment" } as never, ["hls1", "main", "-1.mp4"]);
    noteLabRequest(run, { kind: "segment" } as never, ["hls1", "main", "146.mp4"])(0);
    expect(run.requests.map((r) => [r.kind, r.n, r.status])).toEqual([["master", undefined, 200], ["init", undefined, undefined], ["segment", 146, 0]]);
    for (let i = 0; i < 400; i++) noteLabRequest(run, { kind: "segment" } as never, ["hls1", "main", `${i}.mp4`]);
    expect(run.requests).toHaveLength(300);
  });
});

describe("les essais et leur lecture", () => {
  const seg = (n: number): LabRequest => ({ t: 0, kind: "segment", n });

  it("chaque essai a son départ et son attente", () => {
    expect(VARIANTS.map((v) => [v, startsByTag(v), graceOf(v)])).toEqual([["now", false, 3000], ["a", true, 3000], ["b", false, 0], ["ab", true, 0]]);
  });

  it("chacun ouvre une série à son tour", () => {
    expect([0, 1, 2, 3, 4].map((r) => seriesOrder(r)[0])).toEqual(["now", "a", "b", "ab", "now"]);
    expect([...seriesOrder(2)].sort()).toEqual([...VARIANTS].sort());
  });

  it("lit le détour d'aujourd'hui, et un départ droit", () => {
    expect(segmentsAsked([{ t: 0, kind: "master" }, seg(0), seg(0), seg(249)])).toEqual([0, 249]);
    expect(readDetour([0, 249, 250, 251], 757)).toEqual({ fromZero: true, backs: 0 });
    expect(readDetour([251, 252, 253], 757)).toEqual({ fromZero: false, backs: 0 });
    // Parti près du but, puis revenu avant son départ : c'est ce que le saut exact pourrait coûter à A.
    expect(readDetour([251, 252, 247, 248], 757)).toEqual({ fromZero: false, backs: 1 });
    // Une reprise dans la première minute commence au début : ce n'est pas un détour.
    expect(readDetour([0, 1], 20).fromZero).toBe(false);
  });

  const run = (over: Partial<LabResult>): LabResult => ({
    variant: "a", itemId: "i", title: "t", at: 100, mbps: 2.5, prewarm: true, prewarmUsed: true, nativeS: 12, segments: [], fromZero: false, backs: 0, exactMs: 1000, firstPictureMs: 800, landingS: 0.02, ...over,
  });

  it("la comparaison écarte les essais ratés, masqués, touchés ou sans lecture native", () => {
    const a = summarize([
      run({}), run({ exactMs: 3000, landingS: -0.5 }), run({ exactMs: 99, tapped: true }), run({ exactMs: 99, hidden: true }), run({ exactMs: 99, nativeS: 0 }), run({ exactMs: undefined, error: "media 4" }),
    ])[1];
    expect(a).toMatchObject({ variant: "a", runs: 6, counted: 2, errors: 1, exactMs: 2000, worstLandingS: 0.5 });
    expect(median([])).toBeNull();
  });

  it("un plan périmé, abîmé ou vide n'est pas repris", () => {
    const plan: LabPlan = { runId: "r", itemId: "i", title: "t", at: 9, mbps: 2, prewarm: false, queue: ["a", "b"], phase: "server", savedAt: 1000 };
    expect(parsePlan(JSON.stringify(plan), 2000)).toEqual(plan);
    expect(parsePlan(JSON.stringify(plan), 1001 + PLAN_KEEP_MS)).toBeNull();
    expect(parsePlan(JSON.stringify({ ...plan, queue: ["zz"] }), 2000)).toBeNull();
    expect(parsePlan("{", 2000)).toBeNull();
    expect(parsePlan(null)).toBeNull();
  });
});
