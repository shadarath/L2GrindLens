// Lokalizacja gracza: z mieszanki spotkanych potworów (terytoria odrodzenia z bazy, gamedata.js: terr, spawns)
// i z napisu "Region: ..." w oknie mapy (js/screen.js). Nazwy stref spoza okna mapy nie ma w bazie: strefa odczytana
// z mapy zapamiętuje się razem z oszacowanym miejscem, a dalej oszacowanie podaje kierunek od najbliższego miasta.
(() => {
const { settings } = L2GL;
const gd = () => window.L2_GAMEDATA;
const WINDOW_MS = 10 * 60000;   // potwory spotkane w ostatnich 10 minutach
const TAU_MS = 5 * 60000;       // waga spotkania maleje e-krotnie co tyle ms
const DEDUP_MS = 20000;         // ten sam potwór częściej niż co tyle ms liczy się raz
const SIGMA = 3000;             // skala odległości (jednostki świata) przy zgodności terytoriów różnych potworów
const NEAR = 1.5 * SIGMA;       // terytoria w tej odległości (od brzegu) od oszacowania to "okolica"
const REGION_NEAR = 8000;       // zapamiętana strefa z mapy pasuje do oszacowania w tej odległości

// Miasta i wioski (punkty teleportu, współrzędne świata L2J; y rośnie na południe), do opisu kierunku.
const TOWNS = [
  ['Talking Island Village', -84318, 244579], ['Elven Village', 46934, 51467], ['Dark Elven Village', 9745, 15606],
  ['Orc Village', -44836, -112524], ['Dwarven Village', 115113, -178212], ['Gludin Village', -80826, 149775],
  ['Gludio', -12672, 122776], ['Dion', 15670, 142983], ['Floran Village', 17144, 170156], ['Giran', 83400, 147943],
  ['Heine', 111409, 219364], ['Oren', 82956, 53162], ['Hunters Village', 116819, 76994], ['Aden', 146331, 25762],
];
const DIRS = ['na wschód', 'na południowy wschód', 'na południe', 'na południowy zachód', 'na zachód', 'na północny zachód', 'na północ', 'na północny wschód'];

// nazwa potwora (małe litery) -> identyfikatory: ta sama nazwa bywa pod kilkoma numerami (np. Bearded Keltir)
let byName = null;
function idsOf(name) {
  if (!byName) {
    byName = new Map();
    for (const [id, m] of Object.entries(gd().monsters)) { const k = m[0].toLowerCase(); if (!byName.has(k)) byName.set(k, []); byName.get(k).push(id); }
  }
  return byName.get(String(name).toLowerCase()) || [];
}
/** Terytoria potwora o tej nazwie: [{x, y, r, n}] ze wszystkich jego numerów. */
function terrOf(name) {
  const g = gd(), out = [];
  for (const id of idsOf(name)) for (const [t, n] of g.spawns[id] || []) { const [x, y, r] = g.terr[t]; out.push({ x, y, r, n }); }
  return out;
}

const seen = new Map();   // nazwa -> [ts, ...]
const state = { region: null, regionTs: 0, est: null, onChange: null };
const regions = settings.get('mapRegions', {}) || {};   // nazwa strefy -> {x, y, n}

/** Spotkanie potwora (cel, obrażenia z czatu, napis nad głową): nazwa z bazy potworów. */
function observe(name, ts = Date.now()) {
  if (!name || !terrOf(name).length) return;
  const list = seen.get(name) || [];
  if (list.length && ts - list[list.length - 1] < DEDUP_MS) return;
  list.push(ts); seen.set(name, list);
}
/** Zdarzenia z czatu: cele obrażeń i ich źródła. */
function onEvents(events) {
  for (const ev of events) {
    const f = ev.fields || {};
    if (ev.type === 'dmg_dealt' && f.targetId) observe(f.target, ev.ts);
    if (ev.type === 'dmg_received' && f.srcId) observe(f.src, ev.ts);
  }
}

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
/**
 * Oszacowanie: kandydaci to terytoria spotkanych potworów; wynik kandydata to suma wag potworów, z których każdy
 * dokłada exp(-d²/2σ²) dla swojego najbliższego terytorium (d od brzegu terytorium). Najlepszy kandydat: miejsce
 * = średnia środków tych najbliższych terytoriów (ważona), pewność = wynik / suma wag.
 */
function estimate(now = Date.now()) {
  const mons = [];
  for (const [name, list] of seen) {
    const recent = list.filter(t => now - t < WINDOW_MS);
    if (recent.length !== list.length) { if (recent.length) seen.set(name, recent); else { seen.delete(name); continue; } }
    const w = recent.reduce((s, t) => s + Math.exp(-(now - t) / TAU_MS), 0);
    mons.push({ name, w, terr: terrOf(name) });
  }
  if (!mons.length) return null;
  const total = mons.reduce((s, m) => s + m.w, 0);
  const near = (m, p) => { let best = null, k = 0; for (const t of m.terr) { const d = Math.max(0, dist(t, p) - t.r), v = Math.exp(-d * d / (2 * SIGMA * SIGMA)); if (v > k) { k = v; best = t; } } return { t: best, k }; };
  const scored = [];
  for (const m of mons) for (const c of m.terr) {
    let s = 0; for (const o of mons) s += o.w * near(o, c).k;
    scored.push({ c, s });
  }
  scored.sort((a, b) => b.s - a.s);
  const top = scored[0];
  let sx = 0, sy = 0, sw = 0;
  const fits = [];
  for (const m of mons) { const { t, k } = near(m, top.c); if (k > 0.3) { sx += m.w * k * t.x; sy += m.w * k * t.y; sw += m.w * k; fits.push(m.name); } }
  const p = { x: Math.round(sx / sw), y: Math.round(sy / sw) };
  // druga, odległa możliwość (ta sama mieszanka w innym łowisku)
  const alt = scored.find(e => dist(e.c, p) > 25000 && e.s >= 0.8 * top.s);
  // jeden rodzaj potwora albo ta sama mieszanka w innym łowisku: miejsce niepewne
  const conf = top.s / total * (mons.length < 2 ? 0.5 : 1) * (alt ? 0.6 : 1);
  return { ...p, conf, monsters: mons.map(m => m.name), fits, alt: alt ? { x: alt.c.x, y: alt.c.y } : null };
}

/** Opis miejsca: zapamiętana strefa z okna mapy albo kierunek i odległość od najbliższego miasta. */
function describe(p) {
  if (!p) return '';
  let best = null;
  for (const [name, r] of Object.entries(regions)) { const d = dist(r, p); if (d < REGION_NEAR && (!best || d < best.d)) best = { name, d }; }
  const town = TOWNS.map(([name, x, y]) => ({ name, x, y, d: Math.hypot(p.x - x, p.y - y) })).sort((a, b) => a.d - b.d)[0];
  const ang = Math.atan2(p.y - town.y, p.x - town.x), dir = DIRS[((Math.round(ang / (Math.PI / 4)) % 8) + 8) % 8];
  const rel = town.d < 3000 ? `przy ${town.name}` : `${Math.round(town.d / 1000)} tys. jednostek ${dir} od ${town.name}`;
  return best ? `${best.name} (${rel})` : rel;
}

/** Potwory z terytoriami w okolicy oszacowania: [{name, level, aggressive, n}], agresywne i silniejsze najpierw. */
function nearbyMonsters(p, limit = 14) {
  if (!p) return [];
  const g = gd(), out = new Map();
  for (const [id, list] of Object.entries(g.spawns)) {
    const m = g.monsters[id]; if (!m) continue;
    let n = 0; for (const [t, cnt] of list) { const [x, y, r] = g.terr[t]; if (Math.hypot(x - p.x, y - p.y) - r < NEAR) n += cnt; }
    if (!n) continue;
    const k = m[0].toLowerCase(), prev = out.get(k);
    if (prev) prev.n += n; else out.set(k, { name: m[0], level: m[1], aggressive: !!m[5], n, boss: +id >= 25000 && +id < 26000 });
  }
  return [...out.values()]
    .sort((a, b) => (b.aggressive - a.aggressive) || (b.level - a.level)).slice(0, limit);
}

/** Napis z okna mapy: aktualna strefa; zapamiętuje jej położenie z bieżącego oszacowania (gdy pewne). */
function setRegion(name, ts = Date.now()) {
  if (!name) return;
  const changed = name !== state.region;
  state.region = name; state.regionTs = ts;
  const e = state.est || estimate(ts);
  if (e && e.conf >= 0.6) {
    const r = regions[name] || { x: e.x, y: e.y, n: 0 };
    r.x = Math.round((r.x * r.n + e.x) / (r.n + 1)); r.y = Math.round((r.y * r.n + e.y) / (r.n + 1)); r.n = Math.min(r.n + 1, 20);
    regions[name] = r; settings.set('mapRegions', regions);
  }
  if (changed && state.onChange) state.onChange();
}

function update() { state.est = estimate(); return state.est; }

L2GL.location = { state, observe, onEvents, estimate, update, describe, nearbyMonsters, setRegion, terrOf, TOWNS };
})();
