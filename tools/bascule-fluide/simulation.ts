// La vraie `FluidPolicy` sur un lien calculé (DECISIONS.md §210) : cinq minutes de film en quelques millisecondes, pour comparer
// deux règles avant de toucher un navigateur. Voir README.md ; `fluide.mjs` reste seul à prouver ce qui se voit.
import * as P from "@/lib/fluidPolicy";
import * as S from "@/lib/slowLinkPolicy";

const { nextLighter } = S;
type LighterStep = S.LighterStep;

/** Absent de la règle d'avant, qui partait du palier préparé sans plancher. */
const lighterPrepared: typeof P.lighterThanPrepared = (bps, needBps, step, played, proven) =>
  "lighterThanPrepared" in P ? P.lighterThanPrepared(bps, needBps, step, played, proven) : nextLighter(bps, needBps, step);

const DT = 0.1;
const RTT_S = 0.1;
/** Négociation et premier segment encodé ; la liste des segments, elle, passe par le lien (100 Ko compressée). */
const ENCODE_S = 3;
const LIST_BITS = 0.8e6;
/** Le poids des segments autour de leur moyenne : le pire mesuré pèse 1,34 fois son palier. */
const WEIGHTS = [1.0, 0.85, 1.3, 0.9, 1.1, 0.8, 1.05];
const SEGMENT_S = 3;
/** Démarrage lent de TCP : un petit segment finit avant que la connexion ait pris sa vitesse. */
const rampS = (bps: number) => Math.max(0, RTT_S * Math.log2((bps * RTT_S) / 8 / 14600));

interface Transfer {
  total: number;
  left: number;
  ramp: number;
  took: number;
}
interface Prepared {
  step: LighterStep;
  encodeS: number;
  list: Transfer;
  ready: boolean;
  raising: boolean;
  overtaken?: boolean;
}
const transfer = (bits: number, link: number): Transfer => ({ total: bits, left: bits, ramp: link > 0 ? rampS(link) : 0, took: 0 });
/** Ce qui passe en `DT` ; vrai une fois tout arrivé. */
function pass(t: Transfer, bps: number): boolean {
  t.took += DT;
  if (bps <= 0) return false;
  if (t.ramp > 0) t.ramp -= DT;
  else t.left -= bps * DT;
  return t.left <= 0;
}

export function run(needBps: number, link: (t: number) => number, maxLead: number, seconds = 300) {
  const policy = new P.FluidPolicy(needBps);
  // La règle d'avant (10.79.0) n'a ni segments ni montée : la même boucle la joue, avec le débit qu'elle prenait.
  const flows = "recentBps" in P;
  let [lead, frozen, idle, segments] = [maxLead, 0, true, 0];
  let mode = null as LighterStep | null;
  let segment = null as Transfer | null;
  let prep = null as Prepared | null;
  let spare = null as Prepared | null;
  let join = null as { step: LighterStep; load: Transfer; raising: boolean } | null;
  let stage = null as { got: number; tookS: number } | null;
  let received: { t: number; bits: number }[] = [];
  let arrivals: P.SegmentArrival[] = [];
  const events: { t: number; text: string }[] = [];
  const spent = new Map<string, number>();
  const name = (step: LighterStep | null) => (step ? String(step.targetBps / 1e6) : "original");
  const measure = (t: number, windowS: number) => {
    const last = received.filter((r) => t - r.t <= windowS);
    return { bytes: last.reduce((n, r) => n + r.bits / 8, 0), receivingMs: last.length * DT * 1000 };
  };
  const moved = (t: number, to: LighterStep | null, how = "") => {
    events.push({ t, text: `${Math.round(t)} s ${name(mode)}→${name(to)}${how}` });
    [mode, segment, arrivals] = [to, null, []];
  };

  for (let i = 0; i < seconds / DT; i++) {
    const t = i * DT;
    const bps = link(t);
    // Tout ce qui se charge se partage le lien.
    idle = idle ? lead > maxLead - 1 : lead >= maxLead;
    if (mode && !segment && lead < 27) segment = transfer(mode.targetBps * SEGMENT_S * WEIGHTS[segments++ % WEIGHTS.length], bps);
    const original = !mode && !idle;
    const listing = prep !== null && !prep.ready && prep.list.left > 0;
    const sharing = Number(original || segment !== null) + Number(join !== null) + Number(listing) + Number(stage !== null);
    const each = bps / Math.max(1, sharing);
    if (sharing > 0 && bps > 0) received.push({ t, bits: bps * DT });
    received = received.filter((r) => t - r.t <= 15);
    if (original) lead += (each * DT) / needBps;
    if (segment && pass(segment, each)) {
      const { total, took } = segment;
      arrivals = [...arrivals, { durationS: SEGMENT_S, tookS: took, bps: total / took, receivingBps: total / took }].slice(-6);
      segment = null;
      lead += SEGMENT_S;
    }
    if (prep && !prep.ready) {
      if (listing) pass(prep.list, each);
      else if ((prep.encodeS -= DT) <= 0) prep.ready = true;
      if (prep.ready) spare = null;
    }
    if (stage) {
      stage.tookS += DT;
      stage.got += (each * DT) / needBps;
      const failed = lead < P.STAGE_ABORT_LEAD_S || stage.tookS > P.STAGE_LIMIT_S;
      if (stage.got >= P.STAGE_SECONDS || failed) {
        if (!failed && P.FluidPolicy.carries(stage.got, stage.tookS)) {
          moved(t, null);
          policy.switchedToOriginal(t);
        } else policy.stageFailed(t, stage.got >= P.STAGE_NEAR * stage.tookS);
        stage = null;
      }
    }
    if (join && pass(join.load, each)) {
      const { step, raising, load } = join;
      moved(t, step);
      lead += SEGMENT_S;
      if (flows) arrivals = [{ durationS: SEGMENT_S, tookS: load.took, bps: load.total / load.took, receivingBps: load.total / load.took }];
      join = null;
      policy.switchedToLight(t, raising);
    }
    if (lead > 0) lead = Math.max(0, lead - DT);
    else frozen += DT;
    spent.set(name(mode), (spent.get(name(mode)) ?? 0) + DT);
    if (i % 5) continue;

    const link15 = P.readLink(measure(t, 15), null).bps;
    const recent = P.readLink(measure(t, 15), measure(t, 4));
    const quiet = recent.quiet && !(idle && !mode);
    const start = (step: LighterStep | null, raising = false) => {
      if (!step) return;
      if (prep?.ready) spare = prep;
      prep = { step, encodeS: ENCODE_S, list: transfer(LIST_BITS, 0), ready: false, raising };
    };
    if (join) {
      // Le segment du raccord ne passera pas : `FluidSwitch.overtakenBy`.
      const playing = mode;
      const lower = join.raising ? playing : lighterPrepared(recent.bps, needBps, join.step, mode !== null, true);
      const late = P.overtaken(recent.bps, SEGMENT_S, join.step.targetBps, lower?.targetBps ?? null, join.load.took);
      if (join.raising && flows && (late || lead < P.STAGE_ABORT_LEAD_S)) {
        policy.raiseFailed(t);
        join = null;
      } else if (late && !join.raising) {
        join = null;
        start(lower);
      }
      continue;
    }
    if (stage) continue;
    const best = arrivals.length ? Math.max(...arrivals.map((a) => a.bps)) : null;
    const lightLink = link15 === null || best === null ? (link15 ?? best) : Math.max(link15, best);
    const playing = mode;
    const flow = { arrivals, waitS: segment?.took ?? 0 };
    const tick: P.FluidTick = {
      now: t,
      leadS: lead,
      linkBps: playing ? lightLink : link15,
      lowBps: recent.bps,
      quiet,
      idle: !playing && idle,
      prepared: prep ? (prep.ready ? "ready" : "running") : "none",
      spare: spare !== null && !spare.overtaken,
      lightBps: (playing ?? prep?.step)?.targetBps ?? null,
      flow,
      raising: prep?.raising ?? false,
    };
    const action = playing ? policy.light(tick) : policy.original(tick);
    const going = action === "spare" ? spare : prep;
    if (action === "prepare" || (action === "lower" && !playing)) {
      const bpsNow = quiet && policy.settled ? null : recent.bps;
      start(prep ? lighterPrepared(bpsNow, needBps, prep.step, false, false) : nextLighter(bpsNow, needBps, null));
    }
    else if (action === "lower") start(nextLighter(flows ? P.recentBps(flow, playing!.targetBps) : lightLink, needBps, playing));
    else if (action === "raise") start(S.nextHeavier(P.sustainedBps(flow), needBps, playing), true);
    else if (action === "cancel") prep = null;
    else if (action === "stage") stage = { got: 0, tookS: 0 };
    else if ((action === "switch" || action === "reload" || action === "spare") && going) {
      const lower = lighterPrepared(recent.bps, needBps, going.step, mode !== null, false);
      if (action === "reload" && flows && !quiet && !going.overtaken && P.overtaken(recent.bps, SEGMENT_S, going.step.targetBps, lower?.targetBps ?? null, 0)) {
        going.overtaken = true;
        start(lower);
        continue;
      }
      if (action === "reload") {
        // La position est rechargée : la nouvelle version joue dès maintenant, son premier segment en route.
        lead = 0;
        moved(t, going.step, " (rechargée)");
        policy.switchedToLight(t);
      } else join = { step: going.step, load: transfer(going.step.targetBps * SEGMENT_S, bps), raising: going.raising };
      prep = spare = null;
    }
  }
  /** Le pire cas sur une minute : c'est là qu'un va-et-vient se verrait. */
  const worst = Math.max(0, ...events.map((e) => events.filter((o) => o.t >= e.t && o.t < e.t + 60).length));
  return { frozen, events, worst, spent };
}

const CASES: [string, number, number, (t: number) => number][] = [
  ["tombe à 0,8 (film 20)", 20e6, 30, (t) => (t < 30 ? 60e6 : 0.8e6)],
  ["tombe à 0,5 (film 20)", 20e6, 30, (t) => (t < 30 ? 60e6 : 0.5e6)],
  ["tombe à 0,3 (film 20)", 20e6, 30, (t) => (t < 30 ? 60e6 : 0.3e6)],
  ["0,5 pendant 90 s, puis 8 (film 64)", 64e6, 8, (t) => (t < 30 ? 100e6 : t < 120 ? 0.5e6 : 8e6)],
  ["0,5 pendant 90 s, puis 100 (film 64)", 64e6, 8, (t) => (t < 30 ? 100e6 : t < 120 ? 0.5e6 : 100e6)],
  ["dents de scie 0,5 / 3, 20 s (film 20)", 20e6, 30, (t) => (t < 30 ? 60e6 : Math.floor(t / 20) % 2 ? 0.5e6 : 3e6)],
  ["dents de scie 0,5 / 8, 45 s (film 20)", 20e6, 30, (t) => (t < 30 ? 60e6 : Math.floor(t / 45) % 2 ? 0.5e6 : 8e6)],
  ["tombe à 5 (film 64)", 64e6, 8, (t) => (t < 30 ? 100e6 : 5e6)],
  ["creux de 8 s à 0,3 (film 64)", 64e6, 8, (t) => (t >= 60 && t < 68 ? 0.3e6 : 100e6)],
  ["coupure de 25 s, puis 60 (film 20)", 20e6, 30, (t) => (t >= 60 && t < 85 ? 0 : 60e6)],
  ["bon lien (film 20)", 20e6, 30, () => 60e6],
];
for (const [label, need, lead, link] of CASES) {
  const { frozen, events, worst, spent } = run(need, link, lead, Number(process.env.SECONDES ?? 300));
  const played = [...spent].sort((a, b) => b[1] - a[1]).map(([step, s]) => `${step} ${Math.round(s)} s`);
  console.log(`${label.padEnd(38)} figé ${String(Math.round(frozen)).padStart(3)} s | ${events.length} passages, ${worst} au plus en une minute | ${played.join(", ")}`);
  if (process.env.DETAIL) console.log(`    ${events.map((e) => e.text).join(", ") || "rien"}`);
}
