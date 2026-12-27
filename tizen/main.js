// L'app Samsung : elle demande l'adresse de Laterna une fois, puis ouvre l'interface TV servie par ce
// serveur (`/tv.html`). Rien d'autre ne vit ici : une mise à jour du serveur met la TV à jour sans réinstaller.
(function () {
  "use strict";
  const form = document.querySelector("form"), field = form.elements[0], note = document.querySelector("#note");
  const key = "laterna:address";
  let attempt = 0;

  // Les API de Tizen n'existent que dans cette page locale. Les touches réservées ici le restent ensuite.
  try {
    ["MediaPlay", "MediaPause", "MediaPlayPause", "MediaStop"].forEach(name => tizen.tvinputdevice.registerKey(name));
  } catch (_) { /* un ordinateur, ou une touche absente de cette télécommande */ }

  function quit() {
    try { tizen.application.getCurrentApplication().exit(); } catch (_) { window.close(); }
  }

  // Sans « http:// », les deux se tentent. Chez soi d'abord sans chiffrement et sur le port de Laterna.
  function candidates(text) {
    const typed = text.trim().replace(/^(https?):?\/*/i, (_, scheme) => scheme.toLowerCase() + "://");
    if (!typed || /\s/.test(typed)) return [];
    const origin = value => {
      try { const url = new URL(value); return url.hostname ? url.origin : null; } catch (_) { return null; }
    };
    if (/^https?:\/\//.test(typed)) return [origin(typed)].filter(Boolean);
    const host = typed.split(/[/:]/)[0], port = /^[^/]*:\d+/.test(typed);
    const home = /^[\d.]+$/.test(host) || !host.includes(".") || /\.(local|lan|home)$/i.test(host);
    const list = home ? ["http://" + typed, "https://" + typed] : ["https://" + typed, "http://" + typed];
    if (home && !port) list.unshift("http://" + host + ":3000");
    return list.map(origin).filter(Boolean);
  }

  // Une image se charge d'un serveur à l'autre sans permission : le logo dit que Laterna est bien là.
  function answers(origin) {
    return new Promise(resolve => {
      const img = new Image(), done = ok => { clearTimeout(timer); img.onload = img.onerror = null; resolve(ok); };
      const timer = setTimeout(() => { done(false); img.src = ""; }, 6000);
      img.onload = () => done(true);
      img.onerror = () => done(false);
      img.src = origin + "/tv/mark.svg?t=" + Date.now();
    });
  }

  function ask(message) {
    document.body.className = "login";
    form.hidden = false;
    note.textContent = message || "";
    field.value = field.value || (localStorage.getItem(key) || "").replace(/^https:\/\//, "");
    field.focus();
  }

  async function open(text) {
    const mine = ++attempt, list = candidates(text);
    if (!list.length) return ask("Cette adresse n’est pas valide.");
    note.textContent = "Connexion…";
    // Toutes à la fois, la première dans l'ordre l'emporte : pas d'attente en file.
    const checks = list.map(answers);
    for (let i = 0; i < list.length; i++) {
      const ok = await checks[i];
      if (mine !== attempt) return;
      if (!ok) continue;
      // Partir avant la fin du chargement remplacerait le cran d'historique au lieu d'en ajouter un.
      if (document.readyState !== "complete") await new Promise(resolve => addEventListener("load", () => setTimeout(resolve, 0), { once: true }));
      localStorage.setItem(key, list[i]);
      // Deux crans d'historique : l'interface TV revient d'un cran pour changer d'adresse, de deux pour quitter.
      if (location.hash !== "#adresse") {
        history.replaceState(null, "", "#fin");
        history.pushState(null, "", "#adresse");
      }
      location.href = list[i] + "/tv.html?app";
      return;
    }
    ask("Laterna ne répond pas à cette adresse.");
  }

  form.onsubmit = event => { event.preventDefault(); open(field.value); };
  addEventListener("keydown", event => {
    const code = event.keyCode;
    if (code === 10009 || code === 27) { event.preventDefault(); quit(); }
    else if (code === 38) field.focus();
    else if (code === 40) form.elements[1].focus();
  });

  const kept = localStorage.getItem(key);
  if (location.hash === "#fin") quit();
  else if (kept && location.hash !== "#adresse") open(kept);
  else ask();
})();
