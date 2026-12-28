// Un vrai film derrière un lien réglable seconde par seconde (DECISIONS.md §210) — voir README.md.
import * as pw from "/pw/node_modules/playwright/index.mjs";
import { readFileSync } from "node:fs";
import net from "node:net";
import http from "node:http";
import http2 from "node:http2";
import { duplexPair } from "node:stream";
// PROFIL : « 0:60,20:8,80:60 » (seconde:Mb/s) ; GESTES : « 50:seek:+600,70:pause:8,30:sub » ; compte les gels à l'image près.
const [, , nav, itemId, profil, port, secs = "180", gestes = ""] = process.argv;
const mbps = profil.split(",")[0].split(":")[1];
const B = `https://127.0.0.1:${port}`;
const H2 = Number(port) + 1000;
let rate = Infinity,
  tokens = 0,
  passed = 0;
const waiting = new Set();
setInterval(() => {
  tokens = rate === Infinity ? 1e12 : Math.min((rate / 8) * 0.1, tokens + (rate / 8) * 0.01);
  for (const go of [...waiting]) {
    if (tokens <= 0) break;
    waiting.delete(go);
    go();
  }
}, 10);
net
  .createServer({ highWaterMark: 65536 }, (c) => {
    c.setNoDelay(true);
    const [s, inside] = duplexPair({ highWaterMark: 32768 });
    h2server.emit("connection", inside);
    inside.on("error", () => {});
    let q = null;
    c.on("error", () => s.destroy());
    s.on("error", () => c.destroy());
    c.pipe(s);
    const go = () => {
      if (c.destroyed) return s.destroy();
      while (q) {
        if (tokens <= 0) return waiting.add(go);
        const n = Math.min(q.length, Math.max(1, Math.floor(tokens)));
        tokens -= n;
        passed += n;
        const ok = c.write(q.subarray(0, n));
        q = n < q.length ? q.subarray(n) : null;
        if (!ok) return c.once("drain", go);
      }
      s.resume();
    };
    s.on("data", (d) => {
      s.pause();
      q = q ? Buffer.concat([q, d]) : d;
      go();
    });
    s.on("end", () => {
      const e = () => (q ? setTimeout(e, 20) : c.end());
      e();
    });
    c.on("close", () => s.destroy());
  })
  .listen(Number(port), "127.0.0.1");
// Devant le lien bridé : TLS et HTTP/2, comme la vraie adresse derrière son nginx.
const agent = new http.Agent({ keepAlive: true });
const h2server = http2.createSecureServer(
  { key: readFileSync("/o/cle.pem"), cert: readFileSync("/o/cert.pem"), allowHTTP1: true },
  (q, r) => {
    const h = {};
    for (const [k, v] of Object.entries(q.headers))
      if (!k.startsWith(":") && !/^(connection|upgrade|keep-alive|transfer-encoding|te)$/.test(k)) h[k] = v;
    h.host = q.headers[":authority"] ?? q.headers.host;
    h["x-forwarded-proto"] = "https";
    const up = http.request({ host: "127.0.0.1", port: 3098, method: q.method, path: q.url, headers: h, agent }, (a) => {
      const o = {};
      for (const [k, v] of Object.entries(a.headers)) if (!/^(connection|keep-alive|transfer-encoding|upgrade)$/.test(k)) o[k] = v;
      try {
        r.writeHead(a.statusCode, o);
      } catch {
        return up.destroy();
      }
      a.pipe(r);
      a.on("error", () => r.destroy());
    });
    up.on("error", () => {
      try {
        r.stream ? r.stream.close() : r.destroy();
      } catch {}
    });
    r.on("close", () => up.destroy());
    q.pipe(up);
  },
);
const cred = Object.fromEntries(
  readFileSync("/creds", "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
);
const b = await pw[nav].launch(nav === "chromium" ? { args: ["--autoplay-policy=no-user-gesture-required"] } : {});
const c = await b.newContext({ viewport: { width: 1280, height: 800 }, locale: "fr-FR", ignoreHTTPSErrors: true });
const l = await c.request.post(B + "/api/auth/jellyfin", {
  headers: { Origin: B },
  data: { username: cred.user, password: cred.password },
});
if (!l.ok()) {
  console.log("connexion", l.status());
  process.exit(1);
}
if (process.env.NATIF)
  await c.addInitScript(() => {
    const old = HTMLMediaElement.prototype.canPlayType;
    HTMLMediaElement.prototype.canPlayType = function (t) {
      return /mpegurl/i.test(t) ? "maybe" : old.call(this, t);
    };
  });
await c.addInitScript(() => {
  try {
    sessionStorage.setItem("cine:onboarding-skipped", String(Date.now()));
  } catch {}
});
const p = await c.newPage();
let t0 = 0;
const T = () => ((Date.now() - t0) / 1000).toFixed(1);
p.on("response", async (r) => {
  const u = new URL(r.url());
  if (/playback\/(start|stop)/.test(u.pathname)) {
    let b = {};
    try {
      b = JSON.parse(r.request().postData());
    } catch {}
    console.log(
      T(),
      u.pathname.split("/").pop(),
      r.status(),
      b.prewarm ? "préparation" : "",
      b.maxBitrate ?? "",
      b.ready ? `clé, à ${b.ready.seconds} s` : "",
    );
  }
});
p.on("pageerror", (e) => console.log("PAGE", e.message));
p.on("framenavigated", (f) => f === p.mainFrame() && t0 && console.log(T(), "PAGE RECHARGÉE"));
p.on("request", (r) => {
  if (!r.url().includes("/api/player/log")) return;
  try {
    const d = JSON.parse(r.postData());
    const f = d.fields ?? d;
    if (["opening", "fallback", "start", "stop", "error", "stall", "source", "rebuild", "network"].includes(d.kind))
      if (d.kind === "source" || d.kind === "stall")
        console.log(
          T(),
          d.kind,
          JSON.stringify(
            Object.fromEntries(
              [
                "to",
                "reloaded",
                "at",
                "leadS",
                "holeMs",
                "gapMs",
                "joinMs",
                "readyMs",
                "lighterMbps",
                "recvMbps",
                "needMbps",
                "ms",
                "verdict",
              ]
                .filter((k) => f[k] != null)
                .map((k) => [k, f[k]]),
            ),
          ),
        );
      else
        console.log(
          T(),
          d.kind,
          JSON.stringify({
            fluid: f.fluid,
            path: f.path,
            reason: f.reason,
            at: f.at,
            firstMoveMs: f.firstMoveMs,
            why: f.why,
            slow: f.slowLink ?? f.slow,
            waits: f.waits,
            gap: f.switchGapMs ?? f.reloadGapMs,
            sw: f.switch,
            mbps: f.lighterMbps,
          }),
        );
  } catch {}
});
const cat = await (await c.request.get(B + "/api/cinema/movies")).text();
const all = [];
const walk = (x) => {
  if (Array.isArray(x)) x.forEach(walk);
  else if (x && typeof x === "object") {
    if (x.jellyfinItemId === itemId) all.push(x);
    Object.values(x).forEach(walk);
  }
};
walk(JSON.parse(cat));
console.log("film", all[0]?.title, all.find((x) => x.radarrId)?.radarrId);
await p.goto(`${B}/#film=${all.find((x) => x.radarrId)?.radarrId}`, { waitUntil: "load" });
await p
  .getByRole("button", { name: /passer/i })
  .first()
  .click({ timeout: 4000 })
  .catch(() => {});
let play = null;
for (let i = 0; i < 100 && !play; i++) {
  const roots = p.locator("[data-sheet-morph-root], [role=dialog]").last();
  for (const re of [/^Recommencer depuis le début/, /^Lire( |$)/]) {
    const x = roots.getByRole("button", { name: re }).last();
    if (await x.isVisible().catch(() => false)) {
      play = x;
      break;
    }
  }
  if (!play) await p.waitForTimeout(250);
}
if (!play) {
  console.log("bouton absent");
  await p.screenshot({ path: `/out/${nav}-${port}.png` });
  process.exit(1);
}
await p.waitForTimeout(800);

const steps = profil.split(",").map((x) => x.split(":").map(Number));
const acts = gestes
  ? gestes.split(",").map((g) => {
      const [at, kind, v] = g.split(":");
      return { at: Number(at), kind, v };
    })
  : [];
rate = steps[0][1] * 1e6;
t0 = Date.now();
await play.click();
const watch = () =>
  p
    .evaluate(() => {
      const v = document.querySelector("video");
      if (!v || v.__w) return;
      v.__w = true;
      const w = (window.__gel ??= { gels: [], big: [], marks: [], n: 0 });
      let last = null,
        seeking = 0;
      v.addEventListener("seeking", () => {
        seeking = performance.now();
        last = null;
      });
      v.addEventListener("pause", () => (last = null));
      const f = (now, m) => {
        w.n++;
        if (last && !v.paused) {
          const d = now - last.now;
          if (d > 200) w.gels.push([+m.mediaTime.toFixed(1), Math.round(d)]);
          const j = m.mediaTime - last.t;
          if (Math.abs(j - (d / 1000) * v.playbackRate) > 0.15 && d < 200) w.big.push([+m.mediaTime.toFixed(2), +j.toFixed(3)]);
        }
        if (seeking) {
          w.marks.push(["saut", +m.mediaTime.toFixed(1), Math.round(now - seeking)]);
          seeking = 0;
        }
        last = { now, t: m.mediaTime };
        v.requestVideoFrameCallback(f);
      };
      v.requestVideoFrameCallback(f);
    })
    .catch(() => {});
const subs = [];
let next = 0;
const end = Date.now() + Number(secs) * 1000;
let shown = -9;
while (Date.now() < end) {
  const s = (Date.now() - t0) / 1000;
  const step = steps.findLast((x) => x[0] <= s);
  if (step && rate !== step[1] * 1e6) {
    rate = step[1] * 1e6;
    console.log(T(), `=== LIEN ${step[1]} Mb/s (${(passed / 1e6).toFixed(0)} Mo passés)`);
  }
  await watch();
  while (acts[next] && acts[next].at <= s) {
    const a = acts[next++];
    console.log(T(), "=== GESTE", a.kind, a.v ?? "");
    await p.evaluate(({ kind, v }) => {
      const el = document.querySelector("video");
      if (!el) return;
      if (kind === "seek") {
        el.currentTime = /^[+-]/.test(v) ? el.currentTime + Number(v) : Number(v);
      }
      if (kind === "pause") {
        el.pause();
        setTimeout(() => el.play(), Number(v) * 1000);
      }
    }, a);
    if (a.kind === "key") await p.keyboard.press(a.v);
    if (a.kind === "sub") {
      await p.mouse.move(600, 400);
      await p.mouse.move(640, 420);
      const btn = p.getByRole("button", { name: /sous-titres/i }).first();
      await p.mouse.move(500, 300, { steps: 5 });
      await btn.click({ timeout: 9000 }).catch((e) => console.log("menu:", e.message.split("\n")[0]));
      await p.waitForTimeout(600);
      const it = p
        .locator("button")
        .filter({ hasText: new RegExp(a.v || "français", "i") })
        .filter({ visible: true })
        .last();
      if (await it.count()) {
        console.log("piste:", (await it.innerText()).replace(/\n/g, " "));
        await it.click();
      } else {
        console.log(
          "pistes absentes:",
          (
            await p
              .locator("[role=menu],[role=dialog]")
              .last()
              .innerText()
              .catch(() => "?")
          )
            .slice(0, 300)
            .replace(/\n/g, " / "),
        );
        await p.screenshot({ path: `/out/menu-${port}.png` });
      }
      await p.keyboard.press("Escape");
    }
    if (a.kind === "audio") {
      await p.mouse.move(600, 400, { steps: 5 });
      await p
        .getByRole("button", { name: /audio|langue/i })
        .filter({ visible: true })
        .first()
        .click({ timeout: 6000 })
        .catch((e) => console.log("audio:", e.message.split("\n")[0]));
      await p.waitForTimeout(700);
      const it = p
        .locator("button")
        .filter({ hasText: new RegExp(a.v, "i") })
        .filter({ visible: true })
        .last();
      if (await it.count()) {
        console.log("audio:", (await it.innerText()).replace(/\n/g, " "));
        await it.click();
      } else await p.screenshot({ path: `/out/menu-${port}.png` });
    }
    if (a.kind === "shot") await p.screenshot({ path: `/out/${nav}-${port}-${a.at}.png` });
  }
  if (s - shown >= 10) {
    shown = s;
    const v = await p
      .evaluate(() => {
        const v = document.querySelector("video");
        if (!v) return "—";
        const b = v.buffered;
        let e = 0;
        for (let i = 0; i < b.length; i++) if (b.start(i) <= v.currentTime + 0.1) e = b.end(i);
        return `${v.currentTime.toFixed(0)} avance ${(e - v.currentTime).toFixed(0)} ${v.videoWidth}x${v.videoHeight}${v.paused ? " pause" : ""} rs${v.readyState}`;
      })
      .catch(() => "…");
    console.log(T(), v);
  }
  if (acts.some((x) => x.kind === "sub")) {
    const st = await p
      .evaluate(() => {
        const e = document.querySelector("[data-subtitle-primary]");
        const x = (e?.textContent ?? "").trim().slice(0, 50);
        if (x) return x;
        const v = document.querySelector("video");
        for (const c of document.querySelectorAll("canvas")) {
          const r = c.getBoundingClientRect();
          if (r.width < 20 || !c.width) continue;
          try {
            const d = c.getContext("2d")?.getImageData(0, 0, c.width, c.height).data;
            let n = 0;
            for (let i = 3; i < (d?.length ?? 0); i += 64) if (d[i] > 40) n++;
            if (n > 5) return `image ${c.width}x${c.height} ${n}`;
          } catch {}
        }
        return "";
      })
      .catch(() => "");
    if (st !== globalThis.lastSt) {
      globalThis.lastSt = st;
      if (st) {
        subs.push(+((Date.now() - t0) / 1000).toFixed(0));
        if (subs.length % 4 === 1) console.log(T(), "ST", st);
      }
    }
  }
  await p.waitForTimeout(250);
}
if (subs.length) console.log("SOUS-TITRES aux instants", subs.join(" "));
const g = await p
  .evaluate(() => {
    const v = document.querySelector("video");
    const q = v?.getVideoPlaybackQuality?.();
    return { ...window.__gel, perdues: q?.droppedVideoFrames, total: q?.totalVideoFrames };
  })
  .catch(() => null);
if (g) {
  const s = (g.gels ?? []).reduce((a, x) => a + x[1], 0);
  console.log(
    `BILAN gels ${g.gels?.length} (${s} ms) ${JSON.stringify(g.gels?.slice(0, 20))} sauts-image ${JSON.stringify(g.big?.slice(0, 12))} ${JSON.stringify(g.marks)} perdues ${g.perdues}/${g.total}`,
  );
}
await p.screenshot({ path: `/out/${nav}-${port}.png` }).catch(() => {});
await p.evaluate(() => history.back()).catch(() => {});
await p.waitForTimeout(1500);
await p.goto("about:blank").catch(() => {});
await p.waitForTimeout(500);
await b.close();
process.exit(0);
