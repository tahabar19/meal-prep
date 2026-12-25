// Les emails de bout en bout, SANS rien envoyer (25/12/2026) : inscription avec code, adresse corrigée, appli fermée
// avant le code, mot de passe oublié ; puis l'inscription quand les emails sont coupés.
//    ~/.local/android/node-v22.11.0-linux-x64/bin/node --experimental-strip-types tests/test_emails.mjs
//    (le node du système ne lit pas le TypeScript de la fonction ; MP_CAPTURES=dossier pour des captures, MP_LANGUE=ar…)
// Un petit serveur local sert app/, fait tourner supabase/functions/compte (la version du dépôt, pas celle en ligne) et
// passe tout le reste au vrai Supabase, sauf les deux envois d'emails, qu'il retient. Le code vient de l'API d'admin
// (generate_link). Compte jetable « zz-mail », supprimé avant et après.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, dirname, extname } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';

const RACINE = join(dirname(fileURLToPath(import.meta.url)), '..'), APP = join(RACINE, 'app');
const CFG = join(homedir(), '.config/meal-prep'), lire = n => readFileSync(join(CFG, n), 'utf8').trim();
const VRAI = `https://${JSON.parse(lire('project.json')).ref}.supabase.co`, ANON = lire('anon-key'), SERVICE = lire('service-key');
const PORT = 8795, ICI = `http://127.0.0.1:${PORT}`;
const IDENT = 'zz-mail', EMAIL1 = 'zz-mail-faux@example.com', EMAIL2 = 'zz-mail@example.com';
const MDP1 = 'Lune-Verte-Kiwi-48', MDP2 = 'Kiwi-Rouge-Lune-73';
const att = ms => new Promise(r => setTimeout(r, ms));
const vrai = (c, m) => { if (!c) throw new Error(m); };

// ---------------------------------------------------------------- la fonction « compte » du dépôt, dans node
const temp = mkdtempSync(join(tmpdir(), 'mp-emails-'));
const source = readFileSync(join(RACINE, 'supabase/functions/compte/index.ts'), 'utf8')
  .replace(/^import \{ createClient \}.*$/m, 'const { createClient } = globalThis.SUPABASE_JS;');
// supabase.js du site est fait pour le navigateur : on lui montre un « Worker » le temps de le charger.
Object.assign(globalThis, { self: globalThis, importScripts() {}, location: { href: ICI + '/' } });
globalThis.SUPABASE_JS = createRequire(import.meta.url)(join(APP, 'vendor/supabase.js'));
delete globalThis.importScripts; delete globalThis.location;
async function fonction(emails) {
  let h;
  const env = { SUPABASE_URL: ICI, SUPABASE_ANON_KEY: ANON, SUPABASE_SERVICE_ROLE_KEY: SERVICE, CODE_INVITATION: 'essai-local', EMAILS_ACTIFS: emails ? '1' : '' };
  globalThis.Deno = { env: { get: k => env[k] }, serve: f => { h = f; } };
  const f = join(temp, `compte-${emails ? 'avec' : 'sans'}.ts`); writeFileSync(f, source);
  await import(pathToFileURL(f).href);
  return h;
}
const envois = [];                                     // les emails retenus : { type, email }
let compte;
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.webmanifest': 'application/json' };
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*, authorization, x-client-info, apikey, content-type, x-supabase-api-version, prefer, accept-profile, content-profile, x-upsert', 'access-control-allow-methods': '*' };
const serveur = createServer(async (req, res) => {
  try {
    const morceaux = []; for await (const m of req) morceaux.push(m);
    const corps = Buffer.concat(morceaux), chemin = req.url.split('?')[0];
    const rendre = async r => { const h = Object.fromEntries([...r.headers].filter(([k]) => !/^(content-encoding|content-length|transfer-encoding|connection|access-control-.*)$/.test(k)));
      res.writeHead(r.status, { ...h, ...CORS }); res.end(Buffer.from(await r.arrayBuffer())); };
    if (/^\/(auth|rest|storage|functions)\/v1\//.test(chemin)) {
      if (req.method === 'OPTIONS') { res.writeHead(200, CORS); return res.end(); }
      if (/^\/auth\/v1\/(resend|recover)$/.test(chemin)) {
        envois.push({ type: chemin.split('/').pop(), email: JSON.parse(corps).email });
        res.writeHead(200, { 'content-type': 'application/json', ...CORS }); return res.end('{}');
      }
      const h = Object.fromEntries(Object.entries(req.headers).filter(([k]) => !/^(host|connection|content-length|accept-encoding|origin|referer)$/.test(k)));
      const demande = { method: req.method, headers: h, ...(corps.length ? { body: corps } : {}) };
      if (chemin === '/functions/v1/compte') return rendre(await compte(new Request(ICI + req.url, demande)));
      return rendre(await fetch(VRAI + req.url, demande));
    }
    if (chemin === '/config.js') { res.writeHead(200, { 'content-type': 'text/javascript' });
      return res.end(readFileSync(join(APP, 'config.js'), 'utf8').replaceAll(VRAI, ICI)); }
    const f = join(APP, chemin === '/' ? 'index.html' : decodeURIComponent(chemin));
    if (!f.startsWith(APP) || !existsSync(f)) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'content-type': TYPES[extname(f)] || 'application/octet-stream', 'cache-control': 'no-store' }); res.end(readFileSync(f));
  } catch (e) { console.error('serveur', req.url, e.message); res.writeHead(502, CORS); res.end('{}'); }
});

// ---------------------------------------------------------------- Supabase, en admin
const admin = async (methode, chemin, corps) => { const r = await fetch(VRAI + chemin, { method: methode, headers: { apikey: SERVICE, Authorization: `Bearer ${SERVICE}`, 'Content-Type': 'application/json' }, ...(corps ? { body: JSON.stringify(corps) } : {}) });
  const t = await r.text(); return t ? JSON.parse(t) : null; };
const profil = async () => (await admin('GET', `/rest/v1/profils?identifiant=eq.${IDENT}&select=id,email`))[0];
const effacer = async () => { const p = await profil(); if (p) await admin('DELETE', `/auth/v1/admin/users/${p.id}`); };
const code = async (type, email) => { const d = await admin('POST', '/auth/v1/admin/generate_link', { type, email, ...(type === 'signup' ? { password: MDP1 } : {}) });
  vrai(d.email_otp, 'pas de code : ' + JSON.stringify(d).slice(0, 200)); return d.email_otp; };

// ---------------------------------------------------------------- Chrome, taille iPhone
const chrome = spawn('google-chrome', ['--headless=new', '--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--lang=fr', '--remote-debugging-port=9437', `--user-data-dir=${join(temp, 'chrome')}`, 'about:blank'], { stdio: 'ignore' });
let cible; for (let i = 0; i < 50 && !cible; i++) { await att(300); try { cible = (await (await fetch('http://127.0.0.1:9437/json')).json()).find(t => t.type === 'page'); } catch {} }
const ws = new WebSocket(cible.webSocketDebuggerUrl); await new Promise(r => ws.addEventListener('open', r));
let n = 0; const attente = new Map(), erreurs = [];
ws.addEventListener('message', m => { const d = JSON.parse(m.data); if (d.id) attente.get(d.id)?.(d);
  if (d.method === 'Runtime.exceptionThrown') erreurs.push(d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text); });
const cdp = (method, params = {}) => new Promise(r => { attente.set(++n, r); ws.send(JSON.stringify({ id: n, method, params })); });
const js = async e => { const r = await cdp('Runtime.evaluate', { expression: e, returnByValue: true, awaitPromise: true }); if (r.result.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || 'erreur JS'); return r.result.result.value; };
const attendre = async (expr, max = 30000) => { const t0 = Date.now(); while (Date.now() - t0 < max) { try { if (await js(expr)) return true; } catch {} await att(120); } return false; };
const texte = id => js(`(document.getElementById('${id}') || {}).textContent || ''`);
const photo = async nom => { if (process.env.MP_CAPTURES) writeFileSync(join(process.env.MP_CAPTURES, nom + '.png'), Buffer.from((await cdp('Page.captureScreenshot')).result.data, 'base64')); };
await cdp('Runtime.enable');
await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
await cdp('Page.addScriptToEvaluateOnNewDocument', { source: `localStorage.setItem('mp-langue', '${process.env.MP_LANGUE || 'fr'}')` });
const ouvrir = async () => { await cdp('Page.navigate', { url: ICI + '/?' + Date.now() }); vrai(await attendre(`!!document.getElementById('fConnexion')`, 60000), "pas d'écran de connexion"); };
const poser = v => js(`(() => { for (const [id, x] of Object.entries(${JSON.stringify(v)})) { const e = document.getElementById(id); e.value = x; e.dispatchEvent(new Event('input', { bubbles: true })); } })()`);
const envoyer = f => js(`document.querySelector('#${f} [type=submit]').click()`);
const action = a => js(`document.querySelector('[data-action=${a}]').click()`);
const formulaire = email => poser({ pCode: 'essai-local', pNom: 'Zz', pFamille: 'Mail', pIdent: IDENT, pEmail: email, pMdp: MDP1, date_naissance: '1990-05-04',
  sexe: 'homme', telephone: '0612345678', taille_cm: '181', poids_kg: '83', activite: 'leger', objectif: 'maintien' });
const appliOuverte = () => attendre(`typeof M !== 'undefined' && M.prete && typeof E !== 'undefined' && E && !!document.querySelector('.grille-plats')`, 120000);
const deconnecter = async () => { await js(`fetch('/api/deconnexion', { method: 'POST' }).then(() => true)`); await ouvrir(); };
const connecter = async mdp => { await poser({ ident: IDENT, mdp }); await envoyer('fConnexion'); };

let rates = 0;
async function test(nom, f) {
  const avant = erreurs.length;
  try { await f(); vrai(erreurs.length === avant, 'erreur JavaScript : ' + erreurs.slice(avant).join(' | ').slice(0, 300)); console.log('  ok    ' + nom); }
  catch (e) { rates++; console.log(`  ÉCHEC ${nom} : ${e.message}`); await photo('echec-emails-' + rates); }
}
try {
  await new Promise(r => serveur.listen(PORT, '127.0.0.1', r));
  const avec = await fonction(true), sans = await fonction(false);
  compte = avec;
  await effacer();

  await test('Inscription : un code part, le compte attend', async () => {
    await ouvrir(); await action('versCreation'); await formulaire(EMAIL1); await envoyer('fProfil');
    vrai(await attendre(`!!document.getElementById('fCode')`, 60000), `pas d'écran du code : ${await texte('eProfil')}`);
    vrai(envois.length === 1 && envois[0].type === 'resend' && envois[0].email === EMAIL1, 'envois : ' + JSON.stringify(envois));
    await photo('code-inscription');
  });
  await test('Adresse fausse : corrigée sans tout retaper, le compte abandonné est remplacé', async () => {
    const p1 = await profil();
    await action('corrigerInscription');
    vrai(await js(`document.getElementById('poids_kg').value === '83' && document.getElementById('pMdp').value.length > 9 && document.getElementById('sexe').value === 'homme'`), 'formulaire vidé');
    await poser({ pEmail: EMAIL2 }); await envoyer('fProfil');
    vrai(await attendre(`!!document.getElementById('fCode')`, 60000), `pas d'écran du code : ${await texte('eProfil')}`);
    const p2 = await profil();
    vrai(p2.email === EMAIL2 && p2.id !== p1.id, 'compte pas remplacé'); vrai(envois.at(-1).email === EMAIL2, 'code parti ailleurs');
  });
  await test('Un code faux est refusé', async () => {
    await poser({ codeMail: '000000' }); await envoyer('fCode');
    vrai(await attendre(`/Code faux/.test(document.getElementById('eCode').textContent)`, 20000), 'pas de message');
    vrai(await js(`!document.querySelector('#fCode [type=submit]').disabled`), 'bouton bloqué');
  });
  await test('Appli fermée avant le code : la connexion ramène au code, « Renvoyer » en renvoie un', async () => {
    await ouvrir(); await connecter(MDP1);
    vrai(await attendre(`!!document.getElementById('fCode')`, 30000), `pas ramené au code : ${await texte('eMdp')}`);
    const k = envois.length; await action('renvoyerCode');
    vrai(await attendre(`/Un nouveau code/.test(document.getElementById('toast').textContent)`, 20000), 'pas de message'); vrai(envois.length === k + 1, 'rien envoyé');
  });
  await test('Bon code : le profil rempli à l\'inscription est là, avec ses repas', async () => {
    await poser({ codeMail: await code('signup', EMAIL2) }); await envoyer('fCode');
    vrai(await appliOuverte(), `appli pas ouverte : ${await texte('eCode')}`);
    const { id } = await profil(), noms = (await admin('GET', `/rest/v1/fichiers?user_id=eq.${id}&select=nom`)).map(f => f.nom);
    vrai(!noms.includes('inscription.json') && noms.includes('profil.yaml'), 'fichiers : ' + noms.join(', '));
    const y = (await admin('GET', `/rest/v1/fichiers?user_id=eq.${id}&nom=eq.profil.yaml&select=contenu`))[0].contenu;
    vrai(/83/.test(y) && /181/.test(y), 'poids ou taille perdus');
    vrai(await attendre(`!!document.querySelector('#dialogue[open] .visite')`, 15000), 'un nouveau compte ne voit pas la visite');
    await js(`(document.querySelector('#dialogue [data-vi-fin]').click(), true)`);
  });
  await test('Jour : « Mangé » et « Prévu » au-dessus des barres ; demain, seulement « Prévu »', async () => {
    const lireJ = () => js(`[...document.querySelectorAll('.jauge')].map(j => ({ mange: (j.querySelector('.mange b') || {}).textContent, prevu: j.querySelector('.prevu b').textContent, vert: (j.querySelector('.piste i') || { style: {} }).style.width, gris: j.querySelector('.piste b').style.width }))`);
    const a = await lireJ();
    vrai(a.length === 2 && a[0].mange === '0' && a[0].vert === '0%' && parseInt(a[0].gris) > 80, JSON.stringify(a));
    await photo('jour-rien-mange');
    await js(`(async () => { const s = E.semaine, x = E.journal_repas.jours.find(j => j.date === E.journal_repas.aujourdhui).repas[0]; window.PLAT = x; })()`);
    await js(`document.querySelector('.grille-plats a.repas').click()`);
    vrai(await attendre(`[...document.querySelectorAll('.carte-fond button')].some(b => /J'ai mangé/.test(b.textContent))`, 10000), 'pas de « J\'ai mangé »');
    await js(`[...document.querySelectorAll('.carte-fond button')].find(b => /J'ai mangé/.test(b.textContent)).click()`);
    vrai(await attendre(`E.avancement.jour.kcal > 0 && document.querySelector('.jauge .mange b').textContent !== '0'`, 60000), 'mangé reste à 0');
    const b = await lireJ(); vrai(parseInt(b[0].vert) > 0 && parseInt(b[0].vert) < parseInt(b[0].gris) && b[0].prevu === a[0].prevu, JSON.stringify(b));
    await js(`typeof fermerCarte === 'function' && fermerCarte(true)`); await att(600); await photo('jour-un-plat-mange');
    await js(`location.hash = '#/semaine?d=1'`); await att(1200);
    const d = await lireJ(); vrai(d.length === 2 && d[0].mange === undefined && parseInt(d[0].gris) > 50, JSON.stringify(d));
    vrai(await js(`document.documentElement.scrollWidth <= innerWidth`), 'déborde');
    await js(`location.hash = '#/semaine'`); await att(500);
  });
  await test('Mot de passe oublié : code, nouveau mot de passe, l\'ancien ne marche plus, les autres appareils sont déconnectés', async () => {
    const vieux = await js(`sb.auth.getSession().then(r => r.data.session.refresh_token)`);
    await js(`localStorage.clear()`); await ouvrir();
    await action('oubliMdp'); await poser({ oQui: IDENT }); await envoyer('fOubli');
    vrai(await attendre(`!!document.getElementById('fCodeMdp')`, 20000), `pas d'écran : ${await texte('eOubli')}`);
    vrai(envois.at(-1).type === 'recover' && envois.at(-1).email === EMAIL2, 'envois : ' + JSON.stringify(envois.at(-1)));
    await photo('code-mot-de-passe');
    const c = await code('recovery', EMAIL2);
    await poser({ codeMail: c, nMdp: 'court' }); await envoyer('fCodeMdp');
    vrai(await attendre(`/10 caractères/.test(document.getElementById('eCode').textContent)`, 3000), 'mot de passe faible accepté');
    await poser({ nMdp: MDP2 }); await envoyer('fCodeMdp');
    vrai(await appliOuverte(), `appli pas ouverte : ${await texte('eCode')}`);
    const r = await fetch(`${VRAI}/auth/v1/token?grant_type=refresh_token`, { method: 'POST', headers: { apikey: ANON, 'Content-Type': 'application/json' }, body: JSON.stringify({ refresh_token: vieux }) });
    vrai(!r.ok, 'l\'ancienne session marche encore');
    await deconnecter(); await connecter(MDP1);
    vrai(await attendre(`/faux/.test(document.getElementById('eMdp').textContent)`, 20000), 'l\'ancien mot de passe marche encore');
    await connecter(MDP2); vrai(await appliOuverte(), 'le nouveau mot de passe est refusé');
  });
  await test('Changer son mot de passe dans Réglages : on reste connecté', async () => {
    const r = await js(`fetch('/api/mot_de_passe', { method: 'POST', body: JSON.stringify({ ancien: ${JSON.stringify(MDP2)}, nouveau: ${JSON.stringify(MDP1)} }) }).then(r => r.status)`);
    vrai(r === 200, 'refusé : ' + r);
    const e = await js(`sb.auth.refreshSession().then(r => r.error ? r.error.message : '')`);
    vrai(!e, 'session perdue : ' + e);
  });
  await test('Emails coupés : l\'inscription ouvre l\'appli tout de suite, l\'oubli le dit', async () => {
    await js(`localStorage.clear()`); await effacer(); const k = envois.length;
    // une fonction qui ne garde pas les réponses (celle d'avant le 25/12) : la page crée le profil elle-même
    compte = async req => { const c = await req.json(); delete c.profil; return sans(new Request(req.url, { method: 'POST', headers: req.headers, body: JSON.stringify(c) })); };
    await ouvrir(); await action('oubliMdp'); await poser({ oQui: IDENT }); await envoyer('fOubli');
    vrai(await attendre(`document.getElementById('eOubli').textContent.length > 5`, 20000), 'pas de réponse');
    await action('versConnexion'); await action('versCreation'); await formulaire(EMAIL2); await envoyer('fProfil');
    vrai(await appliOuverte(), `appli pas ouverte : ${await texte('eProfil')}`); vrai(envois.length === k, 'un email est parti');
    vrai(await js(`E.journal_repas.jours.some(j => j.repas.length)`), 'pas de repas composés');
  });
} finally {
  await effacer(); chrome.kill(); serveur.close(); await att(500);
  await admin('DELETE', `/rest/v1/essais_connexion?cle=in.(${encodeURIComponent(`"qui:${IDENT}","code:${IDENT}","ip:"`)})`);
  try { rmSync(temp, { recursive: true, force: true }); } catch {}
}
console.log(rates ? `${rates} échec(s)` : 'tout est bon');
process.exit(rates ? 1 : 0);
