// Client autonome pour les anciens moteurs Tizen. Sur disque : des réglages et les fonds de la connexion,
// jamais un mot de passe ni un jeton.
(function () {
  "use strict";
  const $ = selector => document.querySelector(selector);
  const labels = { fr: "Français", en: "English", es: "Español", de: "Deutsch" };
  const chosen = () => (/(?:^|;\s*)cine-lang=(fr|en|de|es)(?:;|$)/.exec(document.cookie) || [null, "fr"])[1];
  const locale = chosen();
  const dictionary = { en: window.LaternaEnglish, es: window.LaternaTV_es, de: window.LaternaTV_de }[locale];
  const T = text => dictionary && dictionary[text] || text;
  if (dictionary) {
    document.documentElement.lang = locale;
    // Les mots déjà posés dans `tv.html`.
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const word = walker.currentNode.data.trim();
      if (dictionary[word]) walker.currentNode.data = dictionary[word];
    }
    ["aria-label", "placeholder"].forEach(name => document.querySelectorAll("[" + name + "]").forEach(el => {
      el.setAttribute(name, T(el.getAttribute(name)));
    }));
  }
  const form = $("form"), main = $("main"), nav = $("nav");
  const status = $("#status"), video = $("video"), controls = $("#controls");
  const playback = "/api/jellyfin/playback/";
  const ticks = 10000000;
  const JELLYFIN_ONLY = 1000000000;
  const packaged = location.search === "?app";
  let busy, opening, session, hls, hideTimer, seekTimer, seekTarget, seekDirection, seekCount = 0;

  async function api(url, data, method) {
    const response = await fetch(url, {
      credentials: "same-origin", cache: url.endsWith("?view=tv") ? "default" : "no-store",
      method: method || (data ? "POST" : "GET"),
      headers: data ? { "Content-Type": "application/json" } : {},
      body: data ? JSON.stringify(data) : undefined
    }).catch(() => { throw new Error(T("Le serveur ne répond pas.")); }); // sinon le message anglais du navigateur
    if (response.ok) return response.status === 204 ? {} : response.json();
    const body = await response.json().catch(() => ({}));
    const error = new Error(body.error || T("Serveur indisponible"));
    error.code = response.status;
    throw error;
  }

  let scene = $("#scene");
  const panel = $("#panel"), rails = $("#rails");
  const actions = $("#actions"), account = $("#account");
  // `page` : 1 Accueil, 2 Films, 3 Séries, 4 Mon Laterna — le rang de l'entrée dans le menu.
  let page = 1, rows = [], spotlight = [], heroIndex = 0, detail, rowIndex = -1, column = 0;
  // Les deux catalogues restent en mémoire : passer de l'accueil aux films ne demande rien au réseau.
  let library, byId, byKey, byJellyfin, ranks, trending, shelves, genres, loadedAt = 0, feedsAt = 0;
  // Ce qui change pendant une soirée. `dirty` : les rangées sont à refaire au prochain retour.
  let ongoing = [], wanted, asked = [], dirty;
  let playingItem, progressTimer, imageTimer, previewTimer, artTimer, searchTimer, tileTimer, nameTimer;
  let mode = "", list = [], selected = 0, lastFocus, seasons = [], serial;
  // `saved` : les clés de « Ma liste ». `returnTo` rouvre l'écran d'où vient une fiche.
  let saved, asking, returnTo, paintPlay, lastSeason;
  // La recherche : le texte tapé ou un genre, la grille du clavier, et le nombre d'affiches par ligne.
  let query = "", genre = "", pad, padRow, padColumn, cols = 4;
  const states = { unreleased: T("Pas encore sorti"), processing: T("Demande en cours"), available: T("Disponible"), removed: T("Plus disponible"), failed: T("Demande non aboutie") };
  const arrivals = { series: T("Nouvelle série"), season: T("Nouvelle saison"), episode: T("Nouvel épisode") };
  // Dessinées ici : les polices d'une TV n'ont pas toutes les symboles Unicode.
  const icons = {
    play: '<path d="M6 4v16l13-8z" fill="currentColor"/>',
    plus: '<path d="M12 4v16M4 12h16"/>',
    ask: '<path d="M12 4v11m-5-5l5 5 5-5M5 20h14"/>',
    check: '<path d="M4 12.5l5.5 5.5L20 7"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5.5M12 7.5v.1"/>',
    quality: '<path d="M4 8h9m5 0h2M4 16h2m5 0h9"/><circle cx="15.5" cy="8" r="2.4"/><circle cx="8.5" cy="16" r="2.4"/>',
    list: '<path d="M4 6h16M4 12h16M4 18h16"/>',
    again: '<path d="M4 7.5A9.2 9.2 0 1 1 2.8 12M3.6 3v4.8h4.8"/>',
    eye: '<path d="M2 12q10-13 20 0q-10 13-20 0z"/><circle cx="12" cy="12" r="3"/>',
    more: '<rect x="3" y="4" width="7" height="16" rx="1.5"/><path d="M14 5v14M18 7v10M21.5 9v6"/>',
    globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3q8 9 0 18M12 3q-8 9 0 18"/>',
    sound: '<path d="M4 9.5v5h4l5 4.5V5L8 9.5z"/><path d="M16.5 9q2.5 3 0 6M19 6.5q4.5 5.5 0 11"/>',
    captions: '<rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="M7 14.5h6M16 14.5h1"/>',
    out: '<path d="M10 4H4v16h6M9 12h12m-4-4l4 4-4 4"/>'
  };

  function element(container, tag, text) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    container.appendChild(node);
    return node;
  }

  function button(container, label, action) {
    const el = element(container, "button", label);
    el.onclick = () => run(action);
    return el;
  }

  // Chiffres d'Outfit en gras, contours fusionnés : tracés au contour, ceux de la police
  // variable laissent voir leurs recouvrements.
  const digits = [
    "M43.2 101.6Q31 101.6 21.2 95Q11.4 88.4 5.7 76.7Q0 64.9 0 49.4Q0 33.9 5.6 22.3Q11.3 10.6 21 4.1Q30.7 -2.4 42.9 -2.4Q55.3 -2.4 65 4.1Q74.8 10.6 80.4 22.3Q86.1 34 86.1 49.6Q86.1 65.1 80.4 76.9Q74.8 88.6 65.1 95.1Q55.4 101.6 43.2 101.6ZM43 81.7Q49.4 81.7 53.9 78.1Q58.5 74.4 61 67.2Q63.5 60.1 63.5 49.5Q63.5 39 61 31.9Q58.5 24.7 53.9 21.1Q49.3 17.4 42.9 17.4Q36.7 17.4 32.1 21Q27.5 24.6 25 31.8Q22.6 38.9 22.6 49.4Q22.6 60 25 67.2Q27.5 74.4 32.1 78Q36.7 81.7 43 81.7Z",
    "M19.4 100V18.1H0V-0.9H41.7V100Z",
    "M0.1 100V87.4L38.9 47.4Q42.4 43.9 44.6 40.9Q46.7 37.9 47.7 35.2Q48.7 32.6 48.7 29.9Q48.7 24 44.9 20.6Q41.1 17.3 35 17.3Q29 17.3 24.2 20.5Q19.4 23.7 15 31L0 18Q6 7.9 15.3 2.7Q24.6 -2.4 36.6 -2.4Q47 -2.4 54.6 1.4Q62.3 5.3 66.5 12.4Q70.7 19.6 70.7 29.1Q70.7 35.1 69.1 40.2Q67.6 45.3 64.1 50.2Q60.6 55.1 54.7 61L34.7 80.9H72.7V100Z",
    "M33.9 101.6Q23.4 101.6 14.7 97.9Q6 94.3 0 87.4L14.4 73Q17.1 77 22.4 79.5Q27.6 82 33.4 82Q38.7 82 42.6 80.1Q46.4 78.3 48.6 74.9Q50.9 71.4 50.9 66.7Q50.9 62 48.6 58.6Q46.4 55.3 42.2 53.4Q38 51.6 32.1 51.6Q29.4 51.6 26.5 51.9Q23.6 52.3 21.6 53V40.6L40.7 18.1H6.3V-0.9H71.3V11.6L48.1 38Q54.4 38.4 59.7 41.6Q65.9 45.1 69.5 51.8Q73.1 58.4 73.1 67.6Q73.1 77.6 68.2 85.3Q63.3 93 54.5 97.3Q45.7 101.6 33.9 101.6Z",
    "M0 65 33.1 -0.9H57.6L27 58.6H47.6V37.6H69.6V58.6H80.9V77.6H69.6V100H47.6V77.6H0Z",
    "M34.6 101.6Q24.1 101.6 15.1 97.9Q6 94.3 0 87.4L14.6 73Q17.3 77 22.5 79.5Q27.7 82 33.9 82Q39.3 82 43.3 80.1Q47.3 78.1 49.6 74.5Q51.9 70.9 51.9 66Q51.9 61 49.6 57.4Q47.3 53.9 43.2 51.9Q39.1 50 34 50Q28.9 50 24.6 51.4Q20.3 52.7 16.7 55.4L7 46.4L11.9 -0.9H68.6V18.1H30L28 35.4Q29.6 34.9 31.4 34.4Q35 33.6 39.9 33.6Q51 33.6 58.6 38.1Q66.3 42.7 70.2 50.3Q74.1 57.9 74.1 67Q74.1 77 69.2 84.9Q64.3 92.7 55.4 97.1Q46.6 101.6 34.6 101.6Z",
    "M37.4 101.6Q26.9 101.6 18.4 96.9Q9.9 92.1 4.9 84.2Q0 76.3 0 66.4Q0 53.6 9 40.4L37.4 -0.9H62.7L38.4 32.9Q39.9 32.7 41.3 32.7Q50.7 32.7 58.2 37.1Q65.7 41.4 70.3 48.9Q74.9 56.4 74.9 66.1Q74.9 76 69.9 84.1Q64.9 92.1 56.4 96.9Q48 101.6 37.4 101.6ZM37.4 82Q41.9 82 45.4 79.9Q49 77.7 51 74Q53 70.3 53 65.6Q53 61 51 57.4Q49 53.7 45.4 51.6Q41.9 49.6 37.4 49.6Q32.9 49.6 29.4 51.6Q25.9 53.7 23.9 57.4Q21.9 61 21.9 65.6Q21.9 70.3 23.9 74Q25.9 77.7 29.4 79.9Q32.9 82 37.4 82Z",
    "M13.4 100 45.1 18.1H0V-0.9H69.6V11.7L36.6 100Z",
    "M36 101.6Q25.1 101.6 17.1 97.7Q9 93.9 4.5 87.1Q0 80.4 0 71.9Q0 64.7 2.8 59Q5.6 53.3 10.6 49.4Q12.9 47.7 15.6 46.4Q13.7 45.3 12.3 44Q8.3 40.4 6.1 35.4Q4 30.4 4 25Q4 17 8.1 10.8Q12.1 4.6 19.4 1Q26.7 -2.6 36 -2.6Q45.4 -2.6 52.6 1Q59.9 4.6 63.9 10.8Q68 17 68 25Q68 30.4 65.9 35.4Q63.9 40.4 59.9 44Q58.3 45.3 56.4 46.4Q59.1 47.7 61.4 49.4Q66.6 53.3 69.3 59Q72 64.7 72 71.9Q72 80.4 67.6 87.1Q63.1 93.9 55.1 97.7Q47 101.6 36 101.6ZM36 82.4Q40.3 82.4 43.6 80.6Q46.9 78.9 48.8 75.7Q50.7 72.6 50.7 68.7Q50.7 64.7 48.8 61.6Q46.9 58.6 43.6 56.8Q40.3 55 36 55Q31.7 55 28.4 56.8Q25.1 58.6 23.3 61.6Q21.4 64.7 21.4 68.7Q21.4 72.6 23.3 75.7Q25.1 78.9 28.4 80.6Q31.7 82.4 36 82.4ZM36 38.7Q41 38.7 44.2 35.5Q47.4 32.3 47.4 27.4Q47.4 22.4 44.2 19.2Q41 16 36 16Q31.1 16 27.9 19.1Q24.6 22.3 24.6 27.3Q24.6 32.1 27.9 35.4Q31.1 38.7 36 38.7Z",
    "M12 100 36.3 66.3Q35 66.3 33.4 66.3Q24.3 66.3 16.6 61.9Q9 57.6 4.5 50.1Q0 42.6 0 33Q0 23 5 15Q10 7 18.4 2.3Q26.9 -2.4 37.4 -2.4Q48 -2.4 56.4 2.2Q64.9 6.9 69.8 14.8Q74.7 22.7 74.7 32.7Q74.7 45.6 65.9 58.6L37.4 100ZM37.4 49.6Q41.9 49.6 45.4 47.4Q49 45.3 51 41.6Q53 38 53 33.4Q53 28.7 51 25Q49 21.3 45.4 19.2Q41.9 17.1 37.4 17.1Q32.9 17.1 29.4 19.2Q25.9 21.3 23.8 25Q21.7 28.7 21.7 33.4Q21.7 38 23.8 41.6Q25.9 45.3 29.4 47.4Q33 49.6 37.4 49.6Z"
  ];
  function rank(container, n) {
    const shape = (digit, x) => '<path transform="translate(' + x + ' 5)" d="' + digits[digit] + '"/>';
    // Le cadre coupe le chiffre au bord de l'affiche, comme s'il passait derrière. Il garde de la
    // marge en haut et en bas : les chiffres ronds débordent de la hauteur des capitales.
    element(container, "b").innerHTML = '<svg viewBox="0 0 ' + (n === 10 ? 79.1 : 53.6) + ' 110">' +
      (n === 10 ? shape(1, 1) + shape(0, 47) : shape(n, n === 1 ? 17 : 1)) + "</svg>";
  }

  function face(el, icon, label) {
    el.innerHTML = '<svg viewBox="0 0 24 24">' + icons[icon] + "</svg>";
    if (label) el.appendChild(document.createTextNode(label));
    return el;
  }

  // « Reprendre » : le déjà-vu fait le tour du triangle. Ni barre ni minutes à lire à côté du bouton.
  function resumeFace(el, label, percent) {
    face(el, "play", label);
    const turn = 2 * Math.PI * 10.4;
    el.firstChild.setAttribute("class", "ring");
    el.firstChild.innerHTML = '<circle cx="12" cy="12" r="10.4"/><circle class="done" cx="12" cy="12" r="10.4" transform="rotate(-90 12 12)" stroke-dasharray="' +
      (turn * Math.max(4, percent) / 100).toFixed(1) + " " + turn.toFixed(1) + '"/><path d="M9.6 7.7v8.6l6.9-4.3z" fill="currentColor" stroke="none"/>';
  }

  function action(icon, label, run) {
    return face(button(actions, "", run), icon, label);
  }

  // Un déplacement bref, confié au compositeur : ni mise en page, ni image relue. Rien pendant un
  // appui maintenu, ni quand la TV demande moins d'animations.
  const still = !!window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches;
  function glide(el, x, y, faded) {
    if (still || !el.animate) return;
    const rest = el.style.transform === "" ? "" : " " + el.style.transform;
    el.animate([
      { transform: "translate(" + x + "vw," + y + "vw)" + rest, opacity: faded ? 0 : 1 },
      { transform: "translate(0,0)" + rest, opacity: 1 }
    ], { duration: 190, easing: "cubic-bezier(.2,.7,.2,1)" });
  }

  const plural = (n, one, many) => n + " " + (n === 1 || (!n && locale === "fr") ? one : many);

  // ── Connexion, démarrage, erreurs ──────────────────────────────────────────

  function clear() {
    [turnTimer, artTimer, nameTimer, searchTimer, tileTimer, imageTimer, previewTimer].forEach(clearTimeout);
    library = saved = wanted = returnTo = detail = lastFocus = pad = shelves = genres = serial = paintPlay = null;
    bannerVersion++;
    banners.clear();
    tiles.clear();
    tileQueue = [];
    logos.clear();
    rows = [];
    spotlight = [];
    ongoing = [];
    asked = [];
    list = [];
    mode = "";
    $("#peek").textContent = rails.textContent = panel.textContent = account.textContent = status.textContent = "";
    $("#peek").tvRow = null;
    main.hidden = account.hidden = nav.hidden = panel.hidden = scene.hidden = form.hidden = true;
  }

  function stopLibrary() {
    clearInterval(libraryTimer);
    clearTimeout(catchTimer);
    libraryTimer = libraryVersion = null;
    libraryGeneration++;
  }

  function login() {
    stopLibrary();
    clear();
    document.body.className = "login";
    form.hidden = false;
    $("#cancelProfile").hidden = !adding;
    form.reset();
    reveal(false);
    $("#note").textContent = "";
    slides();
    form.elements[0].focus();
  }

  /**
   * Les images du catalogue derrière la connexion, l'une après l'autre. Le serveur n'en donne aucune
   * sans session (§199 : la page est publique). La TV garde donc celles de la dernière séance ouverte
   * ici, et ne montre que ce qu'elle a déjà affiché. Au tout premier lancement : l'image choisie par
   * l'administrateur, sinon la salle de cinéma.
   */
  let slideTimer, wallTimer;
  function wall(mode, action) {
    return new Promise((resolve, reject) => {
      const open = indexedDB.open("cine-tv", 1);
      open.onupgradeneeded = () => open.result.createObjectStore("art");
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const asked = action(open.result.transaction("art", mode).objectStore("art"));
        asked.onsuccess = () => { open.result.close(); resolve(asked.result); };
        asked.onerror = () => { open.result.close(); reject(asked.error); };
      };
    });
  }
  const readWall = () => wall("readonly", store => store.get("login")).then(kept => kept || []).catch(() => []);

  // Quatre films et quatre séries, alternés. TMDB s'ouvre sans session : son adresse suffit. Les
  // fonds de Jellyfin en demandent une : l'image elle-même est gardée, environ 100 Ko chacune.
  async function keepWall() {
    if (!shelves) return;
    // Jamais pendant un film : le réseau est à lui.
    if (session) { wallTimer = setTimeout(keepWall, 60000); return; }
    const pools = shelves.slice(0, 2).map(half => half.top.concat(half.recent).filter(item => item.backdropUrl));
    const picks = [], kept = await readWall(), next = [];
    for (let i = 0; i < 4; i++) pools.forEach(pool => { if (pool[i]) picks.push(picture(pool[i], "backdrop")); });
    for (const url of picks) {
      const known = kept.find(entry => entry.url === url);
      if (known || !url.startsWith("/")) { next.push(known || { url }); continue; }
      const response = await fetch(url, { credentials: "same-origin" }).catch(() => null);
      if (response && response.status === 200) next.push({ url, blob: await response.blob() });
    }
    // Déconnecté entre-temps : la liste précédente reste.
    if (shelves && next.length) wall("readwrite", store => store.put(next, "login")).catch(() => {});
  }

  async function slides() {
    endSlides();
    const kept = await readWall(), images = kept.length ? kept : [{ url: "/api/login-background" }];
    let at = Math.floor(Math.random() * images.length), missed = 0;
    const turn = () => {
      if (document.body.className !== "login" || missed >= images.length) return;
      const front = $("#art .on"), back = $("#art img:not(.on)");
      const entry = images[at++ % images.length], src = entry.blob ? URL.createObjectURL(entry.blob) : entry.url;
      const settle = done => () => { if (entry.blob) URL.revokeObjectURL(src); done(); };
      back.onload = settle(() => {
        missed = 0;
        $("#art").className = "photo";
        back.className = "on";
        if (front) front.className = "";
        if (images.length > 1) slideTimer = setTimeout(turn, 8000);
      });
      back.onerror = settle(() => { missed++; turn(); });
      back.src = src;
    };
    turn();
  }

  // Connecté : les images rendent leur mémoire.
  function endSlides() {
    clearTimeout(slideTimer);
    $("#art").className = "";
    document.querySelectorAll("#art img").forEach(img => {
      img.onload = img.onerror = null;
      img.className = "";
      img.removeAttribute("src");
    });
  }

  function offline(message) {
    clear();
    document.body.className = "offline";
    mode = "offline";
    panel.className = "notice";
    panel.hidden = false;
    element(panel, "h1", T("Laterna ne répond pas"));
    element(panel, "p", message === T("Le serveur ne répond pas.") ? T("Vérifiez la connexion de la TV et que le serveur est allumé.") : message);
    button(panel, T("Réessayer"), () => { splash(); return chooseProfile(); }).focus();
  }

  function splash() {
    form.hidden = panel.hidden = true;
    mode = "";
    endSlides();
    document.body.className = "start";
  }

  // Dans le formulaire, le message reste sous les champs qu'il concerne.
  function say(text) {
    (form.hidden ? status : $("#note")).textContent = text;
  }

  async function run(action) {
    if (busy) return;
    const task = {};
    busy = task;
    say("");
    const timer = setTimeout(() => { if (busy === task && $("aside").hidden) say(form.hidden ? T("Chargement…") : T("Connexion…")); }, 350);
    try {
      await action();
      if (busy === task) say("");
    } catch (error) {
      if (busy !== task) return;
      if (error.code === 401 && form.hidden) login();
      else if (!library && form.hidden) offline(error.message);
      else say(error.message);
    } finally {
      clearTimeout(timer);
      if (busy === task) busy = null;
      if (opening === task) opening = null;
    }
  }

  // ── Images et textes d'un titre ────────────────────────────────────────────

  const tmdbSize = (url, size) => url.replace(/^(https:\/\/image\.tmdb\.org\/t\/p\/)\w+\//, "$1" + size + "/");

  function picture(item, kind) {
    // Un titre hors de la bibliothèque n'a pas d'image chez Jellyfin. Son affiche tient la place du fond.
    if (item.remote || item.absent) {
      if (kind === "poster" || !item.backdropUrl) return kind === "backdrop" ? "" : tmdbSize(item.posterUrl || "", "w342");
      return tmdbSize(item.backdropUrl, kind === "tile" ? "w780" : "w1280");
    }
    // La vignette d'un épisode porte l'empreinte de son image. Sans elle, le navigateur gardait l'ancienne un jour
    // ou plus : La casa de papel, réidentifiée, montrait encore les images de la version coréenne (28/12/2026).
    if (item.thumbnailUrl && (kind === "thumb" || kind === "tile")) return item.thumbnailUrl + "&kind=" + kind;
    const url = kind === "poster" ? item.posterUrl : item.backdropUrl;
    if (url && kind === "thumb" && url.startsWith("/api/jellyfin/image?")) {
      return url.replace("kind=backdrop", "kind=backdrop-small");
    }
    if (url) return tmdbSize(url, kind === "poster" ? "w342" : kind === "thumb" ? "w300" : kind === "tile" ? "w780" : "w1280");
    if (kind === "tile" && item.jellyfinItemId) kind = "backdrop";
    return "/api/jellyfin/image?kind=" + kind + "&itemId=" + encodeURIComponent(item.jellyfinItemId || item.id);
  }

  function image(container, item, kind) {
    const img = container.querySelector("img") || container.insertBefore(document.createElement("img"), container.firstChild);
    const src = picture(item, kind);
    if (img.getAttribute("src") === src) return;
    img.alt = "";
    img.decoding = "async";
    img.style.visibility = src ? "" : "hidden";
    img.onerror = () => { img.style.visibility = "hidden"; };
    if (src) img.src = src;
  }

  // Réutiliser le nœud décodé, y compris sur les TV qui rechargent une URL déjà vue.
  // Deux chargements spéculatifs à la fois, sans accumuler les rangées traversées.
  const tiles = new Map();
  let tileQueue = [], tileLoads = 0;
  function pumpTiles() {
    if (session || mode || detail || document.hidden) return;
    while (tileLoads < 2 && tileQueue.length) {
      const url = tileQueue.shift();
      if (tiles.has(url)) continue;
      tileLoads++;
      loadTile(url, () => { tileLoads--; pumpTiles(); });
    }
  }

  function loadTile(url, done) {
    const img = new Image();
    img.alt = "";
    img.decoding = "async";
    img.onload = img.onerror = () => {
      img.onload = img.onerror = null;
      if (!img.naturalWidth && tiles.get(url) === img) tiles.delete(url);
      if (done) done();
    };
    tiles.set(url, img);
    if (tiles.size > 9) tiles.delete(tiles.keys().next().value);
    img.src = url;
    if (img.decode) img.decode().catch(() => {});
    return img;
  }

  function warmTiles(items) {
    tileQueue = items.filter(item => item && (item.backdropUrl || !item.remote && !item.absent))
      .map(item => picture(item, "tile")).filter(Boolean);
    pumpTiles();
  }

  function paintTile(card, item) {
    const url = picture(item, "tile");
    if (!url) return;
    const img = tiles.get(url) || loadTile(url);
    tiles.delete(url);
    tiles.set(url, img);
    // Garder l'affiche tant que le fond manque. Une réponse tardive ne doit jamais
    // remettre un fond horizontal sur une carte redevenue verticale.
    const show = () => {
      if (!card.classList.contains("selected") || card.tvTile !== img || !img.naturalWidth) return;
      const previous = card.querySelector("img:not(.logo)");
      if (previous === img) return;
      if (previous) card.replaceChild(img, previous);
      else card.insertBefore(img, card.firstChild);
    };
    if (card.tvTile === img) return;
    card.tvTile = img;
    if (img.complete) show();
    else img.addEventListener("load", show, { once: true });
  }

  // Les logos des titres voisins, chargés d'avance : la sélection qui arrive montre le sien tout de suite.
  // Demandés à l'arrêt seulement, et quelques-uns à la fois ; les plus anciens sont relâchés.
  const logos = new Map();
  function warmLogos(items) {
    items.forEach(item => {
      const url = item && !item.logoMissing && item.logoUrl;
      if (!url || logos.has(url)) return;
      const logo = new Image();
      logo.onerror = () => { item.logoMissing = true; logos.delete(url); };
      logo.src = url;
      logos.set(url, logo);
      if (logos.size > 60) logos.delete(logos.keys().next().value);
    });
  }
  const logoReady = item => { const logo = logos.get(item.logoUrl); return !!logo && logo.complete && logo.naturalWidth > 0; };

  // Le bandeau est deux fois plus large que l'image : à sa gauche, l'image continue en miroir, floue et voilée.
  // Un aplat, même teinté, laissait voir où elle commence, surtout sur un fond clair. Flou par agrandissements
  // successifs d'une vignette de seize points : le filtre CSS, lui, coûterait à chaque image sur la TV.
  const haze = $("#haze"), specks = [16, 48].map(width => {
    const speck = document.createElement("canvas");
    speck.width = width;
    speck.height = Math.round(width * .4);
    return speck;
  });
  function hazeOf(img) {
    const pens = specks.concat(haze).map(speck => speck.getContext("2d")), first = specks[0];
    // La part du bandeau que l'image couvre. À gauche, un peu moins de sa moitié se reflète : au-delà, on devinait un visage.
    const wide = first.width * .61, left = first.width - wide;
    pens.forEach(pen => { pen.imageSmoothingQuality = "high"; });
    pens[0].drawImage(img, left, 0, wide, first.height);
    pens[0].save();
    pens[0].translate(left, 0);
    pens[0].scale(-1, 1);
    pens[0].drawImage(img, 0, 0, img.naturalWidth * .45, img.naturalHeight, 0, 0, left, first.height);
    pens[0].restore();
    for (let i = 1; i < pens.length; i++) pens[i].drawImage(specks[i - 1], 0, 0, pens[i].canvas.width, pens[i].canvas.height);
    // Le voile le plus léger qui laisse lire du texte blanc sur un fond de neige.
    const pen = pens[pens.length - 1], shade = pen.createLinearGradient(0, 0, haze.width, 0);
    shade.addColorStop(0, "rgba(8,9,13,.6)");
    shade.addColorStop(1, "rgba(8,9,13,.32)");
    pen.fillStyle = shade;
    pen.fillRect(0, 0, haze.width, haze.height);
  }

  function duration(minutes) {
    if (locale === "en") return (minutes < 60 ? "" : Math.floor(minutes / 60) + "h ") + minutes % 60 + "m";
    if (locale === "de" || locale === "es") {
      const hour = locale === "de" ? " Std." : " h";
      const min = locale === "de" ? " Min." : " min";
      return minutes < 60 ? minutes + min : Math.floor(minutes / 60) + hour + (minutes % 60 ? " " + minutes % 60 + min : "");
    }
    return minutes < 60 ? minutes + " min" : Math.floor(minutes / 60) + " h " + String(minutes % 60).padStart(2, "0");
  }

  function remaining(item) {
    const left = Math.ceil((item.runtimeTicks - item.positionTicks) / ticks / 60);
    return item.positionTicks && left > 0 ? T("Reste {}").replace("{}", duration(left)) : "";
  }

  function progressOf(item) {
    return item.positionTicks && item.runtimeTicks ? Math.min(100, 100 * item.positionTicks / item.runtimeTicks) : 0;
  }

  // Le vu en or, le reste en gris. Rien sous un titre pas commencé.
  function fillBar(bar, item) {
    const done = progressOf(item);
    bar.hidden = !done;
    bar.style.background = "linear-gradient(90deg,#ffc044 " + done + "%,rgba(255,255,255,.38) " + done + "%)";
  }

  function kindOf(item) {
    return item.type === "series" || (item.sonarrId && !item.radarrId) ? "series" : "movie";
  }

  function keyOf(item) {
    return kindOf(item) + ":" + item.tmdbId;
  }

  // Ce qu'on lit. Une entrée de « Reprendre » porte l'identifiant de l'épisode, pas celui de sa série.
  const playId = item => item.id || item.jellyfinItemId;
  // Ce qui suit une carte d'un rafraîchissement à l'autre : la série, même quand l'épisode change.
  const cardId = item => item.seriesId || playId(item) || keyOf(item);

  // Ce que le titre a de neuf. Son rang ne s'écrit pas : la rangée Top 10 le montre déjà.
  const callout = item => item.note || arrivals[item.arrival] || "";

  // Une série se mesure en saisons, un film en minutes.
  function length(item) {
    return kindOf(item) === "series" ? item.seasons && plural(item.seasons, T("saison"), T("saisons")) : item.runtimeMinutes && duration(item.runtimeMinutes);
  }

  /**
   * Les pastilles du site (§8), écrites par le serveur : la qualité du fichier, telle quelle. Ce qui
   * arrive vraiment à l'écran se lit dans le lecteur (`served`). Le bandeau et les tuiles ne gardent
   * que ce qui donne envie.
   */
  function promise(item, short) {
    const labels = item.quality || [];
    return short ? labels.filter(label => /^(4K|HDR|Dolby Vision)$/.test(label)) : labels;
  }

  function badges(container, labels) {
    if (!labels.length) return;
    const box = element(container, "span");
    box.className = "quality";
    labels.forEach(label => {
      element(box, "u", label).className = { "4K": "metal", HDR: "spectrum", "Dolby Vision": "word", "Full HD": "outline" }[label] || "low";
    });
  }

  // ── Bibliothèque et rangées ────────────────────────────────────────────────

  async function load() {
    const failed = error => ({ error });
    // Le seul flux qui sort de la maison (TMDB) : lent, il n'arrête pas l'accueil et arrive après coup.
    let late = false;
    const trends = api("/api/player/discover?top10=1").catch(() => null).then(data => { if (late && data && data.top10) catchUp(); return data; });
    const patience = new Promise(resolve => setTimeout(() => { late = true; resolve(null); }, 2500));
    const [movies, series, resume, nextUp, watchlist, discover] = await Promise.all([
      api("/api/cinema/movies?view=tv").catch(failed),
      api("/api/cinema/series?view=tv").catch(failed),
      api("/api/jellyfin/resume").catch(() => null),
      api("/api/cinema/next-up").catch(() => null),
      api("/api/watchlist").catch(() => null),
      Promise.race([trends, patience])
    ]);
    // Une moitié de bibliothèque vaut mieux qu'un écran d'erreur, sauf séance expirée.
    [movies, series].forEach(data => { if (data.error && (data.error.code === 401 || (movies.error && series.error))) throw data.error; });
    library = [movies.items || [], series.items || []];
    byId = [new Map(), new Map()];
    byKey = new Map();
    byJellyfin = new Map();
    library.forEach((items, index) => items.forEach(item => {
      byId[index].set(index ? item.sonarrId : item.radarrId, item);
      if (item.tmdbId) byKey.set(keyOf(item), item);
      byJellyfin.set(item.jellyfinItemId, item);
    }));
    ranks = new Map();
    // Les tendances du jour, qu'on ait le titre ou non (§TV-214) : celui qu'on a garde sa fiche. Le compte ne
    // les a pas choisies (Compte → Interface, sur le site), ou introuvables : le classement de la bibliothèque.
    trending = !!(discover && discover.top10);
    shelves = [movies, series].map((data, index) => {
      const pick = ids => (ids || []).map(id => byId[index].get(id)).filter(Boolean);
      const top = !trending ? pick(data.top10)
        : discover.top10[index ? "series" : "movies"].map(entry => byKey.get(entry.type + ":" + entry.tmdbId) || reference(entry));
      top.forEach((item, i) => ranks.set(item, i + 1));
      return { top, recent: pick(data.recentlyAdded), spotlight: pick(data.spotlight).concat(library[index].slice(0, 8)) };
    });
    genres = null;
    loadedAt = Date.now();
    readFeeds(resume, nextUp, watchlist);
    clearTimeout(wallTimer);
    wallTimer = setTimeout(keepWall, 5000);
    watchLibrary();
  }

  // Même version que le site (§211). Un seul contrôle en vol, jamais pendant la lecture ni en veille.
  let libraryTimer, libraryVersion, catchTimer, checkingLibrary = false, libraryGeneration = 0;
  async function checkLibrary() {
    if (checkingLibrary || session || document.hidden || !libraryTimer) return;
    const generation = libraryGeneration;
    checkingLibrary = true;
    try {
      const data = await api("/api/maintenance");
      if (generation !== libraryGeneration || !data.library) return;
      const changed = libraryVersion && libraryVersion !== data.library;
      libraryVersion = data.library;
      if (changed) catchUp();
    } catch (_) { /* Le prochain contrôle réessaiera. */ }
    finally { checkingLibrary = false; }
  }
  function watchLibrary() {
    if (libraryTimer) return;
    libraryTimer = setInterval(checkLibrary, 15000);
    checkLibrary();
  }
  function catchUp() {
    clearTimeout(catchTimer);
    if (!libraryTimer) return;
    if (!library || session || busy || mode || detail || document.hidden) { catchTimer = setTimeout(catchUp, 3000); return; }
    load().then(() => { settle(); if (page === 4) refreshRequests(); }).catch(() => {});
  }

  // « S01E04 » côté serveur, « S1 E4 » partout sur la TV.
  const shortCode = text => (text || "").replace(/^S0*(\d+)E0*(\d+)/, "S$1 E$2");

  /**
   * « Reprendre » : le dernier lu d'abord, films et épisodes mêlés (DECISIONS §33). Les épisodes
   * viennent d'« À suivre », un par série, le suivant compris. Sans réponse, ceux déjà commencés.
   */
  function readFeeds(resume, nextUp, watchlist) {
    feedsAt = Date.now();
    if (resume) {
      const entries = resume.items.filter(entry => entry.type !== "Episode").map(entry => {
        const match = byJellyfin.get(entry.id);
        if (match) {
          match.positionTicks = entry.positionTicks;
          match.runtimeTicks = entry.runtimeTicks;
        }
        return Object.assign({ title: entry.name }, match, {
          id: entry.id, positionTicks: entry.positionTicks, runtimeTicks: entry.runtimeTicks, at: entry.lastPlayedAt
        });
      });
      const started = resume.items.filter(entry => entry.type === "Episode");
      const names = new Map(started.map(entry => [entry.id, shortCode(entry.subtitle)]));
      const episode = (series, seriesId, fields) => Object.assign({}, series, {
        type: "series", jellyfinItemId: undefined, seriesId: seriesId || (series && series.jellyfinItemId), arrival: undefined
      }, fields);
      if (nextUp) nextUp.items.forEach(entry => {
        const code = "S" + entry.seasonNumber + " E" + entry.episodeNumber;
        const source = started.find(other => other.id === entry.jellyfinItemId);
        entries.push(episode(byId[1].get(entry.sonarrId), source && source.seriesId, {
          title: entry.title, id: entry.jellyfinItemId, code, subtitle: names.get(entry.jellyfinItemId) || code,
          positionTicks: entry.resumeTicks || 0, runtimeTicks: entry.runtimeTicks, at: entry.lastPlayedAt
        }));
      });
      else started.forEach(entry => {
        const subtitle = names.get(entry.id);
        if (entry.seriesId && entries.some(other => other.seriesId === entry.seriesId)) return;
        entries.push(episode(byJellyfin.get(entry.seriesId), entry.seriesId, {
          title: entry.name, id: entry.id, code: subtitle.split(" · ")[0], subtitle,
          positionTicks: entry.positionTicks, runtimeTicks: entry.runtimeTicks, at: entry.lastPlayedAt
        }));
      });
      const time = entry => Date.parse(entry.at) || 0;
      // Le tri de Chromium 63 n'est pas stable : l'ordre d'arrivée départage.
      ongoing = entries.map((entry, i) => ({ entry, i })).sort((a, b) => time(b.entry) - time(a.entry) || a.i - b.i).map(x => x.entry);
    }
    if (watchlist) {
      wanted = watchlist.items.map(entry => byKey.get(entry.mediaType + ":" + entry.tmdbId) || reference(entry));
      saved = new Set(watchlist.items.map(entry => entry.mediaType + ":" + entry.tmdbId));
    }
    dirty = true;
  }

  // Après une lecture ou une longue veille, sans rien bloquer. L'écran ne bouge que si une réponse diffère.
  async function refreshFeeds() {
    const [resume, nextUp, watchlist] = await Promise.all([
      api("/api/jellyfin/resume").catch(() => null), api("/api/cinema/next-up").catch(() => null), api("/api/watchlist").catch(() => null)
    ]);
    if (!library || session) return;
    readFeeds(resume, nextUp, watchlist);
    settle();
  }

  async function refreshRequests() {
    const data = await api("/api/player/requests").catch(() => null);
    if (!data || !library) return;
    asked = data.requests.filter(entry => entry.tmdbId).map(entry =>
      Object.assign({}, byKey.get(entry.type + ":" + entry.tmdbId) || reference(entry), { note: states[entry.state], arrival: undefined }));
    dirty = true;
    settle();
  }

  // Refait les rangées sous les yeux de qui regarde l'accueil, sans lui prendre la sélection.
  function settle() {
    if (session || mode || detail || main.hidden) return;
    refreshRows();
    if (page !== 1 && !rows.length) return home();
    drawRows(false, true);
    if (paintPlay && rowIndex < 0) paintPlay();
  }

  const mix = (a, b) => {
    const mixed = [];
    for (let i = 0; i < Math.max(a.length, b.length); i++) mixed.push(a[i], b[i]);
    return mixed.filter(Boolean);
  };

  function genreRows(index) {
    // Triés une fois par page : parcourir cinq mille titres à chaque retour se sentirait.
    const place = shelves[index] || (shelves[index] = {});
    if (place.genres) return place.genres;
    const items = index === 2 ? mix(library[0], library[1]) : library[index];
    const groups = new Map();
    items.forEach(item => (item.genres || []).forEach(name => {
      const group = groups.get(name);
      if (group) group.push(item);
      else groups.set(name, [item]);
    }));
    return place.genres = Array.from(groups).filter(([, group]) => group.length > 3)
      .sort((a, b) => b[1].length - a[1].length).slice(0, 6).map(([title, group]) => ({ title, items: group.slice(0, 60), size: 8 }));
  }

  function buildRows() {
    const before = rows;
    // La même rangée garde son objet : ses affiches restent en place, déjà décodées.
    const shelf = (title, items, style) => {
      const old = before.find(row => row.title === title);
      const same = old && old.items.length === items.length &&
        items.every((item, i) => item === old.items[i] || (style === "wide" && playId(item) === playId(old.items[i]) && item.positionTicks === old.items[i].positionTicks));
      return same ? old : { title, items, style, size: style === "wide" ? 5 : 8 };
    };
    const [movies, series] = shelves;
    const resume = keep => shelf(T("Reprendre la lecture"), ongoing.filter(keep), "wide");
    const mine = () => shelf(T("Ma liste"), wanted || []);
    if (page === 1) rows = [
      resume(() => true),
      shelf(trending ? T("Top 10 des films tendance du jour") : T("Top 10 des films aujourd’hui"), movies.top, "ranked"),
      shelf(trending ? T("Top 10 des séries tendance du jour") : T("Top 10 des séries aujourd’hui"), series.top, "ranked"),
      shelf(T("Ajouts récents"), mix(movies.recent, series.recent)),
      mine()
    ].concat(genreRows(2));
    else if (page === 4) rows = [resume(() => true), mine(), shelf(T("Mes demandes"), asked)];
    else {
      const index = page - 2, shelfOf = shelves[index];
      // Dans une bibliothèque, l'accès à tous les titres passe en premier.
      rows = [
        shelf(index ? T("Toutes les séries") : T("Tous les films"), library[index]),
        resume(entry => (kindOf(entry) === "series") === !!index),
        shelf(trending ? T("Top 10 tendances du jour") : T("Top 10 aujourd’hui"), shelfOf.top, "ranked"),
        shelf(T("Ajouts récents"), shelfOf.recent)
      ].concat(genreRows(index));
    }
    rows = rows.filter(row => row.items.length);
    dirty = false;
  }

  function refreshRows() {
    const row = rows[rowIndex], item = row && row.items[column];
    buildRows();
    if (!row) return;
    const at = rows.findIndex(other => other.title === row.title);
    if (at < 0) {
      rowIndex = Math.min(rowIndex, rows.length - 1);
      column = 0;
      return;
    }
    rowIndex = at;
    const place = rows[at].items.findIndex(other => cardId(other) === cardId(item));
    column = place >= 0 ? place : Math.min(column, rows[at].items.length - 1);
  }

  function openTab(target) {
    page = target;
    if (mode) shut();
    rows = [];
    // Seul l'accueil a un bandeau : ailleurs, les rangées occupent toute la page.
    spotlight = target === 1 ? Array.from(new Set(mix(shelves[0].spotlight, shelves[1].spotlight))).slice(0, 8) : [];
    buildRows();
    heroIndex = column = 0;
    rowIndex = -1;
    main.hidden = false;
    markNav();
    home();
    if (target === 4) refreshRequests();
    if (Date.now() - feedsAt > 60000) refreshFeeds();
  }

  // ── Bandeau et fiche ───────────────────────────────────────────────────────

  // Dans la fiche seulement, une description trop longue finit par « … voir plus » : la sélection peut s'y poser, OK l'ouvre en entier.
  const story = $("#copy p");
  let told;
  function tell() {
    const text = told && told.overview || "";
    story.textContent = text;
    const room = story.clientHeight, full = story.scrollHeight, long = !!told && !!detail && room > 0 && full > room + 2;
    if (long) {
      const words = text.split(/\s+/), cut = document.createTextNode("");
      story.textContent = "";
      story.appendChild(cut);
      element(story, "b", T("voir plus"));
      // Le premier essai vise la bonne longueur : quelques mots à retirer, donc peu de mises en page.
      let n = Math.min(words.length - 1, Math.ceil(words.length * room / full));
      do cut.data = words.slice(0, n).join(" ").replace(/[\s.,;:!?…-]+$/, "") + "… ";
      while (story.scrollHeight > room + 2 && --n > 0);
    }
    if (long) story.tabIndex = -1; else story.removeAttribute("tabindex");
    story.tvLong = long;
  }
  story.onclick = () => {
    if (!story.tvLong) return;
    const item = told;
    overlay("story");
    // L'image reste derrière, assombrie.
    main.hidden = false;
    scene.hidden = !scene.naturalWidth;
    document.body.className = "detail overlay reading";
    const page = element(panel, "div");
    page.tabIndex = -1;
    page.onclick = closePanel;
    element(page, "h1", item.title);
    element(page, "span", item.overview);
    page.focus();
    glide(page, 0, 1.2, true);
  };

  // Conserver les nœuds décodés : sur Tizen, réaffecter la même URL peut relancer
  // le chargement. Le carrousel et les fiches partagent les mêmes images.
  const banners = new Map();
  let bannerVersion = 0, hazed;
  function bannerImage(item) {
    const art = picture(item, "backdrop"), poster = picture(item, "poster");
    const key = art || poster;
    if (banners.has(key)) {
      const known = banners.get(key);
      banners.delete(key);
      banners.set(key, known);
      return known;
    }
    const entry = {};
    const load = url => new Promise(resolve => {
      const img = new Image();
      img.alt = "";
      img.onload = async () => {
        if (img.decode) await img.decode().catch(() => {});
        resolve(img.naturalWidth ? img : null);
      };
      img.onerror = () => resolve(null);
      img.src = url;
    });
    entry.ready = (async () => {
      let img = art && await load(art);
      if (!img && poster && poster !== art) {
        img = await load(poster);
        if (img) img.style.objectFit = "contain";
      }
      entry.img = img;
      if (!img && banners.get(key) === entry) banners.delete(key);
      return img;
    })();
    banners.set(key, entry);
    if (banners.size > 4) banners.delete(banners.keys().next().value);
    return entry;
  }

  function showBanner(item) {
    const version = ++bannerVersion;
    if (!item) { scene.hidden = true; return; }
    const entry = bannerImage(item);
    const show = img => {
      if (version !== bannerVersion || !library) return;
      if (!img) { scene.hidden = true; return; }
      if (img !== scene) {
        scene.parentNode.replaceChild(img, scene);
        scene.removeAttribute("id");
        scene = img;
        scene.id = "scene";
      }
      scene.hidden = !!mode && mode !== "story";
      if (hazed !== img) hazeOf(hazed = img);
    };
    if (entry.img) show(entry.img);
    else entry.ready.then(show);
  }

  function hero(item) {
    asking = false;
    paintPlay = null;
    clearTimeout(previewTimer);
    const logo = $("#name img"), title = $("#name h1"), meta = $("#meta");
    title.textContent = item ? item.title : page === 4 ? T("Rien ici pour l’instant") : T("Aucun titre disponible");
    title.className = title.textContent.length > 28 ? "long" : "";
    // Le titre écrit ne passe pas à l'écran avant son logo : la place reste vide, et il n'arrive que si
    // le logo manque ou tarde. Un logo déjà chargé reste en place.
    clearTimeout(nameTimer);
    const awaited = item && item.logoUrl && !item.logoMissing;
    logo.onload = logo.onerror = null;
    if (awaited && logoReady(item) && logo.getAttribute("src") !== item.logoUrl) logo.src = item.logoUrl;
    const there = awaited && logo.getAttribute("src") === item.logoUrl && logo.naturalWidth;
    const write = () => { title.style.visibility = ""; };
    logo.hidden = !there;
    title.style.display = there ? "none" : "";
    title.style.visibility = awaited ? "hidden" : "";
    if (awaited && !there) nameTimer = setTimeout(write, 1500);
    meta.textContent = actions.textContent = $("#dots").textContent = "";
    told = item;
    tell();
    if (!item && page === 4) story.textContent = T("Vos lectures en cours, votre liste et vos demandes se retrouveront sur cette page.");
    clearTimeout(artTimer);
    showBanner(item);
    if (!item) return;
    artTimer = setTimeout(() => {
      if (awaited && !there) {
        logo.onload = () => { clearTimeout(nameTimer); logo.hidden = false; title.style.display = "none"; };
        logo.onerror = () => { clearTimeout(nameTimer); item.logoMissing = true; write(); };
        logo.src = item.logoUrl;
      }
      // Les voisins du bandeau, et les premiers de la rangée du dessous.
      if (item === spotlight[heroIndex] && !detail) {
        const n = spotlight.length;
        const neighbors = [spotlight[(heroIndex + 1) % n], spotlight[(heroIndex + n - 1) % n], spotlight[(heroIndex + 2) % n]];
        warmLogos(neighbors.concat(rows[0] ? rows[0].items.slice(0, 3) : []));
        const version = bannerVersion;
        (async () => {
          for (const neighbor of neighbors) {
            if (version !== bannerVersion || rowIndex >= 0 || mode || session || document.hidden) return;
            await bannerImage(neighbor).ready;
          }
        })();
      }
    }, 90);
    const special = item.absent
      ? item.downloading != null ? T("Téléchargement ") + Math.round(item.downloading * 100) + T(" %") : states[item.requestState]
      : callout(item);
    if (special) element(meta, "em", special);
    if (item.year) element(meta, "span", item.year);
    if (item.imdbRating) {
      const rating = element(meta, "b");
      element(rating, "i", "IMDb");
      rating.appendChild(document.createTextNode(" " + String(item.imdbRating).replace(/[.,]/, locale === "en" ? "." : ",")));
    }
    const size = length(item);
    if (size) element(meta, "span", size);
    badges(meta, promise(item, !detail));
    if (item.genres && item.genres.length) element(meta, "span", item.genres.slice(0, 2).join(" · "));
    if (item.absent) {
      if (!item.requestState && item.downloading == null && !item.owned) action("ask", T("Demander"), () => ask(item)).className = "ask";
      else if (kindOf(item) === "series") seasonsControl(item);
      listControl(item);
      moreControl(item);
      return;
    }
    const series = kindOf(item) === "series";
    const primary = action("play", T("Lecture"), () => launch(item));
    primary.className = "primary";
    const again = detail && !series && action("again", T("Depuis le début"), () => play(Object.assign({}, item, { positionTicks: 0 })));
    // L'étiquette dit ce que le bouton lancera : « Lecture S1 E1 », « Reprendre S1 E4 ».
    paintPlay = () => {
      const target = series ? nextOf(item) : item, started = target && target.positionTicks;
      const label = (started ? T("Reprendre") : T("Lecture")) + (series && target ? " " + target.code : "");
      if (started && target.runtimeTicks) resumeFace(primary, label, progressOf(target));
      else face(primary, "play", label);
      if (again) again.hidden = !started;
    };
    paintPlay();
    if (detail) {
      if (series) {
        action("list", T("Épisodes"), () => episodes(item));
        seasonsControl(item);
      }
      listControl(item);
      seenControl(item);
      moreControl(item);
    } else {
      action("info", T("Plus d’infos"), () => sheet(item));
      listControl(item);
      if (item === spotlight[heroIndex]) {
        spotlight.forEach((_, i) => { element($("#dots"), "i").className = i === heroIndex ? "current" : ""; });
      }
    }
  }

  async function launch(item) {
    if (kindOf(item) !== "series") return play(item);
    const target = nextOf(item) || targetOf(await loadShow(item));
    if (!target) throw new Error(T("Aucun épisode disponible."));
    return play(target);
  }

  async function toggleSaved(item) {
    const key = keyOf(item), remove = saved.has(key);
    await api("/api/watchlist", {
      mediaType: kindOf(item), tmdbId: item.tmdbId, title: item.title, year: item.year, posterPath: item.posterUrl
    }, remove ? "DELETE" : "POST").catch(error => {
      // Déjà retiré depuis un autre appareil : le résultat voulu est là.
      if (!remove || error.code !== 404) throw error;
    });
    if (remove) {
      saved.delete(key);
      wanted = wanted.filter(other => keyOf(other) !== key);
    } else {
      saved.add(key);
      wanted = [byKey.get(key) || item].concat(wanted);
    }
    dirty = true;
  }

  // Le bandeau n'a que le signe, la fiche a les mots. Sans identifiant TMDB, pas de bouton (§6 bis).
  function listControl(item) {
    if (!item.tmdbId || !saved) return;
    const control = action("plus", "", async () => { await toggleSaved(item); paint(); settle(); });
    const paint = () => {
      const included = saved.has(keyOf(item));
      const label = included ? T("Dans ma liste") : T("Ma liste");
      face(control, included ? "check" : "plus", detail ? label : "");
      control.setAttribute("aria-label", label);
    };
    control.className = detail ? "save" : "save round";
    paint();
  }

  // Un film suit Jellyfin. Une série est un état à part, aucun épisode n'est coché (§51).
  function seenControl(item) {
    const control = action("eye", "", async () => {
      const seen = !item.seen;
      if (kindOf(item) === "series") await api("/api/player/watched", {
        type: "series", itemId: item.jellyfinItemId, tmdbId: item.tmdbId, watched: seen, title: item.title, year: item.year, posterPath: item.posterUrl
      });
      else await api("/api/jellyfin/played", { itemId: item.jellyfinItemId, played: seen });
      item.seen = seen;
      if (seen) {
        item.positionTicks = 0;
        ongoing = ongoing.filter(entry => cardId(entry) !== item.jellyfinItemId);
      }
      dirty = true;
      paint();
      paintPlay();
    });
    const paint = () => face(control, item.seen ? "check" : "eye", item.seen ? T("Vu") : T("Marquer comme vu"));
    control.tvPaint = paint;
    control.className = "seen";
    paint();
  }

  function moreControl(item) {
    if (detail && alike(item).length) action("more", T("Titres similaires"), () => similar(item)).className = "alike";
  }

  // Les genres en commun d'abord, puis la note. Tout est déjà en mémoire.
  function alike(item) {
    if (item.alike) return item.alike;
    const names = item.genres || [], found = [];
    if (names.length) library.forEach(items => items.forEach(other => {
      if (other === item || (item.tmdbId && keyOf(other) === keyOf(item))) return;
      let score = 0;
      (other.genres || []).forEach(name => { if (names.includes(name)) score += 10; });
      if (score) found.push({ other, score: score + (kindOf(other) === kindOf(item) ? 3 : 0) + (parseFloat(String(other.imdbRating).replace(",", ".")) || 0) });
    }));
    return item.alike = found.sort((a, b) => b.score - a.score).slice(0, 12).map(entry => entry.other);
  }

  function similar(item, at) {
    const origin = returnTo;
    overlay("similar");
    lastFocus = actions.querySelector(".alike");
    cols = 6;
    element(panel, "h2", T("Titres similaires"));
    element(panel, "div").id = "grid";
    list = alike(item);
    panel.tvVisit = j => visit(list[j], () => {
      sheet(item);
      returnTo = origin;
      similar(item, j);
    });
    selected = at || 0;
    drawGrid(true);
  }

  // Une demande lance un téléchargement : elle se confirme, focus sur « Annuler » (§95). Une série
  // choisit ses saisons à la place (§215).
  function ask(item) {
    if (kindOf(item) === "series") return pickSeasons(item);
    asking = true;
    actions.textContent = "";
    element(actions, "h2", T("Demander ce film ?"));
    button(actions, T("Confirmer"), async () => {
      await api("/api/player/requests", { type: "movie", tmdbId: item.tmdbId });
      await refreshAsked(item);
      if (detail === item) sheet(item);
    });
    button(actions, T("Annuler"), () => sheet(item)).focus();
  }

  async function refreshAsked(item) {
    const fresh = await fetchTitle(item).catch(() => null);
    if (fresh && fresh.absent) Object.assign(item, fresh);
    if (!item.requestState) item.requestState = "processing";
  }

  const MANY_SEASONS = 3;
  // Le serveur arbitre entre Sonarr et Jellyseerr (§215). Un état inconnu ne permet jamais une demande.
  const seasonLeft = season => season.state === "requestable";
  function seasonLabel(season) {
    switch (season.state) {
      case "requestable": return season.episodeCount ? plural(season.episodeCount, T("épisode"), T("épisodes")) : "";
      case "available": return T("Disponible");
      case "partial": return T("En partie disponible");
      case "requested": return T("Déjà demandée");
      case "downloading": return T("Téléchargement en cours");
      case "searching": return T("Recherche en cours");
      case "upcoming": return T("À venir");
      default: return T("État inconnu");
    }
  }

  async function loadSeasons(item) {
    const data = await api("/api/jellyseerr/media?type=series&tmdbId=" + item.tmdbId);
    if (data.unavailable) throw new Error(T("Impossible de charger les saisons."));
    return data.seasons;
  }

  // Une série déjà là ou déjà demandée : le bouton ne paraît que s'il reste une saison à demander.
  // Un numéro Sonarr au-delà d'un milliard est inventé, pour une série que Jellyfin a seule (§89).
  function seasonsControl(item) {
    if (!detail || !item.tmdbId || item.sonarrId >= JELLYFIN_ONLY) return;
    const control = action("ask", T("Demander d’autres saisons"), () => pickSeasons(item));
    control.className = "ask";
    control.hidden = !item.seasonsLeft;
    if (item.seasonsLeft === undefined) loadSeasons(item).then(found => {
      item.seasonsLeft = found.some(seasonLeft);
      control.hidden = !item.seasonsLeft;
    }).catch(() => {});
  }

  // Les saisons à cocher à droite, « Demander » à gauche. Rien n'est coché d'avance, et OK répété ne
  // fait que cocher et décocher : aucune demande ne part sans aller la chercher.
  async function pickSeasons(item) {
    const found = await loadSeasons(item), chosen = new Set();
    if (detail !== item) return;
    overlay("request");
    const about = element(panel, "div"), side = element(panel, "div");
    about.id = "about";
    side.id = "pick";
    element(about, "h1", item.title);
    const hint = element(about, "small"), many = element(about, "p", T("Ça fait beaucoup à télécharger. Prenez celles que vous voulez voir maintenant, vous pourrez demander la suite plus tard."));
    many.setAttribute("role", "status");
    const send = button(about, "", async () => {
      const wanted = Array.from(chosen).sort((a, b) => a - b);
      const outcome = await api("/api/player/requests", { type: "series", tmdbId: item.tmdbId, seasons: wanted });
      found.forEach(season => { if (outcome.seasons.includes(season.seasonNumber)) season.state = "requested"; });
      chosen.clear();
      item.seasonsLeft = found.some(seasonLeft);
      if (item.absent) await refreshAsked(item);
      if (mode !== "request" || detail !== item) return;
      draw();
      hint.textContent = outcome.missed.length ? T("Saisons non envoyées : {}").replace("{}", outcome.missed.join(", ")) : T("Demande envoyée");
      leave.focus();
    });
    const leave = button(about, "", leaveSeasons);
    send.className = "primary";
    function update() {
      hint.textContent = found.some(seasonLeft) ? T("Choisissez les saisons à demander") : T("Aucune saison à demander");
      send.hidden = !chosen.size;
      many.hidden = chosen.size < MANY_SEASONS;
      send.textContent = T("Demander {}").replace("{}", plural(chosen.size, T("saison"), T("saisons")));
      leave.textContent = chosen.size ? T("Annuler") : T("Retour");
    }
    function draw() {
      side.textContent = "";
      found.forEach(season => {
        const left = seasonLeft(season), row = element(side, left ? "button" : "div");
        const box = element(row, "i");
        element(row, "strong", T("Saison ") + season.seasonNumber);
        element(row, "small", seasonLabel(season));
        if (!left) return;
        row.setAttribute("role", "checkbox");
        const paint = () => {
          const on = chosen.has(season.seasonNumber);
          row.className = on ? "on" : "";
          row.setAttribute("aria-checked", String(on));
          box.innerHTML = on ? '<svg viewBox="0 0 24 24">' + icons.check + "</svg>" : "";
        };
        row.onclick = () => {
          if (!chosen.delete(season.seasonNumber)) chosen.add(season.seasonNumber);
          paint();
          update();
        };
        paint();
      });
      update();
    }
    draw();
    (side.querySelector("button") || leave).focus();
    glide(side, 1.6, 0, true);
  }

  // La fiche se redessine : ce qui vient d'être demandé change son état et ses boutons.
  function leaveSeasons() {
    const item = detail;
    shut();
    scene.hidden = !scene.naturalWidth;
    sheet(item);
  }

  // Le serveur dit si le titre est là, demandé ou absent.
  async function fetchTitle(ref) {
    const type = kindOf(ref);
    const info = await api("/api/player/title/" + type + "/" + ref.tmdbId);
    const found = info.libraryId !== null && byId[type === "series" ? 1 : 0].get(info.libraryId);
    return found || {
      absent: true, owned: info.libraryId !== null, type, tmdbId: info.tmdbId, title: info.title, year: info.year,
      overview: info.overview, genres: info.genres, runtimeMinutes: info.runtime, backdropUrl: info.backdrop,
      posterUrl: info.poster || ref.posterUrl, logoUrl: info.logo, requestState: info.requestState, downloading: info.downloading
    };
  }

  // Un titre dont on ne connaît que la référence TMDB.
  function reference(entry, note) {
    const poster = entry.posterPath || entry.poster;
    return {
      remote: true, type: entry.type || entry.mediaType, tmdbId: entry.tmdbId, title: entry.title, year: entry.year, note,
      overview: entry.overview || "",
      posterUrl: poster && /^\/(?!api\/)/.test(poster) ? "https://image.tmdb.org/t/p/w342" + poster : poster
    };
  }

  function sheet(item) {
    const arriving = detail !== item;
    stopClip();
    detail = item;
    document.body.className = "detail";
    rails.hidden = true;
    main.className = "";
    main.hidden = false;
    nav.hidden = account.hidden = true;
    hero(item);
    // Jamais « Demander » en premier : deux appuis sur OK n'envoient rien.
    const first = actions.querySelector("button:not(.ask)") || actions.firstChild;
    if (first) first.focus();
    if (!arriving) return;
    glide($("#copy"), 0, 1.2, true);
    if (item.absent) return;
    complete(item);
    setTimeout(loadEngine, 600);
  }

  // Ce que le catalogue ne dit pas : l'épisode à lire, la position prise sur un autre appareil, « Vu ».
  async function complete(item) {
    const series = kindOf(item) === "series";
    const [known] = await Promise.all([
      api("/api/cinema/progress/" + encodeURIComponent(item.jellyfinItemId)).catch(() => null),
      series && loadShow(item).catch(() => null)
    ]);
    if (known && known.known) {
      item.seen = known.played;
      if (!series && !(session && playId(playingItem) === item.jellyfinItemId)) {
        item.positionTicks = known.resumeTicks || 0;
        item.runtimeTicks = known.runtimeTicks || item.runtimeTicks;
      }
    }
    if (detail !== item || !paintPlay) return;
    paintPlay();
    const seen = actions.querySelector(".seen");
    if (seen) seen.tvPaint();
  }

  function home() {
    detail = returnTo = null;
    document.body.className = "";
    main.hidden = rails.hidden = nav.hidden = account.hidden = false;
    if (dirty) refreshRows();
    if (page !== 1 && rows.length) rowIndex = Math.max(0, rowIndex);
    if (rowIndex < 0) hero(spotlight[heroIndex]);
    drawRows();
    if (rowIndex < 0) (actions.firstChild || nav.children[page]).focus();
    keepTurning();
  }

  // Le bandeau passe seul au titre suivant, à la cadence du site (`ROTATE_MS`). Toute touche relance
  // l'attente, et l'image est chargée avant l'échange : jamais un titre sur l'image d'un autre.
  let turnTimer, turnedAt = 0;
  const bannerShown = () => library && !mode && !detail && !session && !busy && !asking && rowIndex < 0 &&
    spotlight.length > 1 && !document.hidden;
  function keepTurning() {
    clearTimeout(turnTimer);
    if (still) return;
    turnTimer = setTimeout(() => {
      if (!bannerShown()) return keepTurning();
      const from = spotlight, next = (heroIndex + 1) % spotlight.length;
      const mine = turnTimer;
      bannerImage(spotlight[next]).ready.then(img => {
        if (mine !== turnTimer) return;
        keepTurning();
        if (!img || !bannerShown() || spotlight !== from) return;
        const at = Array.from(actions.children).indexOf(document.activeElement);
        heroIndex = next;
        turnedAt = Date.now();
        hero(spotlight[heroIndex]);
        glide($("#copy"), 0, 0, true);
        if (at >= 0) (actions.children[at] || actions.firstChild).focus();
      });
    }, 8000);
  }

  // La sélection reste à gauche, avec au plus une affiche avant et trois
  // après. Réemployer les nœuds communs évite de redécoder chaque voisin.
  function drawRows(repeating, quiet) {
    clearTimeout(imageTimer);
    clearTimeout(tileTimer);
    tileQueue = [];
    clearTimeout(previewTimer);
    const held = !quiet || rails.contains(document.activeElement) || document.activeElement === document.body;
    const r = Math.max(0, rowIndex);
    const row = rows[r];
    const expanded = rowIndex >= 0 && !detail;
    const wasExpanded = main.className === "browse";
    main.className = expanded ? "browse" : !row || row.style === "wide" ? "" :
      row.style === "ranked" ? "posters ranking" : "posters";
    if (!row) { stopClip(); rails.textContent = $("#peek").textContent = ""; $("#peek").tvRow = null; return; }
    const section = rails.firstChild || element(rails, "section");
    const heading = section.firstChild || element(section, "h2");
    const strip = section.children[1] || element(section, "div");
    strip.className = "row";
    const changed = section.tvRow !== row, from = strip.tvColumn;
    if (changed) {
      strip.textContent = "";
      section.tvRow = row;
      section.className = row.style || "";
      heading.textContent = row.title;
    }
    const start = expanded ? Math.max(0, column - 1) : 0;
    const end = Math.min(row.items.length, expanded ? column + 4 : row.size);
    while (strip.firstChild && strip.firstChild.index < start) strip.firstChild.remove();
    while (strip.lastChild && strip.lastChild.index >= end) strip.lastChild.remove();
    const deferred = [];
    let focus;
    for (let j = start; j < end; j++) {
      const item = row.items[j];
      let card = strip.children[j - start];
      if (!card || card.index !== j) {
        const node = document.createElement("button");
        strip.insertBefore(node, card || null);
        card = node;
        card.index = j;
        card.onclick = () => run(() => {
          rowIndex = r;
          column = j;
          return row.style === "wide" ? play(item) : visit(item);
        });
        if (row.style === "ranked") rank(card, j + 1);
        element(card, "label", item.title);
        if (row.style === "wide") element(card, "i");
        else {
          if (item.note || item.arrival) element(card, "em", item.note || arrivals[item.arrival]);
          if (row.style !== "ranked" && ranks.has(item)) element(card, "u", "TOP 10");
        }
      }
      const selectedCard = expanded && j === column;
      card.className = (selectedCard ? "selected" : "") + (row.style === "ranked" && j === 9 ? " ten" : "");
      const oldLogo = card.querySelector(".logo");
      if (oldLogo && !selectedCard) oldLogo.remove();
      card.querySelector("label").hidden = selectedCard && !!oldLogo;
      if (selectedCard) focus = card;
      if (row.style === "wide") fillBar(card.querySelector("i"), item);
      const kind = row.style === "wide" && (!expanded || !item.posterUrl) ? "thumb" : "poster";
      if (!selectedCard && card.tvTile) {
        if (card.tvTile.parentNode === card) card.tvTile.remove();
        card.tvTile = null;
        if (card.tvPoster) card.insertBefore(card.tvPoster, card.firstChild);
        card.tvPoster = null;
      }
      const paint = () => {
        if (!selectedCard) return image(card, item, kind);
        if (!card.tvTile) {
          if (!card.querySelector("img:not(.logo)")) image(card, item, kind);
          card.tvPoster = card.querySelector("img:not(.logo)");
        }
        paintTile(card, item);
      };
      if (repeating && !(selectedCard && tiles.has(picture(item, "tile")))) deferred.push(paint);
      else paint();
    }
    // Top 10 : la place du chiffre s'ajoute à celle de l'affiche, et « 10 » en prend deux.
    strip.style.transform = !expanded ? "" : row.style === "ranked"
      ? "translateX(" + (column === 9 ? -28.9 : column ? -26 : -1.7) + "vw)" : column ? "translateX(-17.7vw)" : "";
    strip.tvColumn = column;
    if (deferred.length) imageTimer = setTimeout(() => deferred.forEach(load => load()), 135);
    if (!focus) {
      stopClip();
      if (!detail) tileTimer = setTimeout(() => warmTiles(row.items.slice(0, 3)), 100);
      $("#peek").textContent = ""; $("#peek").tvRow = null; return;
    }
    if (held) focus.focus();
    if (!repeating && !quiet) {
      if (changed || !wasExpanded) glide(rails, 0, 1.6, true);
      else if (from !== column) glide(strip, column > from ? 5 : -5, 0);
    }
    const current = row.items[column];
    clipIn(focus, current);
    // Un logo déjà là s'affiche avec la tuile ; sinon il ne se charge qu'à l'arrêt. Le titre écrit ne le
    // précède pas : il ne sert que s'il manque.
    const sign = () => {
      if (!current.logoUrl || current.logoMissing || focus.querySelector(".logo")) return;
      const logo = document.createElement("img");
      logo.className = "logo";
      logo.alt = "";
      logo.onload = () => {
        if (!focus.classList.contains("selected") || focus.querySelector(".logo")) return;
        focus.querySelector("label").hidden = true;
        focus.appendChild(logo);
        // Arrivé pendant la bande-annonce : à la place du titre écrit, déjà monté.
        if (clip && clip.card === focus && focus.hasAttribute("data-clip")) raiseName(clip, true);
      };
      logo.onerror = () => { current.logoMissing = true; focus.querySelector("label").hidden = false; };
      logo.src = current.logoUrl;
      if (logo.complete && logo.naturalWidth) logo.onload();
    };
    if (logoReady(current)) sign();
    tileTimer = setTimeout(() => {
      if (current.remote && !current.backdropUrl) enrich(current);
      sign();
      const above = rows[r - 1], below = rows[r + 1];
      const direction = !changed && column < from ? -1 : 1;
      const around = [1, 2, -1, 3, -2].map(step => row.items[column + step * direction]);
      warmTiles(around.concat([below && below.items[0], above && above.items[0]]));
      warmLogos(row.items.slice(column + 1, column + 5).concat(row.items.slice(Math.max(0, column - 2), column),
        below ? below.items.slice(0, 2) : [], above ? above.items.slice(0, 1) : []));
    }, repeating ? 125 : 55);
    $("#context").className = row.style || "";
    const summary = $("#summary"), wide = row.style === "wide", special = !wide && callout(current);
    summary.textContent = "";
    if (special) element(summary, "em", special);
    (wide ? [current.subtitle] : [(current.genres || []).slice(0, 2).join(" · "), current.year, length(current)])
      .filter(Boolean).forEach(text => element(summary, "span", text));
    badges(summary, promise(wide && byJellyfin.get(playId(current)) || current, true));
    $("#synopsis").textContent = current.overview || "";
    const next = rows[r + 1];
    $("#nextRow").textContent = next ? next.title : "";
    const peek = $("#peek");
    if (peek.tvRow !== next || !peek.firstChild) {
      peek.textContent = "";
      peek.tvRow = next;
      if (next) previewTimer = setTimeout(() => {
        if (mode || detail || session) return;
        peek.className = next.style || "";
        next.items.slice(0, 6).forEach((item, i) => {
          const card = element(peek, "div");
          if (next.style === "ranked") rank(card, i + 1);
          image(card, item, next.style === "wide" && !item.posterUrl ? "thumb" : "poster");
        });
      }, 350);
    }
  }

  // ── La bande-annonce dans l'affiche choisie (DECISIONS.md §217) ───────────

  // Une seconde sans bouger, et elle joue à la place de l'image, une fois. La TV n'a souvent qu'un décodeur :
  // `stopClip` le rend avant toute lecture. Demandée un peu avant : la seconde couvre l'aller-retour.
  const CLIP_ASK = 400, CLIP_START = 1000, CLIP_SOUND = "tv:trailer-sound", CLIP_TEXT = "cine:trailer-subtitles";
  let clip;
  const clipOn = name => { try { return localStorage.getItem(name) !== "off"; } catch (_) { return true; } };
  const clipSound = () => clipOn(CLIP_SOUND);
  // Une affiche reste agrandie quand on remonte au menu. Seul le focus autorise la lecture.
  rails.addEventListener("focusout", event => {
    if (clip && event.target === clip.card) stopClip();
  });
  const clipAllowed = () => clip && document.activeElement === clip.card && !!library && rowIndex >= 0 && !main.hidden && !session && !busy && !mode && !detail && !document.hidden;

  function releaseClip(old) {
    old.card.removeAttribute("data-clip");
    raiseName(old, false);
    if (old.text) old.text.remove();
    old.text = null;
    if (!old.video) return;
    old.video.onplaying = old.video.onended = old.video.onerror = old.video.ontimeupdate = old.video.onloadedmetadata = null;
    old.video.pause();
    old.video.removeAttribute("src");
    old.video.load();
    old.video.remove();
    old.video = null;
  }

  function stopClip() {
    if (!clip) return;
    const old = clip;
    clip = null;
    clearTimeout(old.asking);
    clearTimeout(old.starting);
    // Affiche quittée avant son tour : le serveur ne la télécharge pas. Pas d'`AbortController` avant Chromium 66.
    if (old.request) old.request.abort();
    if (old.captions) old.captions.abort();
    releaseClip(old);
  }

  function clipRequest(path, done) {
    const request = new XMLHttpRequest();
    request.open("GET", path);
    request.onload = () => {
      let answer = null;
      try { answer = request.status === 200 ? JSON.parse(request.responseText) : null; } catch (_) { /* Rien. */ }
      done(answer);
    };
    request.onerror = () => done(null);
    request.send();
    return request;
  }

  // Le logo, ou le titre écrit, glisse en haut à gauche en rétrécissant dès que la vidéo se montre, avec ou sans
  // sous-titres (31/12/2026) : l'image reste dégagée, et le mouvement est le même partout. Une
  // transformation, seule chose que ces TV animent sans à-coups ; la distance dépend de chaque logo.
  function raiseName(mine, up) {
    up ? mine.card.setAttribute("data-captioned", "") : mine.card.removeAttribute("data-captioned");
    const vw = innerWidth / 100;
    mine.card.querySelectorAll(".logo,label").forEach(name => {
      const scale = name.className ? Math.min(1, 10 * vw / name.offsetWidth, 4.4 * vw / name.offsetHeight) : .6;
      name.style.transform = up && name.offsetHeight ? "translateY(" + (1.6 * vw - name.offsetTop) + "px) scale(" + scale + ")" : "";
    });
  }

  // Les sous-titres du compte, écrits au bas de l'affiche, sous le logo déjà monté.
  function captionClip(mine) {
    const film = mine.video;
    if (!film || !mine.card.hasAttribute("data-clip") || !mine.cues || mine.text) return;
    const text = mine.text = element(mine.card, "p"), track = film.addTextTrack("metadata");
    track.mode = "hidden";
    mine.cues.forEach(cue => track.addCue(new VTTCue(cue.start, cue.end, cue.text)));
    const show = () => {
      const now = track.activeCues && track.activeCues[0];
      text.textContent = "";
      if (now) element(text, "span", now.text).style.cssText = cueLook();
    };
    text.style.fontSize = 1.45 * cueStyle.size + "vw";
    track.oncuechange = show;
    show();
  }

  function clipIn(card, item) {
    const id = !item.remote && !item.absent && (item.seriesId || playId(item));
    if (clip && clip.card === card && clip.id === id) return;
    stopClip();
    if (!id || still || document.activeElement !== card) return;
    const mine = clip = { card, id, due: false, ready: null };
    const start = () => {
      if (mine !== clip || !mine.due || !mine.ready) return;
      if (!clipAllowed()) return stopClip();
      const film = mine.video = document.createElement("video"), over = () => releaseClip(mine);
      film.setAttribute("playsinline", "");
      film.muted = !clipSound();
      film.onloadedmetadata = () => { if (mine.ready.start) film.currentTime = mine.ready.start; };
      film.onplaying = () => { card.setAttribute("data-clip", ""); raiseName(mine, true); captionClip(mine); };
      // Finie ou illisible : l'image revient, et rien ne repart avant une autre affiche.
      film.onended = film.onerror = over;
      film.ontimeupdate = () => { if (!clipAllowed()) stopClip(); };
      const picture = card.querySelector("img:not(.logo)");
      card.insertBefore(film, picture ? picture.nextSibling : card.firstChild);
      film.src = mine.ready.src;
      const playing = film.play();
      if (playing) playing.catch(error => {
        if (mine !== clip || error.name !== "NotAllowedError" || film.muted) return;
        film.muted = true;
        film.play().catch(over);
      });
    };
    mine.asking = setTimeout(() => {
      mine.request = clipRequest("/api/cinema/trailer/" + encodeURIComponent(id) + "/ready?home=1", answer => {
        if (!answer || answer.state !== "ready") return;
        mine.ready = answer;
        start();
        if (clipOn(CLIP_TEXT)) mine.captions = clipRequest("/api/cinema/trailer/" + encodeURIComponent(id) + "/subtitles", found => {
          if (mine !== clip || !found || !found.cues.length) return;
          mine.cues = found.cues;
          captionClip(mine);
        });
      });
    }, CLIP_ASK);
    mine.starting = setTimeout(() => { mine.due = true; start(); }, CLIP_START);
  }

  // Un titre absent n'a que son affiche : le reste vient quand la sélection s'arrête dessus.
  async function enrich(item) {
    if (item.enriched) return;
    item.enriched = true;
    const info = await fetchTitle(item).catch(() => null);
    if (!info || !info.absent) return;
    ["backdropUrl", "logoUrl", "overview", "genres", "runtimeMinutes", "year"].forEach(name => { if (info[name]) item[name] = info[name]; });
    if (!mode && !detail && !session && rows[rowIndex] && rows[rowIndex].items[column] === item) drawRows(false, true);
  }

  // ── Écrans posés par-dessus ────────────────────────────────────────────────

  function overlay(name) {
    stopClip();
    // Rouverte depuis une fiche, une page du menu se referme quand même sur son entrée.
    lastFocus = { search: $("#find"), account }[name] || (mode ? lastFocus : document.activeElement);
    mode = name;
    panel.className = { search: "find", episodes: "series", similar: "more", request: "series pick", account: "profile", story: "story" }[name];
    panel.textContent = "";
    panel.tvVisit = null;
    main.hidden = scene.hidden = true;
    nav.hidden = account.hidden = name !== "search";
    document.body.className = name === "search" ? "" : "overlay";
    markNav();
    panel.hidden = false;
    selected = 0;
  }

  function markNav() {
    const current = nav.children[mode === "search" ? 0 : page];
    Array.from(nav.children).forEach(el => { el.className = el === current ? "active" : ""; });
  }

  function shut() {
    mode = "";
    pad = null;
    list = [];
    clearTimeout(searchTimer);
    panel.hidden = true;
    panel.textContent = "";
  }

  function closePanel() {
    shut();
    markNav();
    main.hidden = false;
    nav.hidden = account.hidden = !!detail;
    document.body.className = detail ? "detail" : "";
    scene.hidden = !scene.naturalWidth;
    if (dirty && !detail) refreshRows();
    if (detail && paintPlay) paintPlay();
    if (!detail && rowIndex >= 0 && rails.contains(lastFocus)) drawRows();
    else lastFocus.focus();
  }

  function back() {
    if (mode === "language" || mode === "trailers") returnToAccount();
    else if (mode === "request") leaveSeasons();
    else if (mode) closePanel();
    else if (asking) sheet(detail);
    else if (detail) {
      const again = returnTo;
      home();
      if (again) again();
    } else if (nav.contains(document.activeElement)) openTab(1);
    else if (page !== 1) nav.children[page].focus();
    else if (rowIndex >= 0 || account === document.activeElement) {
      rowIndex = -1;
      column = 0;
      home();
    } else nav.children[page].focus();
  }

  async function visit(item, again) {
    const target = item.remote ? await fetchTitle(item) : item.note && byKey.get(keyOf(item)) || item;
    if (mode) shut();
    sheet(target);
    returnTo = again || null;
  }

  // ── Épisodes ───────────────────────────────────────────────────────────────

  async function loadShow(item) {
    const id = item.seriesId || item.jellyfinItemId;
    // Tenue à jour ici après chaque lecture. Relue au bout de cinq minutes, pour les autres appareils.
    if (serial && serial.id === id && Date.now() - serial.at < 300000) return serial;
    // La liste du site. Celle de `/api/jellyfin/series` appartient à la gestion : refusée à un compte ordinaire.
    const data = await api("/api/cinema/series/" + encodeURIComponent(id) + "/episodes");
    const series = byJellyfin.get(id) || item, list = [];
    // Déjà rangée : les saisons dans l'ordre, les hors-série en dernier.
    data.seasons.forEach(({ seasonNumber: season, episodes }) => episodes.forEach(ep => {
      // Un épisode absent du disque n’est ni une suite, ni un choix.
      if (ep.fileMissing) return;
      const code = "S" + season + " E" + ep.episodeNumber + (ep.episodeNumberEnd > ep.episodeNumber ? "-" + ep.episodeNumberEnd : "");
      list.push({
        id: ep.jellyfinItemId, seriesId: id, season, code, type: "series", tmdbId: series.tmdbId, year: series.year, posterUrl: series.posterUrl,
        title: series.title, logoUrl: series.logoUrl, name: ep.title || "", subtitle: ep.title ? code + " · " + ep.title : code,
        overview: ep.overview || "", thumbnailUrl: ep.thumbnailUrl, positionTicks: ep.resumeTicks || 0, runtimeTicks: ep.runtimeTicks, seen: ep.watched
      });
    }));
    return serial = { id, list, next: data.nextEpisode && data.nextEpisode.itemId, at: Date.now() };
  }

  // L'épisode que « Lecture » lance : celui de Jellyfin, sinon la suite du dernier vu, sinon le premier.
  function targetOf(serial) {
    const known = serial.list.find(ep => ep.id === serial.next);
    if (known) return known;
    const regular = serial.list.filter(ep => ep.season), chain = regular.length ? regular : serial.list;
    let last = chain.length - 1;
    while (last >= 0 && !chain[last].seen) last--;
    const ahead = chain.slice(last + 1);
    return ahead.find(ep => ep.positionTicks) || ahead[0] || chain[0] || null;
  }

  function nextOf(item) {
    if (serial && serial.id === item.jellyfinItemId) return targetOf(serial);
    return ongoing.find(entry => entry.seriesId === item.jellyfinItemId) || null;
  }

  // Une saison enchaîne sur la suivante. Le final n'enchaîne jamais sur un hors-série (§2).
  function followingOf(serial, id) {
    const index = serial.list.findIndex(ep => ep.id === id), next = serial.list[index + 1];
    return index >= 0 && next && !next.season === !serial.list[index].season ? next : null;
  }

  async function episodes(item, currentId) {
    const data = await loadShow(item), series = byJellyfin.get(data.id) || item;
    overlay("episodes");
    list = data.list;
    seasons = [];
    list.forEach((ep, i) => {
      const last = seasons[seasons.length - 1];
      if (last && last.number === ep.season) last.count++;
      else seasons.push({ number: ep.season, first: i, count: 1, label: ep.season ? T("Saison ") + ep.season : T("Hors-série") });
    });
    const about = element(panel, "div"), side = element(panel, "div");
    about.id = "about";
    side.id = "episodes";
    const name = element(about, "h1", series.logoUrl && !series.logoMissing ? "" : series.title);
    if (series.logoUrl && !series.logoMissing) {
      const logo = document.createElement("img");
      logo.alt = "";
      logo.onload = () => { name.appendChild(logo); };
      logo.onerror = () => { series.logoMissing = true; name.textContent = series.title; };
      logo.src = series.logoUrl;
    }
    const regular = seasons.filter(season => season.number).length;
    element(about, "small", [series.year, regular && plural(regular, T("saison"), T("saisons"))].filter(Boolean).join("   ·   "));
    element(about, "div").id = "seasons";
    element(side, "h2");
    element(side, "div").id = "results";
    if (!list.length) {
      element(side, "p", T("Aucun épisode disponible."));
      return button(side, T("Retour"), closePanel).focus();
    }
    const target = list.find(ep => ep.id === currentId) || targetOf(data);
    selected = Math.max(0, list.indexOf(target));
    drawEpisodes(true);
    glide(side, 1.6, 0, true);
  }

  const seasonAt = index => seasons.findIndex(season => index < season.first + season.count);

  function drawSeasons(focus) {
    const box = $("#seasons"), current = seasonAt(selected);
    // Neuf saisons tiennent à l'écran. La liste suit la sélection au-delà.
    const start = Math.max(0, Math.min(current - 4, seasons.length - 9));
    if (box.tvCurrent !== current) {
      box.tvCurrent = current;
      box.textContent = "";
      seasons.slice(start, start + 9).forEach((season, i) => {
        const el = element(box, "button", season.label);
        el.onclick = () => drawEpisodes(true);
        element(el, "small", plural(season.count, T("épisode"), T("épisodes")));
        if (start + i === current) el.className = "current";
      });
      $("#episodes h2").textContent = seasons[current].label;
    }
    if (focus) box.querySelector(".current").focus();
  }

  // Trois épisodes entiers et l'amorce du quatrième. Les nœuds communs restent en place.
  function drawEpisodes(focus, repeating) {
    const results = $("#results"), season = seasons[seasonAt(selected)];
    const start = season.first + Math.max(0, Math.min(selected - season.first, season.count - 3));
    const end = Math.min(season.first + season.count, start + 4);
    clearTimeout(imageTimer);
    drawSeasons();
    Array.from(results.children).forEach(el => { if (!(el.index >= start && el.index < end)) el.remove(); });
    const paints = [];
    for (let j = start; j < end; j++) {
      const ep = list[j];
      let row = results.children[j - start];
      if (!row || row.index !== j) {
        const node = document.createElement("button");
        results.insertBefore(node, row || null);
        row = node;
        row.index = j;
        row.onclick = () => run(() => { selected = j; return play(ep); });
        const frame = element(row, "div"), text = element(row, "span");
        element(frame, "b", ep.code);
        element(frame, "i");
        element(frame, "u");
        element(text, "strong", ep.name || T("Épisode ") + ep.code.split("E")[1]);
        element(text, "small", ep.overview);
        element(text, "em");
      }
      fillBar(row.querySelector("i"), ep);
      const mark = row.querySelector("u");
      if (ep.seen && !ep.positionTicks) face(mark, "check");
      else mark.textContent = "";
      row.querySelector("em").textContent = remaining(ep) || (ep.runtimeTicks ? duration(Math.max(1, Math.round(ep.runtimeTicks / ticks / 60))) : "");
      const paint = () => image(row.firstChild, ep, "tile");
      if (repeating) paints.push(paint);
      else paint();
    }
    if (repeating) imageTimer = setTimeout(() => paints.forEach(paint => paint()), 135);
    panel.classList.toggle("choosing", !focus);
    if (focus) results.children[selected - start].focus();
  }

  function moveEpisodes(active, dx, dy, repeating) {
    if ($("#seasons").contains(active)) {
      if (dx > 0) return drawEpisodes(true);
      const season = seasons[seasonAt(selected) + dy];
      if (!dy || !season) return;
      selected = season.first;
      drawEpisodes(false, repeating);
      return drawSeasons(true);
    }
    if (dx < 0 && seasons.length > 1) {
      panel.classList.add("choosing");
      return drawSeasons(true);
    }
    if (dy && list[selected + dy]) {
      selected += dy;
      drawEpisodes(true, repeating);
    }
  }

  // ── Recherche ──────────────────────────────────────────────────────────────

  // Un clavier à l'écran plutôt qu'un champ : celui de Samsung couvrirait les résultats.
  function openSearch(back) {
    query = back ? back.query : "";
    genre = back ? back.genre : "";
    overlay("search");
    cols = 4;
    const side = element(panel, "div"), found = element(panel, "div");
    side.id = "pad";
    found.id = "found";
    element(found, "h2");
    element(found, "div").id = "grid";
    pad = [];
    const line = name => {
      const row = element(side, "div");
      row.className = name;
      return row;
    };
    const key = (row, label, press) => {
      const el = element(row, "button", label);
      el.onclick = press;
      return el;
    };
    const top = line("wide-keys");
    const space = key(top, "", () => type(" ")), erase = key(top, "", () => type(""));
    space.innerHTML = '<svg viewBox="0 0 24 24"><path d="M4 11v4h16v-4"/></svg>';
    erase.innerHTML = '<svg viewBox="0 0 24 24"><path d="M8 5h13v14H8l-6-7zM11 9l6 6M17 9l-6 6"/></svg>';
    space.setAttribute("aria-label", T("Espace"));
    erase.setAttribute("aria-label", T("Effacer"));
    erase.id = "erase";
    pad.push([space, erase]);
    "abcdef ghijkl mnopqr stuvwx yz1234 567890".split(" ").forEach(letters => {
      const row = line("keys");
      pad.push(Array.from(letters, letter => key(row, letter, () => type(letter))));
    });
    if (!genres) {
      const counts = new Map();
      everything().forEach(item => (item.genres || []).forEach(name => counts.set(name, (counts.get(name) || 0) + 1)));
      genres = Array.from(counts).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([name]) => name);
    }
    genres.forEach(name => {
      pad.push([key(line("genre"), name, () => { query = ""; genre = name; refreshSearch(); })]);
    });
    padRow = 1;
    padColumn = 0;
    refreshSearch();
    if (!back) return pad[1][0].focus();
    // Au retour d'une fiche, le même résultat, sans attendre le serveur pour rendre la main.
    clearTimeout(searchTimer);
    const restore = () => {
      if (mode !== "search" || query !== back.query || genre !== back.genre || !list.length) return;
      selected = Math.min(back.at, list.length - 1);
      drawGrid(true);
    };
    restore();
    if (!$("#grid button")) pad[1][0].focus();
    if (genre || query.trim().length > 1) searchServer().then(() => {
      if (!nav.contains(document.activeElement) && selected < back.at) restore();
    });
  }

  // Films et séries, les plus en vue d'abord : l'ordre des recommandations et des résultats.
  function everything() {
    if (!shelves.all) shelves.all = Array.from(new Set(mix(shelves[0].top, shelves[1].top)
      .concat(mix(shelves[0].recent, shelves[1].recent), mix(library[0], library[1]))));
    return shelves.all;
  }

  function type(letter) {
    genre = "";
    if (!letter) query = query.slice(0, -1);
    else if (letter !== " " || (query && !query.endsWith(" "))) query = (query + letter).slice(0, 60);
    refreshSearch();
  }

  function refreshSearch() {
    clearTimeout(searchTimer);
    const term = fold(query.trim());
    if (genre) list = everything().filter(item => (item.genres || []).includes(genre));
    else if (term) {
      // Les mots qui commencent par le texte passent avant ceux qui le contiennent.
      const first = [], rest = [];
      everything().forEach(item => {
        if (!item.searchKey) item.searchKey = " " + fold(item.title);
        if (item.searchKey.includes(" " + term)) first.push(item);
        else if (item.searchKey.includes(term)) rest.push(item);
      });
      list = first.concat(rest);
    } else list = everything();
    selected = 0;
    const heading = $("#found h2");
    heading.textContent = genre || query || T("Recommandations");
    heading.className = query ? "typing" : "";
    pad.slice(7).forEach(([el]) => { el.className = el.textContent === genre ? "active" : ""; });
    $("#grid").textContent = "";
    drawGrid();
    // La bibliothèque répond à chaque lettre. Le serveur, qui connaît aussi
    // l'autre catalogue et les titres absents, attend une pause.
    if (genre || term.length > 1) searchTimer = setTimeout(searchServer, 450);
    else if (!list.length) element($("#grid"), "p", T("Aucun résultat"));
  }

  async function searchServer() {
    const asked = genre || query.trim(), byGenre = !!genre;
    const found = await api("/api/search?q=" + encodeURIComponent(asked)).catch(() => null);
    if (mode !== "search" || (genre || query.trim()) !== asked || byGenre !== !!genre) return;
    const seen = new Set(list.map(keyOf));
    const extra = [];
    (found ? found.library.concat(found.tmdb).slice(0, 40) : []).forEach(entry => {
      const key = entry.type + ":" + entry.tmdbId;
      // Un genre parcourt la bibliothèque. Les titres à demander se cherchent par leur nom.
      if (seen.has(key) || (byGenre && !entry.available)) return;
      seen.add(key);
      extra.push(byKey.get(key) || reference(entry, entry.available ? "" : T("Pas encore là")));
    });
    list = list.concat(extra);
    drawGrid();
    if (!list.length && !$("#grid p")) element($("#grid"), "p", found ? T("Aucun résultat") : T("Recherche indisponible"));
  }

  // Deux rangées d'affiches dans la page, quel que soit le nombre de résultats.
  // La rangée qui reste à l'écran garde ses nœuds : rien à redécoder.
  function drawGrid(focus, repeating) {
    const grid = $("#grid"), start = selected - selected % cols, end = Math.min(list.length, start + 2 * cols);
    clearTimeout(imageTimer);
    Array.from(grid.children).forEach(el => { if (!(el.index >= start && el.index < end)) el.remove(); });
    const paints = [];
    for (let j = start; j < end; j++) {
      let card = grid.children[j - start];
      if (!card || card.index !== j) {
        const item = list[j], node = document.createElement("button");
        grid.insertBefore(node, card || null);
        card = node;
        card.index = j;
        card.onclick = () => {
          selected = j;
          const back = { query, genre, at: j };
          run(() => panel.tvVisit ? panel.tvVisit(j) : visit(item, () => openSearch(back)));
        };
        element(card, "label", item.title);
        if (item.note || item.arrival) element(card, "em", item.note || arrivals[item.arrival]);
      }
      if (!card.querySelector("img")) paints.push(() => image(card, list[j], "poster"));
    }
    if (repeating) imageTimer = setTimeout(() => paints.forEach(paint => paint()), 135);
    else paints.forEach(paint => paint());
    if (focus && grid.children[selected - start]) grid.children[selected - start].focus();
  }

  function moveGrid(dx, dy, repeating) {
    const place = selected % cols;
    if ((dx < 0 && !place) || (dx > 0 && place === cols - 1)) return;
    const last = list.length - 1;
    const next = dy > 0 && selected + cols > last && selected - selected % cols + cols <= last ? last : selected + dx + dy * cols;
    if (next < 0 || next > last) return;
    selected = next;
    drawGrid(true, repeating);
  }

  function moveSearch(active, dx, dy, repeating) {
    const focusPad = () => pad[padRow][Math.min(padColumn, pad[padRow].length - 1)].focus();
    if (nav.contains(active) || active === account) {
      if (dy > 0) focusPad();
      else if (active === account) { if (dx > 0) nav.firstElementChild.focus(); }
      else if (dx) {
        const next = dx < 0 ? active.previousElementSibling : active.nextElementSibling;
        if (next) next.focus();
        else if (dx < 0) account.focus();
      }
      return;
    }
    if ($("#grid").contains(active)) {
      if (dx < 0 && selected % cols === 0) return focusPad();
      if (dy < 0 && selected < cols) return nav.firstElementChild.focus();
      return moveGrid(dx, dy, repeating);
    }
    const row = pad[padRow];
    if (dx) {
      const next = padColumn + dx;
      if (row[next]) padColumn = next;
      else {
        if (dx > 0 && list.length) drawGrid(true);
        return;
      }
    } else {
      if (dy < 0 && !padRow) return nav.firstElementChild.focus();
      const next = pad[padRow + dy];
      if (!next) return;
      // Espace et Effacer couvrent trois lettres chacun.
      if (!padRow) padColumn *= 3;
      else if (padRow + dy === 0) padColumn = padColumn < 3 ? 0 : 1;
      else if (next.length === 1) padColumn = 0;
      padRow += dy;
    }
    focusPad();
  }
  $("#find").onclick = () => { if (mode !== "search") openSearch(); else pad[padRow][padColumn].focus(); };
  function fold(value) {
    return value.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  }

  function languageMenu() {
    overlay("account");
    mode = "language";
    element(panel, "h1", T("Langue"));
    Object.keys(labels).forEach(code => {
      const option = button(panel, labels[code], async () => {
        if (code === locale) return returnToAccount();
        await api("/api/user/preferences", { lang: code }, "PUT");
        reloadProfile(currentId);
      });
      option.lang = code;
      if (code === locale) {
        option.setAttribute("aria-current", "true");
        face(option, "check", labels[code]).focus();
      }
    });
    button(panel, T("Retour"), returnToAccount);
  }

  function returnToAccount() {
    const from = mode;
    account.onclick();
    $("#" + from).focus();
  }

  function trailerMenu() {
    overlay("account");
    mode = "trailers";
    element(panel, "h1", T("Bandes-annonces"));
    function toggle(key, icon, label) {
      const control = face(button(panel, "", () => {
        if (control.disabled) return;
        try { clipOn(key) ? localStorage.setItem(key, "off") : localStorage.removeItem(key); } catch (_) { /* Stockage indisponible. */ }
        control.setAttribute("aria-checked", String(clipOn(key)));
      }), icon, label);
      control.setAttribute("role", "switch");
      control.setAttribute("aria-checked", String(clipOn(key)));
      return control;
    }
    toggle(CLIP_SOUND, "sound", T("Son")).focus();
    const captions = toggle(CLIP_TEXT, "captions", T("Sous-titres"));
    const leave = button(panel, T("Retour"), returnToAccount);
    api("/api/config/public").then(({ trailers }) => {
      if (!panel.contains(captions) || !trailers || trailers.subtitles !== false) return;
      if (document.activeElement === captions) leave.focus();
      captions.disabled = true;
      captions.setAttribute("aria-checked", "false");
      element(panel, "small", T("Sous-titres indisponibles sur ce serveur."));
    }).catch(() => { /* Garder le réglage local. */ });
  }

  account.onclick = () => {
    overlay("account");
    avatar(panel, avatarIndex(currentId));
    element(panel, "h1", account.textContent);
    button(panel, T("Retour"), closePanel).focus();
    button(panel, T("Changer de profil"), chooseProfile);
    face(button(panel, "", languageMenu), "globe", T("Langue") + " · " + labels[locale]).id = "language";
    face(button(panel, "", trailerMenu), "play", T("Bandes-annonces")).id = "trailers";
    face(button(panel, "", async () => { await api("/api/auth/logout", {}); await chooseProfile(); }), "out", T("Se déconnecter"));
  };
  [1, 2, 3, 4].forEach(i => { nav.children[i].onclick = () => run(() => openTab(i)); });

  // ── Lecteur ────────────────────────────────────────────────────────────────

  function report(event) {
    if (!session) return;
    if (video.readyState && !video.seeking && video.currentTime > 0) {
      session.positionTicks = Math.round(video.currentTime * ticks);
    }
    session.isPaused = video.paused;
    const current = session;
    return api(playback + event, current).catch(error => {
      if (error.code === 401 && session === current) { stop(); login(); }
    });
  }

  // Ce que cette lecture change ici, sans attendre le serveur : la fiche et les rangées sont justes au retour.
  function settlePosition(item, position, runtime, finished) {
    const id = playId(item), known = item.seriesId ? null : byJellyfin.get(id);
    [item, known].forEach(entry => {
      if (!entry) return;
      entry.positionTicks = finished ? 0 : position;
      if (runtime) entry.runtimeTicks = runtime;
      if (finished) entry.seen = true;
    });
    const follower = finished && following;
    if (serial && serial.id === item.seriesId) {
      const ep = serial.list.find(other => other.id === id);
      if (ep) {
        ep.positionTicks = finished ? 0 : position;
        if (runtime) ep.runtimeTicks = runtime;
        if (finished) ep.seen = true;
      }
      serial.next = follower ? follower.id : finished ? null : id;
    }
    const entry = ongoing.find(other => cardId(other) === cardId(item));
    ongoing = ongoing.filter(other => other !== entry);
    const next = follower || (!finished && position ? item : null);
    if (next) ongoing.unshift(Object.assign({}, entry || (item.seriesId && byJellyfin.get(item.seriesId)) || item, {
      id: playId(next), jellyfinItemId: undefined, seriesId: item.seriesId, code: next.code, subtitle: next.subtitle, arrival: undefined,
      positionTicks: next.positionTicks || 0, runtimeTicks: next.runtimeTicks
    }));
    dirty = true;
  }

  function stop(reason, switching, done) {
    if (!session) return;
    // `switching` à « same » : la même lecture continue dans une autre version ou une autre langue.
    const same = switching === "same";
    const stopped = report("stop"), item = playingItem, position = session.positionTicks;
    const runtime = Number.isFinite(video.duration) && video.duration ? Math.round(video.duration * ticks) : item.runtimeTicks;
    // Au-delà de 90 %, Jellyfin compte le titre comme vu. Le générique passé d'un geste aussi.
    const counted = video.ended || (runtime && position / runtime > .9);
    const finished = !reason && !same && (done || counted);
    const settled = done && !counted
      ? stopped.then(() => api("/api/jellyfin/played", { itemId: playId(item), played: true })).catch(() => {}) : stopped;
    if (!same && (!reason || position)) settlePosition(item, position, runtime, finished);
    if (carried && flow.how.step && flow.how.step.tier) carried.at = Date.now();
    else if (!same || !flow.how.step) carried = same ? carried : null;
    clearInterval(linkTimer);
    dropWarm();
    dropTurn();
    flow = null;
    if (!same) { thaw(); $("#served").textContent = ""; }
    closeOffer();
    hideFrame();
    markers = {};
    clearTimeout(logoTimer);
    pauseLogo.onload = null;
    pauseLogo.removeAttribute("src");
    following = null;
    playingItem = null;
    session = null;
    clearTimeout(hideTimer);
    clearInterval(progressTimer);
    clearTimeout(seekTimer);
    seekTarget = null;
    seekCount = 0;
    ready();
    video.className = "";
    tracks.hidden = true;
    tracks.textContent = "";
    setSubtitle(null);
    audio = subtitles = choices = [];
    $("aside").hidden = !same;
    if (!same) controls.hidden = false;
    if (hls) { hls.destroy(); hls = null; }
    video.onloadedmetadata = null;
    video.removeAttribute("src");
    video.load();
    if (same) return settled;
    status.textContent = reason || "";
    if (switching) {
      // Si la lecture suivante échoue, la télécommande garde une sélection visible.
      refocus();
      return settled;
    }
    settled.then(refreshFeeds);
    if (mode) refocus();
    else if (detail) sheet(detail);
    else home();
  }

  // Rend la sélection prise par les boutons du lecteur.
  function refocus() {
    if (mode === "episodes") drawEpisodes(true);
    else if (!mode) ((!detail && $(".row .selected")) || actions.firstChild || nav.children[page]).focus();
  }

  function clock(seconds) {
    const value = Math.floor(seconds || 0);
    const hours = Math.floor(value / 3600);
    const minutes = Math.floor(value / 60) % 60;
    const padded = n => String(n).padStart(2, "0");
    return (hours ? hours + ":" + padded(minutes) : minutes) + ":" + padded(value % 60);
  }

  // Les pistes texte sont rendues par le navigateur. Aucun traitement des
  // sous-titres ni téléchargement de VTT tant que la piste est désactivée.
  const tracks = $("#tracks"), timing = $("#timing"), bar = $("#bar");
  let audio = [], subtitles = [], audioIndex, subtitleIndex, choices, choice, lastSecond, original;

  const tools = $("#tools"), sound = $("#sound"), captions = $("#captions"), next = $("#next");
  const look = $("#look"), sample = $("#sample"), prompt = $("#prompt");
  const pauseLogo = $("#pauseTitle img"), pauseText = $("#pauseTitle span");
  let following, logoTimer, opener;
  // Les repères de l'épisode, ce qui est proposé par-dessus l'image, et les enchaînements sans un geste.
  let markers = {}, offer = "", declined, countTimer, unattended = 0;
  // Les langues choisies à la main, gardées d'un épisode à l'autre d'une même série.
  let kept = {};

  // ── Qualité : l'original d'abord, une version plus légère seulement si le réseau ne suit pas ──

  const decodes = codec => (window.MediaSource ? MediaSource.isTypeSupported : type => !!video.canPlayType(type))(
    (/^(ac|ec)-3/.test(codec) ? "audio" : "video") + '/mp4; codecs="' + codec + '"');
  // Demandé au moteur, jamais déduit du modèle. Le HEVC 10 bits porte toute la 4K et le HDR.
  const hevc = decodes("hvc1.1.6.L153.B0") || decodes("hev1.1.6.L153.B0");
  const main10 = decodes("hvc1.2.4.L153.B0") || decodes("hev1.2.4.L153.B0");
  // Les Samsung annoncent le Dolby, mais leur décodeur rend le 5.1 après l'image, haut-parleurs intégrés compris
  // (Q90R). Aucune mesure de ce retard n'est offerte à une page : le son part en AAC 5.1, au même instant près.
  const lateDolby = /Tizen/.test(navigator.userAgent);
  const announced = { ac3: decodes("ac-3"), eac3: decodes("ec-3") };
  const dolby = lateDolby ? { ac3: false, eac3: false } : Object.assign({}, announced);
  // Le Dolby Vision passe par sa couche HDR10 sur une TV qui ne le lit pas : la pastille dit « HDR ».
  const vision = decodes("dvh1.08.06");
  const ORIGINAL = 100000000, CONVERTED = { targetBps: 20000000, tier: 0 };
  // `how` : { step } une version plus légère, { plain } H.264 seul, { aac } sans Dolby, { dolby } avec, même en retard. Vide : le fichier d'origine.
  // `refused` : ce que le décodeur a refusé, par titre. `carried` : le réseau faible de la lecture d'avant.
  // Le réglage « Qualité » du site, sous la même clé (`playbackQuality.ts`). « Originale » ne bascule jamais.
  let originalOnly = false, qualityKey = "";
  function readQuality(jfId) {
    qualityKey = "cine:quality:" + jfId;
    try { originalOnly = localStorage.getItem(qualityKey) === "original"; } catch (_) { originalOnly = false; }
  }
  function writeQuality(only) {
    originalOnly = only;
    if (only) { carried = null; if (flow) flow.due = flow.early = false; dropWarm(); }
    try { only ? localStorage.setItem(qualityKey, "original") : localStorage.removeItem(qualityKey); } catch (_) { /* Vaut pour cette séance. */ }
    // Demander l'original pendant une version plus légère, c'est le vouloir maintenant.
    if (only && flow && flow.how.step && flow.how.step.tier) relaunch({ aac: flow.how.aac, dolby: flow.how.dolby });
  }
  let flow, warming, linkTimer, engine, carried, lastBreak = 0;
  const refused = new Map();
  // Une TV peut annoncer un son Dolby puis le refuser avec l'image. Retenu par format, une fois l'AAC vu
  // à l'écran, et oublié si le moteur de la TV change.
  const DOLBY_KEY = "tv:dolby-refuse";
  let suspect = null, denied = [];
  try {
    const known = JSON.parse(localStorage.getItem(DOLBY_KEY) || "null");
    if (known && known.agent === navigator.userAgent) denied = known.codecs.filter(codec => codec in dolby);
  } catch (_) { /* Rien de retenu. */ }
  denied.forEach(codec => { dolby[codec] = false; });
  const soundOf = () => {
    const track = audio.find(track => track.index === audioIndex);
    return track && String(track.codec || "").toLowerCase().replace(/[^a-z0-9]/g, "") || "";
  };
  function confirmRefusal() {
    if (!suspect || !session || suspect.itemId !== session.itemId || !flow.how.aac) return;
    dolby[suspect.codec] = false;
    denied.push(suspect.codec);
    suspect = null;
    try { localStorage.setItem(DOLBY_KEY, JSON.stringify({ agent: navigator.userAgent, codecs: denied })); } catch (_) { /* Vaut pour cette séance. */ }
  }

  // Ce que la TV refuse part au journal du lecteur : personne n'a de console devant une TV.
  function note(kind, fields) {
    if (!session || !flow) return;
    const spans = video.buffered, held = [];
    for (let i = 0; i < spans.length; i++) held.push(spans.start(i).toFixed(2) + "-" + spans.end(i).toFixed(2));
    api("/api/player/log", { kind, fields: Object.assign({
      player: "tv", itemId: session.itemId, at: Math.round(video.currentTime * 1000) / 1000, track: soundOf(), sound: flow.how.aac || flow.how.plain || !(flow.how.dolby ? announced : dolby)[soundOf()] ? "aac" : soundOf(),
      shown: !!flow.shown, ready: video.readyState, buffered: held.join(" "), agent: navigator.userAgent
    }, fields) }).catch(() => {});
  }

  // hls.js et la mesure du réseau. Demandés dès qu'une fiche s'ouvre : la première lecture n'attend pas.
  function loadEngine() {
    return engine || (engine = Promise.all([window.MediaSource && "hls.js", "link.js"].filter(Boolean).map(name => new Promise((resolve, reject) => {
      const script = element(document.head, "script");
      script.onload = resolve;
      script.onerror = reject;
      script.src = "/tv/" + name;
    }))).catch(() => { engine = null; }));
  }

  function negotiate(itemId, index, how, warm) {
    const step = how.step;
    const pictures = how.plain ? { "mp4/h264": true } : { "mp4/h264": !how.recode, "mp4/hevc": hevc || main10, "mp4/hevc10": main10 };
    const sounds = how.aac || how.plain ? { aac: true } : Object.assign({ aac: true }, how.dolby ? announced : dolby);
    return api(playback + "start", Object.assign({
      itemId, audioStreamIndex: index, nativeHls: !window.MediaSource, codecSupport: { video: pictures, audio: sounds },
      maxBitrate: step ? step.targetBps : how.plain || how.recode ? CONVERTED.targetBps : ORIGINAL
    }, step ? { lighter: true } : {}, how.plain ? { videoH264Only: true } : {}, warm ? { prewarm: true } : {}));
  }

  // L'original doit être copié tel quel. Sinon Jellyfin réencoderait la 4K en 4K, trop lourd pour suivre :
  // mieux vaut du 1080p à haut débit. Le H.264 10 bits, qu'aucune TV ne décode, passe en HEVC.
  function betterWay(info, how) {
    if (how.step || how.plain || how.recode) return null;
    const picture = info.playbackInfo.video || {};
    if (picture.codec === "h264" && picture.bitDepth > 8) return Object.assign({}, how, main10 ? { recode: true } : { plain: true });
    return info.playbackInfo.playMethod === "Transcode" ? Object.assign({}, how, { step: CONVERTED }) : null;
  }

  // Ce que ce flux demande au réseau, en bits par seconde.
  function needOf(info, how) {
    const facts = info.playbackInfo;
    if (how.step && how.step.tier) return how.step.targetBps;
    return facts.streamBitrate || (facts.video && facts.video.bitRate ? facts.video.bitRate + (facts.audio && facts.audio.bitRate || 0) : info.sourceBitrateBps) || 0;
  }

  const place = () => seekTarget != null ? seekTarget : video.readyState && video.currentTime || session.positionTicks / ticks;

  // Prépare une autre version pendant que celle-ci joue encore. Rien n'est annoncé à Jellyfin.
  function prepare(how, limit) {
    const task = warming = { how, index: audioIndex, itemId: session.itemId };
    const at = place();
    negotiate(task.itemId, task.index, how, true).then(info => {
      task.info = info;
      if (task.dropped) throw new Error("abandonné");
      return info.isDirectPlay ? 0 : window.LaternaLink.warm(info.manifestUrl, at, () => task.dropped, limit || Infinity);
    }).then(rate => { task.rate = rate; task.ready = true; }).catch(() => { task.failed = true; release(task); });
  }

  function release(task) {
    if (!task.info || task.closed) return;
    task.closed = true;
    const device = /[?&]DeviceId=([^&]+)/.exec(task.info.manifestUrl || "");
    if (device) api(playback + "stop", {
      prewarm: true, itemId: task.itemId, playSessionId: task.info.playSessionId, mediaSourceId: task.info.mediaSourceId, deviceId: decodeURIComponent(device[1])
    }).catch(() => {});
  }

  function dropWarm() {
    if (!warming) return;
    warming.dropped = true;
    if (warming.ready) release(warming);
    warming = null;
  }

  // Reprend au même endroit dans une autre version. L'écran du lecteur reste en place.
  function relaunch(how, warm, index) {
    if (busy || !session) return false;
    if (index === undefined) { index = turning ? turning.index : audioIndex; dropTurn(); }
    const seconds = place(), target = Object.assign({}, playingItem, { positionTicks: Math.round(seconds * ticks) });
    const subtitle = subtitleIndex, resting = flow.shown && video.paused && !video.error;
    if (warm && warm === warming) warming = null;
    if (flow.shown) freeze(seconds);
    run(async () => {
      stop("", "same");
      waiting();
      try { await play(target, index, subtitle, { how, warm, resting }); } catch (error) { leaveStage(); throw error; }
    });
    return true;
  }

  // Changer de version vide la balise vidéo : la dernière image reste posée dessus jusqu'à la suivante.
  const lastImage = $("#still"), brush = lastImage.getContext && lastImage.getContext("2d");
  let plate;
  function blind() {
    try {
      const pen = dab.getContext("2d");
      pen.drawImage(video, 0, 0, 8, 8);
      return !pen.getImageData(0, 0, 8, 8).data.some((value, i) => i % 4 < 3 && value > 3);
    } catch (_) { return true; }
  }
  // Une TV peut refuser de rendre l'image de son décodeur, ou la rendre noire : l'aperçu de Jellyfin la remplace.
  async function readyPlate() {
    plate = null;
    if (!blind()) return;
    const id = session.itemId;
    if (sheetFor !== id) await loadSheets(id);
    if (!session || session.itemId !== id || !sheets) return;
    const image = new Image();
    image.src = tileAt(place()).url;
    plate = image;
  }
  function freeze(seconds) {
    if (!brush || !lastImage.hidden) return;
    try {
      if (blind()) {
        const tile = plate && plate.naturalWidth && sheets && sheetFor === session.itemId && tileAt(seconds);
        if (!tile || !plate.src.endsWith(tile.url)) return;
        lastImage.width = sheets.width;
        lastImage.height = sheets.height;
        brush.drawImage(plate, tile.x * sheets.width, tile.y * sheets.height, sheets.width, sheets.height, 0, 0, sheets.width, sheets.height);
      } else {
        lastImage.width = Math.min(1920, video.videoWidth);
        lastImage.height = Math.round(lastImage.width * video.videoHeight / video.videoWidth);
        brush.drawImage(video, 0, 0, lastImage.width, lastImage.height);
      }
      lastImage.hidden = false;
    } catch (_) { /* Pas d'image à garder : le noir et le rond. */ }
  }
  function thaw() {
    plate = null;
    if (lastImage.hidden) return;
    lastImage.hidden = true;
    lastImage.width = lastImage.height = 0; // Rend la mémoire de l'image.
    if (session && !controls.hidden) display(true);
  }

  // Une autre langue refait le flux. Le film continue dans l'ancienne pendant que la nouvelle se prépare,
  // puis on bascule d'un coup.
  let turning;
  function dropTurn() {
    if (!turning) return;
    turning.dropped = true;
    if (turning.ready) release(turning);
    turning = null;
    sound.classList.remove("changing");
  }
  async function turn(index) {
    dropWarm();
    dropTurn();
    const task = turning = { index, how: flow.how, itemId: session.itemId };
    sound.classList.add("changing");
    readyPlate().catch(() => {});
    const prepared = (async () => {
      task.info = await negotiate(task.itemId, index, task.how, true);
      const better = betterWay(task.info, task.how);
      if (better && !task.dropped) {
        release(task);
        task.closed = false;
        task.how = better;
        task.info = await negotiate(task.itemId, index, better, true);
      }
      if (!task.dropped && !task.info.isDirectPlay) await window.LaternaLink.warm(task.info.manifestUrl, place(), () => task.dropped, 1);
      if (task.dropped) throw new Error("abandonné");
      task.ready = true;
    })().catch(() => { task.dropped = true; release(task); });
    // Un serveur trop long à préparer : bascule directe, comme avant.
    await Promise.race([prepared, new Promise(done => setTimeout(done, 15000))]);
    while (busy && turning === task) await new Promise(done => setTimeout(done, 100));
    if (turning !== task) return;
    turning = null;
    sound.classList.remove("changing");
    if (!task.ready) task.dropped = true;
    if (!relaunch(task.how, task.ready ? task : null, index) && task.ready) release(task);
  }

  function leaveStage() {
    if (session) return;
    ready();
    thaw();
    $("aside").hidden = true;
    refocus();
  }

  // Le décodeur refuse l'image. Une fois en cours de film, le même flux est rouvert ; sinon on descend d'un cran.
  function broken(message, cause) {
    if (!session) return;
    const how = flow.how, now = Date.now();
    note("error", { cause: cause || (video.error ? "video " + video.error.code + " " + (video.error.message || "") : "decodeur muet") });
    if (flow.shown && now - lastBreak > 300000) {
      lastBreak = now;
      if (relaunch(how)) return;
    }
    if (how.plain) return stop(message);
    // Sur une Samsung, un Dolby en retard vaut mieux que de perdre la 4K.
    const down = (dolby.ac3 || dolby.eac3) && !how.aac ? { aac: true } : lateDolby && !how.dolby && announced[soundOf()] && denied.indexOf(soundOf()) < 0 ? { dolby: true } : { plain: true };
    refused.set(session.itemId, down);
    const codec = soundOf();
    suspect = down.aac && !flow.shown && dolby[codec] ? { itemId: session.itemId, codec } : null;
    if (!relaunch(down.plain ? down : Object.assign({ step: how.step }, down))) stop(message);
  }

  function descend(step) {
    const warm = warming && warming.ready && warming.how.step && warming.index === audioIndex &&
      warming.how.step.targetBps >= step.targetBps * 2 / 3 && warming.how.step.targetBps <= step.targetBps * 1.5 ? warming : null;
    carried = { step: warm ? warm.how.step : step, at: Date.now(), climb: Math.min(600000, (carried ? carried.climb : 30000) * 2) };
    relaunch(Object.assign({}, flow.how, { step: carried.step }), warm);
  }

  function armLink() {
    const link = window.LaternaLink;
    if (link && !flow.meter) Object.assign(flow, { meter: link.meter(), stutter: link.stutter(), recovery: link.recovery() });
  }

  // Un film figé sans erreur : noté une fois par arrêt, avec ce que la TV avait en réserve. Vrai si le film est rouvert.
  function watchFreeze(now) {
    const at = video.currentTime;
    if (!flow.shown || video.paused || video.seeking || video.ended || at !== flow.stillAt) {
      flow.stillAt = at;
      flow.stillFrom = now;
      flow.stillTold = false;
    } else if (!flow.stillTold && now - flow.stillFrom >= 8000) {
      flow.stillTold = true;
      const stuck = ahead() > 1;
      note("stall", { cause: stuck ? "fige avec reserve" : "reserve vide", waitedMs: now - flow.stillFrom });
      // Le décodeur s'est arrêté sans le dire, le réseau n'y est pour rien : même suite qu'un refus.
      if (stuck && !flow.how.plain) {
        broken(T("Lecture impossible : la TV ne décode pas cette vidéo."), "fige avec reserve");
        return true;
      }
    }
    return false;
  }

  // Une lecture par seconde. Un débit seul ne déclenche jamais rien : il qualifie un blocage que l'on voit.
  function watchLink() {
    if (!session || !flow || busy || turning || document.hidden) return;
    armLink();
    if (!flow.meter) return;
    const link = window.LaternaLink, now = Date.now(), how = flow.how, need = flow.need;
    if (!hls) watchBuffer();
    if (watchFreeze(now)) return;
    if (!flow.shown || flow.seekAt) {
      const elapsed = now - (flow.shown ? flow.seekAt : flow.openedAt);
      if (flow.shown && (elapsed < 10000 || video.paused)) return;
      const measure = flow.meter.recent(elapsed), advice = link.opening(measure, need, elapsed, flow.cut);
      $("#waiting span").textContent = advice.hint ? T("Connexion lente…") : "";
      const step = advice.hint && !how.plain && !originalOnly ? link.next(link.rate(measure), need, how.step && how.step.tier ? how.step : null) : null;
      if (step) {
        if (advice.switchNow && warming && (warming.ready || warming.failed)) descend(step);
        else if (elapsed >= 35000 && link.proven(measure, need)) descend(step);
        else if (advice.prewarm && !warming) prepare({ step, aac: how.aac, dolby: how.dolby });
      } else if (elapsed >= 35000 && !flow.cut) {
        if (link.proven(measure, need)) stop(T("Lecture impossible : la connexion est trop lente."));
        // Les octets sont là, l'image non : le décodeur se tait au lieu de refuser.
        else if (!flow.shown && video.readyState < 2 && video.buffered.length) broken(T("Lecture impossible : la TV ne décode pas cette vidéo."));
      }
      return;
    }
    const recent = flow.meter.recent(30000);
    if (flow.waitAt && !flow.due && !video.paused && now - flow.waitAt >= 5000 && dry(recent)) flow.due = true;
    if ((flow.due || flow.early) && !how.plain && !originalOnly) {
      const step = link.next(link.rate(recent), need, how.step && how.step.tier ? how.step : null);
      if (!step) flow.due = flow.early = false;
      else if (flow.due && warming && (warming.ready || warming.failed)) { if (!video.paused) descend(step); }
      else if (!warming) prepare({ step, aac: how.aac, dolby: how.dolby });
      else if (!flow.due && now - flow.early > 60000) { flow.early = false; dropWarm(); }
      return;
    }
    climb(now, recent);
  }

  // Le réseau est revenu : un vrai morceau de l'original le prouve, puis on y remonte.
  function climb(now, recent) {
    if (!flow.how.step || !flow.how.step.tier || !flow.source || video.paused || now < flow.climbAt) return;
    if (!warming) {
      if (flow.recovery.check(now, recent, flow.source)) prepare({ aac: flow.how.aac, dolby: flow.how.dolby }, 12000000);
      return;
    }
    if (warming.ready && !betterWay(warming.info, warming.how) && (warming.info.isDirectPlay || warming.rate >= 1.3 * flow.source)) return relaunch(warming.how, warming);
    if (!warming.ready && !warming.failed) return;
    dropWarm();
    flow.recovery = window.LaternaLink.recovery();
    flow.climbAt = now + (carried ? carried.climb : 60000);
  }

  const ahead = () => {
    const spans = video.buffered, at = video.currentTime;
    for (let i = 0; i < spans.length; i++) if (at >= spans.start(i) - .1 && at <= spans.end(i)) return spans.end(i) - at;
    return 0;
  };
  // Une attente due au réseau : plus rien devant, et un débit mesuré sous le besoin.
  const dry = recent => flow.empty && !flow.cut && window.LaternaLink.slow(recent, flow.need);

  // Un fichier lu directement : ses requêtes sont invisibles, son tampon non.
  function watchBuffer() {
    const end = video.currentTime + ahead(), grown = Math.max(0, end - flow.end);
    if (!video.seeking && (grown || video.readyState < 3)) flow.meter.add(1000, Math.min(grown, 60) * flow.need / 8);
    flow.end = end;
  }

  function waitOver() {
    if (!flow || !flow.waitAt) return;
    const lasted = Date.now() - flow.waitAt;
    const recent = flow.meter && flow.meter.recent(30000);
    if (recent && dry(recent)) {
      const signal = flow.stutter.ended(Date.now(), lasted, window.LaternaLink.starved(recent, flow.need));
      if (signal === "switch") flow.due = true;
      else if (signal === "prewarm" && !flow.early) flow.early = Date.now();
    }
    flow.waitAt = 0;
  }

  // Ce qui est réellement à l'écran, lu sur l'image décodée.
  function served() {
    const box = $("#served"), wide = video.videoWidth;
    box.textContent = "";
    if (!session || !wide) return;
    const labels = [wide >= 3200 ? "4K" : wide >= 1800 ? "Full HD" : wide >= 1200 ? "720p" : "SD"];
    if (flow.copied && flow.range && flow.range !== "SDR") labels.push(/^DOVI/.test(flow.range) && vision ? "Dolby Vision" : "HDR");
    badges(box, labels);
  }

  function preparePause(item) {
    clearTimeout(logoTimer);
    pauseLogo.hidden = true;
    pauseText.hidden = false;
    pauseText.textContent = item.title || item.name;
    $("#pauseTitle small").textContent = item.subtitle || "";
    const id = item.seriesId || playId(item);
    const url = item.logoUrl || "/api/jellyfin/image?kind=logo&itemId=" + encodeURIComponent(id);
    pauseLogo.onload = () => {
      if (playingItem !== item) return;
      pauseLogo.hidden = false;
      pauseText.hidden = true;
    };
    pauseLogo.src = url;
  }

  async function prepareNext(item) {
    following = null;
    next.hidden = true;
    if (!item.seriesId) return;
    const current = session, data = await loadShow(item).catch(() => null);
    if (!data || current !== session) return;
    following = followingOf(data, item.id);
    next.hidden = !following;
  }

  async function advance(done) {
    const target = following;
    if (!target) return;
    await stop("", true, done);
    await play(target);
  }

  $("#leave").onclick = () => stop();
  next.onclick = () => run(() => advance());
  sound.onclick = () => trackMenu("audio");
  captions.onclick = () => trackMenu("subtitles");

  // ── Passer l'intro, épisode suivant, « toujours là ? » (§65) ───────────────

  function closeOffer() {
    clearInterval(countTimer);
    offer = "";
    prompt.hidden = true;
    prompt.textContent = "";
  }

  function propose(kind) {
    closeOffer();
    offer = kind;
    prompt.className = kind;
    prompt.hidden = false;
  }

  function checkMarkers() {
    if (!session || seekTarget != null || video.seeking || offer === "still") return;
    const time = video.currentTime, credits = markers.credits;
    const inside = span => span && time >= span.start && time < span.end - 1;
    // S'ils se chevauchent, celui qui finit le plus tard (`activeSkip`).
    const skip = [markers.intro, markers.recap].filter(inside).sort((a, b) => b.end - a.end)[0];
    if (skip) {
      if (offer !== "intro") {
        propose("intro");
        const el = button(prompt, skip === markers.intro ? T("Passer l’intro") : T("Passer le récap"), () => {
          video.currentTime = skip.end;
          closeOffer();
        });
        if (!controls.contains(document.activeElement) && tracks.hidden) el.focus();
      }
      return;
    }
    if (offer === "intro") closeOffer();
    if (credits == null) return;
    if (time < credits) {
      declined = false;
      if (offer === "next") closeOffer();
    } else if (following && !declined && !offer && tracks.hidden && !video.paused) offerNext();
  }

  // Au générique, ou à la fin du fichier quand Jellyfin n'a pas repéré de générique.
  function offerNext() {
    propose("next");
    controls.hidden = true;
    let left = 10;
    element(prompt, "strong", following.subtitle);
    button(prompt, video.ended ? T("Quitter") : T("Regarder le générique"), () => {
      if (video.ended) return stop();
      declined = true;
      closeOffer();
    });
    const go = button(prompt, "", () => advance(true));
    const fill = element(go, "i");
    go.appendChild(face(document.createElement("span"), "play", T("Épisode suivant")));
    go.focus();
    countTimer = setInterval(() => {
      if (video.paused && !video.ended) return;
      left--;
      fill.style.transform = "scaleX(" + (10 - left) / 10 + ")";
      if (left > 0) return;
      clearInterval(countTimer);
      if (unattended >= 3) return stillThere();
      unattended++;
      run(() => advance(true));
    }, 1000);
  }

  function stillThere() {
    video.pause();
    propose("still");
    controls.hidden = true;
    element(prompt, "h1", T("Vous êtes toujours là ?"));
    button(prompt, T("Continuer"), () => { unattended = 0; return advance(true); }).focus();
    button(prompt, T("Quitter"), () => stop("", false, true));
  }

  function offerKey(key, isBack) {
    const nodes = Array.from(prompt.querySelectorAll("button")), at = nodes.indexOf(document.activeElement);
    if (isBack) return offer === "next" ? nodes[0].click() : stop("", false, true);
    if (key === 413) return stop();
    if (key === 13) return (nodes[at] || nodes[nodes.length - 1]).click();
    if (key === 37 || key === 38 || key === 39 || key === 40) {
      const target = nodes[at < 0 ? nodes.length - 1 : at + (key === 37 || key === 38 ? -1 : 1)];
      if (target) target.focus();
    } else if (offer === "next") {
      if (key === 19 || (key === 10252 && !video.paused)) video.pause();
      else video.play().catch(() => {});
    }
  }

  // ── Menus du lecteur ───────────────────────────────────────────────────────

  function openMenu(kind, title) {
    // Un menu ouvert depuis un autre (« Qualité ») garde le même bouton.
    if (!tracks.contains(document.activeElement)) opener = controls.contains(document.activeElement) ? document.activeElement : null;
    tracks.hidden = false;
    tracks.dataset.kind = kind;
    tracks.textContent = "";
    clearTimeout(hideTimer);
    glide(tracks, 0, opener && tools.contains(opener) ? -1.2 : 1.2, true);
    if (title) element(tracks, "h2", title);
  }

  function closeMenu() {
    tracks.hidden = true;
    show();
    if (opener && session) opener.focus();
  }

  $("#options").onclick = () => {
    openMenu("options", T("Options"));
    const item = playingItem;
    const options = [["again", T("Depuis le début"), () => {
      clearTimeout(seekTimer);
      seekTarget = null;
      seekCount = 0;
      video.currentTime = 0;
      video.play().catch(show);
      show();
    }]];
    // Audio et Sous-titres ont déjà leur bouton : ne pas les répéter ici.
    if (item.seriesId) options.push(["list", T("Tous les épisodes"), async () => {
      if (mode === "episodes") return stop();
      await stop("", true);
      await episodes(byJellyfin.get(item.seriesId) || { jellyfinItemId: item.seriesId, title: item.title, logoUrl: item.logoUrl }, item.id);
      refreshFeeds();
    }]);
    if (item.tmdbId && saved) {
      const included = saved.has(keyOf(item));
      options.push([included ? "check" : "plus", included ? T("Retirer de ma liste") : T("Ajouter à ma liste"), async () => {
        await toggleSaved(item);
        closeMenu();
      }]);
    }
    options.push(["quality", T("Qualité"), () => { trackMenu("quality"); }]);
    choices = options;
    choice = 0;
    options.forEach(([icon, label, action]) => face(button(tracks, "", () => {
      tracks.hidden = true;
      return action();
    }), icon, label));
    tracks.querySelector("button").focus();
  };

  // Les mêmes réglages que le site, sous la même clé (`subtitleStyle.ts`) : taille, couleur, fond.
  const styleKey = "cine:subtitle-style";
  const styleChoices = [
    ["size", T("Taille"), [[0.75, T("Très petite")], [0.875, T("Petite")], [1, T("Normale")], [1.2, T("Grande")], [1.45, T("Très grande")]]],
    ["color", T("Couleur"), [["white", T("Blanc")], ["yellow", T("Jaune")]]],
    ["background", T("Fond"), [["shadow", T("Ombre")], ["box", T("Boîte")], ["none", T("Aucun")]]]
  ];
  let cueStyle = { size: 1, color: "white", background: "shadow" }, cueRule;
  try {
    const kept = JSON.parse(localStorage.getItem(styleKey));
    if (kept && kept.v === 2) styleChoices.forEach(([name, , values]) => {
      if (values.some(([value]) => value === kept[name])) cueStyle[name] = kept[name];
    });
  } catch (_) { /* Stockage fermé : les valeurs par défaut. */ }

  const cueLook = () => "color:" + (cueStyle.color === "yellow" ? "#f2e14c" : "#ffffff") +
    ";background-color:" + (cueStyle.background === "box" ? "rgba(0,0,0,0.72)" : "transparent") +
    ";text-shadow:" + (cueStyle.background === "shadow" ? "0 2px 6px rgba(0,0,0,0.9),0 0 2px #000" : "none");

  // Calculée ici : `min()` et `clamp()`, qu'emploie le site, sont inconnus de Chromium 63.
  function applyStyle() {
    const size = cueStyle.size;
    const px = Math.min(Math.round(48 * size), Math.max(8, Math.round(9.75 * size),
      Math.min(size * (6.45 + .028275 * innerHeight), size * (7.35 + .0171 * innerWidth))));
    const css = "font-size:" + px.toFixed(2) + "px;" + cueLook();
    sample.style.cssText = css;
    const sheet = document.styleSheets[0];
    if (!sheet) return;
    if (cueRule != null) sheet.deleteRule(cueRule);
    cueRule = sheet.insertRule("video::cue{" + css + "}", cueRule == null ? sheet.cssRules.length : cueRule);
  }

  // Gauche et droite changent la valeur, aussitôt gardée. OK ferme : il n’y a rien d’autre à valider.
  function changeStyle(step) {
    const [name, , values] = styleChoices[choice];
    const next = values.findIndex(([value]) => value === cueStyle[name]) + step;
    if (!values[next]) return;
    cueStyle[name] = values[next][0];
    try { localStorage.setItem(styleKey, JSON.stringify(Object.assign({ v: 2 }, cueStyle))); } catch (_) { /* Vaut pour cette séance. */ }
    applyStyle();
    drawStyle();
  }

  // L'exemple prend la place des sous-titres : on juge le réglage sur l'image, même entre deux répliques.
  function drawStyle() {
    tracks.textContent = "";
    element(tracks, "h2", T("Apparence"));
    styleChoices.forEach(([name, label, values], i) => {
      const row = button(tracks, label, closeMenu);
      const at = values.findIndex(([value]) => value === cueStyle[name]);
      const value = element(row, "em", values[at][1]);
      value.className = (at ? "" : "first ") + (at < values.length - 1 ? "" : "last");
      if (i === choice) row.focus();
    });
  }
  look.onclick = () => {
    openMenu("look");
    $("aside").className = "styling";
    choices = styleChoices;
    choice = 0;
    drawStyle();
  };

  function setSubtitle(index) {
    const old = video.querySelector("track");
    if (old) { old.track.mode = "disabled"; old.remove(); }
    subtitleIndex = index;
    controls.className = index == null ? "" : "captioned";
    const sub = subtitles.find(track => track.index === index);
    if (!sub) return;
    const track = element(video, "track");
    track.kind = "subtitles";
    track.srclang = sub.language || "und";
    track.onerror = () => {
      if (!track.parentNode) return;
      setSubtitle(null);
      show();
      openMenu("audio", T("Sous-titres"));
      element(tracks, "p", T("Cette piste est indisponible."));
      choices = [];
      button(tracks, T("Fermer"), closeMenu).focus();
    };
    track.src = sub.url;
    track.track.mode = "showing";
  }

  // Les codes des fichiers et de Jellyfin, ramenés à deux lettres (`normaliseLanguage`).
  const twoLetters = {
    fre: "fr", fra: "fr", ger: "de", deu: "de", dut: "nl", nld: "nl", chi: "zh", zho: "zh", cze: "cs", ces: "cs", gre: "el", ell: "el",
    rum: "ro", ron: "ro", eng: "en", spa: "es", ita: "it", por: "pt", rus: "ru", jpn: "ja", kor: "ko", ara: "ar", heb: "he", hin: "hi",
    tur: "tr", pol: "pl", swe: "sv", nor: "no", dan: "da", fin: "fi", hun: "hu", ukr: "uk", tha: "th", vie: "vi", ind: "id", cat: "ca"
  };
  // Écrits ici : `Intl.DisplayNames` n'existe pas dans Chromium 63.
  const languages = {
    fr: T("Français"), en: T("Anglais"), es: T("Espagnol"), de: T("Allemand"), it: T("Italien"), pt: T("Portugais"), ja: T("Japonais"), ko: T("Coréen"),
    zh: T("Chinois"), ru: T("Russe"), ar: T("Arabe"), nl: T("Néerlandais"), pl: T("Polonais"), sv: T("Suédois"), no: T("Norvégien"), da: T("Danois"),
    fi: T("Finnois"), tr: T("Turc"), el: T("Grec"), cs: T("Tchèque"), hu: T("Hongrois"), ro: T("Roumain"), he: T("Hébreu"), hi: "Hindi", uk: T("Ukrainien"),
    th: T("Thaï"), vi: T("Vietnamien"), id: T("Indonésien"), ca: T("Catalan")
  };
  const named = [[/\b(vff|vfq|vfi|vf|vfb)\b|fran[çc]ais|french/i, "fr"], [/\benglish\b|anglais/i, "en"], [/espa[ñn]ol|spanish|espagnol/i, "es"],
    [/deutsch|german|allemand/i, "de"], [/italiano|italian|italien/i, "it"], [/portugu[êe]s|portuguese/i, "pt"], [/japanese|japonais/i, "ja"]];
  function normalise(code) {
    const base = (code || "").trim().toLowerCase().split(/[-_]/)[0];
    return !base || ["und", "mis", "zxx", "mul"].includes(base) ? null : twoLetters[base] || base;
  }
  function languageOf(track) {
    const found = normalise(track.language) ? null : named.find(([pattern]) => pattern.test(track.title || ""));
    return normalise(track.language) || (found ? found[1] : null);
  }
  const isForced = track => track.isForced || /(^|[^a-zà-ÿ])forc(é|ée|és|ées|ed)([^a-zà-ÿ]|$)/i.test(track.title || "");
  const isDescribed = track => /\bad\b|audio[- ]?description|descriptive|narration|malvoyant/i.test(track.title || "");
  const isCommentary = track => /commentaire|commentary|director'?s? track/i.test(track.title || "");
  const isImpaired = track => track.isHearingImpaired || /\b(sdh|hi|hoh|cc)\b|malentendant|hearing/i.test(track.title || "");

  // Les cinq modes du compte Jellyfin, comme sur le site (`chooseSubtitleTrack`).
  function chooseSubtitle(tracks, prefs, spoken) {
    const mode = prefs.subtitleMode || "Default", wanted = normalise(prefs.subtitleLanguage);
    if (mode === "None" || !tracks.length) return null;
    const mine = tracks.filter(track => !wanted || languageOf(track) === wanted);
    const heard = () => tracks.find(track => isForced(track) && spoken && languageOf(track) === spoken);
    if (mode === "OnlyForced") return (wanted ? mine.find(isForced) : heard()) || null;
    if (!wanted && mode !== "Always") return heard() || tracks.find(track => track.isDefault) || null;
    if ((mode === "Smart" || mode === "Default") && spoken === wanted) return mine.find(isForced) || null;
    const full = mine.filter(track => !isForced(track));
    if (!full.length) return mine[0] || null;
    if (!wanted) return full[0];
    const aside = track => (isCommentary(track) ? 4 : 0) + (isImpaired(track) ? 2 : 0) + (track.isDefault ? 0 : 1);
    return full.reduce((best, track) => aside(track) < aside(best) ? track : best);
  }

  // La langue en grand, ce qui départage en petit. Un nom ne se répète que si deux pistes se confondent.
  function describe(items, isAudio) {
    const labels = items.map(track => {
      const code = languageOf(track), title = track.title || "";
      const region = /\bvfq\b|qu[ée]b[ée]cois|canad/i.test(title) ? " (Canada)" : /latino/i.test(title) ? T(" (Amérique latine)") : "";
      const name = track.index === null ? track.title : code ? (languages[code] || code.toUpperCase()) + region : title || T("Piste ") + track.index;
      const profile = (track.profile || "") + " " + (track.codec || "");
      const notes = isAudio ? [
        code && code === original ? T("Version originale") : "", isDescribed(track) ? T("Audiodescription") : isCommentary(track) ? T("Commentaire") : "",
        /atmos/i.test(profile) && dolby.eac3 ? "Dolby Atmos" : "", { 1: "Mono", 2: T("Stéréo"), 6: "5.1", 8: "7.1" }[track.channels]
      ] : [isForced(track) ? T("Forcés") : "", isImpaired(track) ? T("Malentendants") : "", isCommentary(track) ? T("Commentaire") : ""];
      return { name, note: notes.filter(Boolean).join(" · "), title };
    });
    labels.forEach((label, i) => {
      if (labels.some((other, j) => i !== j && other.name === label.name && other.note === label.note)) label.extra = label.title || T("Piste ") + items[i].index;
    });
    return labels.map(label => ({ name: label.name, note: [label.note, label.extra !== label.name && label.extra].filter(Boolean).join(" · ") }));
  }

  const heard = () => turning ? turning.index : audioIndex;

  function trackMenu(kind) {
    const isAudio = kind === "audio";
    const current = isAudio ? heard() : kind === "quality" ? originalOnly : subtitleIndex;
    choices = kind === "quality" ? qualities : isAudio ? audio : [{ index: null, title: T("Désactivés") }].concat(subtitles);
    if (!choices.length) return;
    openMenu(kind);
    choice = Math.max(0, choices.findIndex(item => item.index === current));
    drawChoices();
  }

  const qualities = [
    { index: false, title: T("Automatique"), hint: T("S’adapte si la connexion est trop lente") },
    { index: true, title: T("Originale"), hint: T("Toujours le fichier d’origine") }
  ];

  async function pickTrack(item, isAudio) {
    tracks.hidden = true;
    if (item.hint) {
      closeMenu();
      busy = null; // Le bouton du menu tient encore la main : une version peut être rouverte aussitôt.
      return writeQuality(item.index);
    }
    const code = item.index === null ? null : languageOf(item);
    kept.series = playingItem.seriesId;
    if (!isAudio) {
      kept.subtitle = item.index === null ? null : { language: code, forced: isForced(item) };
      setSubtitle(item.index);
      return closeMenu();
    }
    closeMenu();
    if (item.index === heard()) return;
    kept.audio = code;
    const target = playingItem;
    // Deux épisodes passés à la main dans une langue en font celle de la série, sur tous les appareils.
    if (target.seriesId && code) api("/api/player/series-language", { itemId: target.id, language: item.language || code }).catch(() => {});
    // Revenue à la langue qui joue encore : rien à refaire.
    if (item.index === audioIndex) return dropTurn();
    turn(item.index);
  }

  function drawChoices() {
    const kind = tracks.dataset.kind, isAudio = kind === "audio";
    const labels = kind === "quality" ? choices.map(item => ({ name: item.title, note: item.hint })) : describe(choices, isAudio);
    tracks.textContent = "";
    element(tracks, "h2", { audio: "Audio", quality: T("Qualité") }[kind] || T("Sous-titres"));
    // Sept pistes au plus, la sélection au milieu.
    const start = Math.max(0, Math.min(choice - 3, choices.length - 7));
    choices.slice(start, start + 7).forEach((item, i) => {
      const active = item.index === (isAudio ? heard() : kind === "quality" ? originalOnly : subtitleIndex), label = labels[start + i];
      const option = button(tracks, "", () => pickTrack(item, isAudio));
      if (active) face(option, "check");
      const text = element(option, "span", label.name);
      if (label.note) element(text, "small", label.note);
      if (start + i === choice) option.focus();
    });
  }

  // ── Barre, avance rapide et aperçu ─────────────────────────────────────────

  function display(force) {
    if (!lastImage.hidden) return; // La nouvelle version n'a pas encore d'heure : la barre garde la sienne.
    const time = seekTarget == null ? video.currentTime : seekTarget;
    const second = Math.floor(time);
    if (!force && second === lastSecond && !$("#seek").hidden) return;
    lastSecond = second;
    const length = Number.isFinite(video.duration) ? video.duration : 0;
    bar.firstChild.style.width = (length ? 100 * time / length : 0) + "%";
    $("#elapsed").textContent = clock(time);
    $("#timecode").textContent = clock(length);
    $("#seek").hidden = !length;
    if (force) $("#state").className = video.paused ? "play" : "pause";
  }

  const frame = $("#frame");
  // Les planches d'aperçus de Jellyfin. Demandées au premier saut, une seule en mémoire.
  let sheets, sheetFor;
  async function loadSheets(id) {
    sheetFor = id;
    sheets = null;
    const info = await api("/api/jellyfin/trickplay/info?itemId=" + encodeURIComponent(id)).catch(() => null);
    if (sheetFor === id) sheets = info && info.thumbnailCount && info.intervalMs ? info : null;
  }
  function tileAt(time) {
    const per = sheets.tileWidth * sheets.tileHeight;
    const n = Math.min(sheets.thumbnailCount - 1, Math.floor(time * 1000 / sheets.intervalMs)), spot = n % per;
    return {
      x: spot % sheets.tileWidth, y: Math.floor(spot / sheets.tileWidth),
      url: "/api/jellyfin/trickplay/tile?itemId=" + encodeURIComponent(sheetFor) + "&width=" + sheets.width + "&index=" + Math.floor(n / per)
    };
  }
  async function showFrame(time) {
    const id = session.itemId;
    if (sheetFor !== id) {
      await loadSheets(id);
      if (seekTarget == null || !session) return;
      time = seekTarget;
    }
    if (!sheets || !video.duration) return;
    const { x, y, url } = tileAt(time), img = frame.firstChild || element(frame, "img");
    if (img.getAttribute("src") !== url) {
      frame.hidden = true;
      img.alt = "";
      img.onload = () => { frame.hidden = seekTarget == null; };
      img.src = url;
    }
    const width = 17, height = width * sheets.height / sheets.width;
    frame.style.height = height + "vw";
    img.style.width = width * sheets.tileWidth + "vw";
    img.style.transform = "translate(" + -x * width + "vw," + -y * height + "vw)";
    const vw = innerWidth / 100, at = bar.offsetLeft / vw + bar.offsetWidth / vw * time / video.duration - width / 2;
    frame.style.left = Math.max(bar.offsetLeft / vw, Math.min(at, (bar.offsetLeft + bar.offsetWidth) / vw - width)) + "vw";
    if (img.complete && img.naturalWidth) frame.hidden = false;
  }

  function hideFrame() {
    frame.hidden = true;
    frame.textContent = "";
    $("#seek").className = "";
  }

  // Le menu au-dessus de son bouton, ou dessous pour ceux du haut. Rend la hauteur prise depuis le bas.
  function placeMenu() {
    const from = (opener || captions).getBoundingClientRect(), vw = innerWidth / 100, width = tracks.offsetWidth;
    const middle = from.left + from.width / 2, under = from.top < innerHeight / 2;
    const left = Math.max(5 * vw, Math.min(middle - width / 2, innerWidth - 5 * vw - width));
    tracks.className = under ? "under" : "";
    tracks.style.cssText = "left:" + left + "px;--tip:" + (middle - left) + "px;" +
      (under ? "top:" + (from.bottom + 1.3 * vw) : "bottom:" + (innerHeight - from.top + 1.3 * vw)) + "px";
    return under ? 0 : innerHeight - from.top + 1.3 * vw + tracks.offsetHeight;
  }

  // La place des sous-titres suit ce qui est à l'écran, qui que ce soit qui l'ait affiché ou retiré : au-dessus
  // de la barre, du bouton « Passer l'intro » ou du menu. Un menu trop haut les efface le temps du choix.
  function layCues() {
    const vh = innerHeight / 100, menu = tracks.hidden || controls.hidden ? 0 : placeMenu();
    [timing, tools].forEach(line => Array.from(line.children).forEach(el => { el.classList.toggle("open", !tracks.hidden && el === opener); }));
    const lift = controls.hidden ? 5 * vh : Math.max(offer === "intro" && tracks.hidden ? 30 * vh : 20 * vh, menu && menu + vh);
    $("aside").style.setProperty("--lift", -lift + "px");
    $("aside").dataset.cues = !frame.hidden || lift > 72 * vh ? "off" : "";
    $("#preview").style.bottom = menu + 2.5 * vh + "px";
  }
  const watched = new MutationObserver(layCues);
  // Jamais « class » : le placement l'écrit, et se rappellerait lui-même sans fin.
  [controls, tracks, frame, prompt].forEach(el => watched.observe(el, { attributes: true, attributeFilter: ["hidden", "data-kind"] }));
  // Et une fois d'avance : à la première lecture, la barre est déjà là, rien ne change donc rien ne préviendrait.
  layCues();
  addEventListener("resize", layCues);

  function show() {
    video.className = "";
    $("aside").className = "";
    if (!session) return;
    display(true);
    controls.hidden = false;
    clearTimeout(hideTimer);
    clearTimeout(logoTimer);
    if (video.paused) {
      if (!pauseLogo.hasAttribute("src")) logoTimer = setTimeout(() => preparePause(playingItem), 12000);
      // Un seul changement sur une image fixe. Aucune animation périodique.
      hideTimer = setTimeout(() => {
        if (!session || !video.paused || !tracks.hidden || !video.readyState) return;
        document.activeElement.blur();
        video.className = "idle";
        controls.hidden = true;
      }, 20000);
    } else hideTimer = setTimeout(() => {
      if (!tracks.hidden) return;
      if (controls.contains(document.activeElement)) document.activeElement.blur();
      controls.hidden = true;
      if (offer) prompt.querySelector("button").focus();
    }, 3500);
  }

  // `change` : la même lecture reprise dans une autre version, `{ how, warm, resting }`.
  async function play(item, audioStreamIndex, subtitle, change) {
    if (change) return open(item, audioStreamIndex, subtitle, change);
    const task = busy;
    stopClip();
    // Le noir et le rond dès l'appui, avant même la réponse du serveur : la télécommande a été entendue.
    video.className = $("aside").className = "";
    aim("play");
    tracks.hidden = controls.hidden = true;
    waiting(true);
    $("aside").hidden = false;
    try { await open(item, audioStreamIndex, subtitle); } catch (error) { if (busy === task) leaveStage(); throw error; }
  }

  async function open(item, audioStreamIndex, subtitle, change) {
    const itemId = playId(item);
    const task = busy;
    opening = task;
    let how = change ? change.how : Object.assign({}, refused.get(itemId));
    // Un réseau faible il y a moins de deux minutes : ne pas refaire subir le même blocage.
    if (!change && !how.plain && carried && Date.now() - carried.at < 120000) how.step = carried.step;
    // Un changement de version sait déjà tout : ni attente, ni requête.
    const knowing = change ? Promise.resolve(null) : api("/api/jellyfin/playback-state/" + encodeURIComponent(itemId)).catch(() => null);
    // Zéro veut dire « depuis le début ». Absente, la position est celle que le serveur connaît.
    const from = state => item.positionTicks == null && state ? Math.round(state.resumeSeconds * ticks) : item.positionTicks || 0;
    const abandon = async info => {
      if (change && change.warm) return release(change.warm);
      return api(playback + "stop", {
        itemId, positionTicks: from(await knowing), mediaSourceId: info.mediaSourceId, playSessionId: info.playSessionId
      }).catch(() => {});
    };
    const engineReady = loadEngine();
    const ask = async index => {
      const info = await negotiate(itemId, index, how);
      const better = opening === task && betterWay(info, how);
      if (!better) return info;
      await abandon(info);
      how = better;
      return negotiate(itemId, index, how);
    };
    let [info, state] = await Promise.all([change && change.warm ? change.warm.info : ask(audioStreamIndex), knowing]);
    if (opening !== task) return abandon(info);
    const positionTicks = from(state);
    const prefs = state && state.preferences;
    if (kept.series !== item.seriesId || !item.seriesId) kept = { series: item.seriesId };
    if (audioStreamIndex == null) {
      const language = kept.audio || (prefs && !prefs.playDefaultAudioTrack && normalise(prefs.audioLanguage));
      const heard = (info.audioTracks || []).find(track => track.index === info.audioStreamIndex);
      const better = language && heard && languageOf(heard) !== language &&
        info.audioTracks.find(track => languageOf(track) === language && !isDescribed(track) && !isCommentary(track));
      if (better) {
        await abandon(info);
        info = await ask(better.index);
        if (opening !== task) return abandon(info);
      }
    }
    // Un fichier lu directement par la balise vidéo n'attend pas hls.js.
    if (!info.isDirectPlay) await engineReady;
    const start = positionTicks / ticks, link = window.LaternaLink;
    // Jellyfin encode à partir du premier segment demandé : commencer par celui de la reprise, pas par le début.
    if (link && start && !(change && change.warm) && info.playbackInfo.playMethod === "Transcode") {
      await link.warm(info.manifestUrl, start, () => opening !== task, 1).catch(() => {});
    }
    if (opening !== task) return abandon(info);
    opening = null;
    const mse = link && window.Hls && window.Hls.isSupported();
    audio = info.audioTracks || [];
    audioIndex = info.audioStreamIndex;
    original = normalise(info.originalLanguage);
    subtitles = (info.subtitleTracks || []).filter(sub => sub.isText !== false && sub.url);
    subtitleIndex = null;
    markers = { intro: info.introSkip, recap: info.recapSkip, credits: info.creditsStart };
    declined = false;
    playingItem = item;
    session = {
      itemId, positionTicks, mediaSourceId: info.mediaSourceId, playSessionId: info.playSessionId,
      playMethod: info.playbackInfo.playMethod
    };
    const facts = info.playbackInfo;
    flow = {
      how, openedAt: Date.now(), need: needOf(info, how), source: info.sourceBitrateBps, end: start,
      copied: facts.playMethod !== "Transcode", range: facts.video && facts.video.rangeType,
      climbAt: Date.now() + (carried ? carried.climb : 0)
    };
    armLink();
    linkTimer = setInterval(watchLink, 1000);
    if (mode === "episodes") selected = Math.max(0, list.findIndex(ep => ep.id === itemId));
    progressTimer = setInterval(() => { if (!video.paused) report("progress"); }, 10000);
    sound.disabled = !audio.length;
    captions.disabled = look.disabled = !subtitles.length;
    applyStyle();
    prepareNext(item);
    $("aside").hidden = false;
    $("#now strong").textContent = item.title || item.name;
    $("#episode").textContent = item.subtitle || "";
    // Le rond seul jusqu'à la première image : la barre arrive avec elle (`onplaying`). Sur une image
    // gardée, il ne vient que si l'attente se voit, et une barre cachée le reste.
    waiting(lastImage.hidden);
    flow.quiet = !lastImage.hidden && controls.hidden && !change.resting;
    if (!info.isDirectPlay && mse) {
      // La réserve se compte en octets : une minute de 1080p, une dizaine de secondes de 4K.
      const Loader = window.Hls.DefaultConfig.loader;
      hls = new window.Hls({
        // La liste maître, débarrassée de ce qui ferait échouer un film HDR (`tidy`, link.js).
        pLoader: class extends Loader {
          load(context, config, callbacks) {
            super.load(context, config, context.type !== "manifest" ? callbacks : Object.assign({}, callbacks, {
              onSuccess: (response, ...rest) => {
                response.data = link.tidy(response.data, vision);
                callbacks.onSuccess(response, ...rest);
              }
            }));
          }
        },
        autoStartLoad: false,
        backBufferLength: 6,
        maxBufferLength: 10,
        maxMaxBufferLength: 60,
        maxBufferSize: 64 * 1024 * 1024,
        xhrSetup: xhr => { if (flow && flow.meter) flow.meter.watch(xhr); },
      });
      let tries = 0, parsed = false, mended = false;
      const player = hls, current = session;
      // Le Dolby va dans sa propre piste : la TV peut le refuser mêlé à l'image.
      hls.on(window.Hls.Events.MEDIA_ATTACHED, (_, data) => { if (data.mediaSource) link.apart(data.mediaSource); });
      hls.on(window.Hls.Events.MANIFEST_PARSED, () => {
        parsed = true;
        player.startLoad(start);
      });
      hls.on(window.Hls.Events.FRAG_BUFFERED, () => { tries = 0; if (flow) flow.cut = false; });
      hls.on(window.Hls.Events.ERROR, (_, data) => {
        if (player !== hls) return;
        const network = data.type === window.Hls.ErrorTypes.NETWORK_ERROR;
        // Aucune réponse du tout : une coupure, jamais traitée comme une lenteur.
        if (network && data.response && data.response.code === 0) flow.cut = true;
        if (!data.fatal) return;
        if (network && tries < 6) {
          setTimeout(() => {
            if (player !== hls || session !== current) return;
            if (parsed) player.startLoad(place());
            else player.loadSource(info.manifestUrl);
          }, Math.min(15000, 1000 * Math.pow(2, tries++)));
          return;
        }
        if (network) return stop(T("Connexion interrompue. Vérifiez le réseau de la TV."));
        if (data.type === window.Hls.ErrorTypes.MEDIA_ERROR && flow.shown && !mended && !video.error) {
          mended = true;
          const at = place();
          player.recoverMediaError();
          return player.startLoad(at);
        }
        if (data.details === "manifestIncompatibleCodecsError" && !how.step && !how.plain && relaunch(Object.assign({}, how, { step: CONVERTED }))) return;
        broken(T("Lecture impossible : la TV ne décode pas cette vidéo."),
          [data.details, data.mimeType, data.error && data.error.message].filter(Boolean).join(" | "));
      });
      hls.loadSource(info.manifestUrl);
      hls.attachMedia(video);
    } else {
      video.onloadedmetadata = () => { if (start) video.currentTime = start; };
      video.src = info.manifestUrl;
    }
    if (change && change.resting) { if (lastImage.hidden) show(); }
    else video.play().catch(show);
    // Le choix fait à la main d'abord, puis les réglages du compte.
    const spoken = audio.find(track => track.index === audioIndex);
    if (subtitle !== undefined) setSubtitle(subtitle);
    else {
      const wish = kept.subtitle, match = wish === undefined
        ? prefs && chooseSubtitle(subtitles, prefs, spoken ? languageOf(spoken) : null)
        : wish && (subtitles.find(track => languageOf(track) === wish.language && isForced(track) === wish.forced) ||
          subtitles.find(track => languageOf(track) === wish.language));
      if (match) setSubtitle(match.index);
    }
  }

  let waitTimer;
  function ready() {
    clearTimeout(waitTimer);
    $("#waiting").hidden = true;
  }
  // `now` : une ouverture. En cours de film, une attente de moins d'une demi-seconde ne se montre pas.
  function waiting(now) {
    clearTimeout(waitTimer);
    if (now) { $("#waiting span").textContent = ""; $("#waiting").hidden = false; return; }
    waitTimer = setTimeout(() => { if (session && !video.ended) $("#waiting").hidden = false; }, 500);
  }
  video.onwaiting = () => {
    waiting();
    if (!flow || !flow.shown || video.seeking || flow.waitAt) return;
    flow.waitAt = Date.now();
    flow.empty = ahead() < .6;
  };
  video.onseeking = () => { if (flow) { flow.waitAt = 0; if (flow.shown) flow.seekAt = Date.now(); } };
  video.oncanplay = video.onseeked = () => {
    ready();
    if (!flow || video.seeking) return;
    if (video.paused && !lastImage.hidden) { thaw(); show(); }
    flow.shown = true;
    flow.seekAt = 0;
    // L'image est venue seule : la version préparée pendant cette attente ne servira pas.
    if (!flow.due && !flow.early && warming && warming.how.step) dropWarm();
  };
  video.onresize = served;

  // Le bouton lecture et la barre sont deux sélections : les montrer ensemble faisait croire à deux curseurs.
  function aim(at) { $("#seek").dataset.at = at; }

  function seek(direction) {
    if (direction !== seekDirection) seekCount = 0;
    seekDirection = direction;
    const step = seekCount < 4 ? 10 : seekCount < 10 ? 30 : 60;
    const base = seekTarget == null ? video.currentTime : seekTarget;
    seekTarget = Math.max(0, base + direction * step);
    if (Number.isFinite(video.duration)) seekTarget = Math.min(Math.max(0, video.duration - 1), seekTarget);
    seekCount++;
    $("#seek").className = "seeking";
    showFrame(seekTarget);
    clearTimeout(seekTimer);
    seekTimer = setTimeout(() => {
      const target = seekTarget;
      seekTarget = null;
      seekCount = 0;
      hideFrame();
      if (session) video.currentTime = target;
    }, 350);
  }

  video.onclick = () => {
    if (!tracks.hidden) closeMenu();
    else if (video.className === "idle") show();
    else if (video.paused) video.play().catch(show);
    else video.pause();
  };
  video.ontimeupdate = () => {
    if (!controls.hidden) display();
    checkMarkers();
  };
  video.onpause = video.onplaying = () => {
    // À la fin du fichier, « pause » précède « ended » : les commandes n'ont pas à paraître.
    if (!session || video.ended) return;
    ready();
    if (!video.paused) waitOver();
    else if (flow) flow.waitAt = 0;
    served();
    const quiet = flow && flow.quiet;
    if (!video.paused) {
      confirmRefusal();
      // Deux images plus tard, la nouvelle est vraiment à l'écran.
      if (!lastImage.hidden) requestAnimationFrame(() => requestAnimationFrame(thaw));
      if (flow) flow.quiet = false;
    }
    if (!quiet && offer !== "next" && offer !== "still") show();
    report("progress");
  };
  video.onended = () => {
    if (offer === "next" || offer === "still") return;
    if (!following) return stop();
    tracks.hidden = true;
    offerNext();
  };
  video.onerror = () => broken(T("Lecture impossible : la TV ne décode pas cette vidéo."));
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) { stopClip(); if (session) video.pause(); return; }
    // La TV sort de veille : la bibliothèque a pu changer depuis. En fond, l'écran reste utilisable.
    if (library && !session && !busy && Date.now() - loadedAt > 900000) load().then(settle).catch(() => {});
  });
  window.addEventListener("pagehide", () => {
    if (session) {
      session.positionTicks = Math.round(video.currentTime * ticks) || session.positionTicks;
      dropWarm();
      navigator.sendBeacon(playback + "stop", JSON.stringify(session));
    }
  });

  // ── Télécommande ───────────────────────────────────────────────────────────

  document.addEventListener("keydown", event => {
    const key = event.keyCode;
    // Un vrai clavier branché à la TV écrit aussi dans la recherche.
    if (mode === "search" && !session && !busy && !event.ctrlKey && !event.metaKey && !event.altKey) {
      if ((event.key || "").length === 1 || (key === 8 && query)) {
        event.preventDefault();
        return type(key === 8 ? "" : event.key.toLowerCase());
      }
    }
    const isBack = key === 10009 || key === 27 || key === 8;
    if (adding && !form.hidden && (key === 10009 || key === 27)) {
      event.preventDefault();
      return run(chooseProfile);
    }
    if (mode === "profiles") {
      if (isBack && !profileBack && !packaged) return;
      event.preventDefault();
      if (busy) return;
      if (isBack) return profileBack ? profileBack() : history.go(-2);
      const active = document.activeElement;
      const row = $(".peopleRow");
      const cards = Array.from(row.querySelectorAll("button"));
      const tools = Array.from(panel.children).filter(el => el.tagName === "BUTTON");
      if (key === 13 && !event.repeat && panel.contains(active)) return active.click();
      const left = key === 37, up = key === 38;
      if (!left && !up && key !== 39 && key !== 40) return;
      const index = cards.indexOf(active);
      if (index >= 0) {
        if (key === 40) { row.last = active; tools[0].focus(); }
        else if (!up && cards[index + (left ? -1 : 1)]) cards[index + (left ? -1 : 1)].focus();
      } else {
        const next = tools[tools.indexOf(active) + (left || up ? -1 : 1)];
        if (next) next.focus();
        else if (up && cards.length) (row.last || cards[0]).focus();
      }
      return;
    }
    keepTurning();
    if (!form.hidden && (key === 8 || key === 37 || key === 39 || key === 13)) return;
    if (!isBack && ![13, 37, 38, 39, 40, 415, 19, 10252, 413].includes(key)) return;
    if (isBack && opening) {
      event.preventDefault();
      opening = busy = null;
      status.textContent = "";
      if (!$("aside").hidden) leaveStage();
      return;
    }
    // Rien derrière ces écrans : la touche reste au navigateur de la TV. Dans l'app Samsung (`tizen/`),
    // elle revient à l'adresse depuis la connexion, et ferme l'app depuis l'accueil.
    const root = isBack && !session && (!library || (!detail && !mode && page === 1 && nav.contains(document.activeElement)));
    if (root && packaged) { event.preventDefault(); history.go(library ? -2 : -1); return; }
    if (root) return;
    event.preventDefault();
    if (session) unattended = offer === "still" || busy ? unattended : 0;
    if (busy) return;
    if (session) {
      if (video.className === "idle") {
        show();
        // OK lève d'abord le voile ; le suivant reprend. La touche Lecture, elle, dit déjà ce qu'elle veut.
        if (!isBack && ![415, 10252, 413].includes(key)) return;
      }
      if (!tracks.hidden && key !== 413) {
        const styling = tracks.dataset.kind === "look";
        if (styling && (key === 37 || key === 39)) changeStyle(key === 37 ? -1 : 1);
        else if (isBack || key === 37) closeMenu();
        else if (key === 13) document.activeElement.click();
        else if (key === 38 || key === 40) {
          const next = choice + (key === 38 ? -1 : 1);
          if (choices[next]) {
            choice = next;
            if (styling || tracks.dataset.kind === "options") tracks.querySelectorAll("button")[choice].focus();
            else drawChoices();
          }
        }
        return;
      }
      if (offer === "next" || offer === "still") return offerKey(key, isBack);
      const focused = document.activeElement;
      if (key === 13 && offer && prompt.contains(focused)) return focused.click();
      const line = tools.contains(focused) ? tools : timing.contains(focused) ? timing : null;
      if (key === 38 || key === 40) {
        show();
        const target = key === 38 ? tools : timing;
        if (line && line !== target) {
          focused.blur();
          aim("play");
          if (offer) prompt.querySelector("button").focus();
        } else if (!line) {
          const first = target === tools ? $("#options") : timing.querySelector("button:enabled");
          if (first) first.focus();
        }
        return;
      }
      if (line && !controls.hidden) {
        if (key === 13) return focused.click();
        if (key === 37 || key === 39) {
          const buttons = Array.from(line.querySelectorAll("button:enabled:not([hidden])"));
          const target = buttons[buttons.indexOf(focused) + (key === 37 ? -1 : 1)];
          if (target) target.focus();
          show();
          return;
        }
      }
      if (isBack || key === 413) return stop();
      if ((key === 37 || key === 39) && video.readyState) {
        // Depuis le bouton, la flèche passe d'abord à la barre. Commandes masquées, elle avance aussitôt.
        const moves = controls.hidden || $("#seek").dataset.at === "bar";
        aim("bar");
        if (moves) seek(key === 37 ? -1 : 1);
        show();
        return;
      }
      // OK sur la barre reprend sans la quitter ; sinon, c'est le bouton qui répond.
      if (key === 13 && controls.hidden) aim("play");
      if (key === 13 || key === 10252) video.paused ? video.play().catch(show) : video.pause();
      if (key === 415) video.play().catch(show);
      if (key === 19) video.pause();
      show();
      return;
    }
    const active = document.activeElement;
    const dx = key === 37 ? -1 : key === 39 ? 1 : 0;
    const dy = key === 38 ? -1 : key === 40 ? 1 : 0;
    function moveSeasons(active, dx, dy) {
      const side = $("#pick"), about = $("#about");
      if (dy) return move(side.contains(active) ? side : about, dy);
      const from = side.contains(active) ? side : about;
      const to = dx < 0 && from === side ? about : dx > 0 && from === about ? side : null;
      const next = to && (to === side && side.contains(lastSeason) ? lastSeason : to.querySelector("button:not([hidden])"));
      if (from === side) lastSeason = active;
      if (next) next.focus();
    }
    function move(container, delta) {
      const nodes = Array.from(container.children).filter(el => el.tagName === "BUTTON" && !el.hidden && !el.disabled);
      const next = nodes[nodes.indexOf(active) + delta];
      if (next) next.focus();
      return !!next;
    }
    if (!form.hidden) {
      const fields = Array.from(form.elements).filter(el => !el.hidden);
      const next = fields[fields.indexOf(active) + dy];
      if (next) next.focus();
      return;
    }
    if (!library && mode !== "offline") return;
    if (isBack) return back();
    if (key === 13) {
      // Un appui long n'écrit pas dix fois la même lettre. Effacer, lui, se répète.
      // OK parti juste quand le bandeau tournait visait le titre d'avant : il ne lance pas le nouveau.
      if ((actions.contains(active) || active === story) && Date.now() - turnedAt < 400) return;
      if (!event.repeat || active.id === "erase") active.click();
      return;
    }
    // Lecture, depuis n'importe quelle tuile ou fiche, sans passer par le bouton.
    if (key === 415 || key === 10252) {
      const row = !mode && !detail && rowIndex >= 0 && rails.contains(active) && rows[rowIndex];
      const item = detail && !mode ? detail : row && row.items[column];
      if (item && !item.remote && !item.absent) run(() => row && row.style === "wide" ? play(item) : launch(item));
      return;
    }
    if (mode === "account" || mode === "language" || mode === "trailers" || mode === "offline") return move(panel, dy);
    if (mode === "story") { panel.scrollTop += dy * innerHeight * .2; return; }
    if (mode === "search") return moveSearch(active, dx, dy, event.repeat);
    if (mode === "similar") return moveGrid(dx, dy, event.repeat);
    if (mode === "request") return moveSeasons(active, dx, dy);
    if (mode) {
      if (list.length) moveEpisodes(active, dx, dy, event.repeat);
    } else if (active === account) {
      if (dx > 0) nav.firstElementChild.focus();
      else if (dy > 0) enter();
    } else if (nav.contains(active)) {
      if (dy > 0) enter();
      else if (!move(nav, dx) && dx < 0) account.focus();
    } else if (active === story) {
      if (dy > 0) actions.firstChild.focus();
    } else if (actions.contains(active)) {
      if (detail) {
        if (!move(actions, asking ? dx || dy : dy) && dy < 0 && !asking && story.tvLong) story.focus();
      } else if (dy < 0) nav.children[page].focus();
      else if (dy > 0 && rows.length) { rowIndex = column = 0; drawRows(); }
      else if (dx && !move(actions, dx)) {
        if (dx < 0 && !heroIndex) return nav.firstElementChild.focus();
        heroIndex = (heroIndex + dx + spotlight.length) % spotlight.length;
        hero(spotlight[heroIndex]);
        glide($("#copy"), dx * 1.6, 0, true);
        actions.firstChild.focus();
      }
    } else if (rails.contains(active)) {
      if (dy < 0 && rowIndex === 0) {
        if (page !== 1) return nav.children[page].focus();
        rowIndex = -1;
        home();
      } else if (dy && rows[rowIndex + dy]) {
        rowIndex += dy;
        column = 0;
        drawRows(event.repeat);
      } else if (dx < 0 && !column) {
        if (page === 1) {
          rowIndex = -1;
          home();
        }
        nav.children[page].focus();
      }
      else if (dx && rows[rowIndex].items[column + dx]) {
        column += dx;
        drawRows(event.repeat);
      }
    }
  });

  // Du menu vers la page : le bandeau s'il y en a un, sinon la première rangée.
  function enter() {
    if (rowIndex >= 0) drawRows();
    else if (actions.firstChild) actions.firstChild.focus();
    else if (rows.length) { rowIndex = column = 0; drawRows(); }
  }

  // Profils de cette TV. Les préférences graphiques restent locales, les sessions côté serveur.
  const profilePath = "/api/auth/tv-profiles";
  let adding = false, profileBack, currentId;
  const avatarKey = id => "tv:avatar:" + id;
  const colors = ["#ffbd55", "#86d9f9", "#ff8e88", "#9ae4b7", "#beabff", "#ffadd9"];
  function avatarIndex(id) {
    try {
      const n = localStorage.getItem(avatarKey(id));
      if (n !== null && colors[+n]) return +n;
    } catch (_) { /* Stockage indisponible. */ }
    return Array.from(id).reduce((n, c) => n + c.charCodeAt(0), 0) % colors.length;
  }

  // Six silhouettes dessinées au format de l'affiche et reprises dans le menu du compte.
  function avatar(parent, n) {
    const node = element(parent, "span");
    node.className = "portrait";
    node.style.backgroundColor = colors[n];
    const faces = [
      '<path d="M7 32L8 9Q30 12 38 25H62Q70 12 92 9L93 32 82 72 50 91 18 72Z" fill="#ca572d"/><path d="M9 49Q41 44 50 72Q59 44 91 49Q92 90 50 94Q8 90 9 49" fill="#fff3d4"/>',
      '<circle cx="23" cy="27" r="15"/><circle cx="77" cy="27" r="15"/><rect x="10" y="19" width="80" height="73" rx="35" fill="#fff"/><ellipse cx="30" cy="53" rx="13" ry="16"/><ellipse cx="70" cy="53" rx="13" ry="16"/>',
      '<path d="M10 55L13 9 39 28H61L87 9 90 55Q94 91 50 91Q6 91 10 55" fill="#452447"/><path d="M10 62l15 3M90 62L75 65M8 73l17-2M92 73l-17-2" stroke="#fff4dd" stroke-width="2"/>',
      '<circle cx="28" cy="37" r="19" fill="#167457"/><circle cx="72" cy="37" r="19" fill="#167457"/><rect x="7" y="33" width="86" height="57" rx="27" fill="#25996b"/><path d="M14 68Q50 56 86 68Q74 91 50 91Q25 91 14 68" fill="#d6f5a2"/>',
      '<path d="M19 48Q7 -9 30 7Q42 18 41 39H59Q58 18 70 7Q93 -9 81 48Q108 94 50 94Q-8 94 19 48" fill="#fff1ee"/>',
      '<circle cx="22" cy="31" r="17" fill="#85442e"/><circle cx="78" cy="31" r="17" fill="#85442e"/><rect x="10" y="20" width="80" height="73" rx="34" fill="#aa5a39"/><ellipse cx="50" cy="71" rx="23" ry="17" fill="#ffe1b3"/>'
    ];
    const y = [43, 51, 52, 37, 58, 50][n];
    node.innerHTML = '<svg aria-hidden="true" viewBox="0 0 100 100"><g fill="#211c30">' + faces[n] +
      [31, 69].map(x => '<circle cx="' + x + '" cy="' + y + '" r="8" fill="white"/><circle cx="' + x + '" cy="' + y + '" r="5"/>').join("") +
      (n === 3 ? "" : '<ellipse cx="50" cy="66" rx="6" ry="4"/>') +
      '<path d="M42 74Q50 81 58 74" fill="none" stroke="#211c30" stroke-width="3" stroke-linecap="round"/></g></svg>';
  }

  function profileScreen(title, backTo) {
    stopClip();
    clear();
    endSlides();
    mode = "profiles";
    profileBack = backTo;
    document.body.className = "overlay";
    panel.className = "people";
    panel.hidden = false;
    const brand = element(panel, "div", "Laterna");
    brand.className = "brand";
    element(panel, "h1", title);
    const row = element(panel, "div");
    row.className = "peopleRow";
    return row;
  }

  function people(data, manage, focusId) {
    const show = () => people(data, false, focusId);
    const row = profileScreen(manage ? T("Gérer les profils") : T("Qui regarde ?"), manage ? show : null);
    let focus;
    data.profiles.forEach(person => {
      const card = button(row, "", async () => {
        if (manage) return editPerson(data, person);
        await api(profilePath, { action: "select", id: person.id });
        splash();
        await connect(person.id);
      });
      avatar(card, avatarIndex(person.id));
      element(card, "b", person.name);
      if (focusId === person.id) focus = card;
    });
    if (!manage && data.canAdd) {
      const add = button(row, "", () => { adding = true; login(); });
      element(add, "span", "+").className = "portrait plus";
      element(add, "b", T("Ajouter un profil"));
    }
    button(panel, manage ? T("Terminé") : T("Gérer les profils"), () => people(data, !manage, focusId));
    (focus || row.firstChild).focus();
  }

  function editPerson(data, person) {
    const backTo = () => people(data, true, person.id);
    const row = profileScreen(person.name, backTo);
    colors.forEach((color, i) => {
      const tile = button(row, "", () => {
        localStorage.setItem(avatarKey(person.id), String(i));
        backTo();
      });
      tile.setAttribute("aria-label", T("Choisir cet avatar") + " " + (i + 1));
      avatar(tile, i);
    });
    button(panel, T("Retirer de cette TV"), () => {
      const choices = profileScreen(T("Retirer ce profil ?"), () => editPerson(data, person));
      element(choices, "p", person.name + " · " + T("Le compte Jellyfin et son historique seront conservés."));
      button(panel, T("Annuler"), profileBack).focus();
      button(panel, T("Retirer de cette TV"), async () => {
        await api(profilePath, { action: "remove", id: person.id });
        try { localStorage.removeItem(avatarKey(person.id)); } catch (_) { /* Facultatif. */ }
        await chooseProfile();
      });
    });
    button(panel, T("Retour"), backTo);
    row.children[avatarIndex(person.id)].focus();
  }

  async function chooseProfile() {
    adding = false;
    stopLibrary();
    clearTimeout(wallTimer);
    clear();
    form.reset();
    splash();
    const data = await api(profilePath);
    if (!data.profiles.length) return login();
    people(data, false);
  }

  function reloadProfile(id) {
    try { sessionStorage.setItem("tv:opening", id); } catch (_) { /* Le sélecteur reviendra. */ }
    location.reload();
  }

  async function connect(expected) {
    const user = await api("/api/auth/me");
    if (!user.jfId) return login();
    if (expected && expected !== user.jfId) return chooseProfile();
    // Nouvelle langue ou changement de compte : repartir sans les données de l'ancien profil.
    if (chosen() !== locale || (currentId && currentId !== user.jfId)) {
      return reloadProfile(user.jfId);
    }
    currentId = user.jfId;
    readQuality(user.jfId);
    await load();
    account.textContent = user.jfUser || user.username;
    avatar(account, avatarIndex(currentId));
    openTab(1);
  }

  const secret = form.elements[1], eye = $("#reveal");
  function reveal(visible) {
    secret.type = visible ? "text" : "password";
    eye.className = visible ? "on" : "";
    eye.textContent = visible ? T("Masquer le mot de passe") : T("Afficher le mot de passe");
  }
  $("#address").hidden = !packaged;
  $("#address").onclick = () => history.go(-1);
  $("#cancelProfile").onclick = () => run(chooseProfile);
  eye.onclick = () => reveal(secret.type === "password");

  form.onsubmit = event => {
    event.preventDefault();
    run(async () => {
      await api("/api/auth/jellyfin?tv=1", { username: form.elements[0].value, password: secret.value }).catch(error => {
        // Prêt à retaper, au bon endroit.
        secret.value = "";
        secret.focus();
        throw error;
      });
      form.reset();
      adding = false;
      splash();
      await connect();
    });
  };
  // Les quatre graisses d'abord, derrière l'écran d'ouverture : sinon les premiers mots s'écrivent en Arial,
  // puis sautent. Elles sont déjà en route (`preload`) ; un serveur lent n'attend pas plus d'une seconde.
  const lettering = document.fonts && Promise.all([400, 500, 600, 700].map(weight => document.fonts.load(weight + " 1em Outfit")));
  run(async () => {
    await Promise.race([lettering, new Promise(done => setTimeout(done, 1000))]).catch(() => {});
    let selectedId;
    try {
      selectedId = sessionStorage.getItem("tv:opening");
      sessionStorage.removeItem("tv:opening");
    } catch (_) { /* La sélection reste disponible. */ }
    if (selectedId) await connect(selectedId);
    else await chooseProfile();
  });
})();
