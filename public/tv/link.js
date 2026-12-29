// Le réseau pendant la lecture : ce qu'il livre, et quand passer à une version plus légère.
// Les règles sont celles du site (DECISIONS §78), réécrites ici pour un moteur de 2017 :
// `slowLink.ts`, `slowLinkPolicy.ts` et `lighterPrewarm.ts`. `laterna-tv-reseau.test.ts` compare
// les deux versions sur les mêmes mesures ; changer un seuil d'un seul côté le fait échouer.
(function (root) {
  "use strict";
  const STEPS = [1500000, 1000000, 600000, 350000], PROOF = 256 * 1024;

  // Chaque instant une fois : six requêtes parallèles partagent un lien, elles ne le multiplient pas.
  function union(spans) {
    let total = 0, end = -Infinity;
    spans.filter(span => span[1] > span[0]).sort((a, b) => a[0] - b[0]).forEach(([from, to]) => {
      if (to <= end) return;
      total += to - Math.max(from, end);
      end = to;
    });
    return total;
  }

  // Des écouteurs ajoutés à ceux d'hls.js, jamais remplacés. L'attente d'un serveur qui prépare sa
  // réponse ne compte pas contre le lien : seul le temps entre les en-têtes et le dernier octet.
  function meter(clock) {
    const now = clock || Date.now;
    let requests = [], arrivals = [];
    function open() {
      const request = { from: null, to: null };
      if (requests.length >= 400) requests = requests.slice(200);
      requests.push(request);
      return {
        headers() { if (request.from === null && request.to === null) request.from = now(); },
        received(bytes) {
          if (request.to !== null || !(bytes > 0)) return;
          if (request.from === null) request.from = now();
          arrivals.push([now(), bytes]);
          if (arrivals.length > 4000) arrivals = arrivals.slice(2000);
        },
        end() { if (request.to === null) request.to = now(); }
      };
    }
    return {
      open,
      watch(xhr) {
        const request = open();
        let counted = 0;
        const progress = event => {
          if (event.loaded > counted) { request.received(event.loaded - counted); counted = event.loaded; }
        };
        xhr.addEventListener("readystatechange", () => { if (xhr.readyState >= 2) request.headers(); });
        xhr.addEventListener("progress", progress);
        xhr.addEventListener("loadend", event => { progress(event); request.end(); });
      },
      // Un fichier lu directement par la balise vidéo ne dit rien de ses requêtes : `ms` et `bytes` déduits du tampon.
      add(ms, bytes) {
        const at = now();
        requests.push({ from: at - ms, to: at });
        if (bytes > 0) arrivals.push([at, bytes]);
      },
      recent(windowMs) {
        const at = now(), from = at - windowMs;
        let bytes = 0;
        for (let i = arrivals.length - 1; i >= 0 && arrivals[i][0] > from; i--) bytes += arrivals[i][1];
        return {
          bytes,
          receivingMs: union(requests.filter(r => r.from !== null).map(r => [Math.max(r.from, from), r.to === null ? at : r.to]))
        };
      }
    };
  }

  const rate = measure => measure.receivingMs > 0 && measure.bytes > 0 ? measure.bytes * 8000 / measure.receivingMs : null;

  // Le palier suivant : la moitié du débit mesuré, jamais sous 1,5 Mbit/s la première fois. Plus bas, un palier
  // fixe, et seulement après une descente qui n'a pas suffi. `null` au plancher.
  function next(measured, need, previous) {
    const lowest = STEPS[STEPS.length - 1];
    let target;
    if (previous) {
      if (previous.targetBps <= lowest) return null;
      const half = Math.min(previous.targetBps, measured || Infinity) / 2;
      target = half >= STEPS[0] ? half : STEPS.find(step => step < previous.targetBps && (!measured || step <= measured * 0.8)) || lowest;
    } else target = Math.max(STEPS[0], measured ? measured / 2 : 0);
    if (target >= STEPS[0]) target = Math.round(target / 100000) * 100000;
    if (need > 0 && target >= need) return null;
    return { targetBps: target, tier: (previous ? previous.tier : 0) + 1 };
  }

  // Avant la première image, ou dix secondes après un saut resté sans image. Une coupure n'est pas une lenteur.
  function opening(measure, need, elapsed, cut) {
    const nothing = { hint: false, prewarm: false, switchNow: false };
    if (cut || !(need > 0) || !(measure.bytes > 0) || measure.receivingMs < 5000) return nothing;
    const got = rate(measure);
    if (!(got < need / 2)) return nothing;
    const proven = measure.receivingMs >= 10000 && measure.bytes >= PROOF;
    return { hint: true, prewarm: elapsed >= 8000, switchNow: proven && ((got < need / 4 && elapsed >= 10000) || elapsed >= 20000) };
  }

  const proven = (measure, need) => need > 0 && measure.receivingMs >= 10000 && measure.bytes >= PROOF && rate(measure) < need / 2;
  const slow = (measure, need) => need > 0 && measure.receivingMs >= 2000 && measure.bytes >= PROOF && rate(measure) < need;

  // Nettement sous le besoin : 60 %, avec les mêmes preuves.
  const starved = (measure, need) => slow(measure, need * 0.6);

  // Trois blocages de plus d'une seconde en trois minutes, ou deux si le lien est à la peine (`weak`). Dès le premier,
  // on prépare sans basculer.
  function stutter() {
    let waits = [];
    return {
      reset() { waits = []; },
      ended(now, ms, weak) {
        if (!(ms > 1000)) return "none";
        waits = waits.filter(at => now - at < 180000);
        waits.push(now);
        if (waits.length === 1) return "prewarm";
        if (waits.length < (weak ? 2 : 3)) return "none";
        waits = [];
        return "switch";
      }
    };
  }

  // Le lien porte-t-il de nouveau l'original ? 110 % de son débit, tenus dix secondes. Le site exige aussi
  // 500 ms de réception ; ici non : sur un bon réseau, les petits segments d'une version légère arrivent
  // en 20 ms et la remontée n'aurait jamais lieu. Un vrai morceau de l'original la confirme (`climb`).
  function recovery() {
    let since = null, good = 0;
    return {
      check(now, measure, need) {
        if (!(need > 0) || !(measure.receivingMs > 0) || measure.bytes < PROOF) return false;
        if (rate(measure) < 1.1 * need) { since = null; good = 0; return false; }
        if (since === null) since = now;
        good++;
        return now - since >= 10000 && good >= 2;
      }
    };
  }

  /**
   * La liste maître d'un film HDR copié, telle que cette TV peut la lire.
   * - Les secours SDR que Jellyfin y ajoute, déclarés au même débit, partent : hls.js les préférerait à la
   *   copie, et le serveur réencoderait de la 4K (`castMasterPlaylist`, même règle).
   * - `SUPPLEMENTAL-CODECS` part aussi sur une TV sans Dolby Vision : hls.js 1.7.5, version légère, appelle
   *   dessus une fonction absente de cette version et s'arrête avant le premier segment.
   */
  function tidy(text, vision) {
    let lines = text.split("\n");
    const info = "#EXT-X-STREAM-INF:", range = line => (/VIDEO-RANGE=([A-Z]+)/.exec(line) || [0, "SDR"])[1];
    const variants = lines.map((line, i) => line.startsWith(info) ? i : -1).filter(i => i >= 0);
    if (variants.length > 1 && range(lines[variants[0]]) !== "SDR" && variants.slice(1).every(i => range(lines[i]) === "SDR")) {
      const gone = new Set();
      variants.slice(1).forEach(i => {
        gone.add(i);
        const at = lines.findIndex((line, j) => j > i && line.trim() && line[0] !== "#");
        if (at > 0) gone.add(at);
      });
      lines = lines.filter((_, i) => !gone.has(i));
    }
    return lines.map(line => !vision && line.startsWith(info) ? line.replace(/,SUPPLEMENTAL-CODECS="[^"]*"/, "") : line).join("\n");
  }

  function segmentAt(list, base, seconds) {
    let at = 0, length = null, last = null;
    for (const raw of list.split(/\r?\n/)) {
      const line = raw.trim();
      if (line.startsWith("#EXTINF:")) length = parseFloat(line.slice(8));
      else if (line && line[0] !== "#" && length !== null) {
        last = new URL(line, base).href;
        if (seconds < at + length) return last;
        at += length;
        length = null;
      }
    }
    return last;
  }

  /**
   * Fait partir ffmpeg à cette position : la liste maître, sa première variante, puis le segment. Rend le
   * débit de ce segment, lu jusqu'à `limit` octets : un segment 4K entier pèserait sur la mémoire de la TV.
   * Pas d'`AbortController` avant Chromium 66 : `dropped` arrête entre deux morceaux.
   */
  async function warm(manifest, seconds, dropped, limit) {
    const load = async url => {
      const response = await fetch(url, { credentials: "same-origin" });
      if (!response.ok) throw new Error("réponse " + response.status);
      if (dropped()) throw new Error("abandonné");
      return response;
    };
    const master = new URL(manifest, location.href).href;
    const lines = (await (await load(master)).text()).split(/\r?\n/);
    const info = lines.findIndex(line => line.startsWith("#EXT-X-STREAM-INF"));
    const path = info < 0 ? null : lines.slice(info + 1).find(line => line.trim() && line[0] !== "#");
    if (!path) throw new Error("liste sans variante");
    const variant = new URL(path.trim(), master).href;
    const segment = segmentAt(await (await load(variant)).text(), variant, seconds);
    if (!segment) throw new Error("variante sans segment");
    const reader = (await load(segment)).body.getReader(), started = Date.now();
    let bytes = 0;
    while (bytes < limit) {
      const part = await reader.read();
      if (part.done) break;
      bytes += part.value.length;
      if (dropped()) break;
    }
    reader.cancel().catch(() => {});
    if (dropped()) throw new Error("abandonné");
    return bytes * 8000 / Math.max(1, Date.now() - started);
  }

  root.LaternaLink = { meter, rate, next, opening, proven, slow, starved, stutter, recovery, segmentAt, tidy, warm };
})(typeof window === "undefined" ? globalThis : window);
