// Mon Meal Prep — la silhouette au miroir (Taha, 27/11/2026 : « chaque jour je me mets devant le miroir, l'appli
// dessine une silhouette en pointillés pour la forme où je dois être, elle dit lève un peu la tête, bouge le tel à
// droite… jusqu'à matcher la photo initiale, ensuite la photo se prend et l'appli fait les calculs, par exemple elle
// remarque que les épaules sont 1 cm plus larges »).
//
// Chargé seulement quand on s'en sert (Suivi → Silhouette). La détection du corps (MediaPipe Pose Landmarker : 33
// points et le masque du corps) tourne DANS le téléphone : aucune image ne part à un service pour être analysée.
// L'appli (app.js) garde les photos dans le stockage privé « silhouettes » et les chiffres dans silhouette.json.
//
// Cadrage (Taha, 04/12/2026 : « il doit juste détecter jusqu'au nombril ») : seulement le haut du corps, de la tête
// au nombril. L'unité de longueur est l'écart oreilles → épaules (≈ 10,5 % de la hauteur de la personne, et pas de
// cheveux dedans) : elle donne l'échelle, grâce à la taille de la personne, et place les niveaux de mesure.
// Les largeurs (de face) et les profondeurs (de profil) se lisent sur le masque : épaules, poitrine, taille (au
// nombril) ; le bras perpendiculairement à son axe. Un tour = le périmètre de l'ellipse largeur × profondeur, recalé
// une fois pour toutes sur le mètre ruban (la première fois). Précision : environ 1 cm, si la pose, la tenue et la
// lumière sont les mêmes ; c'est l'évolution sur plusieurs jours qui compte.
const Miroir = (() => {
  const VISION = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14";
  const MODELE = "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/1/pose_landmarker_full.task";
  const RAFALE = 7;                     // images mesurées à la prise (médiane : moins de bruit)
  const TENUE_MS = 1200;                // la bonne pose tenue ce temps-là avant la prise
  const TETE = 0.105;                   // oreilles → épaules, en part de la hauteur de la personne
  const NOMBRIL = 2.1;                  // épaules → nombril, en unités oreilles → épaules
  const CADRE = "nombril";              // marque des références prises ainsi (les anciennes allaient aux pieds)
  let vision = null, fichiers = null, detecteur = null, delegue = "GPU", enCharge = null;

  // ---------- Le détecteur, chargé une fois (≈ 19 Mo la première fois, ensuite en cache) ----------
  const options = (d) => ({
    baseOptions: { modelAssetPath: MODELE, delegate: d }, runningMode: "VIDEO", numPoses: 1, outputSegmentationMasks: true,
    minPoseDetectionConfidence: 0.5, minPosePresenceConfidence: 0.5, minTrackingConfidence: 0.5,
  });
  function charger() {
    if (detecteur) return Promise.resolve(detecteur);
    if (!enCharge) enCharge = (async () => {
      vision = vision || await import(VISION + "/vision_bundle.mjs");
      fichiers = fichiers || await vision.FilesetResolver.forVisionTasks(VISION + "/wasm");
      try { detecteur = await vision.PoseLandmarker.createFromOptions(fichiers, options(delegue)); }
      catch (e) { delegue = "CPU"; detecteur = await vision.PoseLandmarker.createFromOptions(fichiers, options("CPU")); }
      return detecteur;
    })().catch((e) => { enCharge = null; throw e; });
    return enCharge;
  }
  async function passerAuCPU() {            // certains téléphones refusent le calcul sur la puce graphique
    if (delegue === "CPU") return false;
    delegue = "CPU";
    try { detecteur && detecteur.close(); } catch (e) {}
    detecteur = await vision.PoseLandmarker.createFromOptions(fichiers, options("CPU"));
    return true;
  }

  // ---------- Petits calculs ----------
  const moy = (a, b) => (a + b) / 2;
  const borne = (v, a, b) => Math.max(a, Math.min(b, v));
  const mediane = (t) => {
    const s = t.filter(Number.isFinite).sort((a, b) => a - b);
    if (!s.length) return NaN;
    return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
  };
  const arrondi = (v, n = 1) => (Number.isFinite(v) ? Math.round(v * 10 ** n) / 10 ** n : null);
  // Périmètre d'une ellipse (Ramanujan) : largeur et profondeur en cm.
  const ellipse = (l, p) => { const a = l / 2, b = p / 2; return Math.PI * (3 * (a + b) - Math.sqrt((3 * a + b) * (a + 3 * b))); };

  // Les points utiles du haut du corps, en pixels de l'image ; v = visibilité (0 à 1). T = l'unité (oreilles → épaules).
  function corps(p, w, h) {
    const P = (i) => ({ x: p[i].x * w, y: p[i].y * h, v: p[i].visibility == null ? 1 : p[i].visibility });
    const nez = P(0), orG = P(7), orD = P(8), epG = P(11), epD = P(12), coG = P(13), coD = P(14), poG = P(15), poD = P(16);
    const S = { x: moy(epG.x, epD.x), y: moy(epG.y, epD.y) }, O = { x: moy(orG.x, orD.x), y: moy(orG.y, orD.y) };
    const T = Math.max(1, S.y - O.y);
    const N = { x: S.x, y: S.y + NOMBRIL * T };                        // le nombril (estimé)
    // le bras libre : celui dont le poignet est le plus bas (l'autre tient le téléphone)
    const libre = poG.y > poD.y ? { ep: epG, co: coG } : { ep: epD, co: coD };
    const angleBras = Math.atan2(Math.abs(libre.co.x - libre.ep.x), Math.max(1, libre.co.y - libre.ep.y)) * 180 / Math.PI;
    const xs = [nez, orG, orD, epG, epD, coG, coD].concat([poG, poD].filter((q) => q.y < h)).map((q) => q.x);
    return { nez, O, epG, epD, S, N, T, libre, angleBras,
      xmin: Math.min(...xs) - T, xmax: Math.max(...xs) + T,
      epaules: Math.hypot(epD.x - epG.x, epD.y - epG.y), hauteur: T };
  }

  // ---------- Le masque du corps ----------
  // Une ligne du masque autour de x0 : [bord gauche, bord droit], au dixième de pixel (seuil 0,5), ou null.
  function bords(m, w, h, y, x0) {
    y = Math.round(y);
    if (y < 0 || y >= h) return null;
    const L = y * w;
    let x = Math.round(borne(x0, 0, w - 1));
    if (m[L + x] < 0.5) {                     // le point de départ tombe à côté : le plus proche dans le corps
      let trouve = -1;
      for (let r = 1; r < w * 0.04 && trouve < 0; r++) {
        if (x - r >= 0 && m[L + x - r] >= 0.5) trouve = x - r;
        else if (x + r < w && m[L + x + r] >= 0.5) trouve = x + r;
      }
      if (trouve < 0) return null;
      x = trouve;
    }
    let g = x, d = x;
    while (g > 0 && m[L + g - 1] >= 0.5) g--;
    while (d < w - 1 && m[L + d + 1] >= 0.5) d++;
    const fg = g > 0 ? (m[L + g] - 0.5) / Math.max(1e-6, m[L + g] - m[L + g - 1]) : 0;
    const fd = d < w - 1 ? (m[L + d] - 0.5) / Math.max(1e-6, m[L + d] - m[L + d + 1]) : 0;
    return [g - fg, d + fd, g === 0 || d === w - 1];
  }
  // La largeur au niveau y (médiane sur une petite bande : moins sensible au bruit du masque).
  function largeur(m, w, h, y, x0, bande) {
    const t = [];
    for (let k = -bande; k <= bande; k++) { const b = bords(m, w, h, y + k, x0); if (b && !b[2]) t.push(b[1] - b[0]); }
    return t.length >= Math.max(1, bande) ? mediane(t) : NaN;
  }
  // La largeur d'un membre, perpendiculairement à son axe (le bras n'est jamais tout à fait vertical).
  function travers(m, w, h, a, b, part) {
    const cx = a.x + (b.x - a.x) * part, cy = a.y + (b.y - a.y) * part, n = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    const nx = -(b.y - a.y) / n, ny = (b.x - a.x) / n;
    const val = (t) => {
      const x = cx + nx * t, y = cy + ny * t, x0 = Math.floor(x), y0 = Math.floor(y);
      if (x0 < 0 || y0 < 0 || x0 >= w - 1 || y0 >= h - 1) return 0;
      const fx = x - x0, fy = y - y0, i = y0 * w + x0;
      return m[i] * (1 - fx) * (1 - fy) + m[i + 1] * fx * (1 - fy) + m[i + w] * (1 - fx) * fy + m[i + w + 1] * fx * fy;
    };
    const R = n * 0.9, pas = 0.5;
    let t0 = 0;
    if (val(0) < 0.5) { t0 = NaN; for (let t = pas; t < n * 0.3; t += pas) { if (val(t) >= 0.5) { t0 = t; break; } if (val(-t) >= 0.5) { t0 = -t; break; } } }
    if (!Number.isFinite(t0)) return NaN;
    let g = t0, d = t0;
    while (g > -R && val(g - pas) >= 0.5) g -= pas;
    while (d < R && val(d + pas) >= 0.5) d += pas;
    if (g <= -R || d >= R) return NaN;       // le bras touche le corps : pas de mesure
    return d - g + pas;
  }
  // Du haut de la tête au bas du corps visible, sur le masque (dans la zone du corps) ; le bas est coupé par l'image.
  function hauteurMasque(m, w, h, xmin, xmax) {
    const a = Math.max(0, Math.floor(xmin)), b = Math.min(w - 1, Math.ceil(xmax));
    const pleine = (y) => { let n = 0; const L = y * w; for (let x = a; x <= b; x++) if (m[L + x] >= 0.5 && ++n >= 3) return true; return false; };
    let haut = 0; while (haut < h && !pleine(haut)) haut++;
    let bas = h - 1; while (bas > haut && !pleine(bas)) bas--;
    return { haut, bas, px: bas - haut, coupee: haut <= 1 };
  }
  // Le contour de la silhouette (bords gauche et droit, ligne par ligne), en coordonnées 0 à 1 : la silhouette en
  // pointillés des jours suivants.
  function contour(m, w, h, c) {
    const hm = hauteurMasque(m, w, h, c.xmin, c.xmax);
    const a = Math.max(0, Math.floor(c.xmin)), b = Math.min(w - 1, Math.ceil(c.xmax));
    const pas = Math.max(2, Math.round(hm.px / 110)), gauche = [], droite = [];
    for (let y = hm.haut; y <= hm.bas; y += pas) {
      const L = y * w;
      let g = -1, d = -1;
      for (let x = a; x <= b; x++) if (m[L + x] >= 0.5) { g = x; break; }
      for (let x = b; x >= a; x--) if (m[L + x] >= 0.5) { d = x; break; }
      if (g >= 0) { gauche.push([arrondi(g / w, 4), arrondi(y / h, 4)]); droite.push([arrondi(d / w, 4), arrondi(y / h, 4)]); }
    }
    return gauche.concat(droite.reverse());
  }

  // ---------- Les mesures d'une image (en cm) ----------
  // face : largeurs (épaules, poitrine, taille, bras) ; profil : profondeurs (poitrine, taille). Les niveaux suivent
  // les points du corps : les mêmes d'un jour à l'autre.
  function mesurer(vue, p, m, w, h, tailleCm) {
    const c = corps(p, w, h), hm = hauteurMasque(m, w, h, c.xmin, c.xmax);
    if (hm.coupee || hm.px < h * 0.3) return null;
    const s = (TETE * tailleCm) / c.T, bande = Math.max(1, Math.round(0.035 * c.T));
    const niveau = { epaules: c.S.y + 0.16 * c.T, poitrine: c.S.y + 0.8 * c.T, taille: c.S.y + 1.9 * c.T };
    if (niveau.taille + bande >= h - 1) return null;                       // le nombril sort de l'image
    const L = (cle, x) => largeur(m, w, h, niveau[cle], x, bande) * s;
    const out = { echelle: s, hauteur_px: Math.round(c.T) };
    if (vue === "face") {
      const epaules = L("epaules", c.S.x);
      const tronc = (cle) => { const v = L(cle, c.S.x); return v < epaules * 0.97 ? v : NaN; };   // bras collés : pas de mesure
      out.largeurs = { epaules, poitrine: tronc("poitrine"), taille: tronc("taille"), bras: travers(m, w, h, c.libre.ep, c.libre.co, 0.5) * s };
    } else {
      out.profondeurs = { poitrine: L("poitrine", c.S.x), taille: L("taille", c.S.x) };
    }
    return out;
  }
  // Plusieurs images : la médiane de chaque mesure.
  function reunir(liste, cle) {
    const out = {};
    for (const k of Object.keys((liste[0] || {})[cle] || {})) out[k] = arrondi(mediane(liste.map((x) => x[cle][k])), 1);
    return out;
  }
  // Les tours (cm) : ellipse largeur × profondeur, puis le recalage du mètre ruban (k) ; le bras : un cercle.
  function tours(face, profil, k = {}) {
    const L = face.largeurs || {}, P = profil.profondeurs || {}, out = {};
    for (const cle of ["poitrine", "taille"])
      out[cle] = Number.isFinite(L[cle]) && Number.isFinite(P[cle]) ? arrondi(ellipse(L[cle], P[cle]) * (k[cle] || 1), 1) : null;
    out.bras = Number.isFinite(L.bras) ? arrondi(Math.PI * L.bras * (k.bras || 1), 1) : null;
    return out;
  }
  // Le recalage, une fois, sur les mesures au mètre ruban : k = ruban ÷ estimation (borné).
  function calibrer(ruban, face, profil) {
    const brut = tours(face, profil), k = {};
    for (const [cle, v] of Object.entries(brut)) if (v && ruban[cle] > 0) k[cle] = arrondi(borne(ruban[cle] / v, 0.7, 1.4), 4);
    return k;
  }

  // ---------- Les consignes : de la pose actuelle à celle de la référence ----------
  // Chaque écart a sa tolérance ; la première consigne non tenue s'affiche (et se dit). Sans référence (la première
  // fois), des repères simples : le haut du corps dans l'écran (de la tête au nombril), au milieu, de face (ou de
  // profil), bras libre écarté.
  // Taha, 04/12/2026 : « je tiens le téléphone avec ma main… laisse-moi zoomer, dézoomer… le miroir de la salle de bain » :
  // on ne demande plus de reculer (on ne peut pas toujours) mais de zoomer ; plus de consigne sur le bras ni, la
  // première fois, sur l'inclinaison du téléphone.
  function consignes(p, w, h, ref, vue, inclinaison) {
    if (!p) return { ok: false, texte: "Mets le haut de ton corps dans le miroir", score: 0 };
    const c = corps(p, w, h), vis = (i, j) => Math.max(p[i].visibility ?? 1, j == null ? 0 : (p[j].visibility ?? 1));
    if (vis(0) < 0.4 || p[0].y < 0.08) return { ok: false, texte: "Dézoome un peu : ta tête doit être dans l'écran", score: 5 };
    if (vis(11, 12) < 0.5) return { ok: false, texte: "Mets tes épaules dans l'écran", score: 5 };
    const bas = (c.S.y + (NOMBRIL + 0.3) * c.T) / h;                   // juste sous le nombril
    if (bas > 1) return { ok: false, score: 5, texte: (c.S.y - 1.7 * c.T) / h > 0.15
      ? "Baisse un peu le téléphone : ton nombril doit être dans l'écran" : "Dézoome un peu : ton nombril doit être dans l'écran" };
    const r = ref && ref.reperes && ref.reperes.cadre === CADRE ? ref.reperes : null, ici = reperes(p, w, h, inclinaison);
    const regles = [];
    const ecart = (d, tol, plus, moins) => regles.push({ d, tol, texte: d > 0 ? plus : moins });
    if (r) {
      ecart(ici.hauteur / r.hauteur - 1, 0.05, "Dézoome un peu", "Zoome un peu");
      ecart(ici.cx - r.cx, 0.04, "Bouge le téléphone un peu vers la droite", "Bouge le téléphone un peu vers la gauche");
      ecart(ici.cy - r.cy, 0.04, "Baisse un peu le téléphone", "Monte un peu le téléphone");
      if (ici.inclinaison != null && r.inclinaison != null)
        ecart(ici.inclinaison - r.inclinaison, 10, "Penche le haut du téléphone vers le miroir", "Penche le haut du téléphone vers toi");
    } else {
      ecart(ici.hauteur < 0.13 ? ici.hauteur - 0.13 : ici.hauteur > 0.3 ? ici.hauteur - 0.3 : 0, 0.001, "Dézoome un peu", "Zoome un peu");
      ecart(ici.cx - 0.5, 0.1, "Bouge le téléphone un peu vers la droite", "Bouge le téléphone un peu vers la gauche");
    }
    if (vue === "face") {
      if (r) ecart(ici.face - r.face, 0.18, "Mets-toi face au miroir, comme la première fois", "Mets-toi bien de face au miroir");
      else ecart(ici.face < 1.1 ? ici.face - 1.1 : 0, 0.001, "", "Mets-toi bien de face au miroir");
    } else {
      if (r) ecart(ici.face - r.face, 0.22, "Tourne-toi encore un peu : bien de profil", "Tourne-toi un peu moins");
      else ecart(ici.face > 0.75 ? ici.face - 0.75 : 0, 0.001, "Tourne-toi d'un quart : bien de profil", "");
    }
    if (r) ecart(ici.tete - r.tete, 0.15, "Lève un peu la tête", "Baisse un peu la tête");
    let score = 0;
    for (const x of regles) score += borne(1 - Math.abs(x.d) / (2 * Math.max(x.tol, 0.02)), 0, 1);
    score = Math.round((100 * score) / Math.max(1, regles.length));
    const faux = regles.find((x) => Math.abs(x.d) > x.tol);
    return faux ? { ok: false, texte: faux.texte, score: Math.min(score, 94) } : { ok: true, texte: "Parfait, ne bouge plus", score: 100 };
  }
  // Ce qui se compare d'un jour à l'autre (sans unité) : taille du corps dans l'image, place, inclinaison, rotation,
  // bras, tête (le nez par rapport aux oreilles).
  function reperes(p, w, h, inclinaison) {
    const c = corps(p, w, h);
    return { cadre: CADRE, hauteur: c.T / h, cx: c.S.x / w, cy: c.S.y / h, inclinaison: inclinaison == null ? null : arrondi(inclinaison, 1),
      face: c.epaules / c.T, bras: c.angleBras, tete: (c.nez.y - c.O.y) / c.T };
  }

  // ---------- La caméra ----------
  // Pour pouvoir dézoomer, l'iPhone propose une caméra « triple » ou « double grand-angle » (avec l'ultra grand-angle) :
  // on la prend quand elle existe. Sinon la caméra arrière ordinaire.
  async function ouvrirCamera() {
    const base = { width: { ideal: 1920 }, height: { ideal: 1920 }, resizeMode: { ideal: "none" } };
    const ordinaire = () => navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: "environment" }, ...base } });
    let flux = await ordinaire();
    try {
      const rang = (d) => (/triple/i.test(d.label) ? 3 : /dual wide|double grand/i.test(d.label) ? 2 : 0);
      const mieux = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "videoinput" && rang(d)).sort((a, b) => rang(b) - rang(a))[0];
      const actuel = flux.getVideoTracks()[0].getSettings().deviceId;
      if (mieux && mieux.deviceId && mieux.deviceId !== actuel) {
        flux.getTracks().forEach((t) => t.stop());
        try { flux = await navigator.mediaDevices.getUserMedia({ audio: false, video: { deviceId: { exact: mieux.deviceId }, ...base } }); }
        catch (x) { flux = await ordinaire(); }
      }
    } catch (x) {}
    return flux;
  }
  // Le zoom : celui de la caméra si elle le permet (zoomer et dézoomer), sinon un zoom de l'image (zoomer seulement,
  // de 1 à 3). Curseur de 0 à 100 (échelle logarithmique), gardé d'une fois sur l'autre ; on peut aussi pincer l'écran.
  const ZOOM_CLE = "mp-miroir-zoom";
  function preparerZoom(e) {
    const piste = e.flux.getVideoTracks()[0];
    let cap = {};
    try { cap = piste.getCapabilities ? piste.getCapabilities() : {}; } catch (x) {}
    const natif = !!(cap.zoom && cap.zoom.max > cap.zoom.min);
    const zmin = natif ? cap.zoom.min : 1, zmax = natif ? Math.min(cap.zoom.max, cap.zoom.min * 8) : 3;
    const curseur = e.racine.querySelector(".miroir-zoom input");
    let enCours = false, voulu = null;
    const appliquer = (v) => {
      v = borne(Number(v) || 0, 0, 100);
      curseur.value = String(v);
      try { localStorage.setItem(ZOOM_CLE, String(Math.round(v))); } catch (x) {}
      const z = zmin * Math.pow(zmax / zmin, v / 100);
      if (!natif) { e.zoom = z; e.video.style.transform = z > 1.001 ? `scale(${z})` : ""; return; }
      voulu = z;
      if (enCours) return;
      enCours = true;
      (async () => { while (voulu != null) { const x = voulu; voulu = null; try { await piste.applyConstraints({ advanced: [{ zoom: x }] }); } catch (err) {} } enCours = false; })();
    };
    let depart = 0;
    try { depart = Number(localStorage.getItem(ZOOM_CLE)) || 0; } catch (x) {}
    appliquer(depart);
    curseur.addEventListener("input", () => appliquer(curseur.value));
    e.racine.querySelectorAll("[data-zoom]").forEach((b) => b.addEventListener("click", () => appliquer(Number(curseur.value) + Number(b.dataset.zoom) * 12)));
    // pincer l'écran
    let pince = null;
    const ecartDoigts = (ev) => Math.hypot(ev.touches[0].clientX - ev.touches[1].clientX, ev.touches[0].clientY - ev.touches[1].clientY);
    e.racine.addEventListener("touchstart", (ev) => { if (ev.touches.length === 2) pince = { d: ecartDoigts(ev), v: Number(curseur.value) }; }, { passive: true });
    e.racine.addEventListener("touchmove", (ev) => {
      if (!pince || ev.touches.length !== 2) return;
      appliquer(pince.v + (100 * Math.log(ecartDoigts(ev) / pince.d)) / Math.log(zmax / zmin));
    }, { passive: true });
    e.racine.addEventListener("touchend", (ev) => { if (ev.touches.length < 2) pince = null; }, { passive: true });
  }
  // L'image que l'on analyse : la vidéo, ou son milieu quand on zoome l'image.
  function image(e) {
    const w = e.video.videoWidth, h = e.video.videoHeight, z = e.zoom || 1;
    if (z <= 1.001) return { src: e.video, w, h };
    const cw = Math.round(w / z), ch = Math.round(h / z);
    const cv = e.cadre || (e.cadre = document.createElement("canvas"));
    if (cv.width !== cw || cv.height !== ch) { cv.width = cw; cv.height = ch; }
    cv.getContext("2d").drawImage(e.video, (w - cw) / 2, (h - ch) / 2, cw, ch, 0, 0, cw, ch);
    return { src: cv, w: cw, h: ch };
  }

  // ---------- L'écran de la caméra ----------
  let ecran = null;
  function fermer() {
    if (!ecran) return;
    const e = ecran; ecran = null;
    e.fini = true;
    try { e.flux && e.flux.getTracks().forEach((t) => t.stop()); } catch (x) {}
    window.removeEventListener("deviceorientation", e.surOrientation);
    try { speechSynthesis.cancel(); } catch (x) {}
    e.racine.remove();
    document.body.classList.remove("miroir-ouvert");
  }
  // Dire une consigne (pas plus d'une toutes les 2,5 s, et pas deux fois la même de suite). Voix coupée (Taha,
  // 04/12/2026 : « des notifs pour les personnes qui veulent pas la voix ») : la consigne arrive en bulle, comme une
  // notification qui descend du haut de l'écran, avec une petite vibration.
  const VOIX_CLE = "mp-miroir-voix";
  const voixVoulue = () => { try { return localStorage.getItem(VOIX_CLE) !== "0"; } catch (x) { return true; } };
  // Taha, 04/12/2026 : « le mec parle trop, ça énerve ». La voix ne dit une consigne que si elle tient depuis 2 s,
  // au plus une phrase toutes les 7 s, jamais deux fois la même ; les bulles : 1 s et 1,5 s, et elles restent affichées. « C'est pris » passe toujours.
  function dire(e, texte, ok, tout = false) {
    const parle = e.voix && "speechSynthesis" in window, now = Date.now();
    if (!texte) return;
    if (!tout) {
      if (texte !== e.cand) { e.cand = texte; e.candA = now; return; }
      if (now - e.candA < (parle ? 2000 : 1000) || texte === e.dit || now - e.ditA < (parle ? 7000 : 1500)) return;
    }
    e.dit = texte; e.ditA = now;
    if (!parle) return bulle(e, texte, ok);
    try {
      speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(texte);
      u.lang = (typeof LOCALE === "string" && LOCALE) || "fr-FR"; u.rate = 1.05;
      speechSynthesis.speak(u);
    } catch (x) {}
  }
  function bulle(e, texte, ok) {
    const zone = e.racine.querySelector(".miroir-bulles");
    if (!zone) return;
    zone.querySelectorAll(".miroir-bulle").forEach((x) => { x.classList.add("part"); setTimeout(() => x.remove(), 250); });
    const b = document.createElement("div");
    b.className = "miroir-bulle" + (ok ? " ok" : "");
    b.innerHTML = `<i aria-hidden="true"></i><div><b>${ok ? "C'est bon" : "Consigne"}</b><span></span></div>`;
    b.querySelector("span").textContent = texte;
    zone.appendChild(b);

    try { navigator.vibrate && navigator.vibrate(ok ? [40, 60, 40] : 35); } catch (x) {}
  }
  // Image (coordonnées 0 à 1) → écran, comme la vidéo affichée en « contain » (toute l'image : ça ne zoome pas).
  function versEcran(e) {
    const v = e.video, cw = e.dessin.clientWidth, ch = e.dessin.clientHeight, vw = v.videoWidth || 1, vh = v.videoHeight || 1;
    const k = Math.min(cw / vw, ch / vh), ox = (cw - vw * k) / 2, oy = (ch - vh * k) / 2;
    return (x, y) => [ox + x * vw * k, oy + y * vh * k];
  }
  // La forme à reproduire, la première fois (pas encore de référence) : un buste dessiné, de la tête au nombril, à la
  // place visée par les consignes (milieu, épaules à 40 % de la hauteur, unité T = 1/5 de l'image). Unités : T, depuis
  // le milieu des épaules. Côté droit (face) : le gauche est son reflet.
  // Sans les bras : une main tient le téléphone, l'autre fait ce qu'elle veut.
  const BUSTE_FACE = [[0.25, -0.55], [0.3, -0.15], [0.75, 0], [1.08, 0.12], [1.2, 0.4], [1.08, 0.8], [0.95, 1.3], [0.85, 1.9], [0.88, 2.55]];
  const BUSTE_PROFIL = [[0.18, -0.46], [0.25, -0.1], [0.6, 0.4], [0.7, 0.9], [0.6, 1.4], [0.62, 2], [0.6, 2.55], [-0.5, 2.55], [-0.45, 1.8],
    [-0.55, 1], [-0.6, 0.4], [-0.45, 0], [-0.22, -0.3], [-0.16, -0.52]];
  // La tête : un arc d'ellipse, d'un côté du cou à l'autre en passant par le haut (un seul trait, sans ligne au menton).
  const arc = (cx, cy, rx, ry, a0, a1) => { const t = []; for (let k = 0; k <= 24; k++) { const a = (a0 + (a1 - a0) * k / 24) * Math.PI / 180; t.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a)]); } return t; };
  function gabarit(vue, w, h) {
    const T = 0.2 * h, cx = 0.5 * w, cy = 0.4 * h, P = ([u, v]) => [(cx + u * T) / w, (cy + v * T) / h];
    const pts = vue === "face"
      ? BUSTE_FACE.concat(BUSTE_FACE.slice().reverse().map(([u, v]) => [-u, v])).concat(arc(0, -1.05, 0.45, 0.6, 124, 416))
      : BUSTE_PROFIL.concat(arc(0.08, -1.05, 0.5, 0.6, 118.7, 438));
    return { corps: pts.map(P) };
  }
  // Un tracé (contour de la référence, ou gabarit) dans la fonction de coordonnées « ec ».
  function tracer(g, ec, modele, w, h) {
    g.beginPath();
    const pts = modele.contour || modele.corps;
    pts.forEach(([x, y], i) => { const [a, b] = ec(x, y); i ? g.lineTo(a, b) : g.moveTo(a, b); });
    g.closePath();
  }
  function modeleDe(e) {
    if (e.ref && e.ref.contour && e.ref.contour.length > 2) return { contour: e.ref.contour };
    return gabarit(e.vue, e.video.videoWidth || 9, e.video.videoHeight || 16);
  }
  function dessiner(e) {
    const cv = e.dessin, dpr = window.devicePixelRatio || 1, cw = cv.clientWidth, ch = cv.clientHeight;
    if (cv.width !== Math.round(cw * dpr)) { cv.width = Math.round(cw * dpr); cv.height = Math.round(ch * dpr); }
    const g = cv.getContext("2d");
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, cw, ch);
    tracer(g, versEcran(e), modeleDe(e));
    g.setLineDash([8, 8]); g.lineWidth = 3; g.lineJoin = "round"; g.strokeStyle = "rgba(255,255,255,.92)";
    g.shadowColor = "rgba(0,0,0,.65)"; g.shadowBlur = 5; g.stroke(); g.shadowBlur = 0; g.setLineDash([]);
  }
  // En haut à droite : la forme à reproduire (la photo de référence, sinon le buste dessiné, plein).
  function vignette(e, apercu) {
    const zone = e.racine.querySelector(".miroir-modele");
    if (apercu) { const im = document.createElement("img"); im.alt = ""; im.src = apercu; zone.appendChild(im); return; }
    const w = e.video.videoWidth || 9, h = e.video.videoHeight || 16, L = 84, H = Math.round(L * h / w);
    const cv = document.createElement("canvas"), dpr = window.devicePixelRatio || 1;
    cv.width = L * dpr; cv.height = H * dpr; cv.style.width = L + "px"; cv.style.height = H + "px";
    const g = cv.getContext("2d"); g.scale(dpr, dpr);
    tracer(g, (x, y) => [x * L, y * H], modeleDe(e));
    g.fillStyle = "rgba(255,255,255,.9)"; g.fill();
    zone.appendChild(cv);
  }
  function creerEcran(titre, etape) {
    const racine = document.createElement("div");
    racine.className = "miroir";
    racine.setAttribute("role", "dialog"); racine.setAttribute("aria-modal", "true"); racine.setAttribute("aria-label", titre);
    racine.innerHTML = `<video playsinline muted autoplay></video><canvas class="miroir-dessin" aria-hidden="true"></canvas>
      <div class="miroir-haut"><button type="button" class="miroir-fermer" aria-label="Fermer">${typeof icone === "function" ? icone("x") : "×"}</button>
        <div class="miroir-titre"><b></b><small></small></div><button type="button" class="miroir-voix" aria-pressed="true">Voix</button></div>
      <div class="miroir-modele" aria-label="La forme à reproduire"></div>
      <div class="miroir-bulles" aria-hidden="true"></div>
      <div class="miroir-bas"><div class="miroir-zoom"><button type="button" data-zoom="-1" aria-label="Dézoomer">−</button>
          <input type="range" min="0" max="100" step="1" value="0" aria-label="Zoom"><button type="button" data-zoom="1" aria-label="Zoomer">+</button></div>
        <div class="miroir-anneau" aria-hidden="true"><svg viewBox="0 0 44 44"><circle cx="22" cy="22" r="19"/><circle class="jauge" cx="22" cy="22" r="19"/></svg><span>0</span></div>
        <p class="miroir-consigne" role="status" aria-live="polite">Chargement…</p>
        <button type="button" class="miroir-prendre" hidden>Prendre quand même</button></div>
      <div class="miroir-flash"></div>`;
    racine.querySelector(".miroir-titre b").textContent = titre;
    racine.querySelector(".miroir-titre small").textContent = etape || "";
    document.body.appendChild(racine);
    document.body.classList.add("miroir-ouvert");
    return racine;
  }

  // ---------- Prendre une vue (face ou profil) ----------
  // → { points, contour, reperes, image: [w, h], mesures, photo (Blob JPEG), qualite } ; null si on ferme.
  async function capturer({ vue = "face", reference = null, tailleCm, titre, etape, apercu = null }) {
    fermer();
    const racine = creerEcran(titre || (vue === "face" ? "De face" : "De profil"), etape);
    const e = ecran = { racine, video: racine.querySelector("video"), dessin: racine.querySelector(".miroir-dessin"), voix: voixVoulue(), vue, ref: reference,
      dit: "", ditA: 0, inclinaison: null, fini: false };
    const consigne = racine.querySelector(".miroir-consigne"), anneau = racine.querySelector(".miroir-anneau");
    const montrer = (texte, score) => {
      consigne.textContent = texte;
      anneau.querySelector("span").textContent = score == null ? "" : String(score);
      anneau.querySelector(".jauge").style.strokeDashoffset = String(119.4 * (1 - (score || 0) / 100));
      anneau.classList.toggle("ok", score === 100);
    };
    return new Promise(async (resoudre) => {
      const fin = (r) => { if (ecran === e) fermer(); resoudre(r); };
      racine.querySelector(".miroir-fermer").addEventListener("click", () => fin(null));
      const bVoix = racine.querySelector(".miroir-voix");
      // voix coupée : la consigne n'est plus qu'en bulle (pas deux fois le même texte à l'écran)
      const voixAffichee = () => { bVoix.setAttribute("aria-pressed", String(e.voix)); bVoix.textContent = e.voix ? "Voix" : "Bulles"; racine.classList.toggle("bulles", !e.voix); };
      voixAffichee();
      bVoix.addEventListener("click", () => {
        e.voix = !e.voix; voixAffichee();
        try { localStorage.setItem(VOIX_CLE, e.voix ? "1" : "0"); } catch (x) {}
        if (!e.voix) try { speechSynthesis.cancel(); } catch (x) {}
        dire(e, consigne.textContent, false, true);                            // la consigne du moment, tout de suite
      });
      e.surOrientation = (ev) => { if (ev.beta != null) e.inclinaison = ev.beta; };
      window.addEventListener("deviceorientation", e.surOrientation);
      try {
        montrer("Préparation de la caméra…", null);
        e.flux = Miroir.source ? await Miroir.source(vue) : await ouvrirCamera();
        if (e.fini) { e.flux.getTracks().forEach((t) => t.stop()); return resoudre(null); }
        e.video.srcObject = e.flux;
        await e.video.play().catch(() => {});
        preparerZoom(e);
        vignette(e, apercu);
        montrer(detecteur ? "Un instant…" : "Chargement de la détection du corps (la première fois, quelques secondes)…", null);
        await charger();
      } catch (err) {
        montrer(err && err.name === "NotAllowedError" ? "L'appli n'a pas accès à la caméra : autorise-la dans les réglages du téléphone."
          : "Caméra ou détection impossible sur ce téléphone.", null);
        return;
      }
      if (e.fini) return resoudre(null);
      const prendre = racine.querySelector(".miroir-prendre");
      const vu = { texte: "", cand: "", a: 0 };
      let dernier = 0, okDepuis = 0, rafale = null, debut = performance.now(), forcer = false, dernierTemps = 0;
      prendre.addEventListener("click", () => { forcer = true; });
      const boucle = async (t) => {
        if (e.fini) return;
        if (e.video.readyState < 2 || t - dernier < 66) return requestAnimationFrame(boucle);
        dernier = t;
        const im = image(e), w = im.w, h = im.h;
        let res;
        try { res = detecteur.detectForVideo(im.src, dernierTemps = Math.max(dernierTemps + 1, performance.now())); }
        catch (err) {
          if (await passerAuCPU().catch(() => false)) return requestAnimationFrame(boucle);
          montrer("La détection du corps ne marche pas sur ce téléphone.", null); return;
        }
        const p = res.landmarks && res.landmarks[0];
        const masque = res.segmentationMasks && res.segmentationMasks[0];
        const c = consignes(p, w, h, reference, vue, e.inclinaison);
        const ok = c.ok || forcer;
        if (rafale) {
          if (p && masque && (ok || rafale.forcee)) {
            const m = masque.getAsFloat32Array();
            const mesure = mesurer(vue, p, m, w, h, tailleCm);
            if (mesure) rafale.mesures.push(mesure);
            if (rafale.mesures.length === Math.ceil(RAFALE / 2)) {          // l'image du milieu : photo et contour
              rafale.points = p.map((q) => [arrondi(q.x, 4), arrondi(q.y, 4), arrondi(q.z, 4), arrondi(q.visibility ?? 1, 2)]);
              rafale.contour = contour(m, w, h, corps(p, w, h));
              rafale.reperes = reperes(p, w, h, e.inclinaison);
              const toile = document.createElement("canvas"); toile.width = w; toile.height = h;
              toile.getContext("2d").drawImage(im.src, 0, 0, w, h);
              rafale.photo = await new Promise((r) => toile.toBlob(r, "image/jpeg", 0.86));
            }
          } else if (!ok) { rafale = null; okDepuis = 0; }               // il a bougé : on recommence
        }
        try { res.segmentationMasks && res.segmentationMasks.forEach((x) => x.close()); res.close && res.close(); } catch (x) {}
        dessiner(e);
        if (rafale && rafale.mesures.length >= RAFALE && rafale.photo) {
          racine.classList.add("flash");
          dire(e, "C'est pris", true, true);
          const L = rafale.mesures;
          const resultat = { vue, points: rafale.points, contour: rafale.contour, reperes: rafale.reperes, image: [w, h],
            mesures: { echelle: arrondi(mediane(L.map((x) => x.echelle)), 5), hauteur_px: Math.round(mediane(L.map((x) => x.hauteur_px))),
              ...(vue === "face" ? { largeurs: reunir(L, "largeurs") } : { profondeurs: reunir(L, "profondeurs") }) },
            photo: rafale.photo, qualite: rafale.forcee ? 0.5 : 1 };
          return setTimeout(() => fin(resultat), 450);
        }
        if (!rafale) {
          if (c.texte !== vu.cand) { vu.cand = c.texte; vu.a = t; }
          if (c.ok || !vu.texte || t - vu.a > 500) vu.texte = c.texte;
          montrer(vu.texte, c.score);
          dire(e, vu.texte);
          if (c.ok) { if (!okDepuis) okDepuis = t; } else okDepuis = 0;
          if ((okDepuis && t - okDepuis > TENUE_MS) || forcer) { rafale = { mesures: [], forcee: forcer && !c.ok }; forcer = false; montrer("Ne bouge plus…", 100); }
          prendre.hidden = !(t - debut > 25000 && p);
        }
        requestAnimationFrame(boucle);
      };
      requestAnimationFrame(boucle);
    });
  }

  // iPhone : la voix et l'inclinaison du téléphone ne s'ouvrent que dans un toucher ; à appeler tout de suite dans le clic.
  function deverrouiller() {
    try { if ("speechSynthesis" in window) speechSynthesis.speak(new SpeechSynthesisUtterance("")); } catch (x) {}
    try {
      if (typeof DeviceOrientationEvent !== "undefined" && typeof DeviceOrientationEvent.requestPermission === "function")
        DeviceOrientationEvent.requestPermission().catch(() => {});
    } catch (x) {}
    charger().catch(() => {});                    // le modèle se charge pendant qu'on remplit les mesures
  }

  return { charger, capturer, fermer, tours, calibrer, consignes, mesurer, reperes, ellipse, deverrouiller, source: null };
})();
