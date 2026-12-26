// Tests FONCTIONNELS de bout en bout : un vrai Chrome (sans fenêtre, taille iPhone) sur le site en ligne,
// avec le compte d'essai zz-essai. Le compte est sauvé avant et remis en état après (tests/compte_essai.py).
//    node tests/test_navigateur.mjs                (MP_SITE=http://127.0.0.1:8790/ pour essayer une version locale)
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const ICI = dirname(fileURLToPath(import.meta.url));
const SITE = process.env.MP_SITE || 'https://tahabar19.github.io/meal-prep/';
const CAPTURES = process.env.MP_CAPTURES || join(tmpdir(), 'mp-captures');
const PY = join(homedir(), 'jarvis/jarvis-assistant-vocal/.venv/bin/python');
const MDP = readFileSync(join(homedir(), '.config/meal-prep/essai-mdp'), 'utf8').trim();
const att = ms => new Promise(r => setTimeout(r, ms));
mkdirSync(CAPTURES, { recursive: true });

// ---------------------------------------------------------------- Chrome
async function ouvrir(port = 9431) {
  const prof = mkdtempSync(join(tmpdir(), 'mp-chrome-'));
  const chrome = spawn('google-chrome', ['--headless=new', '--no-sandbox', '--disable-gpu', '--hide-scrollbars',
    `--remote-debugging-port=${port}`, `--user-data-dir=${prof}`, 'about:blank'], { stdio: 'ignore' });
  let cible; for (let i = 0; i < 50 && !cible; i++) { await att(300); try { cible = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(t => t.type === 'page'); } catch {} }
  const ws = new WebSocket(cible.webSocketDebuggerUrl); await new Promise(r => ws.addEventListener('open', r));
  let n = 0; const attente = new Map(); const erreurs = [], consoleErreurs = [];
  ws.addEventListener('message', m => {
    const d = JSON.parse(m.data);
    if (d.id) attente.get(d.id)?.(d);
    if (d.method === 'Runtime.exceptionThrown') erreurs.push(d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text);
    if (d.method === 'Runtime.consoleAPICalled' && d.params.type === 'error') consoleErreurs.push(d.params.args.map(a => a.value ?? a.description).join(' ').slice(0, 300));
  });
  // Une page qui ne répond plus fait échouer l'essai au lieu de bloquer toute la série (26/12/2026).
  const cdp = (method, params = {}) => new Promise((r, ko) => { const id = ++n, t = setTimeout(() => { attente.delete(id); ko(new Error(`la page ne répond plus depuis 2 min (${method})`)); }, 120000);
    attente.set(id, d => { clearTimeout(t); attente.delete(id); r(d); }); ws.send(JSON.stringify({ id, method, params })); });
  const js = async e => { const r = await cdp('Runtime.evaluate', { expression: e, returnByValue: true, awaitPromise: true }); if (r.result.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || 'erreur JS'); return r.result.result.value; };
  await cdp('Runtime.enable');
  await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await cdp('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  const photo = async nom => writeFileSync(join(CAPTURES, nom + '.png'), Buffer.from((await cdp('Page.captureScreenshot')).result.data, 'base64'));
  return { cdp, js, photo, erreurs, consoleErreurs, fin: () => { chrome.kill(); try { rmSync(prof, { recursive: true, force: true }); } catch {} } };
}

// ---------------------------------------------------------------- petits outils
const resultats = [];
let B;
const attendre = async (expr, max = 30000) => { const t0 = Date.now(); while (Date.now() - t0 < max) { try { if (await B.js(expr)) return Date.now() - t0; } catch {} await att(120); } return -1; };
const toast = async (max = 20000) => { await attendre(`document.getElementById('toast') && document.getElementById('toast').textContent.trim()`, max); return B.js(`document.getElementById('toast').textContent.trim()`); };
const viderToast = () => B.js(`document.getElementById('toast') && (document.getElementById('toast').textContent = '')`);
const vrai = (cond, message) => { if (!cond) throw new Error(message); };
const synchro = () => B.js(`(async () => { await M.file; await new Promise(r => setTimeout(r, 300)); await M.file; return true; })()`);
const pret = () => attendre(`typeof M !== "undefined" && M.prete && typeof E !== "undefined" && E && document.querySelector('main h1, .grille-plats')`, 90000);
const aller = async hash => { await B.js(`location.hash = ${JSON.stringify(hash)}`); await att(700); };
const debordement = () => B.js(`document.documentElement.scrollWidth - window.innerWidth`);
const fermerCarte = () => B.js(`typeof fermerCarte === 'function' && fermerCarte(true)`);

// MP_SEUL=« motif » : seulement les essais dont le nom y répond (plus la connexion), pour aller vite pendant un travail.
const SEUL = process.env.MP_SEUL ? new RegExp(process.env.MP_SEUL, 'i') : null;
async function test(nom, f) {
  if (SEUL && !SEUL.test(nom) && nom !== 'Connexion et écran Jour') return;
  const t0 = Date.now(), avant = B.erreurs.length;
  try {
    await f();
    vrai(B.erreurs.length === avant, `erreur JavaScript : ${B.erreurs.slice(avant).join(' | ').slice(0, 300)}`);
    resultats.push({ nom, ok: true, ms: Date.now() - t0 });
    console.log(`  ok    ${nom} (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
  } catch (e) {
    resultats.push({ nom, ok: false, ms: Date.now() - t0, erreur: e.message });
    console.log(`  ÉCHEC ${nom} : ${e.message}`);
    try { await B.photo('echec-' + nom.replace(/[^a-z0-9]+/gi, '-').toLowerCase()); } catch {}
    try { await fermerCarte(); await B.js(`document.querySelectorAll('dialog[open]').forEach(d => d.close())`); } catch {}
  }
}

async function connexion(mdp = MDP) {
  await B.cdp('Page.navigate', { url: SITE });
  vrai(await attendre(`!!document.getElementById('fConnexion') || (typeof M !== "undefined" && M.prete)`, 60000) >= 0, "ni écran de connexion ni appli");
  if (await B.js(`!!document.getElementById('fConnexion')`)) {
    await B.js(`document.getElementById('ident').value = 'zz-essai'; document.getElementById('mdp').value = ${JSON.stringify(mdp)}; document.querySelector('#fConnexion [type=submit]').click()`);
  }
}

// La visite des rubriques tient sur l'écran à chaque étape (rien ne déborde, les boutons se voient sans défiler, la fenêtre
// ne change pas de hauteur) ; dans une autre langue, plus une phrase en français.
async function visiteTient(quoi, traduite = false) {
  for (const [width, height] of [[390, 844], [375, 667], [360, 640]]) {
    await B.cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: true }); await att(150);
    await B.js(`(visite(), true)`); await att(250);
    const hauts = [];
    for (let k = 0; k < 7; k++) {
      const e = await B.js(`(() => { const d = document.getElementById('dialogue'), a = d.querySelector('.actions .bouton:not(.second)').getBoundingClientRect(), et = ETAPES_VISITE[${k}], tx = d.innerText;
        return { haut: Math.round(d.getBoundingClientRect().top), deborde: d.scrollWidth - d.clientWidth, defile: d.scrollHeight - d.clientHeight, visible: a.bottom <= innerHeight, francais: [et.phrase, ...et.points].filter(p => tx.includes(p)) }; })()`);
      vrai(e.deborde <= 1 && e.defile <= 1 && e.visible && !(traduite && e.francais.length), `visite ${quoi} ${width}×${height}, étape ${k + 1} : ${JSON.stringify(e)}`);
      hauts.push(e.haut);
      if (k === 0 || k === 6) await B.photo(`visite-${quoi}-${width}-${k + 1}`);
      await B.js(`(b => b.click())(document.querySelector('#dialogue .visite .actions .bouton:not(.second)'))`); await att(200);
    }
    vrai(Math.max(...hauts) - Math.min(...hauts) <= (traduite || height < 844 ? 60 : 2), `visite ${quoi} ${width} : la fenêtre change de hauteur (${hauts.join()})`);
  }
  await B.cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true }); await att(150);
}

// ---------------------------------------------------------------- les scénarios
const sauvegarde = join(tmpdir(), `mp-zz-essai-${Date.now()}.json`);
console.log(execFileSync(PY, [join(ICI, 'compte_essai.py'), 'sauver', sauvegarde]).toString().trim());
B = await ouvrir();
try {
  await test('Connexion refusée avec un mauvais mot de passe', async () => {
    await connexion('mauvais-mot-de-passe');
    vrai(await attendre(`(document.querySelector('#fConnexion .erreur, #fConnexion [role=alert]') || {}).textContent`, 20000) >= 0, "aucun message d'erreur");
    vrai(await B.js(`!!document.getElementById('fConnexion')`), "l'appli s'est ouverte");
    // Taha, 22/11/2026 : identifiant OU email ; mot de passe oublié ; inscription avec email et mot de passe solide
    vrai(await B.js(`/email/i.test(document.querySelector('label[for=ident]').textContent)`), 'pas « Identifiant ou email »');
    await B.js(`document.querySelector('[data-action=oubliMdp]').click()`);
    vrai(await attendre(`!!document.getElementById('fOubli')`, 5000) >= 0, 'pas de page « Mot de passe oublié »');
    await B.js(`document.getElementById('oQui').value = 'zz-essai'; document.querySelector('#fOubli [type=submit]').click()`);
    // emails coupés : le message le dit ; emails branchés : l'écran du code (25/12/2026, le reste est dans test_emails.mjs)
    vrai(await attendre(`!!document.getElementById('fCodeMdp') || document.getElementById('eOubli').textContent.length > 5`, 20000) >= 0, 'pas de réponse au mot de passe oublié');
    if (await B.js(`!!document.getElementById('fCodeMdp')`)) await B.js(`document.querySelector('[data-action=oubliMdp]').click()`);
    await B.js(`document.querySelector('[data-action=versConnexion]').click()`);
    await B.js(`document.querySelector('[data-action=versCreation]').click()`);
    vrai(await attendre(`!!document.getElementById('pEmail') && !!document.getElementById('pMdpJauge')`, 5000) >= 0, 'inscription sans email ou sans jauge');
    await B.js(`(() => { const i = document.getElementById('pMdp'); i.value = 'abc'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    vrai(await B.js(`/faible/i.test(document.getElementById('pMdpForce').textContent)`), 'la jauge ne dit pas « faible »');
    await B.js(`(() => { const i = document.getElementById('pMdp'); i.value = 'Lune-Verte-Kiwi-48'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    vrai(await B.js(`/solide/i.test(document.getElementById('pMdpForce').textContent)`), 'la jauge ne dit pas « solide »');
    // 28/11/2026 : sexe, activité et objectif ne sont plus choisis d'office ; envoyer sans eux le dit clairement
    vrai(await B.js(`['sexe', 'activite', 'objectif'].every(id => document.getElementById(id).value === '')`), 'un choix est encore fait d\'office');
    await B.js(`(() => { const f = document.getElementById('fProfil'), v = (id, x) => { const e = document.getElementById(id); e.value = x; };
      v('pCode', 'x'); v('pNom', 'Zz'); v('pFamille', 'Essai'); v('pIdent', 'zz-jamais'); v('pEmail', 'zz@exemple.fr');
      f.requestSubmit(); })()`);
    vrai(await attendre(`/Choisis ton sexe/.test(document.getElementById('eProfil').textContent) && document.activeElement.id === 'sexe'`, 5000) >= 0,
      `pas de « Choisis ton sexe » : ${await B.js(`document.getElementById('eProfil').textContent`)}`);
    await B.js(`document.querySelector('[data-action=versConnexion]').click()`);
  });

  await test('Créer mon profil : les outils de cuisine', async () => {
    if (!await B.js(`!!document.getElementById('fConnexion')`)) await B.cdp('Page.navigate', { url: SITE });
    vrai(await attendre(`!!document.querySelector('[data-action=versCreation]')`, 60000) >= 0, "pas d'écran de connexion");
    await B.js(`document.querySelector('[data-action=versCreation]').click()`); await att(300);
    vrai(await B.js(`document.querySelectorAll('#fProfil [name=outil]').length === 5 && !document.querySelector('#fProfil [name=outil]:checked')`), 'les outils ne sont pas proposés à la création');
    await B.js(`['four', 'airfryer'].forEach(v => document.querySelector('#fProfil [value=' + v + ']').click())`);
    vrai(await B.js(`lireOutils(document.getElementById('fProfil')).join()`) === 'four,airfryer', 'les outils cochés ne sont pas lus');
    vrai(await debordement() <= 0, 'le formulaire déborde');
    await B.js(`document.querySelector('[data-action=versConnexion]').click()`); await att(300);
  });

  await test('Connexion et écran Jour', async () => {
    const t0 = Date.now();
    await connexion();
    vrai(await attendre(`document.querySelector('.grille-plats a.repas')`, 90000) >= 0, "les plats du jour n'apparaissent pas");
    const premier = Date.now() - t0;
    vrai(await pret() >= 0, "le moteur n'est pas prêt");
    console.log(`        plats affichés en ${(premier / 1000).toFixed(1)} s, moteur prêt en ${((Date.now() - t0) / 1000).toFixed(1)} s`);
    vrai(premier < 30000, `trop lent : ${premier} ms`);
    // Taha, 25/12/2026 : un compte qui n'a pas encore vu la visite la reçoit à l'ouverture, une fois ; fermée, elle est gardée comme vue.
    vrai(await attendre(`!!document.querySelector('#dialogue[open] .visite')`, 15000) >= 0, 'la visite des rubriques ne s\'ouvre pas');
    vrai(await B.js(`(b => b.textContent === 'Passer' && (b.click(), true))(document.querySelector('#dialogue .visite .actions .second'))`), 'pas de « Passer »');
    vrai(await attendre(`!document.getElementById('dialogue').open && E.reglages.visite === 1`, 5000) >= 0, '« Passer » ne ferme pas la visite');
    await B.photo('jour');
  });

  for (const [hash, titre] of [['#/semaine', null], ['#/catalogue', 'Catalogue'], ['#/avancement', 'Avancement'], ['#/vitamines', 'Vitamines'], ['#/suivi', 'Suivi'], ['#/profil', null]]) {
    await test(`Onglet ${hash} s'affiche sans déborder`, async () => {
      await aller(hash);
      vrai(await attendre(`document.querySelector('main h1')`, 15000) >= 0, 'pas de titre');
      if (titre) vrai((await B.js(`document.querySelector('main h1').textContent`)).toLowerCase().includes(titre.toLowerCase()), `titre inattendu`);
      const d = await debordement();
      vrai(d <= 1, `la page déborde de ${d} px sur un téléphone`);
      await B.photo('onglet-' + hash.slice(2));
    });
  }

  await test('Barre d\'onglets et bouton Profil', async () => {
    await aller('#/semaine');
    const onglets = await B.js(`[...document.querySelectorAll('nav a, .onglets a')].map(a => a.textContent.trim()).filter(Boolean).join('|')`);
    for (const o of ['Jour', 'Catalogue', 'Avancement', 'Vitamines', 'Suivi']) vrai(onglets.includes(o), `onglet ${o} absent`);
    vrai(await B.js(`(document.getElementById('enteteProfil') || {}).textContent || ''`).then(t => t.includes('Profil')), 'bouton Profil absent');
  });

  await test('Changer de jour (Aujourd\'hui, Demain, rien après)', async () => {
    await aller('#/semaine?d=1');
    vrai(await attendre(`(document.querySelector('main h1') || {}).textContent === 'Demain'`, 10000) >= 0, 'Demain ne s\'affiche pas');
    vrai(await B.js(`document.querySelectorAll('.grille-plats a.repas').length`) > 0, 'aucun plat demain');
    // le jour se calcule à J-1 (Taha, 20/11/2026) : rien après demain
    vrai(!(await B.js(`!!document.querySelector('.jours-suivi a.fleche[aria-label="Jour suivant"]')`)), 'des jours après demain sont proposés');
    await aller('#/semaine');
    vrai(await attendre(`(document.querySelector('main h1') || {}).textContent === "Aujourd'hui"`, 10000) >= 0, 'retour à aujourd\'hui impossible');
  });

  await test('Marquer un plat mangé, puis pas encore mangé', async () => {
    await aller('#/semaine');
    const i = await B.js(`[...document.querySelectorAll('.grille-plats .repas-ligne')].findIndex(x => !x.classList.contains('cuisine-fait'))`);
    vrai(i >= 0, 'aucun plat à marquer');
    const ligne = `document.querySelectorAll('.grille-plats .repas-ligne')[${i}]`;
    await B.js(`${ligne}.querySelector('a.repas').click()`);
    vrai(await attendre(`document.querySelector('.carte-plat [data-action=manger]')`, 10000) >= 0, 'pas de bouton « J\'ai mangé »');
    await B.js(`document.querySelector('.carte-plat [data-action=manger]').click()`);
    vrai(await attendre(`${ligne}.classList.contains('cuisine-fait')`, 20000) >= 0, 'le plat n\'est pas grisé');
    await B.js(`${ligne}.querySelector('a.repas').click()`);
    vrai(await attendre(`(document.querySelector('.carte-plat [data-action=manger]') || {}).textContent.includes('Pas encore')`, 10000) >= 0, 'pas de « Pas encore mangé »');
    await B.js(`document.querySelector('.carte-plat [data-action=manger]').click()`);
    vrai(await attendre(`!${ligne}.classList.contains('cuisine-fait')`, 20000) >= 0, 'le plat reste grisé');
  });

  // le smoothie d'essai a un ingrédient retiré (carotte à 0) : le cas qui divisait le plat par deux
  const kcalPlat = motif => B.js(`(() => { const l = [...document.querySelectorAll('.grille-plats .repas-ligne')].find(x => ${motif}.test(x.textContent)); return l ? parseInt(l.textContent.match(/(\\d+) kcal/)[1]) : null; })()`);
  const ouvrirPlat = motif => B.js(`[...document.querySelectorAll('.grille-plats a.repas')].find(a => ${motif}.test(a.textContent)).click()`);
  // Taha, 21/11/2026 : revenir sur les jours d'avant, voir les ingrédients, régler la quantité en voyant les chiffres bouger.
  await test('Jours d\'avant : Hier, puis retour', async () => {
    await aller('#/semaine?d=-1');
    vrai(await attendre(`(document.querySelector('main h1') || {}).textContent === 'Hier'`, 10000) >= 0, 'Hier ne s\'affiche pas');
    vrai(await B.js(`!!document.querySelector('.jours-suivi a.fleche[aria-label^="Jour d"]')`), 'pas de flèche vers le jour d\'avant');
    vrai(await B.js(`!!document.querySelector('.grille-plats, .dujour')`), 'ni plats ni message pour hier');
    const d = await debordement();
    vrai(d <= 1, `la page déborde de ${d} px`);
    await B.photo('hier');
    await aller('#/semaine?d=-3');
    vrai(await attendre(`!!document.querySelector('.jours-suivi a.fleche[aria-label="Jour suivant"]')`, 10000) >= 0, 'pas de flèche vers le jour suivant');
    await aller('#/semaine');
  });

  // Taha, 22/11/2026 : les plats du jour restent en grille (pas en liste).
  await test('Jour : les plats restent en grille', async () => {
    await aller('#/semaine');
    vrai(await attendre(`document.querySelectorAll('.grille-plats .repas-ligne').length > 1`, 10000) >= 0, 'pas de plats');
    vrai(await B.js(`!document.querySelector('.liste-plats, .grille-plats .rp-macros')`), 'les plats du jour sont en liste');
    const idees = await B.js(`document.querySelectorAll('.idees .candidat').length`);
    vrai(idees === 0, '« Pour finir la journée » encore en anciennes cartes');
    if (await B.js(`!!document.querySelector('details.idees')`)) {
      await B.js(`(() => { const d = document.querySelector('details.idees'); d.open = true; d.scrollIntoView(); })()`);
      vrai(await B.js(`document.querySelectorAll('.idees .rp-plat').length > 0`), 'pas de liste dans « Pour finir la journée »');
      await att(300); await B.photo('idees-liste');
    }
  });

  // Taha, 22/11/2026 : plus de barre « Quantité » sur la carte (Modifier les ingrédients suffit), et pas de défilement.
  // Taha, 22/11/2026 (soir) : plus d'ingrédients sur la carte du Jour, « Voir la recette » les donne.
  await test('Carte d\'un plat : sans ingrédients ni barre de quantité, sans défiler', async () => {
    await aller('#/semaine');
    await B.js(`document.querySelector('.grille-plats a.repas').click()`);
    vrai(await attendre(`!!document.querySelector('.carte-plat .cp-mange a[href^="#/cuisine/"]')`, 10000) >= 0, 'pas de « Voir la recette » sur la carte');
    vrai(await B.js(`!document.querySelector('.carte-plat .cp-ingredients')`), 'les ingrédients sont encore sur la carte');
    vrai(await B.js(`!document.querySelector('.carte-plat .cp-quantite')`), 'la barre Quantité est encore là');
    await att(500);
    const d = await B.js(`(() => { const c = document.querySelector('.carte-plat'); return c.scrollHeight - c.clientHeight; })()`);
    console.log(`        carte : ${await B.js(`document.querySelector('.carte-plat').scrollHeight`)} px de haut`);
    vrai(d <= 1, `la carte défile de ${d} px`);
    const ec = await B.js(`(() => { const r = document.querySelector('.carte-plat').getBoundingClientRect(); return Math.round(r.top - (innerHeight - r.bottom)); })()`);
    vrai(Math.abs(ec - 60) <= 2, `la carte n'est pas 0,8 cm sous le centre (${ec} px d'écart haut/bas au lieu de 60)`);   // Taha, 22/11/2026
    await B.photo('carte-plat');
    await fermerCarte();
    // Taha, 22/11/2026 : jamais de barre pour monter et descendre, même sur un petit écran
    await B.cdp('Emulation.setDeviceMetricsOverride', { width: 375, height: 600, deviceScaleFactor: 2, mobile: true });
    await att(300);
    await B.js(`document.querySelector('.grille-plats a.repas').click()`);
    await attendre(`document.querySelector('.carte-plat')`, 10000); await att(500);
    const p = await B.js(`(() => { const c = document.querySelector('.carte-plat'); return c.scrollHeight - c.clientHeight; })()`);
    await B.photo('carte-plat-petit');
    await fermerCarte();
    await B.cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await att(300);
    vrai(p <= 1, `petit écran : la carte défile de ${p} px`);
  });

  // Taha, 22/11/2026 : « Voir la recette » sur un écran, sans « Ajuster » ; « Ajuster la recette » depuis le catalogue
  await test('Recette : sur un écran, sans Ajuster ; Ajuster depuis le catalogue', async () => {
    await aller('#/semaine');
    const id = await B.js(`document.querySelector('.grille-plats a.repas').getAttribute('href').slice(7)`);
    await aller(`#/cuisine/${id}`);
    vrai(await attendre(`document.querySelector('.fiche-compacte')`, 10000) >= 0, 'pas de page recette');
    vrai(await B.js(`!document.querySelector('.fiche [data-action=ajuster], .fiche [data-action=ajusterJour]')`), 'il reste « Ajuster » sur la recette');
    await B.photo('recette');
    // Taha, 22/11/2026 : pas de page Cuisine en mode flemmard ; « Retour » ramène d'où on vient
    if (await B.js(`enSuivi()`)) {
      vrai(await B.js(`!/Cuisine/.test(document.querySelector('a.retour').textContent)`), 'le retour mène encore à « Cuisine »');
      await B.js(`document.querySelector('a.retour').click()`); await att(800);
      vrai(await B.js(`location.hash === '#/semaine'`), `retour vers ${await B.js('location.hash')} au lieu du Jour`);
      await aller('#/cuisine'); await att(500);
      vrai(await B.js(`location.hash === '#/semaine'`), 'la page Cuisine existe encore');
    }
    await aller('#/catalogue');
    await B.js(`document.querySelector('.cat-liste a.rp-plat').click()`);
    vrai(await attendre(`document.querySelector('.carte-plat [data-action=ajuster]')`, 10000) >= 0, 'pas de « Ajuster la recette » dans la carte du catalogue');
    vrai(await B.js(`(() => { const c = document.querySelector('.carte-plat'); return c.scrollHeight - c.clientHeight <= 1; })()`), 'la carte du catalogue défile');
    await B.photo('catalogue-carte-ajuster');
    await B.js(`document.querySelector('.carte-plat [data-action=ajuster]').click()`);
    vrai(await attendre(`document.querySelector('#dialogue[open] #ajNouveau')`, 10000) >= 0, '« Ajuster la recette » n\'ouvre rien');
    await B.js(`document.getElementById('dialogue').close()`);
  });

  // Taha, 22/11/2026 : « Créer mon propre plat » comme « Remplacer » (champ IA), et plus de « Jarvis » à l'écran
  await test('Catalogue : créer un plat avec l\'IA, sans « Jarvis »', async () => {
    await aller('#/catalogue');
    vrai(await B.js(`!/Jarvis/.test(document.querySelector('main').innerText)`), '« Jarvis » dans le catalogue');
    await B.js(`document.querySelector('[data-action=creerPlat]').click()`);
    vrai(await attendre(`document.querySelector('#dialogue[open] .creer-plat #cpTexte, #dialogue[open] #ppIng, #dialogue[open] form')`, 10000) >= 0, 'rien ne s\'ouvre');
    if (await B.js(`E.claude !== false`)) vrai(await B.js(`!!document.querySelector('#dialogue .creer-plat #cpTexte')`), 'pas le champ IA');
    vrai(await B.js(`!/Jarvis/.test(document.getElementById('dialogue').innerText)`), '« Jarvis » dans « Créer un plat »');
    await B.photo('creer-plat');
    await B.js(`document.getElementById('dialogue').close()`);
    await aller('#/semaine');
    vrai(await B.js(`!/Jarvis/.test(document.querySelector('main').innerText)`), '« Jarvis » sur l\'écran Jour');
  });

  await test('Choisir un plat : ingrédients et quantité avant de valider', async () => {
    await aller('#/semaine');
    await B.js(`document.querySelector('.grille-plats a.repas').click()`);
    vrai(await attendre(`document.querySelector('.carte-plat [data-action=changer]')`, 10000) >= 0, 'pas de bouton Remplacer');
    await B.js(`document.querySelector('.carte-plat [data-action=changer]').click()`);
    vrai(await attendre(`document.querySelectorAll('#dialogue .rp-plat').length > 0`, 10000) >= 0, 'pas de plats proposés');
    await B.js(`document.querySelector('#dialogue .rp-plat').click()`);
    vrai(await attendre(`document.querySelector('#dialogue [data-ensemble], #dialogue #apIng li')`, 20000) >= 0, 'pas d\'aperçu');
    if (await B.js(`!!document.querySelector('#dialogue [data-ensemble]')`)) {
      await B.js(`document.querySelector('#dialogue [data-ensemble="0"]').click()`);
      vrai(await attendre(`document.querySelector('#dialogue #apIng li')`, 20000) >= 0, 'pas d\'ingrédients dans l\'aperçu');
    }
    const avant = await B.js(`document.getElementById('apEcarts').textContent + document.getElementById('apMacros').textContent`);
    await B.js(`document.querySelector('#dialogue [data-ap-fois="0.5"]').click()`);
    vrai(await B.js(`document.getElementById('apFois').textContent`) === '×1,5', 'la quantité ne passe pas à ×1,5');
    vrai(await B.js(`document.getElementById('apEcarts').textContent + document.getElementById('apMacros').textContent`) !== avant, 'les chiffres ne bougent pas');
    await B.photo('choisir-quantite');
    await B.js(`document.getElementById('dialogue').close()`);                // rien n'est enregistré
  });

  await test('Carte d\'un plat : « Retirer ce repas » au-dessus d\'« Équilibrer »', async () => {
    await aller('#/semaine');
    await B.js(`document.querySelector('.grille-plats .repas-ligne:not(.cuisine-fait) a.repas').click()`);
    vrai(await attendre(`document.querySelector('.carte-plat .cp-equilibrer [data-action=retirerRepas]')`, 10000) >= 0, 'pas de bouton Retirer ce repas');
    vrai(await B.js(`(() => { const b = [...document.querySelectorAll('.carte-plat .cp-equilibrer .bouton')]; const r = b.find(x => x.dataset.action === 'retirerRepas');
      return b.every(x => x === r || x.getBoundingClientRect().top > r.getBoundingClientRect().bottom - 1); })()`), 'Retirer n\'est pas au-dessus des autres boutons');
    await B.photo('carte-retirer');
    await B.js(`document.querySelector('.carte-plat [data-action=retirerRepas]').click()`);
    vrai(await attendre(`/Retirer/.test((document.getElementById('dialogueTitre') || {}).textContent || '')`, 20000) >= 0, 'pas d\'aperçu du retrait');
    await B.js(`document.getElementById('dialogue').close()`);                // rien n'est enregistré
  });

  await test('Remplacer un plat : compact, un champ IA, pas de filtres, retour', async () => {
    await aller('#/semaine');
    await B.js(`document.querySelector('.grille-plats .repas-ligne:not(.cuisine-fait) a.repas').click()`);
    vrai(await attendre(`document.querySelector('.carte-plat [data-action=changer]')`, 10000) >= 0, 'pas de bouton Remplacer');
    await B.js(`document.querySelector('.carte-plat [data-action=changer]').click()`);
    vrai(await attendre(`document.querySelectorAll('#rpListe .rp-plat').length > 0`, 10000) >= 0, 'pas de plats proposés');
    vrai(await B.js(`!document.querySelector('.rp [data-retirer], .rp [data-perso], .rp [data-filtre], .rp [data-type], .rp-raccourcis')`), 'il reste Retirer, Mon propre plat ou des filtres');
    vrai(await B.js(`!document.querySelector('.rp [data-ajuster], .rp-modifier')`), 'il reste « Modifier » sur le plat');
    vrai(await B.js(`document.querySelector('#rpListe .rp-plat').getBoundingClientRect().height`) <= 80, 'les lignes de plats sont trop hautes');
    await B.photo('remplacer');
    // le tri, dans un menu
    await B.js(`(() => { const t = document.getElementById('rpTri'); t.value = 'leger'; t.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    const kcal = await B.js(`[...document.querySelectorAll('#rpListe .rp-macros strong')].filter((_, i) => i % 2 === 0).slice(0, 5).map(x => +x.textContent.replace(/\\D/g, ''))`);
    vrai(kcal.every((v, i) => !i || v >= kcal[i - 1]), `« Plus léger » mal trié : ${kcal}`);
    // le champ IA : cherche dans tous les plats et propose de créer le plat
    await B.js(`(() => { const i = document.getElementById('chPlat'); i.value = 'poulet'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    vrai(await B.js(`document.querySelectorAll('#rpListe .rp-plat').length`) > 0, 'aucun plat au poulet');
    vrai(await B.js(`!!document.querySelector('#rpIA [data-ia]')`), 'pas de « Créer avec l\'IA »');
    vrai(await B.js(`!document.getElementById('rpEffacer').hidden`), 'pas de bouton pour effacer');
    await B.photo('remplacer-recherche');
    // aperçu puis Retour : la recherche est gardée
    await B.js(`document.querySelector('#rpListe .rp-plat').click()`);
    if (await attendre(`document.querySelector('#dialogue [data-ensemble], #dialogue [value=non]') && !document.getElementById('rpListe')`, 20000) >= 0) {
      await B.js(`document.querySelector('#dialogue [value=non]').click()`);
      vrai(await attendre(`document.getElementById('chPlat') && document.getElementById('chPlat').value === 'poulet'`, 10000) >= 0, 'la recherche est perdue au retour');
    }
    // Créer avec l'IA : l'IA calcule (ou, sans Claude, les ingrédients à la main), et Retour revient ici
    await B.js(`(() => { const i = document.getElementById('chPlat'); i.value = '2 oeufs et 70 g de pain pita'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await B.js(`document.querySelector('#rpIA [data-ia]').click()`);
    vrai(await attendre(`!document.getElementById('rpListe')`, 5000) >= 0, '« Créer avec l\'IA » ne fait rien');
    vrai(await attendre(`document.getElementById('nrItems') || document.getElementById('ppIng')`, 90000) >= 0, 'ni vérification de l\'IA ni saisie à la main');
    const ia = await B.js(`document.getElementById('nrItems') ? 'IA' : 'à la main'`);
    console.log('        créer avec l\'IA : ' + ia);
    await B.photo('remplacer-ia');
    vrai(await B.js(`document.documentElement.scrollWidth - window.innerWidth`) <= 1, 'la page déborde');
    await B.js(`document.getElementById('dialogue').close()`);                // rien n'est enregistré
  });

  await test('Vitamines : le besoin d\'un jour est écrit', async () => {
    await aller('#/vitamines');
    vrai(await attendre(`document.querySelector('main h1')`, 10000) >= 0, 'pas de page');
    if (await B.js(`!!document.querySelector('.barres .v')`)) {
      vrai(await B.js(`document.querySelector('.barres .v').textContent.includes('/')`), 'le besoin par jour n\'est pas écrit');
      vrai(await B.js(`!!document.querySelector('.barres-legende') || /besoin par jour/.test(document.querySelector('.vit-jour').textContent)`), 'pas de légende');
    }
  });

  await test('Modifier les ingrédients : poubelle et ↺', async () => {
    await aller('#/semaine');
    // un plat d'au moins 3 ingrédients (le smoothie s'il est là) : les plats du jour changent d'un jour à l'autre
    const i = await B.js(`(() => { const l = [...document.querySelectorAll('.grille-plats a.repas')];
      const ings = a => ((recette(decodeURIComponent(a.getAttribute('href').slice(7))) || {}).ing || []).filter(x => x.u !== 'qs').length;
      const s = l.findIndex(a => /smoothie/i.test(a.textContent) && ings(a) >= 3);
      return s >= 0 ? s : l.findIndex(a => ings(a) >= 3); })()`);
    await B.js(`document.querySelectorAll('.grille-plats a.repas')[${Math.max(i, 0)}].click()`);
    vrai(await attendre(`document.querySelector('.cp-choix [data-action=ajusterJour]')`, 10000) >= 0, 'pas de « Modifier les ingrédients »');
    await B.js(`document.querySelector('.cp-choix [data-action=ajusterJour]').click()`);
    // Taha, 22/11/2026 : chiffres comme sur la carte, sans texte d'explication ni « Plus de protéines / Moins de glucides »
    vrai(await attendre(`document.querySelector('#dialogue[open] .aj-chiffres')`, 10000) >= 0, 'pas les chiffres façon carte');
    vrai(await B.js(`!document.querySelector('#dialogue .macros, #dialogue [data-role]') && !/UN repas|Chiffres d'un repas/.test(document.getElementById('dialogue').innerText)`), 'il reste les gros blocs, les boutons rapides ou le texte');
    vrai(await attendre(`document.querySelectorAll('.ing-poubelle').length > 1`, 20000) >= 0, 'pas de poubelles');
    const kcal = () => B.js(`parseInt((document.querySelector('#dialogue b') || {}).textContent.replace(/\\s/g, ''))`);
    const avant = await kcal();
    // le premier ingrédient encore présent : on le jette, puis ↺ doit le remettre à sa quantité d'avant
    const nom = await B.js(`document.querySelector('.ing-poubelle').closest('li').querySelector('label').firstChild.textContent.trim()`);
    const ligne = `[...document.querySelectorAll('.reglables > li')].find(l => l.querySelector('label') && l.querySelector('label').firstChild.textContent.trim() === ${JSON.stringify(nom)})`;
    await B.js(`document.querySelector('.ing-poubelle').click()`);
    vrai(await attendre(`${ligne} && ${ligne}.classList.contains('retire')`, 15000) >= 0, `« ${nom} » n'est pas barré`);
    const apres = await kcal();
    vrai(apres < avant, `sans « ${nom} » : calories ${avant} → ${apres}`);
    await B.js(`${ligne}.querySelector('.ing-remettre').click()`);
    vrai(await attendre(`${ligne} && !${ligne}.classList.contains('retire')`, 15000) >= 0, '↺ ne remet pas');
    vrai(await kcal() === avant, `les calories ne reviennent pas (${avant} → ${await kcal()})`);
    // ajouter : tous les ingrédients connus se trouvent en tapant ; un inconnu se crée avec l'IA (21/11/2026)
    vrai(!(await B.js(`!!document.querySelector('#dialogue datalist')`)), 'encore la liste limitée (datalist)');
    const taper = t => B.js(`(() => { const i = document.getElementById('ajNouveau'); i.value = ${JSON.stringify(t)}; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await taper('riz');
    vrai(await B.js(`document.querySelectorAll('#ajSuggestions [data-ing]').length`) > 0, 'rien pour « riz »');
    vrai(await B.js(`[...document.querySelectorAll('#ajSuggestions [data-ing]')].every(b => /riz/i.test(b.textContent))`), 'des ingrédients sans « riz »');
    await taper('licorne des bois');
    // Taha, 22/11/2026 : plus de « Créer X avec l'IA » ; le bouton Ajouter prend l'icône violette
    vrai(await B.js(`!document.querySelector('#ajSuggestions [data-ing-ia]')`), 'encore « Créer avec l\'IA » dans la liste');
    if (await B.js(`E.claude !== false`)) vrai(await B.js(`document.getElementById('ajAjouter').classList.contains('bouton-ia')`), 'pas d\'icône IA sur Ajouter pour un inconnu');
    await B.js(`document.getElementById('ajNouveau').scrollIntoView({ block: 'start' })`);
    await B.photo('ingredients-recherche');
    await taper('riz');
    const ajoute = await B.js(`document.querySelector('#ajSuggestions [data-ing]').textContent.trim()`);
    const nb = await B.js(`document.querySelectorAll('.reglables > li').length`);
    await B.js(`document.querySelector('#ajSuggestions [data-ing]').click()`);
    vrai(await attendre(`document.querySelectorAll('.reglables > li').length === ${nb + 1}`, 15000) >= 0, `« ${ajoute} » n'est pas ajouté`);
    // Taha, 22/11/2026 : « Ajouter » à côté du champ ; la journée en haut ; « Valider » enregistre sans fenêtre d'aperçu
    vrai(await B.js(`!!document.getElementById('ajAjouter') && !!document.querySelector('#dialogue .aj-jour')`), 'pas de bouton Ajouter ou pas de chiffres du jour');
    const autre = await B.js(`ingredientsConnus().find(n => /^(œufs?|oeufs?|tomate|oignon)/i.test(n) && ![...document.querySelectorAll('.reglables label')].some(l => l.textContent.includes(n)))`);
    if (autre) {
      const nb2 = await B.js(`document.querySelectorAll('.reglables > li').length`);
      await taper(autre); await B.js(`document.getElementById('ajAjouter').click()`);
      vrai(await attendre(`document.querySelectorAll('.reglables > li').length === ${nb2 + 1}`, 15000) >= 0, `« ${autre} » : le bouton Ajouter ne l'ajoute pas`);
    }
    // une faute de frappe : « Tu veux dire … ? », sans IA
    const cible = await B.js(`ingredientsConnus().find(n => n.length > 7 && /^[a-z ]+$/i.test(n) && ![...document.querySelectorAll('.reglables label')].some(l => l.textContent.includes(n)))`);
    if (cible) {
      await taper(cible.slice(0, -1)); await B.js(`document.getElementById('ajAjouter').click()`);
      vrai(await attendre(`[...document.querySelectorAll('#ajSuggestions [data-ing]')].some(b => b.textContent.trim() === ${JSON.stringify(cible)}) && !!document.querySelector('.aj-veux-dire')`, 5000) >= 0, `faute de frappe « ${cible.slice(0, -1)} » : pas de « Tu veux dire ${cible} »`);
    }
    vrai(await B.js(`/Valider/.test(document.querySelector('#dialogue [type=submit]').textContent)`), 'le bouton n\'est pas « Valider »');
    await viderToast();
    await B.js(`document.querySelector('#dialogue [type=submit]').click()`);
    const msg = await toast();
    vrai(/modifié/.test(msg), `pas enregistré directement : « ${msg} »`);
    vrai(await B.js(`!document.getElementById('dialogue').open`), 'une fenêtre reste ouverte après Valider');
  });

  // Taha, 22/11/2026 : « Annuler » ramène un pas en arrière (la carte du plat), pas tout en haut
  await test('Annuler revient à la carte du plat', async () => {
    await aller('#/semaine');
    await B.js(`document.querySelector('.grille-plats a.repas').click()`);
    vrai(await attendre(`document.querySelector('.carte-plat [data-action=ajusterJour]')`, 10000) >= 0, 'pas de carte');
    await B.js(`document.querySelector('.carte-plat [data-action=ajusterJour]').click()`);
    vrai(await attendre(`document.querySelector('#dialogue[open] [value=non]')`, 10000) >= 0, 'pas de fenêtre');
    await B.js(`document.querySelector('#dialogue [value=non]').click()`);
    vrai(await attendre(`!!document.querySelector('.carte-plat') && !document.getElementById('dialogue').open`, 5000) >= 0, 'Annuler ne ramène pas à la carte');
    await B.js(`document.querySelector('.carte-plat [data-action=changer]').click()`);
    vrai(await attendre(`document.querySelector('#dialogue[open] [data-fermer]')`, 10000) >= 0, 'pas de Remplacer');
    await B.js(`document.querySelector('#dialogue [data-fermer]').click()`);
    vrai(await attendre(`!!document.querySelector('.carte-plat')`, 5000) >= 0, 'la croix de Remplacer ne ramène pas à la carte');
    await fermerCarte();
  });

  // Taha, 22/11/2026 : « Retirer ce plat » du catalogue, avec confirmation
  await test('Catalogue : retirer un plat pour de bon', async () => {
    await aller('#/catalogue');
    const nom = await B.js(`document.querySelector('.cat-liste a.rp-plat b').textContent`);
    await B.js(`document.querySelector('.cat-liste a.rp-plat').click()`);
    vrai(await attendre(`document.querySelector('.carte-plat [data-action=retirerPlat]')`, 10000) >= 0, 'pas de « Retirer ce plat »');
    await B.js(`document.querySelector('.carte-plat [data-action=retirerPlat]').click()`);
    vrai(await attendre(`document.getElementById('dialogue').open && /irréversible/.test(document.getElementById('dialogue').textContent)`, 5000) >= 0, 'pas de confirmation « irréversible »');
    await B.js(`document.querySelector('#dialogue [value=non]').click()`);
    vrai(await attendre(`!!document.querySelector('.carte-plat')`, 5000) >= 0, 'Annuler ne ramène pas à la carte');
    await B.js(`document.querySelector('.carte-plat [data-action=retirerPlat]').click()`);
    await attendre(`document.getElementById('dialogue').open`, 5000);
    await viderToast();
    await B.js(`document.querySelector('#dialogue [value=oui]').click()`);
    vrai(/retiré/.test(await toast()), 'pas de message « retiré »');
    await att(500);
    vrai(await B.js(`![...document.querySelectorAll('.cat-liste a.rp-plat b')].some(b => b.textContent === ${JSON.stringify(nom)})`), `« ${nom} » est encore au catalogue`);
  });

  // Taha, 22/11/2026 : « Voir la recette » puis Retour → la carte du plat, au même endroit (pas la première page)
  await test('Retour de la recette : la carte du plat revient', async () => {
    await aller('#/semaine');
    await B.js(`window.scrollTo(0, 300)`); await att(200);
    const y = await B.js(`window.scrollY`);
    await B.js(`document.querySelector('.grille-plats a.repas').click()`);
    vrai(await attendre(`document.querySelector('.carte-plat a[href^="#/cuisine/"]')`, 10000) >= 0, 'pas de « Voir la recette »');
    await B.js(`document.querySelector('.carte-plat a[href^="#/cuisine/"]').click()`);
    vrai(await attendre(`!!document.querySelector('.fiche-compacte')`, 10000) >= 0, 'la recette ne s\'ouvre pas');
    await B.js(`document.querySelector('a.retour').click()`);
    vrai(await attendre(`location.hash === '#/semaine' && !!document.querySelector('.carte-plat')`, 5000) >= 0, `retour : ${await B.js('location.hash')}, carte ${await B.js("!!document.querySelector('.carte-plat')")}`);
    await fermerCarte(); await att(300);
    vrai(Math.abs(await B.js(`window.scrollY`) - y) <= 5, `la page Jour n'est pas revenue au même endroit (${await B.js('window.scrollY')} au lieu de ${y})`);
    // Profil → Réglages → « ‹ Profil » : un pas en arrière
    await aller('#/profil'); await aller('#/reglages');
    const avant = await B.js('history.length');
    await B.js(`document.querySelector('a.retour').click()`); await att(600);
    vrai(await B.js(`location.hash === '#/profil'`), 'Réglages ne revient pas au Profil');
  });

  // Taha, 22/11/2026 : le stock à la maison (saisie → vérification → stock ; −/+ ; propositions)
  await test('Stock : saisir, vérifier, ajouter, −/+, propositions', async () => {
    await aller('#/stock');
    vrai(await attendre(`!!document.querySelector('.stock-ajout') && !!document.querySelector('.nav-bas a[href="#/stock"]')`, 10000) >= 0, 'pas d\'onglet ou de page Stock');
    await B.photo('stock-vide');
    // Taha, 22/11/2026 (soir) : UNE barre sous Photo / Ticket : elle cherche dans le stock ; ce qui n'y est pas s'ajoute
    vrai(await B.js(`!!document.querySelector('#fStockTaper #filtre') && document.querySelectorAll('#filtre').length === 1`), 'pas une seule barre chercher / ajouter');
    await viderToast();
    await B.js(`document.getElementById('filtre').value = '6 œufs, riz 1 kg, lait 1 l'; document.getElementById('fStockTaper').requestSubmit()`);
    vrai(/Ajouté/.test(await toast(30000)), 'pas ajouté au stock');
    vrai(await attendre(`!!document.querySelector('.stock-liste li') && document.getElementById('filtre').value === ''`, 10000) >= 0, 'la barre ne se vide pas après l\'ajout');
    const taper = async v => { await B.js(`(f => { f.value = ${JSON.stringify(v)}; f.dispatchEvent(new Event('input', { bubbles: true })); })(document.getElementById('filtre'))`); await att(400); };
    await taper('oeufs');
    vrai(await B.js(`[...document.querySelectorAll('.stock-liste .stock-nom')].every(n => /Œuf/i.test(n.textContent)) && document.querySelectorAll('.stock-liste li').length >= 1`), 'la recherche « oeufs » ne montre pas l\'œuf seul');
    vrai(await B.js(`document.getElementById('stockAide').textContent.trim() === ''`), 'un aliment trouvé propose quand même de l\'ajouter');
    await taper('quinoa');
    vrai(await B.js(`/pas dans ton stock/.test(document.getElementById('stockAide').textContent) || !!document.querySelector('.stock-proposes .stock-puce')`), 'taper un produit absent ne propose rien');
    await taper('');
    vrai(await attendre(`document.querySelectorAll('.stock-liste li').length >= 3`, 10000) >= 0, 'le stock ne montre pas les produits');
    const avant = await B.js(`document.querySelector('.stock-saisie').value`);
    vrai(await B.js(`!document.querySelector('details.stock-tous')`), '« Tous les produits » encore dans Mon stock');
    // Un produit choisi dans Chez moi → les plats qui en ont, dans le catalogue (Taha, 23/11/2026).
    await B.js(`document.querySelector('button.stock-nom').click()`); await att(300);
    vrai(await B.js(`/plat/.test(document.getElementById('barre').textContent)`), 'pas de barre « N plats avec ça »');
    await B.photo('stock-choisi');
    // Deux produits sans plat commun : la carte propose « Inventer un plat ».
    await B.js(`(() => { const ns = [...document.querySelectorAll('button.stock-nom')]; for (const b of ns.slice(1)) { b.click(); if (document.querySelector('[data-action=inventerPlat]')) break; } })()`); await att(300);
    if (await B.js(`!!document.querySelector('.bi-vide')`)) await B.photo('stock-aucun-plat');
    await B.js(`document.querySelector('[data-action=lacherIngs]').click()`); await att(200);
    await B.js(`document.querySelector('button.stock-nom').click()`); await att(300);
    if (await B.js(`!!document.querySelector('[data-action=voirPlatsIngs]')`)) {
      await B.js(`document.querySelector('[data-action=voirPlatsIngs]').click()`); await att(800);
      vrai(await B.js(`!!document.querySelector('.cat-ings button')`), 'le catalogue ne montre pas l\'ingrédient choisi');
      await B.js(`document.querySelector('.cat-ings button').click()`); await att(300);
    }
    await aller('#/stock?v=courses');
    // « Tous les produits » est dans Courses : un toucher met le produit sur la liste (Taha, 23/11/2026).
    vrai(await B.js(`!!document.querySelector('details.stock-tous .stock-puce[data-action=lcAjouter]')`), 'pas de « Tous les produits » dans Courses');
    // Ma liste de courses : « Remplir ma liste » (N au choix), cocher, « Ajouter au stock » (Taha, 23/11/2026).
    await B.js(`document.querySelector('.liste-courses') && document.querySelector('.liste-courses').scrollIntoView()`); await att(200); await B.photo('stock-liste-vide');
    // − / + règlent directement le nombre de produits proposés (Taha, 23/11/2026) : + en ajoute un, − en retire un.
    if (await B.js(`!!document.querySelector('[data-action=lcNb][data-pas="1"]')`)) {
      vrai(await B.js(`!document.querySelector('[data-action=lcRemplir]')`), 'le bouton « Ajouter à ma liste » est encore là');
      for (let k = 0; k < 3; k++) { await B.js(`document.querySelector('[data-action=lcNb][data-pas="1"]').click()`); await synchro(); await attendre(`document.querySelectorAll('.liste-courses li').length === ${k + 1}`, 10000); }
      vrai(await attendre(`document.querySelectorAll('.liste-courses li').length > 0`, 10000) >= 0, 'la liste ne se remplit pas');
      let nLc = await B.js(`document.querySelectorAll('.liste-courses li').length`);
      vrai(nLc <= 3 && Number(await B.js(`document.getElementById('lcNb').value`)) === nLc, `${nLc} produits pour 3 touchers de +`);
      await B.js(`document.querySelector('[data-action=lcNb][data-pas="-1"]').click()`); await synchro();
      vrai(await attendre(`document.querySelectorAll('.liste-courses li').length === ${nLc - 1}`, 10000) >= 0, '− ne retire pas un produit');
      nLc -= 1;
      await B.js(`document.querySelector('.liste-courses').scrollIntoView({ block: 'start' })`); await att(200); await B.photo('stock-liste');
      vrai(await B.js(`!!document.querySelector('.liste-courses li small')`), 'pas de raison en clair');
      await B.js(`document.querySelector('.liste-courses input[data-lc]').click()`); await att(100);
      vrai(await B.js(`!document.getElementById('lcValider').disabled`), 'Ajouter au stock reste grisé');
      await B.js(`document.getElementById('lcValider').click()`); await synchro();
      vrai(await attendre(`document.querySelectorAll('.liste-courses li').length === ${nLc - 1}`, 10000) >= 0, 'le produit coché ne quitte pas la liste');
      for (let k = 0; k < nLc - 1; k++) { await B.js(`document.querySelector('.lc-x').click()`); await synchro(); }
    }
    // Ajouter à la main un produit à la liste.
    await B.js(`(() => { const f = document.getElementById('filtreCourses'); f.value = 'riz'; f.dispatchEvent(new Event('input', { bubbles: true })); })()`); await att(300);
    vrai(await B.js(`!!document.querySelector('[data-action=lcAjouter]')`), 'taper « riz » ne propose rien');
    await B.js(`document.querySelector('[data-action=lcAjouter]').click()`); await synchro();
    vrai(await attendre(`document.querySelectorAll('.liste-courses li').length === 1`, 10000) >= 0, 'le produit tapé ne va pas sur la liste');
    await B.photo('stock-courses');
    await B.js(`document.querySelector('.lc-x').click()`); await synchro();
    await aller('#/stock'); await attendre(`document.querySelector('.stock-saisie')`, 10000);
    await B.js(`document.querySelector('.stock-liste [data-stock-pas="1"]').click()`);
    vrai(await attendre(`document.querySelector('.stock-saisie') && document.querySelector('.stock-saisie').value !== ${JSON.stringify(avant)}`, 10000) >= 0, '+ ne change rien');
    await B.photo('stock-plein');
    if (await B.js(`!!document.querySelector('[data-action=stockProposer]')`)) {
      await B.js(`document.querySelector('[data-action=stockProposer]').click()`);
      vrai(await attendre(`document.getElementById('dialogue').open && !/cherche/.test(document.getElementById('dialogue').textContent)`, 20000) >= 0, 'pas de propositions');
      await B.photo('stock-propositions');
      await B.js(`document.querySelector('#dialogue [value=non]').click()`);
    }
  });

  await test('Ajouter un repas : pas de Matin / Midi / Soir à choisir', async () => {
    await aller('#/semaine');
    await B.js(`document.querySelector('[data-action=noterRepas]').click()`);
    vrai(await attendre(`document.getElementById('nrTexte')`, 10000) >= 0, 'pas de saisie');
    vrai(!(await B.js(`!!document.querySelector('#dialogue [data-moment]')`)), 'les tags Matin / Midi / Soir sont encore là');
    await B.js(`document.getElementById('dialogue').close()`);
  });

  // Taha, 28/11/2026 : « je veux pouvoir ajouter un ingrédient comme un repas, skyr nature, pomme… mais seul »
  await test('Ajouter un repas : un aliment seul (skyr nature), sans IA', async () => {
    await aller('#/semaine');
    await B.js(`document.querySelector('[data-action=noterRepas]').click()`);
    vrai(await attendre(`document.getElementById('nrTexte')`, 10000) >= 0, 'pas de saisie');
    await B.js(`(() => { const t = document.getElementById('nrTexte'); t.value = 'skyr natur'; t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    vrai(await attendre(`!!document.querySelector('#nrPlats [data-aliment="Skyr nature"]')`, 15000) >= 0, 'pas de « Skyr nature » en aliment seul (une faute tapée)');
    await B.js(`document.querySelector('#nrPlats [data-aliment="Skyr nature"]').click()`);
    vrai(await attendre(`!!document.querySelector('#nrItems [data-champ=g]')`, 10000) >= 0, "pas d'écran de vérification");
    await B.js(`(() => { const g = document.querySelector('#nrItems [data-champ=g]'); g.value = '175'; g.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    vrai(await attendre(`/^105\\b/.test(document.querySelector('#nrTotal b').textContent.trim())`, 5000) >= 0,
      `175 g de skyr ne font pas 105 kcal : ${await B.js(`document.querySelector('#nrTotal b').textContent`)}`);
    const avant = await B.js(`E.semaine.jours.map(j => [j.pdj, j.dej, j.din, ...(j.collations || [])]).flat().filter(i => i === 'perso-skyr-nature').length`);
    await B.js(`document.querySelector('#dialogue [type=submit]').click()`);
    vrai(await attendre(`!document.getElementById('dialogue').open || !!document.querySelector('#dialogue .ap')`, 20000) >= 0, "l'ajout ne se fait pas");
    if (await B.js(`!!document.querySelector('#dialogue .ap')`)) await B.js(`document.querySelector('#dialogue [type=submit]').click()`);
    vrai(await attendre(`E.semaine.jours.map(j => [j.pdj, j.dej, j.din, ...(j.collations || [])]).flat().filter(i => i === 'perso-skyr-nature').length > ${avant}`, 20000) >= 0,
      "le skyr n'est pas au menu");
    vrai(await B.js(`E.semaine.jours.some(j => j.ajustes && j.ajustes['perso-skyr-nature'] && j.ajustes['perso-skyr-nature']['Skyr nature'] === 175)`),
      "la dose du jour n'est pas 175 g");
  });

  // Taha, 28/11/2026 : scanner un code-barres. Une vraie image de code EAN-13 (Nutella, 3017620422003) dessinée sur une
  // toile remplace la caméra ; le lecteur (ZXing, chargé depuis jsDelivr, clé d'intégrité vérifiée) doit la lire,
  // Open Food Facts donne le produit, il entre au stock.
  await test('Stock : scanner un code-barres, le produit entre au stock', async () => {
    await aller('#/stock');
    vrai(await attendre(`!!document.querySelector('[data-action=scannerStock]')`, 10000) >= 0, 'pas de bouton « Scanner » dans le stock');
    await B.js(`chargerScanner().then(() => {
      const L = ['0001101','0011001','0010011','0111101','0100011','0110001','0101111','0111011','0110111','0001011'];
      const R = L.map(c => c.replace(/./g, b => b === '0' ? '1' : '0')), G = R.map(c => c.split('').reverse().join(''));
      const PAR = ['LLLLLL','LLGLGG','LLGGLG','LLGGGL','LGLLGG','LGGLLG','LGGGLL','LGLGLG','LGLGGL','LGGLGL'];
      const d = '3017620422003'.split('').map(Number); let bits = '101';
      for (let i = 1; i <= 6; i++) bits += (PAR[d[0]][i - 1] === 'L' ? L : G)[d[i]];
      bits += '01010'; for (let i = 7; i <= 12; i++) bits += R[d[i]]; bits += '101';
      const c = document.createElement('canvas'); c.width = 1280; c.height = 720; const x = c.getContext('2d');
      const dessiner = () => { x.fillStyle = '#fff'; x.fillRect(0, 0, 1280, 720); x.fillStyle = '#000';
        for (let i = 0; i < bits.length; i++) if (bits[i] === '1') x.fillRect(307 + i * 7, 220, 7, 280); };
      dessiner(); window.__scanMinuteur = setInterval(dessiner, 100);
      Scanner.source = async () => c.captureStream(15);
      return true; })`);
    const avant = await B.js(`JSON.stringify((E.stock || []).map(l => [l.nom, l.quantite]))`);
    await B.js(`document.querySelector('[data-action=scannerStock]').click()`);
    vrai(await attendre(`!!document.querySelector('dialog.scan[open]')`, 10000) >= 0, "l'écran du scanner ne s'ouvre pas");
    vrai(await attendre(`!document.querySelector('dialog.scan') && !!document.querySelector('#dialogue .scan-res')`, 60000) >= 0,
      `le code n'est pas lu : ${await B.js(`(document.querySelector('.scan-aide') || {}).textContent || ''`)}`);
    vrai(await attendre(`!!document.querySelector('#dialogue form.scan-res') && !/Je cherche/.test(document.getElementById('dialogueTitre').textContent)`, 40000) >= 0, 'pas de réponse pour le produit');
    if (await B.js(`!document.querySelector('#dialogue .scan-res [type=submit]')`)) {
      console.log(`        (Open Food Facts ne répond pas : ${await B.js(`document.querySelector('#dialogue .scan-res').textContent.replace(/\\s+/g, ' ').slice(0, 160)`)})`);
      return B.js(`(clearInterval(window.__scanMinuteur), document.getElementById('dialogue').close(), true)`);
    }
    vrai(await B.js(`/Nutella/i.test(document.getElementById('dialogueTitre').textContent)`), `pas « Nutella » : ${await B.js(`document.getElementById('dialogueTitre').textContent`)}`);
    vrai(await B.js(`Number(document.getElementById('scanQ').value) === 400 || document.getElementById('scanU').textContent.startsWith('pièce')`), 'le pot de 400 g ne se propose pas');
    const nom = await B.js(`(document.querySelector('[name=scanAl]:checked') || {}).value || ''`);
    await B.js(`document.querySelector('#dialogue .scan-res [type=submit]').click()`);
    vrai(await attendre(`!document.getElementById('dialogue').open`, 40000) >= 0, `pas ajouté : ${await B.js(`(document.getElementById('eScan') || {}).textContent || ''`)}`);
    const apres = await B.js(`JSON.stringify((E.stock || []).map(l => [l.nom, l.quantite]))`);
    vrai(apres !== avant && (nom ? apres.includes(JSON.stringify(nom)) : /Nutella/.test(apres)), `le stock ne bouge pas (${nom || 'nouvel aliment'})`);
    // la fois d'après, le code est reconnu tout de suite (codes_barres.json)
    vrai(await B.js(`fetch('/api/produit?code=3017620422003').then(r => r.json()).then(r => !!r.aliment)`), "le code n'est pas gardé");
    await B.js(`(clearInterval(window.__scanMinuteur), Scanner.source = null, true)`);
  });

  // Taha, 28/11/2026 : mode restaurant. La réponse de l'IA est simulée (le compte d'essai n'a pas de clé) : la carte en
  // photo → « il te reste » et les plats proposés → en toucher un ouvre la vérification.
  await test('Ajouter un repas : au restaurant, la carte en photo (réponse simulée)', async () => {
    await aller('#/semaine');
    await B.js(`(window.__claudeAvant = E.claude, E.claude = true, true)`);
    await B.js(`document.querySelector('[data-action=noterRepas]').click()`);
    vrai(await attendre(`!!document.getElementById('nrResto')`, 10000) >= 0, 'pas de bouton « Au restaurant »');
    await B.js(`(() => { const avant = window.fetch; window.__fetchAvant = avant;
      window.fetch = (u, o) => String(u).includes('/api/repas/restaurant') ? Promise.resolve(new Response(JSON.stringify({ restaurant: { reste: { kcal: 750, prot: 40 }, moment: 'dej',
        plats: [{ nom: 'Pavé de saumon', kcal: 620, prot: 42, gluc: 30, lip: 30, pourquoi: 'Beaucoup de protéines.', conseil: 'Sauce à part.' },
                { nom: 'Salade de poulet', kcal: 450, prot: 38, gluc: 20, lip: 20, pourquoi: 'Légère.', conseil: '' }] } }), { status: 200, headers: { 'Content-Type': 'application/json' } })) : avant(u, o);
      const c = document.createElement('canvas'); c.width = 40; c.height = 40; c.getContext('2d').fillRect(0, 0, 20, 20);
      return new Promise(ok => c.toBlob(b => { const dt = new DataTransfer(); dt.items.add(new File([b], 'carte.png', { type: 'image/png' }));
        const i = document.getElementById('nrResto'); i.files = dt.files; i.dispatchEvent(new Event('change', { bubbles: true })); ok(true); }, 'image/png')); })()`);
    vrai(await attendre(`document.querySelectorAll('#dialogue .resto-plat').length === 2`, 15000) >= 0, 'pas de plats proposés');
    vrai(await B.js(`/750 kcal/.test(document.querySelector('.resto-reste').textContent)`), 'pas de « il te reste »');
    await B.js(`document.querySelector('#dialogue .resto-plat').click()`);
    vrai(await attendre(`!!document.getElementById('nrItems') && /620/.test(document.getElementById('nrTotal').textContent)`, 10000) >= 0, "le plat choisi ne s'ouvre pas à vérifier");
    await B.js(`(window.fetch = window.__fetchAvant, E.claude = window.__claudeAvant, document.getElementById('dialogue').close(), true)`);
  });

  // Taha, 25/12/2026 : un plat créé qui ressemble à un plat existant : l'appli demande avant de décider. L'IA est simulée.
  await test('Créer un plat qui ressemble à un autre : « C\'est le même plat ? », oui, non, retour', async () => {
    await aller('#/catalogue');
    const modele = await B.js(`(async () => {
      const al = new Map((await (await fetch('/api/aliments')).json()).aliments.map(a => [a.n, a]));
      const bon = r => { const i = (r.ing || []).filter(x => x.u !== 'qs'); return r.cat === 'plat' && !r.perso && !estExclu(r.id) && i.length >= 2 && i.length <= 8 && i.every(x => al.has(x.n) && al.get(x.n).u === x.u && al.get(x.n).gp); };
      const r = E.recettes.find(bon); if (!r) return null;
      const M5 = ['kcal', 'prot', 'gluc', 'lip', 'fib'];
      window.__prop = { nom: 'Zz plat ressemblant', moment: 'dej', remarque: '', items: r.ing.filter(x => x.u !== 'qs').map(x => { const a = al.get(x.n), p = {}, g = Math.round(x.q * a.gp * 10) / 10; M5.forEach(m => p[m] = a[m] || 0);
        return { nom: x.n, aliment: x.n, g, pour100: p, source: 'tes aliments', ...Object.fromEntries(M5.map(m => [m, Math.round(p[m] * g) / 100])) }; }) };
      window.__claudeAvant = E.claude; window.__fetchAvant = window.fetch; const avant = window.fetch;
      window.fetch = (u, o) => String(u).includes('/api/repas/analyser') ? Promise.resolve(new Response(JSON.stringify({ proposition: window.__prop }), { status: 200, headers: { 'Content-Type': 'application/json' } })) : avant(u, o);
      return { id: r.id, nom: r.nom, perso: E.recettes.filter(x => x.perso).length }; })()`);
    vrai(modele, 'pas de plat du catalogue pour l\'essai');
    const demander = async () => {
      await B.js(`(E.claude = true, creerPlatIA('plat'), document.getElementById('cpTexte').value = 'zz plat', document.querySelector('#dialogue form').requestSubmit(), true)`);
      vrai(await attendre(`!!document.getElementById('nrItems') && document.getElementById('nrNom').value === 'Zz plat ressemblant'`, 10000) >= 0, 'la proposition ne s\'ouvre pas');
      await B.js(`document.querySelector('#dialogue [type=submit]').click()`);
      vrai(await attendre(`document.querySelectorAll('#dialogue[open] .meme-plat [data-meme]').length === 3`, 20000) >= 0, 'pas de question');
    };
    const perso = () => B.js(`E.recettes.filter(x => x.perso).length`);
    try {
      await demander();
      const vu = await B.js(`document.getElementById('dialogue').innerText`);
      vrai(/C'est le même plat/.test(vu) && vu.includes('Zz plat ressemblant') && /Ses ingrédients/.test(vu), vu);
      vrai(await B.js(`(d => d.scrollWidth <= d.clientWidth + 1)(document.getElementById('dialogue'))`), 'la question déborde');
      await B.photo('meme-plat');
      vrai(await B.js(`(b => { const r = b.getBoundingClientRect(), e = document.elementFromPoint(r.left + r.width / 2, r.top + 3); return e === b; })(document.querySelector('[data-meme=""]'))`), '« Retour » est caché');
      // Retour : la fenêtre d'avant, avec ce qui était écrit ; rien n'est créé.
      await B.js(`document.querySelector('[data-meme=""]').click()`); await att(300);
      vrai(await B.js(`document.getElementById('dialogue').open && document.getElementById('nrNom').value === 'Zz plat ressemblant' && !document.querySelector('#dialogue [type=submit]').disabled`), 'retour perdu');
      vrai(await perso() === modele.perso, 'un plat créé avant la réponse');
      // Oui : le plat existant s'ouvre, pas de doublon.
      await B.js(`document.querySelector('#dialogue [type=submit]').click()`);
      vrai(await attendre(`!!document.querySelector('#dialogue [data-meme=oui]')`, 20000) >= 0, 'pas de 2e question');
      await B.js(`document.querySelector('[data-meme=oui]').click()`);
      vrai(await attendre(`E.au_menu && E.au_menu.existant === true && E.au_menu.plat === '${modele.id}' && !document.getElementById('dialogue').open && (document.querySelector('.carte-plat h2') || {}).textContent === ${JSON.stringify(modele.nom)}`, 20000) >= 0, 'le plat existant ne s\'ouvre pas');
      vrai(await perso() === modele.perso, 'un doublon');
      await B.js(`(fermerCarte(), true)`); await att(600);
      // Non : un nouveau plat, dans tes plats ; on l'enlève ensuite.
      await demander();
      await B.js(`document.querySelector('[data-meme=non]').click()`);
      vrai(await attendre(`E.recettes.some(x => x.perso && x.nom === 'Zz plat ressemblant')`, 20000) >= 0, 'le nouveau plat n\'est pas créé');
      vrai(await perso() === modele.perso + 1, 'pas un plat de plus');
    } finally {
      await B.js(`(async () => { window.fetch = window.__fetchAvant; const p = E.recettes.find(x => x.perso && x.nom === 'Zz plat ressemblant');
        if (p) await appel('/api/plat_perso/supprimer', { plat: p.id }); E.claude = window.__claudeAvant;
        const d = document.getElementById('dialogue'); if (d.open) d.close(); return true; })()`);
    }
    vrai(await perso() === modele.perso, 'le plat d\'essai est resté');
  });

  await test('Historique : « Manger aujourd\'hui » sur les plats', async () => {
    await aller('#/historique');
    vrai(await attendre(`document.querySelector('main h1')`, 10000) >= 0, 'pas d\'historique');
    if (!(await B.js(`!!document.querySelector('.jour-histo .histo-plats')`))) return console.log('        (pas de plat dans l\'historique du compte d\'essai)');
    await B.js(`document.querySelector('.jour-histo').open = true`);
    vrai(await B.js(`!!document.querySelector('.jour-histo .histo-manger')`), 'pas de bouton « Manger aujourd\'hui »');
    await B.photo('historique-manger');
    // un plat qui n'est pas déjà au menu aujourd'hui (sinon l'appli le dit, sans aperçu)
    const ok = await B.js(`(() => { const auj = new Set([...document.querySelectorAll('.jour-histo')].length && E.semaine ? (() => { const x = semainePourDate(E.journal_repas.aujourdhui); return x ? [x.s.jours[x.n].pdj, x.s.jours[x.n].dej, x.s.jours[x.n].din, ...x.s.jours[x.n].collations] : []; })() : []);
      document.querySelectorAll('.jour-histo').forEach(d => d.open = true);
      const b = [...document.querySelectorAll('.histo-manger')].find(b => !auj.has(b.dataset.plat));
      if (b) b.click(); return !!b; })()`);
    if (!ok) return console.log('        (tous les plats de l\'historique sont déjà au menu aujourd\'hui)');
    const vu = await attendre(`/aujourd'hui/i.test((document.getElementById('dialogueTitre') || {}).textContent || '') || document.querySelector('#dialogue [data-ensemble]')`, 20000) >= 0;
    vrai(vu, `pas d'aperçu (${await B.js(`(document.getElementById('toast') || {}).textContent + ' | ' + ((document.getElementById('dialogueTitre') || {}).textContent || '')`)})`);
    await B.js(`document.getElementById('dialogue').close()`);                // rien n'est enregistré
  });

  await test('Historique : la recette de CE jour-là (quantités réglées), pas celle de base', async () => {
    // Taha, 28/11/2026 : « je trouve pas kaki quand je clique sur Voir la recette… j'ai jamais mis du miel ». Un plat d'un
    // jour passé, réglé ce jour-là (un ingrédient retiré, du kaki ajouté, assiette à 110 %), posé dans l'historique.
    await aller('#/historique');
    vrai(await attendre(`document.querySelector('main h1')`, 10000) >= 0, 'pas d\'historique');
    const p = await B.js(`(() => {
      const J = E.journal_repas; window.__journalAvant = JSON.parse(JSON.stringify(J));
      const r = E.recettes.find(x => (x.ing || []).filter(i => i.u !== "qs").length >= 2 && x.kcal > 0 && !x.tel_quel);
      const a = r.ing.filter(i => i.u !== "qs"), d = new Date(J.aujourdhui + "T12:00"); d.setDate(d.getDate() - 3);
      const date = d.toISOString().slice(0, 10), ajustes = { [a[0].n]: 0, Kaki: { q: 90, u: "g", a: 1 } };
      let j = J.jours.find(x => x.date === date);
      if (!j) { j = { date, source: "menu prévu", entrees: [], repas: [], kcal: 432, prot: 20, gluc: 50, lip: 10, fib: 5, reste: {} }; J.jours.push(j); J.jours.sort((x, y) => y.date.localeCompare(x.date)); }
      j.repas = [{ moment: "pdj", id: r.id, nom: "Plat du jour au kaki", au_repas: "", kcal: 432, prot: 20, gluc: 50, lip: 10, taille: 1.1, ajustes }, ...(j.repas || []).filter(x => x.moment !== "pdj")];
      rendre(); return { id: r.id, nom: r.nom, date, sans: a[0].n, garde: a[1].n, q: a[1].q };
    })()`);
    await att(300);
    // la tuile de ce jour : « quantités ajustées ce jour », puis sa carte
    const ouvert = await B.js(`(() => { const a = [...document.querySelectorAll('.jour-histo a.repas')].find(a => a.dataset.date === ${JSON.stringify(p.date)} && a.dataset.momentVu === 'pdj');
      if (!a) return 'pas de tuile'; a.closest('details').open = true;
      if (!/ajustées ce jour/.test(a.textContent)) return 'pas de « quantités ajustées ce jour »'; a.click(); return ''; })()`);
    vrai(!ouvert, ouvert);
    vrai(await attendre(`!!document.querySelector('.carte-plat .cp-ing-liste')`, 5000) >= 0, 'la carte ne s\'ouvre pas');
    const carte = await B.js(`(() => { const c = document.querySelector('.carte-plat'), l = [...c.querySelectorAll('.cp-ing-liste li')].map(li => [...li.children].map(s => s.textContent.trim()).join(' ').replace(/\\s+/g, ' '));
      return { l, ceJour: (c.querySelector('.cp-ce-jour') || {}).textContent || '', lien: (c.querySelector('a.cp-cuisiner') || {}).getAttribute?.('href') || '',
        titre: c.querySelector('#cpTitre').textContent, dapres: (c.querySelector('.cp-d-apres') || {}).textContent || '' }; })()`);
    vrai(carte.titre === 'Plat du jour au kaki' && carte.dapres.includes(p.nom), `la carte n'a pas le nom de ce jour-là : « ${carte.titre} » / ${carte.dapres}`);
    vrai(carte.l.some(x => /^Kaki 99 g$/.test(x)), `pas « Kaki 99 g » dans la carte : ${carte.l.join(' | ')}`);
    vrai(!carte.l.some(x => x.startsWith(p.sans + ' ')), `${p.sans} (retiré ce jour-là) est dans la carte`);
    vrai(new RegExp('sans ' + p.sans.toLowerCase()).test(carte.ceJour) && /avec kaki/.test(carte.ceJour), `pas de « Ce jour-là : sans… avec kaki » : ${carte.ceJour}`);
    vrai(carte.lien === '#/cuisine/' + p.id + '?date=' + p.date + '&moment=pdj', `« Voir la recette » ne garde pas le jour : ${carte.lien}`);
    // « Manger aujourd'hui » : la même assiette (quantités et taille de ce jour-là), vue dans l'aperçu
    const op = await B.js(`(() => { const b = document.querySelector('.carte-plat [data-action=mangerAujourdhui]'); if (!b) return null;
      const avant = apercuChangement; let vu = null; apercuChangement = (k, o) => { vu = o; }; b.click(); apercuChangement = avant; return vu; })()`);
    if (op) vrai(op.taille === 1.1 && op.quantites && op.quantites.Kaki && op.quantites.Kaki.q === 90 && op.quantites[p.sans] === 0, `« Manger aujourd'hui » ne reprend pas l'assiette : ${JSON.stringify(op)}`);
    else console.log('        (pas de menu aujourd\'hui : « Manger aujourd\'hui » absent)');
    // « Voir la recette » : les ingrédients de ce jour-là, à la taille de l'assiette, et les calories notées
    await fermerCarte(); await aller(carte.lien);
    vrai(await attendre(`!!document.querySelector('.fiche .ingredients')`, 5000) >= 0, 'la recette ne s\'ouvre pas');
    const page = await B.js(`(() => ({ l: [...document.querySelectorAll('.fiche .ingredients li')].map(li => [...li.children].map(s => s.textContent.trim()).join(' ').replace(/\\s+/g, ' ')),
      tete: document.querySelector('.fiche .fc-tete').textContent.replace(/\\s+/g, ' '), etapes: document.querySelector('.fiche .etapes').textContent,
      titre: document.querySelector('.fiche h1').textContent, dapres: (document.querySelector('.fiche .fc-d-apres') || {}).textContent || '' }))()`);
    vrai(page.titre === 'Plat du jour au kaki' && page.dapres.includes(p.nom), `la recette n'a pas le nom de ce jour-là : « ${page.titre} » / ${page.dapres}`);
    vrai(page.l.some(x => /^Kaki 99 g$/.test(x)) && !page.l.some(x => x.startsWith(p.sans + ' ')), `la recette n'est pas celle de ce jour-là : ${page.l.join(' | ')}`);
    vrai(/432 kcal/.test(page.tete) && /Ce que tu as mangé/.test(page.tete), `en-tête : ${page.tete}`);
    vrai(/Tes changements/.test(page.etapes), 'les étapes ne disent pas les changements');
    await B.photo('historique-recette-du-jour');
    await B.js(`(E.journal_repas = window.__journalAvant, true)`);
  });

  await test('Historique : changer un plat d\'une semaine finie, ajouter un oubli, « Je ne l\'ai pas mangé »', async () => {
    // Taha, 29/11/2026 : « ajoute pouvoir changer un plat dans l'historique ou ajouter un plat oublié ». Une semaine finie
    // de démonstration est posée dans l'historique du compte d'essai (le vrai moteur la corrige), puis celui d'avant revient.
    await aller('#/historique');
    vrai(await attendre(`document.querySelector('main h1')`, 10000) >= 0, 'pas d\'historique');
    if (!(await B.js(`Object.keys(M.profils || {}).length <= 1`))) { console.log('        (plusieurs profils chargés : essai sauté)'); return; }
    try {
      const p = await B.js(`(async () => {
        const { data } = await sb.from("fichiers").select("contenu").eq("user_id", M.uid).eq("nom", "historique.json");
        window.__histoAvant = data && data.length ? data[0].contenu : null;
        const h = window.__histoAvant ? JSON.parse(window.__histoAvant) : { semaines: [], notes: [], gouts: {} };
        const J = E.journal_repas, plus = (iso, n) => { const d = new Date(iso + "T12:00"); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); };
        const debuts = [E.semaine, ...((E.mois || {}).semaines || [])].filter(s => s && s.debut).map(s => s.debut);
        const debut = plus([J.aujourdhui, ...debuts].sort()[0], -7);         // la semaine juste avant les semaines composées
        const bon = r => !r.tel_quel && r.kcal > 0 && (r.ing || []).some(i => i.u !== "qs") && !estExclu(r.id);
        const pdj = E.recettes.find(r => r.cat === "petitdej" && bon(r)), plats = E.recettes.filter(r => r.cat === "plat" && bon(r));
        const [dej, din, oubli] = plats, somme = c => Math.round((pdj[c] || 0) + (dej[c] || 0) + (din[c] || 0));
        const jours = [...Array(7)].map((_, n) => { const date = plus(debut, n);
          return { jour: new Intl.DateTimeFormat("fr-FR", { weekday: "long" }).format(new Date(date + "T12:00")).replace(/^./, c => c.toUpperCase()),
            pdj: pdj.id, dej: dej.id, din: din.id, collations: [], fruits: [], facteur: 1, kcal: somme("kcal"), prot: somme("prot"),
            gluc: somme("gluc"), lip: somme("lip"), fib: somme("fib"), cout: 0, dej_reste: false, reste_mange: null,
            cuisine: [[pdj, "matin"], [dej, "midi"], [din, "soir"]].map(([r, quand]) => ({ id: r.id, portions: 1, quand, fait_le: date + "T12:00:00" })) }; });
        h.semaines = [{ id: "essai-historique-" + debut, cree_le: debut + "T08:00:00.000", debut, etat: "terminee", phase: "",
          objectif: { kcal: 2400, prot: 150 }, budget_semaine: 0, cout: 0, modes: ["flemmard"], jours, plats: [] }, ...(h.semaines || [])];
        await envoyer({ type: "fichiers", fichiers: [{ nom: "historique.json", contenu: JSON.stringify(h) }] });
        await appel("/api/etat"); rendre();
        return { date: plus(debut, 2), pdj: pdj.id, dej: dej.id, din: din.id, oubli: oubli.id, nomOubli: oubli.nom, nomDin: din.nom,
          k: -1 - (E.passees || []).findIndex(s => s.debut === debut) };
      })()`);
      vrai(p.k < 0, `la semaine finie n'arrive pas dans E.passees`);
      const D = JSON.stringify(p.date), jourJ = `(E.journal_repas.jours.find(j => j.date === ${D}) || { repas: [] })`;
      const ouvrir = moment => B.js(`(() => { const a = [...document.querySelectorAll('.jour-histo a.repas')].find(a => a.dataset.date === ${D} && a.dataset.momentVu === ${JSON.stringify(moment)});
        if (!a) return 'pas de tuile ' + ${JSON.stringify(moment)}; a.closest('details').open = true; a.click(); return ''; })()`);
      const confirmer = async () => {
        vrai(await attendre(`!!document.querySelector('#dialogue[open] .feuille.ap [type=submit]')`, 10000) >= 0, 'pas d\'aperçu');
        const ap = await B.js(`({ sur: document.querySelector('.ap-sur').textContent, txt: document.querySelector('.feuille.ap').textContent.replace(/\\s+/g, ' ') })`);
        await viderToast(); await B.js(`document.querySelector('.feuille.ap [type=submit]').click()`);
        const t = await toast(); await synchro(); return { ...ap, toast: t };
      };
      await aller('#/historique');
      // 1. Changer ce plat : la carte en a les boutons, la liste nomme le jour par sa date, le plat mis compte comme mangé
      vrai(!(await ouvrir('pdj')), 'pas de tuile du petit-déjeuner');
      vrai(await attendre(`!!document.querySelector('.carte-plat .cp-corriger')`, 5000) >= 0, 'pas de « Changer ce plat » sur la carte');
      const actions = await B.js(`[...document.querySelectorAll('.carte-plat [data-action]')].map(b => b.dataset.action + ':' + (b.dataset.semaine || ''))`);
      vrai(['changer', 'ajusterJour', 'retirerRepas'].every(a => actions.includes(`${a}:${p.k}`)), `boutons de la carte : ${actions.join(', ')}`);
      await B.js(`document.querySelector('.carte-plat [data-action=changer]').click()`);
      vrai(await attendre(`!!document.querySelector('#rpListe .rp-plat[data-plat]')`, 8000) >= 0, 'la liste des plats ne s\'ouvre pas');
      const jourDuMois = String(Number(p.date.slice(8)));
      vrai(new RegExp(`\\b${jourDuMois}\\b`).test(await B.js(`document.querySelector('.rp-sur').textContent`)), 'la liste ne dit pas la date du jour');
      const mis = await B.js(`(() => { const b = document.querySelector('#rpListe .rp-plat[data-plat]'); b.click(); return b.dataset.plat; })()`);
      const a1 = await confirmer();
      vrai(new RegExp(`\\b${jourDuMois}\\b`).test(a1.sur), `l'aperçu ne dit pas la date : ${a1.sur}`);
      vrai(/Changement enregistré/.test(a1.toast), `pas enregistré : ${a1.toast}`);
      vrai(await B.js(`${jourJ}.repas.some(x => x.moment === 'pdj' && x.id === ${JSON.stringify(mis)})`), 'le plat mis n\'est pas dans l\'historique');
      vrai(await B.js(`!!(E.passees[${-1 - p.k}].prepares || {})['2|' + ${JSON.stringify(mis)}]`), 'le plat mis ne compte pas comme mangé');
      // 2. Un repas oublié : la case « Ajouter un repas » de ce jour, un de tes plats, au menu de ce jour-là
      await aller('#/historique');
      vrai(!(await B.js(`(() => { const a = document.querySelector('.jour-histo a.repas[data-date=${D}]'); if (!a) return 'pas de jour';
        a.closest('details').open = true; const t = a.closest('.exos').querySelector('.ajout-tuile[data-action=noterRepas]');
        if (!t) return 'pas de case « Ajouter un repas »'; t.click(); return ''; })()`)), 'pas de case « Ajouter un repas » dans ce jour');
      vrai(await attendre(`!!document.getElementById('nrTexte')`, 5000) >= 0, 'la fenêtre d\'ajout ne s\'ouvre pas');
      await B.js(`(() => { const t = document.getElementById('nrTexte'); t.value = ${JSON.stringify(p.nomOubli)}; t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
      vrai(await attendre(`!!document.querySelector('#nrPlats [data-plat-connu=${JSON.stringify(p.oubli)}]')`, 8000) >= 0, 'le plat ne se retrouve pas');
      await B.js(`document.querySelector('#nrPlats [data-plat-connu=${JSON.stringify(p.oubli)}]').click()`);
      const a2 = await confirmer();
      vrai(/Changement enregistré/.test(a2.toast), `oubli pas enregistré : ${a2.toast}`);
      vrai(await B.js(`${jourJ}.repas.some(x => x.id === ${JSON.stringify(p.oubli)})`), 'le plat oublié n\'est pas dans l\'historique');
      // 3. « Je ne l'ai pas mangé » : le dîner s'en va
      await aller('#/historique');
      vrai(!(await ouvrir('din')), 'pas de tuile du dîner');
      vrai(await attendre(`!!document.querySelector('.carte-plat [data-action=retirerRepas]')`, 5000) >= 0, 'pas de « Je ne l\'ai pas mangé »');
      await B.js(`document.querySelector('.carte-plat [data-action=retirerRepas]').click()`);
      const a3 = await confirmer();
      vrai(/Changement enregistré/.test(a3.toast), `retrait pas enregistré : ${a3.toast}`);
      vrai(await B.js(`!${jourJ}.repas.some(x => x.moment === 'din')`), 'le dîner est encore là');
      vrai(await B.js(`${jourJ}.kcal`) > 0, 'la journée n\'a plus de calories');
      vrai(await debordement() <= 0, 'la page déborde');
    } finally {
      await B.js(`(async () => { const avant = window.__histoAvant;
        await envoyer({ type: "fichiers", fichiers: [{ nom: "historique.json", contenu: avant || JSON.stringify({ semaines: [], notes: [], gouts: {} }) }] });
        await sauver(avant ? [{ nom: "historique.json", texte: avant }] : [{ nom: "historique.json", retire: true }]);
        await appel("/api/etat"); rendre(); return true; })()`);
    }
  });

  await test('Eau : le bouton se coche et tient après rechargement', async () => {
    await aller('#/semaine');
    vrai(await attendre(`document.getElementById('eauCheck')`, 10000) >= 0, 'pas de bouton d\'eau');
    const avant = await B.js(`document.getElementById('eauCheck').getAttribute('aria-pressed')`);
    await B.js(`document.getElementById('eauCheck').click()`);
    await att(800); await synchro();
    await B.cdp('Page.reload'); await pret(); await aller('#/semaine');
    vrai(await attendre(`document.getElementById('eauCheck')`, 15000) >= 0, 'bouton absent après rechargement');
    const apres = await B.js(`document.getElementById('eauCheck').getAttribute('aria-pressed')`);
    vrai(apres !== avant, `après rechargement : ${apres} (avant le toucher : ${avant})`);
    await aller('#/historique');
    vrai(await attendre(`document.querySelector('main h1')`, 10000) >= 0, 'pas d\'historique');
    vrai(await B.js(`!document.querySelector('.jour-histo') || !!document.querySelector('.jour-histo .histo-eau')`), 'l\'eau n\'apparaît pas dans l\'historique');
  });

  await test('Vitamines : seulement aujourd\'hui, liste « À compléter »', async () => {
    await aller('#/vitamines');
    vrai(await attendre(`document.querySelector('main h1')`, 10000) >= 0, 'pas de titre');
    vrai(!(await B.js(`!!document.querySelector('main a[href*="p=semaine"], main a[href*="p=mois"]')`)), 'les périodes semaine/mois sont encore là');
    // les jours d'avant : ‹ pour hier, puis › pour revenir (Taha, 20/11/2026)
    const hier = await B.js(`(document.querySelector('.jours-vitamines a.fleche[aria-label="Jour d\\'avant"]') || {}).hash || ''`);
    await B.js(`document.getElementById('vitDate').click()`); await att(200);
    vrai(await B.js(`!document.getElementById('vitCal').hidden && !!document.querySelector('#vitCal .cal-jours button')`), 'le calendrier ne s\'ouvre pas');
    vrai(await B.js(`[...document.querySelectorAll('#vitCal [data-jour]')].every(b => b.disabled === (b.dataset.jour > E.avancement.aujourdhui || b.disabled && b.dataset.jour < E.avancement.aujourdhui))`), 'des jours à venir ne sont pas grisés');
    if (hier) {
      await aller(hier);
      vrai(await B.js(`!!document.querySelector('.jours-vitamines a.fleche[href="#/vitamines"]')`), 'pas de › pour revenir à aujourd\'hui');
      await aller('#/vitamines');
    }
    if (await B.js(`E.claude === false && E.vitamines_a_completer.length > 0`))
      vrai(await B.js(`!!document.querySelector('.a-completer')`), 'sans compte Claude, « À compléter » doit apparaître');
    // Taha, 22/11/2026 : les 10 vitamines sur un écran, sans défiler
    if (await B.js(`!document.getElementById('vitCal').hidden`)) { await B.js(`document.getElementById('vitDate').click()`); await att(200); }
    if (await B.js(`!!document.querySelector('.barres li')`)) {
      const bas = await B.js(`(() => { const l = [...document.querySelectorAll('.barres li')].pop().getBoundingClientRect(), n = document.querySelector('.nav-bas'); return Math.round(l.bottom - (n ? n.getBoundingClientRect().top : innerHeight)); })()`);
      vrai(bas <= 0, `la dernière vitamine est ${bas} px sous l'écran`);
    }
    await B.photo('vitamines-jour');
  });

  // Taha, 22/11/2026 : pas de barre de défilement quand tout tient (Profil…)
  await test('Pas de défilement pour rien (Profil, Vitamines)', async () => {
    for (const h of ['#/profil', '#/vitamines']) {
      await aller(h); await att(500);
      const d = await B.js(`document.documentElement.scrollHeight - innerHeight`);
      vrai(d <= 1, `${h} défile de ${d} px`);
    }
  });

  await test('Vitamines : Jour, Semaine, Mois', async () => {
    await aller('#/vitamines?vue=semaine');
    vrai(await attendre(`document.querySelectorAll('.vit-onglets a').length === 3`, 10000) >= 0, 'pas les 3 onglets Jour / Semaine / Mois');
    vrai(await B.js(`!!document.querySelector('.vit-onglets a[aria-current][href*="semaine"]') && !document.querySelector('.vit-periodes')`), 'l\'onglet Semaine n\'est pas actif');
    if (await B.js(`document.querySelectorAll('.barres li').length`)) {
      vrai(await B.js(`document.querySelectorAll('.barres li').length === Object.keys(E.vitamines.noms).length`), 'il manque des vitamines');
      const moy = await B.js(`[...document.querySelectorAll('.barres .v b')].map(b => parseInt(b.textContent))`);
      vrai(moy.every((v, i) => !i || v >= moy[i - 1]), `pas triées du plus bas au plus haut : ${moy}`);
    }
    await aller('#/vitamines?vue=mois');
    vrai(await B.js(`!!document.querySelector('.vit-onglets a[aria-current][href*="mois"]')`), 'Mois pas choisi');
    await B.photo('vitamines-duree');
    await aller('#/vitamines');
  });

  await test('Avancement : courbe et périodes', async () => {
    await aller('#/avancement?p=semaine');
    // une courbe, ou (semaine sans journée finie : lundi, juste après minuit…) le message qui le dit (27/11/2026)
    vrai(await attendre(`document.querySelector('#gMange svg path, #gMange svg polyline') || /Pas encore de journée finie/.test(document.querySelector('main').textContent)`, 10000) >= 0,
      'ni courbe, ni « Pas encore de journée finie »');
    await aller('#/avancement?p=mois');
    vrai(await attendre(`document.querySelector('main h1')`, 10000) >= 0, 'mois ne s\'affiche pas');
  });

  // Taha, 25/12/2026 : la visite des rubriques ; revue depuis Profil, puis plus jamais proposée toute seule.
  await test('Visite : une étape par rubrique, revue depuis Profil, plus proposée ensuite', async () => {
    await aller('#/profil');
    await B.js(`document.querySelector('[data-action=revoirVisite]').click()`);
    const vus = [];
    for (let k = 0; k < 7; k++) {
      const e = await B.js(`(() => { const d = document.getElementById('dialogue'), v = d.querySelector('.visite'); if (!d.open || !v) return null;
        const a = v.querySelector('.actions .bouton:not(.second)').getBoundingClientRect(), ici = v.querySelectorAll('.vi-ecran [aria-current=step]');
        return { titre: v.querySelector('h2').textContent, points: v.querySelectorAll('li').length, allume: ici.length === 1 && ici[0].getAttribute('aria-label'),
          deborde: d.scrollWidth - d.clientWidth, defile: d.scrollHeight - d.clientHeight, boutonY: Math.round(a.top), visible: a.bottom <= innerHeight }; })()`);
      vrai(e, `étape ${k + 1} : la visite n'est pas ouverte`);
      vrai(e.allume === e.titre && e.points >= 2 && e.deborde <= 1 && e.defile <= 1 && e.visible, `étape ${k + 1} : ${JSON.stringify(e)}`);
      vus.push(e); await B.photo('visite-' + (k + 1));
      await B.js(`document.querySelector('#dialogue .visite .actions .bouton:not(.second)').click()`); await att(350);
    }
    vrai(vus.map(e => e.titre).join() === 'Jour,Catalogue,Stock,Avancement,Vitamines,Suivi,Profil', vus.map(e => e.titre).join());
    vrai(new Set(vus.map(e => e.boutonY)).size === 1, `le bouton bouge : ${vus.map(e => e.boutonY).join()}`);
    vrai(await B.js(`!document.getElementById('dialogue').open`), '« C\'est parti » ne ferme pas');
    // Enregistré dans le compte : même sans la mémoire du téléphone, elle ne revient pas.
    await B.js(`(Object.keys(localStorage).filter(c => c.startsWith('mp-visite-')).forEach(c => localStorage.removeItem(c)), true)`);
    vrai(await B.js(`appel('/api/etat').then(() => E.reglages.visite)`) === 1, 'pas enregistrée dans le compte');
    await aller('#/semaine'); await att(1500);
    vrai(await B.js(`!document.getElementById('dialogue').open`), 'la visite revient');
    await visiteTient('fr');
  });

  // Taha, 28/11/2026 : l'objectif qui s'ajuste chaque semaine : la carte du lundi (phrase faite par la page, traduisible),
  // « Compris » la range ; dans Réglages → Mes objectifs, l'interrupteur est là, actif par défaut.
  await test('Objectif de la semaine : la carte, puis « Compris » ; l\'interrupteur dans Mes objectifs', async () => {
    await aller('#/semaine');
    await B.js(`(E.reglages.ajustement_auto = { code: 'baisse', pas: -100, lu: false, chiffres: { pente: 0.02, delta: -100 }, vue: 'x' }, rendre(), true)`);
    await att(300);
    const t = await B.js(`(document.querySelector('.objectif-semaine') || {}).textContent || ''`);
    vrai(/100 kcal de moins/.test(t) && /\+0 kg par semaine/.test(t), `carte absente ou fausse : ${t.replace(/\s+/g, ' ').slice(0, 160)}`);
    vrai(await B.js(`!!document.querySelector('.objectif-semaine [data-action=objectifAnnuler]')`), 'pas de « Annuler »');
    await B.js(`document.querySelector('.objectif-semaine [data-action=objectifLu]').click()`);
    vrai(await attendre(`!document.querySelector('.objectif-semaine') && E.reglages.ajustement_auto && E.reglages.ajustement_auto.lu === true`, 15000) >= 0, '« Compris » ne la range pas');
    await aller('#/reglages');
    vrai(await attendre(`!!document.querySelector('#tPeriodes') && !!document.querySelector('[data-action=objectifAuto]')`, 10000) >= 0, "pas d'interrupteur dans Mes objectifs");
    vrai(await B.js(`document.querySelector('[data-action=objectifAuto]').checked`), "l'ajustement n'est pas actif par défaut");
  });

  // Taha, 22/11/2026 : le catalogue en liste, comme « Remplacer par un autre plat ».
  await test('Catalogue : liste, recherche, fiche', async () => {
    await aller('#/catalogue');
    // 5 à la fois (Taha, 23/11/2026).
    const n5 = await B.js(`document.querySelectorAll('.cat-liste a.rp-plat').length`);
    vrai(n5 === 5, `${n5} plats au départ, 5 attendus`);
    // Pages de 5 : › puis ‹ (Taha, 23/11/2026).
    const decale = await B.js(`Math.max(...[...document.querySelectorAll('.cat-pages button')].map(b => { const r = b.getBoundingClientRect(), i = b.querySelector('.ic').getBoundingClientRect();
      return Math.max(Math.abs(r.left + r.width / 2 - i.left - i.width / 2), Math.abs(r.top + r.height / 2 - i.top - i.height / 2)); }))`);
    vrai(decale <= 1.5, `flèche décalée de ${decale} px dans son cercle`);
    await B.js(`document.querySelector('.filtres-bascule').click()`); await att(300);
    await B.js(`document.querySelector('.ft-choix button').click()`); await att(300); await B.photo('catalogue-filtres');
    await B.js(`document.querySelector('[data-cle=raz]') && document.querySelector('[data-cle=raz]').click()`); await att(200);
    if (await B.js(`!!document.querySelector('.ft-choix')`)) { await B.js(`document.querySelector('.filtres-bascule').click()`); await att(300); }
    // « Créer un plat » avec un lien de recette (Taha, 23/11/2026) : le champ du lien, la description qui apparaît.
    await B.js(`(() => { const c = E.claude; E.claude = true; creerPlatIA(); E.claude = c; const l = document.getElementById('cpLien'); l.value = 'https://www.tiktok.com/@chef/video/1'; l.dispatchEvent(new Event('input')); })()`); await att(300);
    vrai(await B.js(`!!document.getElementById('cpLien') && !document.getElementById('cpDesc').hidden`), 'pas de champ pour le lien de recette');
    await B.photo('creer-plat-lien');
    await B.js(`document.getElementById('dialogue').close()`); await att(200);
    const premier = await B.js(`document.querySelector('.cat-liste b').textContent`);
    await B.js(`document.querySelector('[data-action="pageCat"][data-pas="5"]').click()`); await att(300);
    const suivant = await B.js(`document.querySelector('.cat-liste b').textContent`);
    vrai(suivant !== premier && await B.js(`document.querySelectorAll('.cat-liste a.rp-plat').length`) === 5, `page suivante : ${suivant}`);
    await B.js(`document.querySelector('[data-action="pageCat"][data-pas="-5"]').click()`); await att(300);
    vrai(await B.js(`document.querySelector('.cat-liste b').textContent`) === premier, 'page précédente');
    await B.js(`document.querySelector('.tri-sens').click()`); await att(300);
    const premierInverse = await B.js(`document.querySelector('.cat-liste b').textContent`);
    vrai(premier !== premierInverse && await B.js(`document.querySelectorAll('.cat-liste a.rp-plat').length`) === 5, `décroissant : ${premier} / ${premierInverse}`);
    await B.js(`document.querySelector('.tri-sens').click()`); await att(300);
    const n = await B.js(`parseInt(document.querySelector('#contenu p.petit[role=status]').textContent)`);
    // Le clavier ouvert cache la barre des onglets.
    await B.js(`(() => { const f = document.getElementById('filtre'); f.focus(); f.dispatchEvent(new FocusEvent('focusin', { bubbles: true })); })()`); await att(150);
    vrai(await B.js(`getComputedStyle(document.getElementById('navBas')).display`) === 'none', 'la barre des onglets reste avec le clavier');
    await B.js(`(() => { const f = document.getElementById('filtre'); f.blur(); f.dispatchEvent(new FocusEvent('focusout', { bubbles: true })); })()`); await att(200);
    vrai(await B.js(`getComputedStyle(document.getElementById('navBas')).display`) !== 'none', 'la barre des onglets ne revient pas');
    const h = await B.js(`Math.max(...[...document.querySelectorAll('.cat-liste a.rp-plat')].map(x => x.getBoundingClientRect().height))`);
    vrai(h <= 80, `une ligne fait ${h} px`);
    const d = await debordement();
    vrai(d <= 1, `la page déborde de ${d} px`);
    await B.js(`(() => { const f = document.getElementById('filtre'); f.value = 'poulet'; f.dispatchEvent(new Event('input', { bubbles: true })); })()`); await att(700);
    const m = await B.js(`parseInt(document.querySelector('#contenu p.petit[role=status]').textContent)`);
    vrai(m > 0 && m < n, `recherche « poulet » : ${m} plats sur ${n}`);
    await B.js(`document.querySelector('.cat-liste a.rp-plat').click()`);
    vrai(await attendre(`document.querySelector('.carte-plat h2, #cpTitre')`, 10000) >= 0, 'la fiche ne s\'ouvre pas');
    await fermerCarte();
    await B.js(`(() => { const f = document.getElementById('filtre'); f.value = ''; f.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  });

  // Taha, 27/12/2026 : « la barre de recherche n'est pas synchro avec le clavier ». Le champ était recréé à chaque lettre.
  await test('Recherche : le champ reste le même pendant la frappe, la page autour est juste', async () => {
    const lettres = async (id, mot, pause) => { for (const l of mot) {
      await B.cdp('Input.dispatchKeyEvent', { type: 'keyDown', text: l, key: l, unmodifiedText: l }); await B.cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: l }); await att(pause); } };
    const nette = `(() => { const c = document.getElementById('contenu').cloneNode(true); c.querySelectorAll('.manque').forEach(x => x.remove());
      c.querySelectorAll('*').forEach(x => { x.removeAttribute('data-stock-vu'); x.classList.remove('stock-cadre', 'stock-ok', 'stock-peu', 'stock-loin'); if (!x.className) x.removeAttribute('class'); if (x.id.startsWith('filtre')) x.removeAttribute('value'); });
      return c.innerHTML; })()`;
    for (const [page, id] of [['#/stock', 'filtre'], ['#/stock?v=courses', 'filtreCourses'], ['#/catalogue', 'filtre']]) {
      await aller(page); vrai(await attendre(`!!document.getElementById('${id}')`, 10000) >= 0, `${page} : pas de barre`);
      await B.js(`(() => { const c = document.getElementById('${id}'); window.__champ = c; window.__perdu = 0; c.addEventListener('blur', () => window.__perdu++); c.focus(); })()`);
      await lettres(id, 'poulet', 170); await lettres(id, ' cu', 40); await att(500);
      const x = JSON.parse(await B.js(`JSON.stringify({ meme: document.getElementById('${id}') === window.__champ, actif: document.activeElement === window.__champ, perdu: window.__perdu, texte: window.__champ.value })`));
      vrai(x.meme && x.actif && !x.perdu, `${page} : champ recréé ou clavier lâché (${JSON.stringify(x)})`);
      vrai(x.texte === 'poulet cu', `${page} : lettres perdues, « ${x.texte} »`);
      const autour = await B.js(nette);
      await B.js(`window.__champ.blur(); rendre()`); await att(300);
      vrai(await B.js(`document.getElementById('${id}') !== window.__champ`), `${page} : la comparaison n'a pas refait la page`);
      vrai(await B.js(nette) === autour, `${page} : la page refaite autour du champ n'est pas la même que refaite en entier`);
      await B.js(`(f => { f.value = ''; f.dispatchEvent(new Event('input', { bubbles: true })); })(document.getElementById('${id}'))`); await att(300);
    }
  });

  await test('Suivi : une mesure s\'enregistre', async () => {
    await aller('#/suivi');
    vrai(await attendre(`document.getElementById('formSuivi')`, 10000) >= 0, 'pas de formulaire');
    // cachée en attendant sa nouvelle version (25/12/2026) ; les essais « Silhouette » plus bas appellent son code directement
    vrai(await B.js(`SILHOUETTE || (!document.querySelector('.silh') && !/silhouette/i.test(document.querySelector('main').innerText))`), 'la silhouette se voit encore dans Suivi');
    await viderToast();
    await B.js(`(() => { const f = document.getElementById('formSuivi'); f.querySelector('[name=poids], #poids').value = '78,1'; f.querySelector('[type=submit]').click(); })()`);
    const t = await toast();
    vrai(!/impossible|erreur/i.test(t), `message : ${t}`);
    await synchro();
    vrai(await B.js(`E.suivi.some(x => x.poids === 78.1)`), 'la mesure n\'est pas dans les données');
  });

  // Taha, 28/11/2026 : les rappels (pesée, eau, dîner, silhouette) se cochent dans Réglages et vont dans la table « rappels »
  // Taha, 28/11/2026 : la silhouette en courbes (une mesure au fil des relevés) et l'avant / après avec un curseur
  await test('Silhouette : courbe d\'une mesure, avant / après au curseur', async () => {
    await aller('#/suivi');
    await B.js(`(() => { SILH.charge = true; SILH.donnees = { reference: { date: '2026-11-01', cadre: 'nombril', valeurs: { taille: 86, poitrine: 98 }, face: { photo: 'zz/a.jpg' }, profil: { photo: 'zz/b.jpg' } },
      releves: [{ date: '2026-11-08', valeurs: { taille: 85.4, poitrine: 97.6 }, face: { photo: 'zz/c.jpg' }, profil: { photo: 'zz/d.jpg' }, qualite: 1 },
                { date: '2026-11-15', valeurs: { taille: 84.9, poitrine: 97.1 }, face: { photo: 'zz/e.jpg' }, profil: { photo: 'zz/f.jpg' }, qualite: 1 }] };
      historiqueSilhouette(); return true; })()`);
    vrai(await attendre(`!!document.querySelector('#gSilh svg path, #gSilh svg polyline')`, 5000) >= 0, 'pas de courbe du tour de taille');
    await B.js(`document.querySelector('[data-silh-mesure=poitrine]').click()`);
    vrai(await attendre(`document.querySelector('[data-silh-mesure=poitrine]').getAttribute('aria-pressed') === 'true' && !!document.querySelector('#gSilh svg path, #gSilh svg polyline')`, 5000) >= 0,
      'la courbe ne passe pas à la poitrine');
    await B.js(`(() => { const c = document.querySelector('.silh-curseur'); c.value = 20; c.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    vrai(await B.js(`document.getElementById('silhComparer').style.getPropertyValue('--x') === '20%'`), 'le curseur avant / après ne bouge pas');
    await B.js(`(document.getElementById('dialogue').close(), SILH.charge = false, SILH.donnees = null, true)`);
  });
  // Taha, 04/12/2026 : « il doit juste détecter jusqu'au nombril » + « des notifs pour ceux qui veulent pas la voix »
  // + « ça zoome trop ». Une photo de test coupée sous le nombril passe pour la caméra ; voix coupée → bulles.
  await test('Silhouette : haut du corps seulement, bulles sans la voix, sans zoom', async () => {
    await aller('#/suivi');
    const r = await B.js(`(async () => {
      localStorage.setItem('mp-miroir-voix', '0');
      await chargerMiroir();
      const img = new Image(); img.crossOrigin = 'anonymous';
      img.src = 'https://storage.googleapis.com/mediapipe-assets/male_full_height_hands.jpg';
      await img.decode();
      const det = await Miroir.charger();
      const p = det.detectForVideo(img, performance.now()).landmarks[0];
      const W = img.naturalWidth, H = img.naturalHeight, Sy = (p[11].y + p[12].y) / 2 * H, Sx = (p[11].x + p[12].x) / 2 * W;
      const T = Sy - (p[7].y + p[8].y) / 2 * H, haut = Sy - 2.2 * T, Hc = 4.8 * T, Wc = Hc * 9 / 16;
      const toile = document.createElement('canvas'); toile.width = 540; toile.height = 960;
      const g = toile.getContext('2d'); g.fillStyle = '#000'; g.fillRect(0, 0, 540, 960);
      g.drawImage(img, Sx - Wc / 2, haut, Wc, Hc, 0, 0, 540, 960);
      const url = toile.toDataURL('image/jpeg', 0.92), im2 = new Image(); im2.src = url; await im2.decode();
      const scene = document.createElement('canvas'); scene.width = 540; scene.height = 960;
      const tic = () => { scene.getContext('2d').drawImage(im2, 0, 0); };
      tic(); window.__tic = setInterval(tic, 60);
      Miroir.source = async () => scene.captureStream(15);
      window.__res = undefined;
      Miroir.capturer({ vue: 'face', tailleCm: 178 }).then(x => { window.__res = x; });
      return true; })()`);
    vrai(r, 'préparation impossible');
    vrai(await attendre(`!!document.querySelector('.miroir-bulle')`, 60000) >= 0, 'aucune bulle de consigne avec la voix coupée');
    vrai(await B.js(`document.querySelector('.miroir-voix').textContent === 'Bulles' && getComputedStyle(document.querySelector('.miroir video')).objectFit === 'contain'`),
      'bouton « Bulles » ou image entière (sans zoom) absents');
    vrai(await B.js(`!!document.querySelector('.miroir-modele canvas')`), 'pas de forme à reproduire en haut à droite');
    await att(1500); await B.photo('silhouette-gabarit');
    // zoom comme l'appareil photo : la pastille « 1× » passe à 2× puis revient (la caméra de test n'a pas de zoom : zoom de l'image)
    await B.js(`document.querySelector('.miroir-zoom').click(), true`);
    vrai(await B.js(`/scale\\(2\\)/.test(document.querySelector('.miroir video').style.transform) && document.querySelector('.miroir-zoom').textContent === '2×'`), 'la pastille ne zoome pas');
    await B.js(`document.querySelector('.miroir-zoom').click(), true`);
    vrai(await B.js(`document.querySelector('.miroir video').style.transform === '' && !document.querySelector('.miroir-zoom input, [data-zoom]')`), 'le zoom ne revient pas, ou boutons encore là');
    const consigne = await B.js(`document.querySelector('.miroir-consigne').textContent`);
    vrai(!/pieds|en entier/i.test(consigne), 'consigne encore pour le corps entier : ' + consigne);
    vrai(await attendre(`/Souffle tout l'air/.test(document.querySelector('.miroir-bulle span') ? document.querySelector('.miroir-bulle span').textContent : '') || window.__res !== undefined`, 60000) >= 0,
      'pas de « Souffle tout l\'air » avant la photo');
    vrai(await attendre(`window.__res !== undefined || !document.querySelector('.miroir-prendre').hidden`, 60000) >= 0, 'ni prise ni « Prendre quand même »');
    await B.js(`window.__res === undefined && document.querySelector('.miroir-prendre').click(), true`);
    vrai(await attendre(`window.__res !== undefined`, 30000) >= 0, 'pas de prise');
    const res = await B.js(`(() => { clearInterval(window.__tic); Miroir.source = null; const x = window.__res;
      return x && { l: x.mesures.largeurs, cadre: x.reperes.cadre, contour: x.contour.length, rep: x.reperes }; })()`);
    console.log('        consigne :', consigne, '| mesures :', JSON.stringify(res));
    vrai(res && res.cadre === 'nombril' && res.contour > 20, 'repères ou contour absents');
    for (const k of ['epaules', 'poitrine', 'taille']) vrai(res.l[k] > 15 && res.l[k] < 70, `largeur ${k} invraisemblable : ${res.l[k]}`);
    vrai(res.l.bras > 5 && res.l.bras < 20, `bras non mesuré : ${res.l.bras}`);
    vrai(!('hanches' in res.l) && !('cuisse' in res.l), 'hanches ou cuisse encore mesurées');
    await B.js(`localStorage.removeItem('mp-miroir-voix'), localStorage.removeItem('mp-miroir-zoom'), true`);
  });
  // Taha, 04/12/2026 : « poitrine 94 cm, l'appli a mis 113,5 » : de profil, la main et le téléphone devant la poitrine
  // gonflaient la profondeur (41 cm pour 30,6 de large). Ils ne doivent plus compter.
  await test('Silhouette : de profil, la main devant la poitrine ne compte pas', async () => {
    const r = await B.js(`(async () => {
      await chargerMiroir();
      const w = 400, h = 800, m = new Float32Array(w * h);
      const remplir = (x0, x1, y0, y1) => { for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) m[y * w + x] = 1; };
      for (let y = 80; y < 180; y++) for (let x = 160; x < 240; x++) if (((x - 200) / 40) ** 2 + ((y - 130) / 50) ** 2 <= 1) m[y * w + x] = 1;
      remplir(185, 215, 175, 200); remplir(170, 230, 200, h);            // le tronc : 60 px de profondeur
      remplir(230, 290, 215, 285);                                          // la main et le téléphone, collés devant
      const pt = (x, y) => ({ x: x / w, y: y / h, z: 0, visibility: 1 });
      const p = Array.from({ length: 33 }, () => pt(200, 500));
      Object.assign(p, { 0: pt(225, 135), 7: pt(195, 140), 8: pt(195, 140), 11: pt(200, 200), 12: pt(200, 200), 13: pt(200, 330), 14: pt(200, 330), 15: pt(260, 250), 16: pt(260, 250) });
      const s = 0.105 * 178 / 60, x = Miroir.mesurer('profil', p, m, w, h, 178);
      const t = Miroir.tours({ largeurs: { poitrine: 30.6, taille: 29.9 } }, { profondeurs: { poitrine: 41.4, taille: 26.4 } });
      return { prof: x.profondeurs.poitrine / s, tour: t.poitrine, attendu: Math.round(Miroir.ellipse(30.6, 30.6 * 0.75) * 10) / 10 }; })()`);
    console.log('        ', JSON.stringify(r));
    vrai(!(r.prof > 70), 'la main compte encore dans la profondeur : ' + r.prof);
    vrai(Math.abs(r.tour - r.attendu) < 0.2, 'une profondeur plus grande que la largeur est encore prise : ' + JSON.stringify(r));
  });
  // Taha, 04/12/2026 : « les 90 derniers jours doivent rester, ensuite une photo tous les 15 jours » + agrandir au toucher
  await test('Silhouette : photos gardées 90 jours puis une tous les 15 jours, agrandies au toucher', async () => {
    const r = await B.js(`(async () => {
      const effaces = [];        // un faux stockage (sb.storage est recréé à chaque lecture : on le masque, puis on le rend)
      Object.defineProperty(sb, 'storage', { configurable: true, value: { from: () => ({ list: async () => ({ data: [{ name: 'orphelin.jpg' }] }),
        remove: async (l) => { effaces.push(...l); return {}; } }) } });
      const midi = new Date().setHours(12, 0, 0, 0), jour = k => new Date(midi - k * 864e5).toLocaleDateString('sv-SE'), u = M.moi.uid;   // la date d'ici, comme l'appli
      const photos = []; for (let k = 200; k >= 0; k--) photos.push({ date: jour(k), heure: '08h00', face: u + '/f' + k + '.jpg', profil: null });
      SILH.donnees = { reference: { date: jour(200), face: { photo: u + '/f200.jpg' } }, releves: [], photos };
      try { await elaguerPhotosSilh(); } finally { delete sb.storage; }
      const l = SILH.donnees.photos, recentes = l.filter(p => jourNum(p.date) >= jourNum(isoDuJour()) - 90).length;
      const vieilles = l.filter(p => jourNum(p.date) < jourNum(isoDuJour()) - 90);
      const ecarts = vieilles.slice(1).map((p, i) => jourNum(p.date) - jourNum(vieilles[i].date));
      // la référence et un relevé du même jour : une seule vignette (la dernière), « une photo restée comme intruse »
      SILH.donnees = { reference: { date: '2026-12-04', heure: '14h48', face: { photo: 'a.jpg' } }, releves: [{ date: '2026-12-04', heure: '15h46', face: { photo: 'b.jpg' }, profil: { photo: 'c.jpg' } }] };
      const unParJour = photosSilh().length === 1 && photosSilh()[0].face === 'b.jpg';
      SILH.donnees = null;
      // la visionneuse
      agrandirPhoto('data:image/gif;base64,R0lGODlhAQABAAAAACw=', 'essai');
      const ouverte = !!document.querySelector('dialog.visionneuse[open]');
      document.querySelector('dialog.visionneuse').click();
      await new Promise(r => setTimeout(r, 100));
      return { recentes, vieilles: vieilles.length, ref: l.some(p => p.face === u + '/f200.jpg'), ecartMin: Math.min(...ecarts.slice(1)), effaces: effaces.length,
        orphelin: effaces.includes(u + '/orphelin.jpg'), unParJour, ouverte, fermee: !document.querySelector('dialog.visionneuse') }; })()`);
    console.log('        ', JSON.stringify(r));
    vrai(r.recentes === 91 && r.ref, '90 derniers jours ou référence non gardés : ' + JSON.stringify(r));
    vrai(r.vieilles >= 7 && r.vieilles <= 9 && r.ecartMin >= 8, 'pas une photo par 15 jours au-delà : ' + JSON.stringify(r));
    vrai(r.orphelin && r.effaces === 201 - 91 - r.vieilles + 1, 'fichiers non effacés : ' + JSON.stringify(r));
    vrai(r.ouverte && r.fermee, 'la photo ne s\'agrandit pas ou ne se ferme pas');
    vrai(r.unParJour, 'la photo de la référence reste en double le même jour');
  });
  await test('Silhouette : le profil se passe', async () => {
    const r = await B.js(`(async () => {
      await chargerMiroir();
      const toile = document.createElement('canvas'); toile.width = 90; toile.height = 160; toile.getContext('2d').fillRect(0, 0, 90, 160);
      Miroir.source = async () => toile.captureStream(5);
      const att = Miroir.capturer({ vue: 'profil', tailleCm: 178, titre: 'De profil', passer: true });
      await new Promise(r => setTimeout(r, 400));
      const b = document.querySelector('.miroir-passer'), visible = b && !b.hidden;
      b.click();
      const x = await att; Miroir.source = null;
      return { visible, passe: x && x.passe, ferme: !document.querySelector('.miroir') }; })()`);
    vrai(r.visible && r.passe && r.ferme, 'passer le profil ne marche pas : ' + JSON.stringify(r));
  });
  // Taha, 04/12/2026 : « il a pas donné la poitrine » : téléphone en main, les deux bras touchent le tronc. Un corps
  // dessiné (tronc 100 px, bras 40 px collés) : la poitrine et le bras doivent sortir à la bonne largeur.
  await test('Silhouette : poitrine et bras avec les deux bras collés', async () => {
    const r = await B.js(`(async () => {
      await chargerMiroir();
      const w = 400, h = 800, m = new Float32Array(w * h);
      const remplir = (x0, x1, y0, y1) => { for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) m[y * w + x] = 1; };
      for (let y = 80; y < 180; y++) for (let x = 165; x < 235; x++) if (((x - 200) / 35) ** 2 + ((y - 130) / 50) ** 2 <= 1) m[y * w + x] = 1;
      remplir(185, 215, 175, 200); remplir(150, 250, 200, h); remplir(110, 150, 200, 470); remplir(250, 290, 200, 470);
      const pt = (x, y) => ({ x: x / w, y: y / h, z: 0, visibility: 1 });
      const p = Array.from({ length: 33 }, () => pt(200, 500));
      Object.assign(p, { 0: pt(200, 135), 7: pt(180, 140), 8: pt(220, 140), 11: pt(130, 200), 12: pt(270, 200), 13: pt(130, 330), 14: pt(270, 330), 15: pt(130, 450), 16: pt(270, 450) });
      const s = 0.105 * 178 / 60, x = Miroir.mesurer('face', p, m, w, h, 178);
      // l'épaule du bras qui tient le téléphone monte (30 px) : la règle ne doit pas bouger
      p[11] = pt(130, 170); const y = Miroir.mesurer('face', p, m, w, h, 178);
      // 3e fois (« très loin sur la poitrine ») : le bras libre pend DEVANT le côté du tronc, l'autre est écarté
      const m2 = new Float32Array(w * h), r2 = (x0, x1, y0, y1) => { for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) m2[yy * w + xx] = 1; };
      for (let yy = 80; yy < 180; yy++) for (let xx = 165; xx < 235; xx++) if (((xx - 200) / 35) ** 2 + ((yy - 130) / 50) ** 2 <= 1) m2[yy * w + xx] = 1;
      r2(185, 215, 175, 200); r2(150, 250, 200, h);
      for (let yy = 200; yy < 450; yy++) { const xg = 130 + 25 * (yy - 200) / 130, xd = 270 + 15 * (yy - 200) / 130; r2(Math.round(xg - 20), Math.round(xg + 20), yy, yy + 1); r2(Math.round(xd - 15), Math.round(xd + 15), yy, yy + 1); }
      const q = Array.from({ length: 33 }, () => pt(200, 500));
      Object.assign(q, { 0: pt(200, 135), 7: pt(180, 140), 8: pt(220, 140), 11: pt(130, 200), 12: pt(270, 200), 13: pt(155, 330), 14: pt(285, 330), 15: pt(160, 450), 16: pt(300, 300) });
      const z = Miroir.mesurer('face', q, m2, w, h, 178);
      return { poitrine: x.largeurs.poitrine / s, taille: x.largeurs.taille / s, bras: x.largeurs.bras / s, echelle: y.echelle / x.echelle, devant: z.largeurs.poitrine / s }; })()`);
    console.log('        en pixels :', JSON.stringify(r));
    vrai(Math.abs(r.poitrine - 100) < 3 && Math.abs(r.taille - 100) < 3, 'tronc mal mesuré : ' + JSON.stringify(r));
    vrai(Math.abs(r.bras - 40) < 3, 'bras mal mesuré : ' + JSON.stringify(r));
    vrai(Math.abs(r.echelle - 1) < 0.001, 'l\'épaule levée change la règle : ' + r.echelle);
    vrai(Math.abs(r.devant - 100) < 4, 'bras libre devant le tronc : poitrine fausse : ' + r.devant);
  });
  // Taha, 04/12/2026 : « l'appli mesure ; la première fois le mètre ruban, c'est juste pour s'assurer que les chiffres
  // sont bons » : écart ≤ 1,5 cm → l'appli garde son chiffre ; au-delà, elle se recale.
  await test('Silhouette : vérifier au mètre ruban', async () => {
    await aller('#/suivi');
    const app = await B.js(`(async () => { await chargerMiroir(); window.__sauver = sauverSilhouette; sauverSilhouette = async () => {};
      SILH.charge = true; SILH.donnees = { version: 2, reference: { date: '2026-12-01', cadre: 'nombril', taille_cm: 178, ruban: {}, k: {}, valeurs: {},
        face: { mesures: { largeurs: { epaules: 40, poitrine: 30, taille: 28, bras: 10 } }, photo: 'zz/a.jpg' },
        profil: { mesures: { profondeurs: { poitrine: 22, taille: 20 } }, photo: 'zz/b.jpg' } }, releves: [] };
      verifierSilhouette(); return Miroir.tours(SILH.donnees.reference.face.mesures, SILH.donnees.reference.profil.mesures); })()`);
    const tape = (cle, v) => B.js(`(() => { const c = document.getElementById('sv-${cle}'); c.value = '${v}'; c.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    await tape('poitrine', String(app.poitrine + 1).replace('.', ','));
    await tape('taille', String(app.taille + 6));
    vrai(await B.js(`document.querySelector('[data-ecart=poitrine]').classList.contains('bon') && document.querySelector('[data-ecart=taille]').classList.contains('loin')`),
      'écarts mal affichés');
    await B.js(`document.querySelector('#dialogue form').requestSubmit(), true`);
    await att(300);
    const ref = await B.js(`(() => { const r = SILH.donnees.reference; sauverSilhouette = window.__sauver; SILH.charge = false; SILH.donnees = null; return r; })()`);
    vrai(!ref.k.poitrine && ref.k.taille > 1, 'recalage faux : ' + JSON.stringify(ref.k));
    vrai(ref.valeurs.poitrine === app.poitrine && Math.abs(ref.valeurs.taille - (app.taille + 6)) < 0.2, 'valeurs fausses : ' + JSON.stringify(ref.valeurs));
  });

  await test('Réglages : rappels cochés puis décochés', async () => {
    await aller('#/reglages');
    vrai(await attendre(`document.querySelectorAll('#rappelsChoix [data-rappel]').length === RAPPELS.length`, 15000) >= 0, 'pas de rubrique Rappels');
    await B.js(`(() => { const s = document.getElementById('tRappels').closest('section'); s.querySelector('[data-rappel=pesee]').click(); return true; })()`);
    vrai(await attendre(`sb.from('rappels').select('types, fuseau').eq('user_id', M.moi.uid).maybeSingle().then(r => !!r.data && r.data.types.includes('pesee') && r.data.fuseau.length > 2)`, 15000) >= 0,
      "la pesée n'est pas enregistrée");
    await B.js(`document.querySelector('#rappelsChoix [data-rappel=pesee]').click()`);
    vrai(await attendre(`sb.from('rappels').select('types').eq('user_id', M.moi.uid).maybeSingle().then(r => !!r.data && !r.data.types.length)`, 15000) >= 0, "décocher ne l'enlève pas");
    await B.js(`sb.from('rappels').delete().eq('user_id', M.moi.uid).then(() => true)`);
  });

  await test('Réglages : apparence claire, sombre, gardée après rechargement', async () => {
    const fond = () => B.js(`getComputedStyle(document.documentElement).backgroundColor`);
    const choisir = v => B.js(`(document.querySelector('[data-theme-choix][value=${v}]').click(), document.documentElement.dataset.theme)`);
    await aller('#/reglages');
    const sombre = await fond();
    vrai(await choisir('clair') === 'clair', 'le mode clair ne se pose pas');
    const clair = await fond();
    vrai(clair !== sombre && /240, 245, 230/.test(clair), `le fond reste sombre (${clair})`);
    vrai(await B.js(`document.querySelector('meta[name=theme-color]').content`) === '#f0f5e6', 'la barre du navigateur reste sombre');
    vrai(/Clair/.test(await B.js(`document.querySelector('#tTheme small').textContent`)), 'le résumé ne suit pas');
    // le texte se lit : au moins 4,5 de contraste entre l'encre et la carte
    const contraste = await B.js(`(() => { const L = v => { const d = document.createElement('i'); d.style.color = 'var(' + v + ')'; document.body.append(d);
      const f = getComputedStyle(d).color.match(/[0-9]+/g).slice(0, 3).map(x => (x /= 255) <= .03928 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4); d.remove(); return .2126 * f[0] + .7152 * f[1] + .0722 * f[2]; };
      const s = L('--surface'); return ['--encre', '--texte', '--discret', '--accent-encre', '--critique', '--ambre'].map(v => (s + .05) / (L(v) + .05)); })()`);
    vrai(contraste.every(c => c >= 4.5), `texte trop pâle en clair : ${contraste.map(c => c.toFixed(1)).join(', ')}`);
    await B.cdp('Page.reload'); vrai(await pret() >= 0, "l'appli ne revient pas");
    vrai(await fond() === clair, 'le choix se perd au rechargement');
    await aller('#/reglages');
    await B.cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
    vrai(await choisir('auto') === 'clair', 'ne suit pas un téléphone clair');
    await B.cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] }); await att(200);
    vrai(await B.js(`document.documentElement.dataset.theme`) === 'sombre', 'ne suit pas un téléphone sombre');
    await choisir('sombre'); vrai(await fond() === sombre, 'le sombre ne revient pas');
  });

  await test('Réglages : mes outils changent les plats proposés', async () => {
    await aller('#/reglages');
    vrai(await B.js(`document.querySelectorAll('#rOutils [data-outil]').length === 5 && !document.querySelector('#rOutils :checked')`), 'les 5 outils ne sont pas là, ou déjà cochés');
    await B.js(`document.querySelector('#rOutils [value=plaques]').click()`);
    vrai(await attendre(`E.outils.join() === 'plaques' && E.plats_hors_outils.includes('hachis')`, 30000) >= 0, 'cocher les plaques ne change rien');
    vrai(await B.js(`estRetire('hachis') && !estExclu('hachis') && !estRetire('pouletyassa')`), 'un plat au four est encore proposé, ou introuvable en cherchant');
    vrai(await B.js(`(E.mois ? E.mois.semaines.slice(E.mois.rang) : [E.semaine]).every(s => s.jours.every((j, n) => { const d = new Date(s.debut + 'T12:00'); d.setDate(d.getDate() + n);
      return d.toISOString().slice(0, 10) <= isoDuJour() || [j.dej, j.din].every(i => !E.plats_hors_outils.includes(i) || [E.fixes.dejeuner, E.fixes.diner].includes(i) || (j.choisis || []).includes(i)); }))`), 'un repas à venir demande encore un four');
    await synchro();
    vrai(await B.js(`sb.from('fichiers').select('contenu').eq('user_id', M.moi.uid).eq('nom', 'reglages_site.json').single().then(r => JSON.parse(r.data.contenu).outils.join())`) === 'plaques', 'le choix ne part pas en ligne');
    await B.js(`document.querySelector('#rOutils [value=plaques]').click()`);
    vrai(await attendre(`!E.outils.length && !E.plats_hors_outils.length`, 30000) >= 0, 'tout décocher ne remet pas tous les plats');
  });

  await test('Stock uniquement : un repas que le stock ne permet pas le dit', async () => {
    await aller('#/semaine');
    // la page seule : le moteur a ses propres essais (P2_StockQuiNeSuffitPas)
    await B.js(`(() => { window._e = JSON.stringify(E); for (const s of [E.semaine, ...(E.mois ? E.mois.semaines : [])]) for (const j of s.jours) { j.din = 'rien'; j.dej_reste = false; j.collations = []; j.au_repas = {}; j.sans_stock = ['din']; } rendre(); return true; })()`); await att(400);
    vrai(await B.js(`/Ton stock ne suffit pas/.test(document.querySelector('main').textContent)`), 'le repas vide ne dit pas pourquoi');
    vrai(await debordement() <= 0, 'ça déborde');
    await B.js(`document.querySelector('.sans-stock').scrollIntoView({ block: 'center' })`); await B.photo('sans-stock');
    await B.js(`(E = JSON.parse(window._e), rendre(), true)`);
  });

  await test('Réglages : blocs présents', async () => {
    // Taha, 22/11/2026 (soir) : dans Profil, juste « Réglages » ; la page en lignes repliables, avec un résumé
    await aller('#/profil');
    vrai(await B.js(`document.querySelector('a[href="#/reglages"]').textContent.trim() === 'Réglages'`), 'le lien de Profil ne dit pas juste « Réglages »');
    await aller('#/reglages');
    const t = await B.js(`document.querySelector('main').textContent`);
    for (const mot of ['objectif', 'compte', 'même plat midi et soir']) vrai(new RegExp(mot, 'i').test(t), `« ${mot} » absent des Réglages`);
    vrai(await B.js(`document.querySelectorAll('.reglages .bloc.pliable:not(.ouvert)').length >= 4`), 'les rubriques ne sont pas repliées');
    vrai(await B.js(`document.documentElement.scrollHeight < 1400`), 'la page Réglages est encore trop longue');
    // « Mon alimentation » se replie ; « autre chose à éviter » : un aliment avec +, une pastille qu'on retire (Taha, 23/11/2026).
    vrai(await B.js(`!!document.querySelector('#tRepas .reg-tete')`), '« Mon alimentation » ne se replie pas');
    await B.js(`document.querySelector('#tRepas .reg-tete').click()`); await att(200);
    await B.js(`(i => { i.value = 'kiwi'; document.querySelector('.regime-plus').click(); })(document.querySelector('.regime-ajout input'))`);
    vrai(await attendre(`[...document.querySelectorAll('.regime-autre')].some(b => /Kiwi/.test(b.textContent))`, 15000) >= 0, 'l\'aliment à éviter n\'apparaît pas');
    await B.photo('reglages-alimentation');
    await B.js(`[...document.querySelectorAll('.regime-autre')].find(b => /Kiwi/.test(b.textContent)).click()`);
    vrai(await attendre(`![...document.querySelectorAll('.regime-autre')].some(b => /Kiwi/.test(b.textContent))`, 15000) >= 0, 'l\'aliment à éviter ne se retire pas');
    await B.js(`document.querySelectorAll('.reg-tete').forEach(b => b.closest('section').classList.contains('ouvert') || b.click())`); await att(300);
    vrai(await debordement() <= 0, 'la page Réglages déborde sur le côté');
    vrai(await attendre(`!!document.getElementById('fCoord') && !document.getElementById('fCoord').hidden`, 10000) >= 0, 'pas d\'email / téléphone dans Mon compte');
    vrai(await B.js(`/Intelligence artificielle/i.test(document.querySelector('main').textContent)`), 'pas de bloc IA');
    vrai(await B.js(`!!document.getElementById('mNouveauJauge')`), 'pas de jauge sur le nouveau mot de passe');
    // Taha, 22/11/2026 : le poids visé à la fin de chaque période
    if (await B.js(`!!document.querySelector('.periode')`)) {
      await att(300);
      vrai(await B.js(`[...document.querySelectorAll('.p-vise')].some(p => /kg/.test(p.textContent))`), 'pas de poids visé sous les périodes');
      await B.js(`document.querySelector('.periode').scrollIntoView({ block: 'center' })`); await B.photo('periodes-poids');
    }
  });

  await test('Réouverture rapide (dernière journée gardée)', async () => {
    await aller('#/semaine');
    const t0 = Date.now();
    await B.cdp('Page.reload');
    vrai(await attendre(`document.querySelector('.grille-plats a.repas')`, 30000) >= 0, 'pas de plats');
    const ms = Date.now() - t0;
    console.log(`        plats affichés en ${(ms / 1000).toFixed(1)} s à la réouverture`);
    vrai(ms < 8000, `réouverture lente : ${ms} ms`);
    await pret();
  });

  await test('Manquants : « Je l\'ai » met la quantité au stock', async () => {
    await aller('#/semaine'); await att(800);
    if (!(await B.js(`!!document.querySelector('.manque[data-manque]')`))) return;       // aucun plat avec des manquants aujourd'hui
    await B.js(`document.querySelector('.manque[data-manque]').click()`); await att(300);
    vrai(await B.js(`!!document.querySelector('.manque-feuille [data-manque-ai]')`), 'pas de bouton « Je l\'ai »');
    await B.js(`document.querySelector('.manque-feuille [data-manque-ai]').click()`); await att(200);
    await B.photo('manque-je-l-ai');
    await B.js(`document.querySelector('.manque-feuille [data-manque-ok]').click()`);
    vrai(await attendre(`!!document.querySelector('.manque-lignes li.fait')`, 15000) >= 0, 'la quantité ne va pas au stock');
    await B.js(`document.querySelector('[data-manque-fermer]').click()`); await att(200);
  });

  await test('Langues : anglais, puis arabe de droite à gauche', async () => {
    // (Taha, 23/11/2026) Le choix est gardé sur le téléphone ; la page se recharge dans la langue.
    for (const [l, mot, sens] of [['en', /Progress/, 'ltr'], ['es', /Progreso/, 'ltr'], ['ar', /[\u0600-\u06FF]/, 'rtl']]) {
      await B.js(`localStorage.setItem('mp-langue', '${l}'); location.hash = '#/semaine'; location.reload()`);
      vrai(await attendre(`typeof I18N !== 'undefined' && I18N.pret === true && I18N.exact.size > 500 && !!document.querySelector('.nav-bas')`, 60000) >= 0, `${l} : la traduction ne se charge pas`);
      await attendre(`!document.querySelector('.ouverture:not(.fini)')`, 15000); await att(1200);
      const nav = await B.js(`document.querySelector('.nav-bas').innerText`);
      vrai(mot.test(nav) && !/Avancement/.test(nav), `${l} : les onglets ne sont pas traduits (${nav.replace(/\n/g, ' ')})`);
      vrai(await B.js(`document.documentElement.dir`) === sens, `${l} : mauvais sens de lecture`);
      await B.photo(`langue-${l}`);
      await visiteTient(l, true);
    }
    await B.js(`localStorage.setItem('mp-langue', 'fr'); location.reload()`);
    vrai(await attendre(`!!document.querySelector('.nav-bas') && /Avancement/.test(document.querySelector('.nav-bas').innerText)`, 60000) >= 0, 'le retour au français ne marche pas');
  });

  await test('Moteur relancé pendant une demande : rien ne se perd, rien ne se bloque', async () => {
    // (26/12/2026) La demande en cours n'avait jamais de réponse et la file attendait pour toujours.
    const r = await B.js(`(async () => {
      const lire = () => fetch('/api/etat').then(x => x.status), dans = (p, s) => Promise.race([p, new Promise(ok => setTimeout(() => ok('bloqué'), s * 1000))]);
      const a = lire(), b = relancerMoteur(), douce = [await dans(a, 30), await dans(b.then(() => 'fini'), 40), await dans(lire(), 30)];
      const c = lire().catch(() => 'refusée'); await new Promise(ok => setTimeout(ok, 5)); arreterMoteur();       // coupé net : refusée, puis tout repart
      const nette = [await dans(c, 20), await dans(moteurPret().then(() => lire()), 40)];
      await demarrer();
      return { douce, nette, attente: M.attente.size }; })()`);
    vrai(r.douce.join() === '200,fini,200', 'relance : ' + JSON.stringify(r));
    vrai(r.nette[0] !== 'bloqué' && r.nette[1] === 200 && r.attente === 0, 'coupure nette : ' + JSON.stringify(r));
  });

  await test('Partage : un lien reçu ouvre la création du plat', async () => {
    // « Partager avec Mon Meal Prep » (Taha, 23/11/2026) : ?texte=… est gardé, l'adresse nettoyée, la création lancée.
    await B.js(`location.href = location.pathname + '?texte=' + encodeURIComponent('Regarde ça https://www.tiktok.com/@chef/video/1')`);
    vrai(await attendre(`!location.search && document.getElementById('dialogue') && document.getElementById('dialogue').open`, 60000) >= 0, 'le partage n\'ouvre rien');
    vrai(await B.js(`!sessionStorage.getItem('mp-partage') && location.hash === '#/catalogue'`), 'le partage reste en attente');
    await B.js(`document.getElementById('dialogue').close()`); await att(200);
  });

  await test('Famille : le profil de chacun, les doses de tous, un membre sans téléphone', async () => {
    // (Taha, 27/11/2026) Tout le monde ouvre le profil de tout le monde sur un téléphone ; « Tous » montre les doses de
    // chacun ; un membre sans téléphone se crée et se retire. Famille d'essai : zz-essai (créateur) et zz-essai2.
    const URL_SB = /url:\s*"([^"]+)/.exec(readFileSync(join(ICI, '../app/config.js'), 'utf8'))[1];
    const ANON = readFileSync(join(homedir(), '.config/meal-prep/anon-key'), 'utf8').trim();
    const MDP2 = readFileSync(join(homedir(), '.config/meal-prep/essai2-mdp'), 'utf8').trim();
    // trois essais : une coupure passagère du réseau ne doit pas faire échouer (ni laisser une famille d'essai)
    const appelSb = async (chemin, corps, jeton) => {
      for (let k = 1; ; k++) {
        try { return await (await fetch(URL_SB + chemin, { method: 'POST', body: JSON.stringify(corps),
          headers: { 'Content-Type': 'application/json', apikey: ANON, Authorization: 'Bearer ' + (jeton || ANON) } })).json(); }
        catch (e) { if (k >= 3) throw e; await att(1500 * k); }
      }
    };
    const jetonDe = async (qui, mdp) => (await appelSb('/functions/v1/compte', { action: 'connecter', qui, mot_de_passe: mdp })).access_token;
    const j1 = await jetonDe('zz-essai', MDP), j2 = await jetonDe('zz-essai2', MDP2);
    const rpc = (nom, args, j) => appelSb('/rest/v1/rpc/' + nom, args, j);
    await rpc('famille_quitter', {}, j2); await rpc('famille_quitter', {}, j1);      // un essai d'avant resté en route
    let lina = '';
    try {
      const f = await rpc('famille_creer', { p_nom: 'Famille essai', p_stock: '', p_mouvements: '' }, j1);
      await rpc('famille_rejoindre', { p_code: f.famille.code }, j2);
      const demande = (await rpc('famille_etat', {}, j1)).membres.find(m => m.statut === 'attente');
      await rpc('famille_repondre', { p_user: demande.id, p_accepter: true }, j1);
      await B.js(`relancerMoteur().then(() => true)`);
      await aller('#/semaine');
      vrai(await attendre(`document.querySelectorAll('.fam-profils button').length === 3`, 40000) >= 0, 'pas de puces de profils');
      await B.js(`document.querySelector('.fam-profils [data-fam-profil]:not([aria-current])').click()`);
      vrai(await attendre(`M.ident === 'zz-essai2' && E.profil.id === 'zz-essai2' && !document.getElementById('bandeauProfil').hidden`, 40000) >= 0,
        "le profil de zz-essai2 ne s'ouvre pas");
      await aller('#/suivi');
      vrai(await attendre(`document.querySelector('main').textContent.includes('reste privé')`, 15000) >= 0,
        "le suivi d'un autre membre n'est pas privé : " + await B.js(`(document.querySelector('main h1') || {}).textContent + ' / ' + (M.ident || '?') + ' / ' + location.hash`));
      await B.js(`document.querySelector('[data-moi]').click()`);
      vrai(await attendre(`M.uid === M.moi.uid && E.profil.id === 'zz-essai'`, 30000) >= 0, 'pas de retour à soi');
      await aller('#/semaine');
      await B.js(`document.querySelector('[data-fam-tous]').click()`);
      vrai(await attendre(`document.querySelectorAll('.dose-membre').length === 2 && document.querySelectorAll('.dose-plat').length > 0`, 60000) >= 0,
        'pas de doses pour toute la famille');
      await B.photo('famille-tous');
      // 28/11/2026 : les courses de toute la famille, sur 3 jours, puis « Mettre sur ma liste »
      vrai(await B.js(`!!document.querySelector('[data-action=coursesFamille]')`), 'pas de « Les courses de la famille »');
      await B.js(`document.querySelector('[data-action=coursesFamille]').click()`);
      vrai(await attendre(`!!document.querySelector('#cfCorps [data-cf=liste]') || /Rien à acheter/.test((document.getElementById('cfCorps') || {}).textContent || '')`, 90000) >= 0,
        `les courses de la famille ne se calculent pas : ${await B.js(`(document.getElementById('cfCorps') || {}).textContent || ''`)}`);
      if (await B.js(`!!document.querySelector('#cfCorps [data-cf=liste]')`)) {
        const n = await B.js(`document.querySelectorAll('#cfCorps [data-cf-ligne]:checked').length`);
        await B.js(`document.querySelector('#cfCorps [data-cf=liste]').click()`);
        vrai(await attendre(`(E.liste_courses || []).filter(x => x.raison === 'famille, 3 jours').length >= Math.min(${n}, 100)`, 20000) >= 0,
          "les produits ne vont pas sur la liste");
        vrai(await B.js(`location.hash.startsWith('#/stock')`), "l'appli ne montre pas la liste");
        await aller('#/semaine');
      } else console.log('        (rien à acheter : le stock commun couvre tout)');
      await B.js(`(VUE_TOUS = false, true)`);
      // « Pour qui ? » → « Toute la famille » : le changement part aux autres (27/11/2026 : le choix était ignoré, la
      // fermeture de l'aperçu répondait « Seulement moi » à sa place).
      await B.js(`rendre(), true`); await att(500);
      await B.js(`(document.querySelector('.grille-plats a.repas[data-moment="din"]') || document.querySelector('.grille-plats a.repas[data-moment="dej"]')).click()`); await att(1200);
      vrai(await B.js(`(() => { const b = [...document.querySelectorAll('.carte-fond button')].find(x => /Retirer ce repas/.test(x.textContent)); if (!b) return false; b.click(); return true; })()`), 'pas de « Retirer ce repas »');
      // 28/11/2026 : « Seulement moi » et « Toute la famille » sont dans l'aperçu lui-même (plus de seconde fenêtre)
      vrai(await attendre(`document.getElementById('dialogue').open && !!document.querySelector('#dialogue [type=submit][data-qui=tous]')`, 15000) >= 0,
        "pas de « Toute la famille » dans l'aperçu");
      vrai(await B.js(`!document.querySelector('#dialogue [type=submit][value=oui]') && document.querySelector('#dialogue [type=submit]').dataset.qui === 'moi'`),
        "« Confirmer » reste, ou Entrée ne vaut pas « Seulement moi »");
      await B.js(`document.querySelector('#dialogue [data-qui=tous]').click()`);
      await att(800);
      vrai(await B.js(`!document.getElementById('dialogue').open || !/Pour qui/.test(document.getElementById('dialogue').textContent.replace('Pour qui ? Chacun garde ses quantités.', ''))`),
        'une seconde fenêtre « Pour qui ? » est encore ouverte');
      vrai(await attendre(`sb.from('operations_famille').select('id').then(r => (r.data || []).length > 0)`, 20000) >= 0, "« Toute la famille » n'est pas partagé");
      const ident = 'zz-m' + String(Date.now()).slice(-6);
      await B.js(`ajouterMembreSansTelephone({ prenom: 'Lina', nom_famille: 'Essai', date_naissance: '2008-05-14', sexe: 'femme', taille_cm: '158',
        poids_kg: '49', activite: 'leger', objectif: 'maintien', identifiant: '${ident}', pays: 'FR' }).then(() => true)`);
      lina = await B.js(`(M.familleEtat.membres.find(m => m.identifiant === '${ident}') || {}).id || ''`);
      vrai(!!lina, "le membre sans téléphone n'est pas dans la famille");
      await B.js(`afficherProfil('${lina}').then(() => true)`);
      vrai(await B.js(`E.profil.nom === 'Lina' && !!E.semaine`), "son profil ne s'ouvre pas, ou n'a pas de menu");
      await B.js(`afficherProfil(M.moi.uid).then(() => retirerMembreSansTelephone('${lina}')).then(() => true)`);
      vrai(await B.js(`!M.familleEtat.membres.some(m => m.id === '${lina}')`), "le membre sans téléphone n'est pas retiré");
      lina = '';
    } finally {
      if (lina) await appelSb('/functions/v1/compte', { action: 'membre_retirer', membre: lina }, j1);
      await rpc('famille_quitter', {}, j2); await rpc('famille_quitter', {}, j1);
      await B.js(`(VUE_TOUS = false, relancerMoteur().then(() => true))`).catch(() => {});
      await attendre(`M.prete && !M.famille && !!document.querySelector('.nav-bas')`, 60000);
    }
  });

  await test('Déconnexion', async () => {
    await aller('#/profil');
    await B.js(`document.querySelector('[data-action=deconnexion]').click()`); await att(400);
    await B.js(`document.querySelector('#dialogue [type=submit], #dialogue [value=oui]').click()`);
    vrai(await attendre(`!!document.getElementById('fConnexion')`, 20000) >= 0, 'l\'écran de connexion ne revient pas');
  });

  await test('Aucune erreur dans la console', async () => {
    const e = B.consoleErreurs.filter(x => !/favicon|ERR_INTERNET|Failed to load resource|L'appli a redémarré/i.test(x));
    vrai(e.length === 0, e.slice(0, 3).join(' | '));
  });
} finally {
  B.fin();
  console.log(execFileSync(PY, [join(ICI, 'compte_essai.py'), 'restaurer', sauvegarde]).toString().trim());
  rmSync(sauvegarde, { force: true });
}

const echecs = resultats.filter(r => !r.ok);
writeFileSync(join(CAPTURES, 'resultats.json'), JSON.stringify(resultats, null, 1));
console.log(`\n${resultats.length - echecs.length}/${resultats.length} réussis. Captures : ${CAPTURES}`);
process.exit(echecs.length ? 1 : 0);
