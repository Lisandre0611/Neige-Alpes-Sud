// Neige Sud : alertes automatiques
// Lancé par GitHub Actions 3 fois par jour. Lit les prévisions Open-Meteo,
// applique les mêmes scores que l'appli et envoie une notification ntfy sur l'iPhone.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';

// ── Réglages : modifie ces valeurs pour rendre les alertes plus ou moins sensibles ──
const REGLAGES = {
  appli: 'https://lisandre0611.github.io/Neige-Alpes-Sud/',
  joursAVenir: 4,              // horizon surveillé (au-delà, la prévision de neige est trop incertaine)
  neigeMin: 10,                // cm attendus sur 3 jours pour l'alerte « il va neiger » (stations prioritaires)
  scoreBon: 80,                // score /100 pour « c'est le moment d'y aller » (stations prioritaires)…
  fraisMin: 10,                // …avec au moins autant de cm de neige fraîche sur 3 jours
  scoreExceptionnel: 90,       // score /100 pour « conditions exceptionnelles » (toutes les stations)
  poudreuseExceptionnelle: 40, // cm tombés sur 2 jours, suivis d'un grand beau, froid et sans vent
};

const STATIONS = [
  { id: 'praloup', n: 'Pra Loup', prio: true, lat: 44.370, lon: 6.604, b: 1500, t: 2500 },
  { id: 'auron', n: 'Auron', prio: true, lat: 44.227, lon: 6.931, b: 1600, t: 2450 },
  { id: 'serre', n: 'Serre Chevalier', prio: true, lat: 44.944, lon: 6.554, b: 1200, t: 2800 },
  { id: 'allos', n: "Val d'Allos – La Foux", lat: 44.296, lon: 6.568, b: 1800, t: 2600 },
  { id: 'isola', n: 'Isola 2000', lat: 44.187, lon: 7.156, b: 1800, t: 2610 },
  { id: 'montgenevre', n: 'Montgenèvre', lat: 44.931, lon: 6.724, b: 1860, t: 2700 },
  { id: 'vars', n: 'Vars', lat: 44.578, lon: 6.700, b: 1650, t: 2750 },
  { id: 'risoul', n: 'Risoul', lat: 44.617, lon: 6.637, b: 1850, t: 2750 },
  { id: 'orres', n: 'Les Orres', lat: 44.499, lon: 6.553, b: 1550, t: 2720 },
  { id: 'valberg', n: 'Valberg', lat: 44.096, lon: 6.930, b: 1430, t: 2025 },
];
const mid = s => Math.round((s.b + s.t) / 2 / 10) * 10;

const TOPIC = process.env.NTFY_TOPIC;
const TEST = process.env.TEST === 'true';
const DRY = process.env.DRY_RUN === 'true';
const ETAT = process.env.ETAT_FILE || 'alertes-etat.json';
const API = process.env.METEO_API || 'https://api.open-meteo.com/v1/forecast';
const DV = 'weather_code,temperature_2m_max,temperature_2m_min,snowfall_sum,rain_sum,sunshine_duration,wind_gusts_10m_max';

const parisDate = new Intl.DateTimeFormat('fr-CA', { timeZone: 'Europe/Paris' }).format(new Date());
const parisHeure = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Paris', hour: '2-digit', hourCycle: 'h23' }).format(new Date()));
const jour = s => { const [a, m, d] = s.split('-').map(Number); return new Intl.DateTimeFormat('fr-FR', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(Date.UTC(a, m - 1, d))); };
const r0 = v => Math.round(v ?? 0);

async function meteo(models) {
  const q = {
    latitude: STATIONS.map(s => s.lat).join(','), longitude: STATIONS.map(s => s.lon).join(','),
    elevation: STATIONS.map(mid).join(','), daily: DV, timezone: 'Europe/Paris',
    past_days: 3, forecast_days: REGLAGES.joursAVenir + 1,
  };
  if (models) q.models = models;
  const url = API + '?' + Object.entries(q).map(([k, v]) => k + '=' + v).join('&');
  let err;
  for (let essai = 0; essai < 3; essai++) {
    try {
      const r = await fetch(url);
      const j = await r.json();
      if (!r.ok || j.error) throw new Error(j.reason || 'HTTP ' + r.status);
      return Array.isArray(j) ? j : [j];
    } catch (e) { err = e; await new Promise(z => setTimeout(z, 5000)); }
  }
  throw new Error('Open-Meteo injoignable : ' + err.message);
}

// Même calcul que dans l'appli
function score(d, prof) {
  const gust = d.gust || 0, rain = d.rain || 0, sun = d.sun == null ? 4 : Math.min(d.sun, 8), tmax = d.tmax, tmin = d.tmin ?? tmax;
  let s;
  if (prof === 'freeride') {
    s = 30 + Math.min(d.f48 + (d.snow || 0) * 0.5, 50) * 0.9 + sun / 8 * 20;
    if (gust > 40) s -= Math.min(35, gust - 40);
    s -= Math.min(35, rain * 4);
    if (tmax > 2) s -= (tmax - 2) * 3;
    if (d.f72 < 5) s -= 10;
  } else {
    s = 45 + Math.min(d.f72, 30) * 0.6 + sun / 8 * 25;
    if (tmax <= 2 && tmax >= -10) s += 8;
    if (tmax > 5) s -= (tmax - 5) * 3;
    if (tmin < -18) s -= 6;
    if (gust > 45) s -= Math.min(35, (gust - 45) * 0.9);
    s -= Math.min(30, rain * 3);
    if ((d.snow || 0) > 8) s -= Math.min(15, d.snow - 8);
  }
  return Math.max(0, Math.min(100, Math.round(s)));
}

function jours(daily) {
  const sn = i => (daily.snowfall_sum?.[i]) || 0;
  const t0 = daily.time.indexOf(parisDate);
  const out = [];
  for (let i = Math.max(t0, 2); i < daily.time.length; i++) {
    const g = k => daily[k]?.[i] ?? null;
    const d = {
      date: daily.time[i], snow: g('snowfall_sum'), f72: sn(i) + sn(i - 1) + sn(i - 2), f48: sn(i - 1) + sn(i - 2),
      sun: g('sunshine_duration') == null ? null : g('sunshine_duration') / 3600,
      gust: g('wind_gusts_10m_max'), tmax: g('temperature_2m_max'), tmin: g('temperature_2m_min'), rain: g('rain_sum'),
    };
    if (d.snow == null || d.tmax == null) continue;
    d.piste = score(d, 'piste'); d.freeride = score(d, 'freeride');
    d.best = Math.max(d.piste, d.freeride); d.style = d.freeride > d.piste ? 'freeride' : 'piste';
    out.push(d);
  }
  return out;
}

const notes = d => 'piste ' + d.piste + ', freeride ' + d.freeride;
const resume = d => [
  d.f48 >= 1 ? r0(d.f48) + ' cm frais' : null,
  d.sun != null ? r0(d.sun) + ' h de soleil' : null,
  'max ' + r0(d.tmax) + ' °C',
  d.gust >= 40 ? 'rafales ' + r0(d.gust) + ' km/h' : null,
].filter(Boolean).join(', ');

function lireEtat() {
  try { return existsSync(ETAT) ? JSON.parse(readFileSync(ETAT, 'utf8')) : { envoyees: {} }; }
  catch { return { envoyees: {} }; }
}

async function notifier(n) {
  const body = { topic: TOPIC, title: n.titre, message: n.message, priority: n.priorite, tags: n.tags, click: REGLAGES.appli };
  if (DRY) { console.log('NOTIF', JSON.stringify(body, null, 1)); return; }
  const r = await fetch('https://ntfy.sh/', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error('ntfy a refusé la notification : HTTP ' + r.status + ' ' + await r.text());
  console.log('Notification envoyée :', n.titre);
}

async function main() {
  if (!TOPIC && !DRY) throw new Error("Le secret NTFY_TOPIC n'est pas défini dans le dépôt (Settings → Secrets and variables → Actions).");
  const [base, ecmwf] = await Promise.all([meteo(), meteo('ecmwf_ifs025').catch(() => null)]);
  const res = STATIONS.map((st, i) => ({ st, j: jours(base[i].daily), e: ecmwf ? jours(ecmwf[i].daily) : [] }));

  if (TEST) {
    const lignes = res.filter(r => r.st.prio).map(r => {
      const b = r.j.reduce((a, c) => !a || c.best > a.best ? c : a, null);
      return b ? r.st.n + ' : ' + b.best + '/100 le ' + jour(b.date) + ' (' + b.style + ')' : r.st.n + ' : pas de données';
    });
    await notifier({ titre: 'Neige Sud : alertes activées', message: 'Tout fonctionne. Meilleurs jours prévus :\n' + lignes.join('\n'), priorite: 3, tags: ['white_check_mark'] });
    return;
  }

  const etat = lireEtat(); etat.envoyees ||= {};
  const deja = (k, v) => k in etat.envoyees && !(v != null && v >= Math.max(etat.envoyees[k].v + 10, etat.envoyees[k].v * 1.5));
  const marquer = (k, v) => { etat.envoyees[k] = { t: new Date().toISOString(), v: v ?? null }; };
  const fin = parisDate; // les alertes du jour même ne partent plus après 14 h
  const utile = d => (d.date > fin || parisHeure < 14);
  const exc = [], bon = [], neige = [];

  for (const { st, j, e } of res) {
    const fut = j.filter(utile);
    // 1. Conditions exceptionnelles : toutes les stations
    for (const d of fut) {
      const poudre = d.f48 >= REGLAGES.poudreuseExceptionnelle && (d.sun ?? 0) >= 6 && (d.gust ?? 0) < 45 && d.tmax <= 1;
      if (!(poudre || d.freeride >= REGLAGES.scoreExceptionnel || d.piste >= REGLAGES.scoreExceptionnel + 2)) continue;
      const k = 'exc:' + st.id + ':' + d.date;
      if (deja(k)) continue;
      const ec = e.find(x => x.date === d.date);
      const confirme = !ec || d.f48 < 5 || ec.f48 >= d.f48 * 0.6;
      exc.push({ k, txt: st.n + ', ' + jour(d.date) + ' : ' + notes(d) + ' /100. ' + resume(d) + (confirme ? '' : ' (le modèle ECMWF en annonce moins : à confirmer)') });
      marquer(k);
    }
    if (!st.prio) continue;
    // 2. C'est le moment d'y aller : meilleur jour à venir des stations prioritaires
    const top = fut.filter(d => d.f72 >= REGLAGES.fraisMin).reduce((a, c) => !a || c.best > a.best ? c : a, null);
    if (top && top.best >= REGLAGES.scoreBon && top.f72 >= REGLAGES.fraisMin && !exc.some(x => x.k === 'exc:' + st.id + ':' + top.date) && !('exc:' + st.id + ':' + top.date in etat.envoyees)) {
      const k = 'bon:' + st.id + ':' + top.date;
      if (!deja(k)) { bon.push({ k, txt: st.n + ', ' + jour(top.date) + ' : ' + notes(top) + ' /100. ' + resume(top) }); marquer(k); }
    }
    // 3. Il va neiger : cumul sur les 3 prochains jours
    const win = j.filter(d => d.date >= parisDate).slice(0, 3);
    const tot = win.reduce((a, d) => a + (d.snow || 0), 0);
    if (tot >= REGLAGES.neigeMin) {
      const pic = win.reduce((a, c) => !a || (c.snow || 0) > (a.snow || 0) ? c : a, null);
      const k = 'neige:' + st.id + ':' + (win.find(d => (d.snow || 0) >= 2) || pic).date;
      if (!deja(k, tot)) {
        neige.push({ k, txt: st.n + ' : ' + r0(tot) + ' cm attendus d’ici ' + jour(win[win.length - 1].date) + ', surtout ' + jour(pic.date) + ' (' + r0(pic.snow) + ' cm)' });
        marquer(k, tot);
      }
    }
  }

  const envoyer = [];
  if (exc.length) envoyer.push({ titre: 'Conditions exceptionnelles !', message: exc.map(x => x.txt).join('\n') + '\nHors-piste : lis le bulletin avalanche avant de partir.', priorite: 5, tags: ['rotating_light', 'snowflake'] });
  if (bon.length) envoyer.push({ titre: 'C’est le moment d’y aller', message: bon.map(x => x.txt).join('\n'), priorite: 4, tags: ['ski'] });
  if (neige.length) envoyer.push({ titre: 'Il va neiger', message: neige.map(x => x.txt).join('\n'), priorite: 3, tags: ['snowflake'] });
  for (const n of envoyer) await notifier(n);
  if (!envoyer.length) console.log('Rien de notable aujourd’hui (' + parisDate + ' ' + parisHeure + ' h).');

  // On garde 15 jours d'historique pour ne jamais renvoyer la même alerte
  const limite = Date.now() - 15 * 86400000;
  for (const [k, v] of Object.entries(etat.envoyees)) if (Date.parse(v.t) < limite) delete etat.envoyees[k];
  if (envoyer.length) writeFileSync(ETAT, JSON.stringify(etat, null, 1) + '\n');
}

main().catch(e => { console.error('Erreur :', e.message); process.exit(1); });
