// La vraie `FluidPolicy` sur un lien calculé (DECISIONS.md §210) : cinq minutes de film en quelques millisecondes, pour comparer
// deux règles avant de toucher un navigateur. Voir README.md ; `fluide.mjs` reste seul à prouver ce qui se voit.
import * as P from "@/lib/fluidPolicy";
import * as S from "@/lib/slowLinkPolicy";

const { nextLighter } = S;
type LighterStep = S.LighterStep;

/** Chaque version de la règle choisit son palier à sa façon : sans plancher (10.79.0), avec, puis avec ses exceptions. */
const lighterOf = (bps: number | null, needBps: number, prepared: LighterStep | null, playing: LighterStep | null, leadS: number, proven = false) => {
  const floored = (P as unknown as Record<string, unknown>).lighterThanPrepared as ((...a: unknown[]) => LighterStep | null) | undefined;
  if (!playing && "firstLighter" in P) return P.firstLighter(bps, needBps, prepared, { proven, starved: P.starving(leadS, bps) });
  if (!playing && prepared && floored) return floored(bps, needBps, prepared, false, proven);
  return nextLighter(bps, needBps, prepared ?? playing);
};

const DT = 0.1;
const RTT_S = 0.1;
/** Négociation et premier segment encodé ; la liste des segments, elle, passe par le lien (100 Ko compressée). */
const ENCODE_S = 3;
const LIST_BITS = 0.8e6;
/** Le poids des segments autour de leur moyenne : le pire mesuré pèse 1,34 fois son palier. */
const WEIGHTS = [1.0, 0.85, 1.3, 0.9, 1.1, 0.8, 1.05];
const SEGMENT_S = 3;
/** Le fichier se lit par morceaux de 1 Mio, six à la fois : un lien tombé à 0,5 n'en finit aucun en 90 s. */
const CHUNK_BITS = 8.4e6;
const CHUNKS = 6;
/** Ce que le serveur a déjà mis en file pour chaque morceau quand on le coupe : cela passe avant tout le reste (mesuré, 28/12/2026). */
const QUEUED_BITS = 0.5e6;
/** Comme dans `fluidSwitch.ts`. */
const CUT_LEAD_S = 3;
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

export function run(needBps: number, link: (t: number) => number, maxLead: number, seconds = 300, opening: number | null = null) {
  const policy = new P.FluidPolicy(needBps);
  // La règle d'avant (10.79.0) n'a ni segments ni montée : la même boucle la joue, avec le débit qu'elle prenait.
  const flows = "recentBps" in P;
  const hurried = "starving" in P;
  // Depuis la 10.80.2, le lien se mesure autrement pour monter, descendre et revenir : ANCIEN=1 rejoue une règle d'avant.
  const recounts = !process.env.ANCIEN;
  let [lead, frozen, idle, segments] = [opening ?? maxLead, 0, opening === null, 0];
  /** À l'ouverture, l'original morceau par morceau ; ailleurs, un flux continu suffit. */
  let chunks: Transfer[] = [];
  let [chunkAt, preparedAt, restarted, cut, stale] = [0, 0, false, false, 0];
  let mode = null as LighterStep | null;
  let segment = null as Transfer | null;
  let prep = null as Prepared | null;
  let spare = null as Prepared | null;
  let join = null as { step: LighterStep; load: Transfer; raising: boolean } | null;
  let stage = null as { got: number; tookS: number; first: { seconds: number; tookS: number } | null } | null;
  let received: { from: number; to: number; bits: number }[] = [];
  let arrivals: P.SegmentArrival[] = [];
  const events: { t: number; text: string }[] = [];
  const spent = new Map<string, number>();
  const name = (step: LighterStep | null) => (step ? String(step.targetBps / 1e6) : "original");
  const measure = (t: number, windowS: number) => {
    let [bytes, receivingS, end] = [0, 0, t - windowS];
    for (const r of received) {
      if (r.to <= t - windowS) continue;
      bytes += ((r.bits / 8) * (r.to - Math.max(r.from, t - windowS))) / (r.to - r.from);
      receivingS += Math.max(0, r.to - Math.max(r.from, end));
      end = Math.max(end, r.to);
    }
    return { bytes, receivingMs: receivingS * 1000 };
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
    if (mode || !prep) cut = false;
    const original = !mode && !idle && !cut;
    const listing = prep !== null && !prep.ready && prep.list.left > 0;
    if (opening !== null) {
      // Une préparation demande à l'original de se taire : ce qui est déjà parti continue, sauf coupé.
      const running = prep !== null && !prep.ready;
      const before = chunks.length;
      if (mode || cut) chunks = [];
      else if (join || (hurried && running && lead <= P.SILENT_LEAD_S && t - preparedAt >= 3)) chunks = chunks.slice(0, 1);
      if (cut) stale += QUEUED_BITS * before;
      if (original && chunks.length === 0) chunkAt = t;
      while (original && chunks.length < (running || join ? 1 : CHUNKS)) chunks.push(transfer(CHUNK_BITS, 0));
    }
    const sharing = (opening === null ? Number(original) : chunks.length) + Number(segment !== null) + Number(join !== null) + Number(listing) + Number(stage !== null);
    const each = stale > 0 ? 0 : bps / Math.max(1, sharing);
    stale = Math.max(0, stale - bps * DT);
    if (sharing > 0 && each > 0) received.push({ from: t - DT, to: t, bits: bps * DT });
    received = received.filter((r) => t - r.to <= P.STAGE_LIMIT_S).sort((x, y) => x.from - y.from);
    if (original && opening === null) lead += (each * DT) / needBps;
    for (const chunk of chunks)
      if (pass(chunk, each)) {
        chunkAt = t;
        lead += CHUNK_BITS / needBps;
      }
    chunks = chunks.filter((c) => c.left > 0);
    if (segment && pass(segment, each)) {
      const { total, took } = segment;
      arrivals = [...arrivals, { durationS: SEGMENT_S, tookS: took, bps: total / took, receivingBps: total / took }].slice(-6);
      segment = null;
      lead += SEGMENT_S;
    }
    if (prep && !prep.ready) {
      if (listing) {
        pass(prep.list, each);
      }
      else if ((prep.encodeS -= DT) <= 0) prep.ready = true;
      if (prep.ready) spare = null;
    }
    if (stage) {
      stage.tookS += DT;
      stage.got += (each * DT) / needBps;
      // Le lien se juge sur tout ce qui y est passé, et un essai qu'il ne porte plus s'arrête (`FluidSwitch.goBack`).
      const wireS = (measure(t, stage.tookS).bytes * 8) / needBps;
      if (!stage.first && stage.got >= 1) stage.first = { seconds: wireS, tookS: stage.tookS };
      const last2 = measure(t, 2);
      const fell = recounts && stage.tookS > 2 && last2.receivingMs >= 200 && last2.bytes >= 32 * 1024 && (last2.bytes * 8000) / last2.receivingMs < needBps;
      const failed = fell || lead < P.STAGE_ABORT_LEAD_S || stage.tookS > P.STAGE_LIMIT_S;
      if (stage.got >= P.STAGE_SECONDS || failed) {
        const seconds = recounts ? wireS : stage.got;
        if (!failed && P.FluidPolicy.carries(seconds, stage.tookS, recounts ? (stage.first ?? undefined) : undefined)) {
          moved(t, null);
          policy.switchedToOriginal(t);
        } else policy.stageFailed(t, seconds >= P.STAGE_NEAR * stage.tookS);
        stage = null;
      }
    }
    if (join && !mode && pass({ ...join.load }, each) && P.readLink(measure(t, 2), null).bps !== null && P.readLink(measure(t, 2), null).bps! >= P.STAGE_RATIO * needBps) {
      // Le lien est revenu pendant ce segment : la version reste prête, l'original continue.
      prep = { step: join.step, encodeS: 0, list: transfer(0, 0), ready: true, raising: false };
      join = null;
    }
    if (join && pass(join.load, each)) {
      const { step, raising, load } = join;
      moved(t, step);
      lead += SEGMENT_S;
      if (flows) arrivals = [{ durationS: SEGMENT_S, tookS: load.took, bps: load.total / load.took, receivingBps: load.total / load.took }];
      join = null;
      policy.switchedToLight(t, raising);
    }
    // Ce qui manque à ce pas : un filet d'octets rendait l'avance positive un instant, et un film arrêté comptait comme joué.
    frozen += Math.max(0, DT - lead);
    lead = Math.max(0, lead - DT);
    spent.set(name(mode), (spent.get(name(mode)) ?? 0) + DT);
    if (i % 5) continue;

    const link15 = P.readLink(measure(t, 15), null).bps;
    const recent = P.readLink(measure(t, 15), measure(t, 4));
    const quiet = recent.quiet && !(idle && !mode) && (opening === null || mode !== null || t - chunkAt >= 2);
    const last = measure(t, 2);
    const latest = last.receivingMs >= 200 && last.bytes >= 32 * 1024 ? (last.bytes * 8000) / last.receivingMs : null;
    const back = latest !== null && latest >= P.STAGE_RATIO * needBps;
    const choice = quiet || recent.bps === null ? null : Math.min(recent.bps, latest ?? recent.bps);
    cut = !mode && prep !== null && (cut ? !back : lead <= CUT_LEAD_S && (choice === null || choice < needBps / 4));
    const start = (step: LighterStep | null, raising = false) => {
      if (!step) return;
      if (prep?.ready) spare = prep;
      preparedAt = hurried && quiet ? t - 3 : t;
      prep = { step, encodeS: ENCODE_S, list: transfer(LIST_BITS, 0), ready: false, raising };
    };
    if (hurried && prep && !prep.ready && !mode && !restarted && P.starving(lead, choice)) {
      const lower = lighterOf(choice, needBps, prep.step, null, lead);
      if (lower && lower.targetBps < prep.step.targetBps) {
        restarted = true;
        prep = null;
        start(lower);
        continue;
      }
    }
    if (join) {
      // Le segment du raccord ne passera pas : `FluidSwitch.overtakenBy`.
      const playing = mode;
      const unseen = hurried && quiet && join.load.took >= P.unseenLimitS(join.load.total);
      // Une montée se juge sur les deux secondes qui suivent sa demande, et cède dès que le lien ne la porte plus.
      const now = !join.raising || !recounts ? recent.bps : join.load.took >= 2 ? latest : null;
      const seen = unseen ? P.unseenBps(join.load.total, join.load.took) : now;
      const tooMuch = recounts && join.raising && (now === null ? join.load.took >= P.STUCK_S : !quiet && now < join.step.targetBps);
      const lower = join.raising ? playing : lighterOf(seen, needBps, join.step, playing, lead, true);
      const late = tooMuch || (unseen && lower !== null) || P.overtaken(now, SEGMENT_S, join.step.targetBps, lower?.targetBps ?? null, join.load.took);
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
      fullLeadS: playing ? 30 : maxLead,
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
      start(lighterOf(choice, needBps, prep?.step ?? null, null, lead));
    } else if (action === "lower") start(nextLighter(flows ? ((recounts && !quiet ? latest : null) ?? P.recentBps(flow, playing!.targetBps)) : lightLink, needBps, playing));
    else if (action === "raise") start(S.nextHeavier(P.sustainedBps(flow), needBps, playing), true);
    else if (action === "cancel") prep = null;
    else if (action === "stage") stage = { got: 0, tookS: 0, first: null };
    else if ((action === "switch" || action === "reload" || action === "spare") && going) {
      const lower = lighterOf(recent.bps, needBps, going.step, mode, lead);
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

/** Le dernier nombre : l'avance au départ, quand le film vient de s'ouvrir. */
const CASES: [string, number, number, (t: number) => number, number?][] = [
  ["ouverture, 0,8 dès 6 s (film 20)", 20e6, 30, (t) => (t < 6 ? 25e6 : 0.8e6), 5],
  ["ouverture, 0,5 dès 6 s (film 20)", 20e6, 30, (t) => (t < 6 ? 25e6 : 0.5e6), 5],
  ["ouverture, 0,3 dès 6 s (film 20)", 20e6, 30, (t) => (t < 6 ? 25e6 : 0.3e6), 5],
  ["ouverture, 3 dès 6 s (film 20)", 20e6, 30, (t) => (t < 6 ? 25e6 : 3e6), 5],
  ["ouverture sur un bon lien (film 20)", 20e6, 30, () => 45e6, 0],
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
  ["lien juste sous le besoin, 17 (film 20)", 20e6, 30, () => 17e6],
  ["0,5 pendant 60 s, puis 60 (film 20)", 20e6, 30, (t) => (t >= 30 && t < 90 ? 0.5e6 : 60e6)],
  ["0,5 pendant 60 s, puis 30 (film 20)", 20e6, 30, (t) => (t >= 30 && t < 90 ? 0.5e6 : 30e6)],
  ...[3, 5, 8].map((s): [string, number, number, (t: number) => number] => [`creux de ${s} s à 2 (film 64)`, 64e6, 8, (t) => (t >= 60 && t < 60 + s ? 2e6 : 100e6)]),
  ["coupure de 5 s (film 64)", 64e6, 8, (t) => (t >= 60 && t < 65 ? 0 : 100e6)],
  ["creux de 3 s à 2, toutes les 20 s (64)", 64e6, 8, (t) => (t >= 60 && t % 20 < 3 ? 2e6 : 100e6)],
  ["creux de 5 s à 2, toutes les 20 s (64)", 64e6, 8, (t) => (t >= 60 && t % 20 < 5 ? 2e6 : 100e6)],
  ["creux de 12 s à 2 (film 20)", 20e6, 30, (t) => (t >= 60 && t < 72 ? 2e6 : 60e6)],
];
for (const [label, need, lead, link, opening] of CASES) {
  const { frozen, events, worst, spent } = run(need, link, lead, Number(process.env.SECONDES ?? 300), opening ?? null);
  const played = [...spent].sort((a, b) => b[1] - a[1]).map(([step, s]) => `${step} ${Math.round(s)} s`);
  console.log(`${label.padEnd(38)} figé ${String(Math.round(frozen)).padStart(3)} s | ${events.length} passages, ${worst} au plus en une minute | ${played.join(", ")}`);
  if (process.env.DETAIL) console.log(`    ${events.map((e) => e.text).join(", ") || "rien"}`);
}
