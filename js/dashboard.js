// Dashboard jako komponent: ten sam układ (kafelki, wykresy, łupy, dziennik) w dwóch instancjach,
// "Aktualna sesja" (żywa, dopisywane zdarzenia) i "Historia sesji" (tylko odczyt zapisanych sesji).
(() => {
const { $, fmt, cssVar, settings } = L2GL;
const WINDOWS = [[60000, '1 min'], [120000, '2 min'], [300000, '5 min'], [900000, '15 min'], [3600000, '1 h']];   // okna średniej kroczącej do wyboru przy wykresie
const PERIODS = [['łącznie', Infinity], ['ostatnia godzina', 3600000], ['ostatnie 10 min', 600000]];
const TL_BUCKETS = 300;   // punkty paska linii czasu
const TL_WINDOW = 60000;  // okno średniej kroczącej na pasku (jak wykresy: suma z ostatniej minuty przeliczona na godzinę)
const HOUR = 3600000;
const MARK_MULT = 3;      // znacznik Adeny: kwota co najmniej tyle razy mediana kwot Adeny w sesji
const MARK_MAX = 60;      // najwyżej tyle znaczników na pasku (przy nadmiarze zostają najcenniejsze)
const DEFAULT_WINDOW = 120000;
const SHOT_RX = /soulshot|spiritshot|arrow|bolt/i;   // zużycie liczone do bilansu na potwora (bez mikstur itp.)
const LOG_SHORT = 15;     // zwinięty dziennik: tyle najnowszych wpisów (ukrywanie reszty w css/app.css, .log.collapsed)
const LOG_MAX = 500;      // najwyżej tyle wpisów w dzienniku
// składniki teoretycznego bilansu na zabitego potwora do wyboru w nagłówku wykresu: [klucz, etykieta, spoil, shoty]
const AVG_MODES = [['drop', 'Drop', false, false], ['drop-ss', 'Drop - SS', false, true], ['spoil', 'Drop + Spoil', true, false], ['spoil-ss', 'Drop + Spoil - SS', true, true]];

/** Tworzy instancję dashboardu w kontenerze `root`, który zawiera sklonowany szablon #dashTpl. */
function create(root) {
  const panel = { root, charts: {}, view: { session: null, events: [], live: false }, renderTimer: null, windows: settings.get('chartWindows', {}) };
  panel.q = id => root.querySelector(`[data-id="${id}"]`);
  panel.q('logFilter').addEventListener('change', () => redrawLog(panel));
  panel.q('logMore').addEventListener('click', () => { panel.q('log').classList.toggle('collapsed'); logMore(panel); });
  const modeSel = panel.q('avgMode');
  for (const [key, label] of AVG_MODES) modeSel.append(new Option(label, key));
  modeSel.addEventListener('change', () => { settings.set('monsterAvgMode', modeSel.value); scheduleRender(panel, true); });
  // przyciski w prawym górnym rogu każdego wykresu: rozszerzanie (tylko jeden naraz) i okno wygładzania
  const charts = root.querySelector('.charts');
  for (const sec of charts.querySelectorAll(':scope > section')) {
    const b = document.createElement('button');
    b.className = 'chart-expand'; b.type = 'button'; b.title = 'Rozszerz wykres'; b.textContent = '⤢';
    b.addEventListener('click', () => {
      const was = sec.classList.contains('expanded');
      for (const s of charts.querySelectorAll(':scope > section')) s.classList.remove('expanded');
      if (!was) sec.classList.add('expanded');
      charts.classList.toggle('has-expanded', !was);
      b.title = was ? 'Rozszerz wykres' : 'Zwiń wykres';
      for (const c of Object.values(panel.charts)) c.resize();
    });
    sec.prepend(b);
    const id = sec.querySelector('canvas').dataset.id;
    if (sec.dataset.rolling !== undefined) {
      const sel = document.createElement('select');
      sel.className = 'chart-window'; sel.title = 'Okno średniej kroczącej';
      for (const [ms, label] of WINDOWS) sel.append(new Option(label, ms));
      sel.value = panel.windows[id] || DEFAULT_WINDOW;
      sel.addEventListener('change', () => { panel.windows[id] = +sel.value; settings.set('chartWindows', panel.windows); scheduleRender(panel, true); });
      sec.prepend(sel);
    }
  }
  // pasek linii czasu z ramką zakresu: przeciąganie odświeża widok od razu (z ograniczeniem), puszczenie pełnym renderem
  const tlc = root.querySelector('[data-id=tl]');
  if (tlc && L2GL.timeline) {
    panel.tl = L2GL.timeline.create(tlc, { onChange: final => {
      if (final) { clearTimeout(panel.tlTimer); panel.tlTimer = null; scheduleRender(panel, true); }
      else if (!panel.tlTimer) panel.tlTimer = setTimeout(() => { panel.tlTimer = null; render(panel); }, 80);
    }, onMark: m => L2GL.marks.edit(panel, m.ev) });
    root.querySelector('[data-id=tlReset]').addEventListener('click', () => panel.tl.reset());
    root.querySelector('[data-id=tlMark]').addEventListener('click', () => L2GL.marks.add(panel));
  }
  return panel;
}

async function setView(panel, sessionId, live) {
  // szybkie przełączanie sesji: wynik wolniejszego, wcześniejszego wczytania nie nadpisuje późniejszego
  const token = panel.viewToken = (panel.viewToken || 0) + 1;
  const events = sessionId ? await L2GL.db.eventsOf(sessionId) : [];
  if (token !== panel.viewToken) return;
  events.sort((a, b) => a.ts - b.ts);   // magazyn oddaje w kolejności zapisu; znaczniki zapisują się z czasem kliknięcia
  panel.view.session = sessionId;
  panel.view.live = !!live;
  panel.view.events = events;
  panel.unknownN = -1;
  if (panel.tl) { panel.tl.mode = 'all'; panel.tl.drag = null; }   // nowa sesja w widoku: ramka na całość
  redrawLog(panel);
  scheduleRender(panel, true);
}

/** Dopisuje zdarzenia tylko do żywego widoku; historia nigdy nie dostaje nowych danych. */
function addEvents(panel, events) {
  if (!panel.view.live) return;
  for (const ev of events) { panel.view.events.push(ev); renderEvent(panel, ev); }
  scheduleRender(panel);
}

function scheduleRender(panel, now) {
  if (panel.root.closest('[hidden]')) return;
  if (now) { clearTimeout(panel.renderTimer); panel.renderTimer = null; render(panel); return; }
  if (!panel.renderTimer) panel.renderTimer = setTimeout(() => { panel.renderTimer = null; render(panel); }, 1500);
}

/**
 * Nicki z OCR sprowadzone do najczęstszej pisowni: "Siu", "Sifu" i "Silu" to jeden gracz. Wejście: Map nick -> liczba
 * wystąpień; wyjście: Map nick -> reprezentant. Reprezentantem zostaje najczęstsza pisownia, kolejne dołączają,
 * gdy podobieństwo (Levenshtein) wynosi co najmniej 0.7.
 */
function canonNames(counts) {
  const reps = [], map = new Map();
  for (const [name] of [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))) {
    const rep = reps.find(r => L2GL.lines.sim(r, name) >= 0.7);
    if (rep) map.set(name, rep); else { reps.push(name); map.set(name, name); }
  }
  return map;
}

/** Adres przedmiotu na lineage2wiki.org (kronika C1): identyfikator decyduje, nazwa w adresie jest tylko dla czytelności. */
function wikiUrl(id, name) {
  const slug = (name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  return `https://lineage2wiki.org/c1/item/${id}/${slug ? slug + '/' : ''}`;
}

/** Cena przedmiotu w Adenie: cena shota z ustawień, inaczej cena z bazy gry, inaczej 0 (przedmiot spoza bazy). */
function priceOf(f) {
  if (!f.itemId) return 0;
  const custom = settings.get('shotPrices', {})[f.itemId];
  if (custom !== undefined && custom !== '') return +custom || 0;
  const gd = window.L2_GAMEDATA, it = gd && gd.items[f.itemId];
  return it && it[3] ? +it[3] : 0;
}

function render(panel) {
  const { view, q } = panel, evs = view.events, running = view.live && L2GL.ocr.state.running;
  const start = evs.length ? evs[0].ts : (view.session ? Date.parse(view.session) : 0);
  const end = running ? Date.now() : (evs.length ? evs[evs.length - 1].ts : start);
  const byTarget = new Map(), bySource = new Map(), kills = new Map();
  const samples = { dmg: [], dmgIn: [], exp: [], sp: [], profit: [], profitTeam: [], adena: [], xpPct: [] }; // punkty {ts, v} do średnich kroczących
  // okno statusu (zdarzenia "status" z js/screen.js): stan po każdym odczycie; przyrost XP w % paska poziomu
  // (spadek o ponad 50 punktów to nowy poziom: przyrost 100 + różnica; mniejszy spadek, np. kara za śmierć, nie liczy się)
  const statusPts = [];
  for (const ev of evs) {
    if (ev.type !== 'status' || !ev.fields) continue;
    const f = ev.fields, prev = statusPts[statusPts.length - 1];
    statusPts.push({ ts: ev.ts, ...f });
    if (prev && prev.xp != null && f.xp != null && f.xp !== prev.xp) {
      const d = f.xp - prev.xp, gain = d < -50 ? 100 + d : d;
      if (gain > 0) samples.xpPct.push({ ts: ev.ts, v: gain });
    }
  }
  // zysk: mój (łupy minus shoty) i całej drużyny (mój plus łupy pozostałych; ich kosztów shotów nie widać w czacie)
  const addProfit = (ts, v, mine) => { if (!v) return; if (mine) samples.profit.push({ ts, v }); samples.profitTeam.push({ ts, v }); };
  let lastTarget = null, lastTargetTs = 0;
  // na zabitego potwora: XP z komunikatu zaliczonego jako zabójstwo; bilans = moje łupy od tego zabójstwa do następnego
  // (drop i spoil przychodzą po śmierci) minus shoty zużyte od poprzedniego zabójstwa (walka z tym potworem)
  // tylko shoty i strzały: inne zużywalne (np. mikstury działające po 20 minut) nie dotyczą jednego potwora
  const killXp = new Map(), killLoot = new Map(), killShots = new Map(), targetIds = new Map();
  let lastKilled = null, pendingShots = 0;
  const hitTs = [], critTs = [], killTs = [];   // znaczniki czasu do statystyk okresów
  const shotsPerUse = Math.max(1, parseInt($('shotsPerUse').value, 10) || 1);
  // łupy: właściciel ('' = ja, potem członkowie drużyny) -> przedmiot -> {qty, n, value, itemId}
  const me = (L2GL.messages.opts.playerName || '').trim();
  const whoCounts = new Map();
  for (const ev of evs) if ((ev.type === 'item_party' || ev.type === 'party') && ev.fields && ev.fields.who && ev.fields.who !== me) whoCounts.set(ev.fields.who, (whoCounts.get(ev.fields.who) || 0) + 1);
  const nick = canonNames(whoCounts), nameOf = n => nick.get(n) || n;
  const myAdena = [];   // moja Adena: tyle samo dostaje każdy obecny członek drużyny
  const lootBy = new Map([['', new Map()]]);
  const lootEvents = [];   // własne łupy do znaczników na pasku: {ts, item, qty, value}
  const addLoot = (owner, f, qty) => {
    if (!lootBy.has(owner)) lootBy.set(owner, new Map());
    const m = lootBy.get(owner), key = f.item || '?';
    const l = m.get(key) || { qty: 0, n: 0, value: 0, itemId: f.itemId };
    l.qty += qty; l.n++; l.value += qty * priceOf(f); m.set(key, l);
    return l;
  };
  for (const ev of evs) {
    const f = ev.fields || {};
    if (ev.type === 'dmg_dealt' && f.dmg) {
      samples.dmg.push({ ts: ev.ts, v: f.dmg }); hitTs.push(ev.ts);
      if (f.target) { byTarget.set(f.target, (byTarget.get(f.target) || 0) + f.dmg); lastTarget = f.target; lastTargetTs = ev.ts; if (f.targetId) targetIds.set(f.target, f.targetId); }
    }
    if (ev.type === 'crit') critTs.push(ev.ts);
    if (ev.type === 'dmg_received' && f.dmg) { samples.dmgIn.push({ ts: ev.ts, v: f.dmg }); if (f.src) bySource.set(f.src, (bySource.get(f.src) || 0) + f.dmg); }
    if (ev.type === 'exp') {
      if (f.exp) {
        samples.exp.push({ ts: ev.ts, v: f.exp });
        // Gra nie ogłasza śmierci potwora, ale każdy zabity daje jeden komunikat o XP: zaliczamy go ostatnio bitemu celowi.
        if (lastTarget && ev.ts - lastTargetTs < 15000) {
          kills.set(lastTarget, (kills.get(lastTarget) || 0) + 1); killTs.push(ev.ts);
          killXp.set(lastTarget, (killXp.get(lastTarget) || 0) + f.exp);
          killShots.set(lastTarget, (killShots.get(lastTarget) || 0) + pendingShots); pendingShots = 0;
          lastKilled = lastTarget; lastTarget = null;
        }
      }
      if (f.sp) samples.sp.push({ ts: ev.ts, v: f.sp });
    }
    if (ev.type === 'item') {
      const qty = f.qty || 1;
      if ((f.item || '').toLowerCase() === 'adena') { samples.adena.push({ ts: ev.ts, v: qty }); myAdena.push({ ts: ev.ts, f, qty }); }
      addLoot('', f, qty);
      addProfit(ev.ts, qty * priceOf(f), true);
      lootEvents.push({ ts: ev.ts, item: f.item || '?', itemId: f.itemId, qty, value: qty * priceOf(f) });
      if (lastKilled) killLoot.set(lastKilled, (killLoot.get(lastKilled) || 0) + qty * priceOf(f));
    }
    // Adena innych członków liczy się z mojej (podział po równo), więc ich komunikaty o Adenie tylko potwierdzają członkostwo
    if (ev.type === 'item_party' && f.who && (f.item || '').toLowerCase() !== 'adena') {
      const qty = f.qty || 1; addLoot(nameOf(f.who), f, qty);
      addProfit(ev.ts, qty * priceOf(f), false);
    }
    if (ev.type === 'shot' && f.item) {
      // zużyte shoty: ujemna ilość w łupach, tyle na użycie, ile ustawiono dla broni; koszt obniża zysk
      addLoot('', f, -shotsPerUse);
      addProfit(ev.ts, -shotsPerUse * priceOf(f), true);
      if (SHOT_RX.test(f.item)) pendingShots -= shotsPerUse * priceOf(f);
    }
  }
  // Adena członków drużyny: przy każdej mojej Adenie tyle samo dla każdego, kto był wtedy w drużynie
  const partyIv = L2GL.party.intervals(evs, nameOf, me);
  for (const a of myAdena) for (const n of L2GL.party.membersAt(partyIv, a.ts)) { addLoot(n, a.f, a.qty); addProfit(a.ts, a.qty * priceOf(a.f), false); }
  if (panel === L2GL.dashboard.current && $('sessionDur')) $('sessionDur').textContent = view.session ? fmt.dur(end - start) : '–';   // czas sesji w górnym pasku

  // pasek linii czasu: XP i zysk na godzinę z całej sesji, znaczniki drogich łupów, ramka zakresu
  const span0 = Math.max(end - start, 60000);
  let range = { from: start, to: end };
  if (panel.tl) {
    // średnia krocząca z minuty w TL_BUCKETS punktach, tak jak wykresy niżej (suma z okna przed punktem na godzinę)
    const bucket = (arr) => {
      const s = arr.slice().sort((a, b) => a.ts - b.ts), out = new Array(TL_BUCKETS);
      let lo = 0, hi = 0, sum = 0;
      for (let i = 0; i < TL_BUCKETS; i++) {
        const t = start + (i + 1) / TL_BUCKETS * span0;
        while (hi < s.length && s[hi].ts <= t) { sum += s[hi].v; hi++; }
        while (lo < hi && s[lo].ts <= t - TL_WINDOW) { sum -= s[lo].v; lo++; }
        out[i] = sum / (TL_WINDOW / HOUR);
      }
      return out;
    };
    // znaczniki: każdy przedmiot o wartości sprzedaży (bez questowych) i wyjątkowo duża Adena (kilkukrotność mediany
    // jej kwot); przy nadmiarze zostaje MARK_MAX najcenniejszych
    const isAdena = l => l.item.toLowerCase() === 'adena';
    const values = lootEvents.filter(isAdena).map(l => l.value).filter(v => v > 0).sort((a, b) => a - b);
    const median = values.length ? values[values.length >> 1] : 0, thr = median * MARK_MULT;
    const gd = window.L2_GAMEDATA;
    let marked = lootEvents.filter(l => l.value > 0 && (!isAdena(l) || (values.length > 2 && l.value >= thr)));
    if (marked.length > MARK_MAX) marked = marked.slice().sort((a, b) => b.value - a.value).slice(0, MARK_MAX);
    const markers = marked.map(l => ({ ts: l.ts, icon: l.itemId && gd && gd.items[l.itemId] ? gd.items[l.itemId][4] : null, label: `${new Date(l.ts).toLocaleTimeString('pl-PL')}: ${l.qty > 1 ? l.qty + ' × ' : ''}${l.item} (${fmt.n(l.value)} Adena)` }));
    // własne znaczniki (zdarzenia "mark"); przycisk dodawania tylko w trwającej sesji
    const marks = evs.filter(e => e.type === 'mark').map(e => ({ ts: e.ts, label: (e.fields && e.fields.label) || e.text, color: (e.fields && e.fields.color) || '#e6e6e6', ev: e }));
    q('tlMark').hidden = !running;
    panel.tl.setData({ start, end: start + span0, xp: bucket(samples.exp), profit: bucket(samples.profit), markers, marks });
    range = panel.tl.advance();
    panel.tl.draw();
    const all = panel.tl.isAll();
    q('tlReset').hidden = all; q('pSel').hidden = all;
    q('tlInfo').textContent = all ? 'Zakres: cała sesja' : `Zakres: ${fmt.dur(range.from - start)} – ${fmt.dur(range.to - start)} (${fmt.dur(range.to - range.from)})`;
  }

  // panele okresów: zaznaczenie (gdy ramka nie obejmuje całości), cała sesja, ostatnia godzina, ostatnie 10 minut (od `end`);
  // średnie z faktycznie objętego czasu; w każdym dwie kolumny: średnie (XP/h, zysk/h, % krytyków) i ilości (XP, zysk, zabite potwory)
  const periodCells = (from, to) => {
    const hours = Math.max(to - from, 60000) / 3600000;
    const sum = arr => arr.reduce((s, x) => s + (x.ts >= from && x.ts <= to ? x.v : 0), 0), cnt = arr => arr.reduce((s, t) => s + (t >= from && t <= to ? 1 : 0), 0);
    const e = sum(samples.exp), p = sum(samples.profit), h = cnt(hitTs), c = cnt(critTs);
    // poziom z okna statusu: tempo w % paska na godzinę i czas do następnego poziomu przy tym tempie (od stanu na końcu okresu)
    let pctRate = '–', eta = '–';
    if (statusPts.length) {
      const rate = sum(samples.xpPct) / hours;
      let lastXp = null; for (const s of statusPts) { if (s.ts > to) break; if (s.xp != null) lastXp = s.xp; }
      pctRate = rate.toFixed(rate < 10 ? 2 : 1).replace('.', ',') + '%';
      if (rate > 0 && lastXp != null) { const m = Math.round((100 - lastXp) / rate * 60), hh = Math.floor(m / 60); eta = hh ? `${hh} h ${String(m % 60).padStart(2, "0")} min` : `${m} min`; }
    }
    return [[fmt.n(e / hours), 'XP / h'], [fmt.n(p / hours), 'zysk / h'], [(h ? Math.round(100 * c / h) : 0) + '%', 'krytyków'], [pctRate, 'poziomu / h'],
      [fmt.n(e), 'XP'], [fmt.n(p), 'zysk (Adena)'], [fmt.n(cnt(killTs)), 'zabitych potworów'], [eta, 'do poziomu']];
  };
  const fillPeriod = (id, cells) => { const box = q(id); if (!box) return; box.innerHTML = ''; for (const [v, label] of cells) { const d = document.createElement('div'); d.className = 'stat'; d.innerHTML = '<b></b><span></span>'; d.children[0].textContent = v; d.children[1].textContent = label; box.append(d); } };
  PERIODS.forEach(([, win], i) => {
    fillPeriod('p' + i, periodCells(win === Infinity ? start : Math.max(start, end - win), end));
    // okres dłuższy niż sesja: wartości pokrywają się z całą sesją, panel wyszarzony
    const box = q('p' + i), sec = box && box.closest('.period'); if (sec) sec.classList.toggle('short', win !== Infinity && end - start < win);
  });
  if (panel.tl && !panel.tl.isAll()) fillPeriod('p3', periodCells(range.from, range.to));

  // łupy: moje w lewym panelu, członków drużyny w prawym (każdy z nagłówkiem: nick, okresy w drużynie, wartość)
  const totalOf = m => [...m.values()].reduce((s, l) => s + l.value, 0);
  const mine = lootBy.get('');
  const tb = q('loot').querySelector('tbody'); tb.innerHTML = '';
  lootRows(tb, mine);
  q('lootMineTotal').textContent = fmt.n(totalOf(mine));
  const ptb = q('lootParty').querySelector('tbody'); ptb.innerHTML = '';
  const others = [...lootBy.entries()].filter(([o, m]) => o && m.size).sort((x, y) => totalOf(y[1]) - totalOf(x[1]));
  const clock = t => new Date(t).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' });
  for (const [owner, m] of others) {
    const tr = document.createElement('tr'); tr.className = 'owner';
    tr.innerHTML = '<th colspan="3"></th><th class="num"></th>';
    tr.children[0].textContent = owner; tr.children[1].textContent = fmt.n(totalOf(m));
    const iv = partyIv.get(owner);
    if (iv) tr.title = 'w drużynie: ' + iv.map(([x, y]) => `${clock(x)}–${y === Infinity ? 'nadal' : clock(y)}`).join(', ');
    ptb.append(tr);
    lootRows(ptb, m);
  }
  q('lootPartyTotal').textContent = fmt.n(others.reduce((s, [, m]) => s + totalOf(m), 0));
  q('lootParty').hidden = !others.length; q('lootPartyEmpty').hidden = !!others.length;

  renderUnknown(panel);

  const s = L2GL.ocr.state.stats;
  q('ocrStats').textContent = view.live && s.frames
    ? `Klatek: ${s.frames}, dopasowanych do poprzedniej: ${s.aligned}, niedopasowanych: ${s.unaligned}. Linii przeczytanych OCR: ${s.ocr}` + (s.ocr ? `, średnio ${Math.round(s.ocrMsTotal / s.ocr)} ms na linię, powtórnych odczytów: ${s.retries || 0}, w obserwacji: ${s.rereads || 0} (z obrazu minimum: ${s.minReads || 0}), poprawek wstecz: ${s.revisions || 0}, linii straconych bez odczytu: ${s.lost || 0}.` : '.')
    : '';

  if (typeof Chart === 'undefined') return;
  // Oś czasu co 10 s (dla długich sesji rzadziej); wartość w punkcie t = suma z okna przed t podzielona przez
  // długość okna w godzinach, czyli tempo na godzinę z ostatniej minuty, 2, 5, 15 minut albo godziny (wybór przy wykresie).
  // zakres osi czasu z ramki paska (domyślnie cała sesja); podpisy liczone od początku sesji
  const cFrom = range.from, span = Math.max(range.to - cFrom, 60000);
  const step = Math.max(10000, Math.ceil(span / 600000) * 1000);
  const points = [];
  for (let t = cFrom; t < cFrom + span; t += step) points.push(t);
  points.push(cFrom + span);
  const labels = points.map(t => fmt.dur(t - start));
  const windowOf = id => panel.windows[id] || DEFAULT_WINDOW;
  const rolling = (key, win) => {
    const arr = samples[key].slice().sort((a, b) => a.ts - b.ts);
    let lo = 0, hi = 0, sum = 0;
    return points.map(t => {
      while (hi < arr.length && arr[hi].ts <= t) { sum += arr[hi].v; hi++; }
      while (lo < hi && arr[lo].ts <= t - win) { sum -= arr[lo].v; lo++; }
      return Math.round(sum / (win / HOUR));
    });
  };
  const ink = cssVar('--axis'), grid = cssVar('--grid'), s1 = cssVar('--s1'), s2 = cssVar('--s2'), s3 = cssVar('--s3'), s4 = cssVar('--s4'), ok = cssVar('--ok'), xp = cssVar('--xp');   // XP zawsze fioletowe (wykres i pasek)
  const axis = extra => ({ ticks: { color: ink }, grid: { color: grid }, ...extra });
  const base = { responsive: true, maintainAspectRatio: false, animation: false, interaction: { mode: 'index', intersect: false },
    scales: { x: { ticks: { color: ink, maxTicksLimit: 12 }, grid: { color: grid } }, y: axis({ beginAtZero: true }) },
    plugins: { legend: { labels: { color: ink, boxWidth: 12 } } } };
  const line = color => ({ borderColor: color, backgroundColor: color, borderWidth: 2, pointRadius: 0, pointHoverRadius: 5, tension: .2 });
  // XP i SP na jednym wykresie: skala XP po lewej, SP po prawej
  const dual = { ...base, scales: { x: base.scales.x, y: axis({ beginAtZero: true, position: 'left', title: { display: true, text: 'XP', color: ink } }), y1: axis({ beginAtZero: true, position: 'right', title: { display: true, text: 'SP', color: ink }, grid: { drawOnChartArea: false } }) } };
  const wXp = windowOf('chExpSp');
  upsert(panel, 'chExpSp', 'line', labels, [{ label: 'XP', data: rolling('exp', wXp), yAxisID: 'y', ...line(xp) }, { label: 'SP', data: rolling('sp', wXp), yAxisID: 'y1', ...line(s4) }], dual);
  const wDmg = windowOf('chDmg');
  upsert(panel, 'chDmg', 'line', labels, [{ label: 'zadane', data: rolling('dmg', wDmg), ...line(s1) }, { label: 'otrzymane', data: rolling('dmgIn', wDmg), ...line(s2) }], base);
  // zysk może być ujemny (koszt shotów), więc oś bez przymusu zera, ale z zerem w zasięgu
  const profitOpts = { ...base, scales: { x: base.scales.x, y: axis({ beginAtZero: false, suggestedMin: 0, suggestedMax: 0 }) } };
  const wProfit = windowOf('chProfit');
  upsert(panel, 'chProfit', 'line', labels, [{ label: 'mój zysk', data: rolling('profit', wProfit), ...line(ok) }, { label: 'sama Adena', data: rolling('adena', wProfit), ...line(s4) }, { label: 'cała drużyna', data: rolling('profitTeam', wProfit), ...line(s2) }], profitOpts);
  // Okno statusu: HP i MP w % maksimum oraz XP w % poziomu, wartość w punkcie = ostatni odczyt przed nim (schodki)
  q('chStatus').closest('section').hidden = !statusPts.length;
  if (statusPts.length) {
    const at = [];
    let k = -1;
    for (const t of points) { while (k + 1 < statusPts.length && statusPts[k + 1].ts <= t) k++; at.push(k < 0 ? null : statusPts[k]); }
    const pct = (s, v, max) => s && s[v] != null && s[max] ? Math.round(1000 * s[v] / s[max]) / 10 : null;
    const stepLine = color => ({ ...line(color), stepped: true, tension: 0, spanGaps: true });
    const statusOpts = { ...base, scales: { x: base.scales.x, y: axis({ min: 0, max: 100, ticks: { color: ink, callback: v => v + '%' } }) },
      plugins: { ...base.plugins, tooltip: { callbacks: { label: c => {
        const s = at[c.dataIndex]; if (!s) return '';
        if (c.datasetIndex === 0) return `HP: ${s.hp}/${s.hpMax} (${c.raw}%)`;
        if (c.datasetIndex === 1) return `MP: ${s.mp}/${s.mpMax} (${c.raw}%)`;
        return `XP: ${String(s.xp).replace('.', ',')}% poziomu`;
      } } } } };
    upsert(panel, 'chStatus', 'line', labels, [
      { label: 'HP', data: at.map(s => pct(s, 'hp', 'hpMax')), ...stepLine(cssVar('--bad')) },
      { label: 'MP', data: at.map(s => pct(s, 'mp', 'mpMax')), ...stepLine(s1) },
      { label: 'XP (poziomu)', data: at.map(s => s && s.xp != null ? s.xp : null), ...stepLine(xp) },
    ], statusOpts);
  }
  // Obrażenia wg potwora na jednym wykresie: od środka w prawo zadane, w lewo otrzymane (wartości ujemne, podpisy bez znaku).
  const names = [...new Set([...byTarget.keys(), ...bySource.keys()])]
    .sort((a, b) => ((byTarget.get(b) || 0) + (bySource.get(b) || 0)) - ((byTarget.get(a) || 0) + (bySource.get(a) || 0))).slice(0, 8);
  const dealt = names.map(n => byTarget.get(n) || 0), received = names.map(n => -(bySource.get(n) || 0));
  const extent = Math.max(1, ...dealt, ...received.map(v => -v));
  const abs = v => fmt.n(Math.abs(v));
  const butterfly = { ...base, indexAxis: 'y', interaction: { mode: 'index', axis: 'y', intersect: false },
    scales: { x: axis({ stacked: true, min: -extent, max: extent, ticks: { color: ink, precision: 0, callback: v => abs(v) } }), y: { stacked: true, ticks: { color: ink }, grid: { display: false } } },
    plugins: { legend: { labels: { color: ink, boxWidth: 12 } }, tooltip: { callbacks: { label: c => `${c.dataset.label}: ${abs(c.raw)}` } } } };
  const targetLabel = name => kills.get(name) ? `${name} x${kills.get(name)}` : name;
  upsert(panel, 'chMonsters', 'bar', names.map(targetLabel), [
    { label: 'zadane', data: dealt, backgroundColor: s1, borderRadius: 3, borderSkipped: 'left' },
    { label: 'otrzymane', data: received, backgroundColor: s2, borderRadius: 3, borderSkipped: 'right' },
  ], butterfly);

  // Średnio na zabitego potwora: XP (oś dolna) i bilans w Adenie (oś górna, może być ujemny: shoty droższe od łupu).
  // Obok wartości z sesji teoretyczna średnia z tabel gry (pusty słupek z przerywanym, ciemniejszym konturem w tym samym
  // miejscu, więc dłuższy z dwóch wystaje jak przedłużenie krótszego, a krótszy widać na tle pełnego). Zero obu osi w tym samym miejscu.
  const killed = [...kills.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([n]) => n);
  const per = (m, n) => Math.round((m.get(n) || 0) / kills.get(n));
  const avgXp = killed.map(n => per(killXp, n));
  const avgShots = killed.map(n => per(killShots, n));
  const avgBal = killed.map((n, i) => per(killLoot, n) + avgShots[i]);
  // składniki teoretycznego bilansu z listy w nagłówku; bez zapisanego wyboru: ze spoilem, gdy gracz w tej sesji spoiluje
  // (sweeper udany lub nie, przedmiot ze sweepera albo użycie Spoil/Sweeper)
  let mode = AVG_MODES.find(m => m[0] === settings.get('monsterAvgMode', ''));
  if (!mode) {
    const spoiling = evs.some(e => e.type === 'sweep_fail' || (e.type === 'item' && e.fields && e.fields.spoil)
      || (e.type === 'skill' && e.fields && /^(spoil|sweeper)\b/i.test(e.fields.skill || '')));
    mode = AVG_MODES.find(m => m[0] === (spoiling ? 'spoil-ss' : 'drop-ss'));
  }
  panel.q('avgMode').value = mode[0];
  const [, , withSpoil, withShots] = mode;
  const theo = killed.map(n => theoryOf(targetIds.get(n)));
  const thXp = theo.map(t => t ? t.exp : null);
  // łup prosto z bazy; przy "- SS" minus średni koszt shotów na zabicie z sesji (bazy shotów nie ma)
  const thBal = theo.map((t, i) => t ? t.drop + (withSpoil ? t.spoil : 0) + (withShots ? avgShots[i] : 0) : null);
  const nums = arr => arr.filter(v => v !== null);
  const xMax = Math.max(1, ...avgXp, ...nums(thXp));
  const bals = [...avgBal, ...nums(thBal)], bPos = Math.max(0, ...bals), bNeg = Math.max(0, ...bals.map(v => -v));
  const frac = bNeg ? Math.min(0.5, bNeg / (bNeg + bPos)) : 0;   // część osi na lewo od zera (najwyżej połowa)
  const bMax = frac ? Math.max(bPos, bNeg * (1 - frac) / frac) : Math.max(1, bPos), bMin = -bMax * frac / (1 - frac);
  const hideNeg = v => v < 0 ? '' : fmt.n(v), bad = cssVar('--bad');
  const avgOpts = { ...base, indexAxis: 'y', interaction: { mode: 'index', axis: 'y', intersect: false },
    scales: {
      // stacked: false na osiach wartości, bo pary słupków (sesja, tabele) mają wspólne `stack`, żeby leżały jeden na drugim
      x: axis({ stacked: false, min: -xMax * frac / (1 - frac), max: xMax, ticks: { color: ink, callback: hideNeg }, title: { display: true, text: 'XP', color: ink } }),
      x1: axis({ stacked: false, position: 'top', min: bMin, max: bMax, ticks: { color: ink, callback: v => fmt.n(v) }, title: { display: true, text: 'bilans (Adena)', color: ink }, grid: { drawOnChartArea: false } }),
      y: { ticks: { color: ink }, grid: { display: false } } },
    plugins: {
      legend: { labels: { color: ink, boxWidth: 12, generateLabels: chart => Chart.defaults.plugins.legend.labels.generateLabels(chart).map(l => {
        const d = chart.data.datasets[l.datasetIndex];
        return d.dashed ? { ...l, fillStyle: 'transparent', strokeStyle: d.dashed, lineWidth: 1.5, lineDash: [4, 3] } : l;
      }) } },
      tooltip: { multiKeyBackground: 'transparent', callbacks: {
        label: c => c.raw === null ? `${c.dataset.label}: brak w bazie` : `${c.dataset.label}: ${fmt.n(c.raw)}`,
        // rozbicie bilansu: z czego się składa wartość z sesji i teoretyczna
        afterBody: items => {
          const i = items.length ? items[0].dataIndex : -1, t = theo[i];
          if (i < 0) return [];
          const shots = avgShots[i] ? ` − shoty ${fmt.n(-avgShots[i])}` : '';
          const out = ['', `bilans z sesji: łup ${fmt.n(avgBal[i] - avgShots[i])}${shots}`];
          if (t) out.push(`teoretyczny (łup z bazy${withShots ? ', shoty z sesji' : ''}): drop ${fmt.n(t.drop)}`
            + (withSpoil ? ` + spoil ${fmt.n(t.spoil)}` : '') + (withShots ? shots : ''));
          return out;
        },
        // w dymku teoretyczna średnia też jako pusty kwadrat z przerywanym konturem
        labelColor: c => { const d = c.dataset, col = d.dashed ? (d.dashedColors && d.dashedColors[c.dataIndex]) || d.dashed : null;
          const bg = Array.isArray(d.backgroundColor) ? d.backgroundColor[c.dataIndex] : d.backgroundColor;
          return col ? { borderColor: col, backgroundColor: 'transparent', borderWidth: 1.5, borderDash: [3, 2] } : { borderColor: bg, backgroundColor: bg }; } } } } };
  upsert(panel, 'chMonsterAvg', 'bar', killed.map(targetLabel), [
    { label: 'XP na zabitego', data: avgXp, xAxisID: 'x', stack: 'xp', backgroundColor: xp, borderRadius: 3 },
    { label: 'XP, teoretyczna średnia', data: thXp, xAxisID: 'x', stack: 'xp', backgroundColor: 'transparent', borderWidth: 0, dashed: darken(xp) },
    { label: 'bilans na zabitego', data: avgBal, xAxisID: 'x1', stack: 'bal', backgroundColor: avgBal.map(v => v < 0 ? bad : ok), borderRadius: 3 },
    { label: 'bilans, teoretyczna średnia', data: thBal, xAxisID: 'x1', stack: 'bal', backgroundColor: 'transparent', borderWidth: 0, dashed: darken(ok), dashedColors: thBal.map(v => darken(v < 0 ? bad : ok)) },
  ], avgOpts);
}

/** Wiersze tabeli łupów jednego właściciela: ikona, nazwa z odnośnikiem do wiki, miejsce w kategorii, ilość, razy, wartość. */
function lootRows(tb, m) {
  // najpierw przedmioty z bazy (wg ilości), na końcu te spoza bazy (bez identyfikatora i ceny)
  for (const [item, l] of [...m.entries()].sort((a, b) => (!!b[1].itemId - !!a[1].itemId) || b[1].qty - a[1].qty)) {
    const tr = document.createElement('tr');
    tr.innerHTML = `<td></td><td class="num">${fmt.n(l.qty)}</td><td class="num">${l.n}</td><td class="num">${fmt.n(l.value)}</td>`;
    const icon = l.itemId && window.L2_GAMEDATA && window.L2_GAMEDATA.items[l.itemId] && window.L2_GAMEDATA.items[l.itemId][4];
    if (icon) { const im = new Image(); im.className = 'icon'; im.src = `img/items/${icon}.png`; im.alt = ''; im.onerror = () => im.remove(); tr.firstChild.append(im); }
    if (l.itemId) { const a = document.createElement('a'); a.href = wikiUrl(l.itemId, item); a.target = '_blank'; a.rel = 'noopener'; a.textContent = item; tr.firstChild.append(a); }
    else tr.firstChild.append(item);
    // miejsce w kategorii: plakietka klasy i rząd diamencików (po jednym na przedmiot w kategorii, od najlepszego), własny podświetlony;
    // receptura albo kluczowy składnik pokazuje kategorię swojego produktu
    const gd = window.L2_GAMEDATA, target = l.itemId && gd && gd.made && gd.made[l.itemId] || l.itemId;
    const rk = target && gd && gd.items[target] && gd.items[target][5], members = rk && gd.cats && gd.cats[rk[2]];
    if (members) {
      const grade = gd.items[target][2] || 'NG', weapon = members[0].length === 3;
      const via = target !== l.itemId ? `${/^Recipe/.test(item) ? 'receptura na' : 'składnik na'}: ${gd.items[target][0]}; ` : '';
      const tag = document.createElement('span'); tag.className = `grade g-${grade}`; tag.textContent = grade;
      tag.title = `${via}${rk[0]}. miejsce wśród ${rk[1]} w kategorii: ${rk[2]} (${weapon ? 'według P.Atk' : 'według ceny sklepowej; wiki nie podaje obrony'})`;
      const dots = document.createElement('span'); dots.className = 'dots';
      // diamenciki od najtańszego do najdroższego (przy tej samej cenie od słabszego)
      const price = m => (gd.items[m[0]] && gd.items[m[0]][3]) || 0;
      for (const m of [...members].sort((a, b) => price(a) - price(b) || (a[1] || 0) - (b[1] || 0))) {
        const d = document.createElement('i'); d.className = 'dot' + (m[0] === target ? ' me' : '');
        const it = gd.items[m[0]];
        d.title = it ? `${it[0]}: ${weapon ? `P.Atk ${m[1]}, M.Atk ${m[2]}, cena ${fmt.n(it[3])}` : `cena ${fmt.n(m[1])}`}` : '';
        dots.append(d);
      }
      tr.firstChild.append(' ', tag, ' ', dots);
    }
    tb.append(tr);
  }
}

/** Ciemniejszy odcień koloru #rrggbb (kontur teoretycznej średniej musi być widoczny także na tle pełnego słupka). */
function darken(hex, k = 0.55) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return hex;
  const n = parseInt(m[1], 16), c = sh => Math.round(((n >> sh) & 255) * k);
  return `rgb(${c(16)}, ${c(8)}, ${c(0)})`;
}

/**
 * Teoretyczna średnia potwora z bazy gry (gamedata.js): XP z tabeli potworów i oczekiwana wartość łupu na zabicie
 * (szansa × średnia ilość × cena sklepowa) z dropu i ze spoilu. Bez kosztów, kar za różnicę poziomów i mnożników serwera.
 */
function theoryOf(id) {
  const gd = window.L2_GAMEDATA, mon = id && gd && gd.monsters[id];
  if (!mon) return null;
  // wartości policzone raz przy budowie bazy (data/build_gamedata.py): pola 7 i 8 potwora
  return { exp: mon[3], drop: mon[7] || 0, spoil: mon[8] || 0 };
}

// Przerywany kontur słupków zbiorów z polem `dashed` (kolor; `dashedColors` dla każdego słupka osobno). Chart.js nie
// rysuje przerywanych krawędzi słupków, więc słupek jest przezroczysty, a kontur dorysowuje ta wtyczka.
const dashedBars = { id: 'dashedBars', afterDatasetsDraw(chart) {
  const { ctx, chartArea: a } = chart;
  chart.data.datasets.forEach((d, i) => {
    if (!d.dashed || !chart.isDatasetVisible(i)) return;
    ctx.save(); ctx.beginPath(); ctx.rect(a.left, a.top, a.right - a.left, a.bottom - a.top); ctx.clip();
    ctx.setLineDash([4, 3]); ctx.lineWidth = 1.5;
    chart.getDatasetMeta(i).data.forEach((el, k) => {
      if (d.data[k] === null || d.data[k] === undefined) return;
      const { x, y, base, height, width, horizontal } = el.getProps(['x', 'y', 'base', 'height', 'width', 'horizontal'], true);
      ctx.strokeStyle = (d.dashedColors && d.dashedColors[k]) || d.dashed;
      if (horizontal) ctx.strokeRect(Math.min(x, base), y - height / 2, Math.abs(x - base), height);
      else ctx.strokeRect(x - width / 2, Math.min(y, base), width, Math.abs(y - base));
    });
    ctx.restore();
  });
} };
if (typeof Chart !== 'undefined') Chart.register(dashedBars);

function upsert(panel, id, type, labels, datasets, options) {
  const c = panel.charts[id];
  if (c && c.config.type === type) {
    c.data.labels = labels;
    datasets.forEach((d, i) => { if (c.data.datasets[i]) Object.assign(c.data.datasets[i], d); else c.data.datasets.push(d); });
    c.data.datasets.length = datasets.length; c.options = options; c.update('none');
  } else {
    if (c) c.destroy();
    panel.charts[id] = new Chart(panel.q(id), { type, data: { labels, datasets }, options });
  }
}

/** Panel nierozpoznanych: zdarzenia bez typu albo z zastrzeżeniem (powód w polach), od najnowszych, z miniaturą linii. */
function renderUnknown(panel) {
  const list = panel.view.events.filter(L2GL.isUnknown);
  panel.q('unknownCount').textContent = list.length;
  if (panel.unknownN === list.length) return;
  panel.unknownN = list.length;
  const tb = panel.q('unknown').querySelector('tbody'), labels = L2GL.ocr.REASON_LABEL;
  tb.innerHTML = '';
  for (const ev of list.slice(-100).reverse()) {
    const f = ev.fields || {}, tr = document.createElement('tr');
    const why = (labels[f.reason] || f.reason || '') + (f.wouldBe ? ` (byłoby: ${f.wouldBe})` : '') + (f.ocr !== undefined ? `, OCR ${f.ocr}` : '');
    tr.innerHTML = '<td class="t"></td><td></td><td></td><td class="txt"></td>';
    tr.children[0].textContent = new Date(ev.ts).toLocaleTimeString('pl-PL');
    if (ev.thumb) { const im = new Image(); im.src = ev.thumb; im.alt = ''; tr.children[1].append(im); }
    tr.children[2].textContent = why;
    tr.children[3].textContent = ev.text;
    tb.append(tr);
  }
}

/** Pola zdarzenia w dzienniku: bez id szablonu, identyfikatorów z bazy i pewności OCR; pewność szablonu tylko, gdy dopasowanie nie było dokładne. */
function fmtFields(f) {
  return Object.entries(f).filter(([k, v]) => !['id', 'ocr', 'color', 'wouldBe', 'badField', 'rev', 'reads'].includes(k) && !/Id$/.test(k) && (k !== 'conf' || v < 0.95)).map(([k, v]) => k === 'conf' ? `~${v}` : `${k}=${v}`).join(' ');
}
const rows = new WeakMap();   // zdarzenie -> jego wiersz dziennika (do poprawek wstecz)
function fillRow(el, ev) {
  const t = new Date(ev.ts), f = ev.fields || {};
  const idTag = f.id !== undefined ? ` <span class="t">#${f.id}</span>` : '';
  const rev = f.rev ? ` <span class="t rev" title="poprawione wstecz (${f.rev}. poprawka, ${f.reads} odczytów linii)">↻${f.rev}</span>` : '';
  el.innerHTML = `<span class="t">${t.toLocaleTimeString('pl-PL')}.${String(t.getMilliseconds()).padStart(3, '0')}</span><span class="k ${ev.type}">${ev.type}${idTag}${rev}</span><span><span class="f"></span> <span class="txt"></span></span>`;
  el.querySelector('.f').textContent = fmtFields(f);
  el.querySelector('.txt').textContent = ev.text;
}
/** Czy wpis pasuje do filtra dziennika; odczyty okna statusu (co sekundę przy zmianie) tylko po wybraniu ich w filtrze. */
function logShows(panel, ev) {
  const filter = panel.q('logFilter').value;
  if (!filter) return ev.type !== 'status';
  return filter === 'other' ? L2GL.isUnknown(ev) : ev.type === filter;   // "nierozpoznane" jak panel Nierozpoznane
}
function renderEvent(panel, ev) {
  if (!logShows(panel, ev)) return;
  const el = document.createElement('div'); el.className = 'ev'; el._ev = ev;
  fillRow(el, ev); rows.set(ev, el);
  const log = panel.q('log'); log.prepend(el);
  while (log.childElementCount > LOG_MAX) { rows.delete(log.lastChild._ev); log.lastChild.remove(); }
  if (!panel.logBatch) logMore(panel);
}
/** Przycisk pod dziennikiem: rozwinięcie starszych wpisów (z ich liczbą) albo zwinięcie do najnowszych. */
function logMore(panel) {
  const log = panel.q('log'), b = panel.q('logMore'), rest = log.childElementCount - LOG_SHORT;
  b.hidden = rest <= 0;
  b.textContent = log.classList.contains('collapsed') ? `pokaż starsze (${rest})` : `zwiń do ${LOG_SHORT} najnowszych`;
}
/** Zdarzenia poprawione wstecz (te same obiekty, zmieniona treść): odświeżenie wierszy dziennika i przeliczenie widoku. */
function updateEvents(panel, events) {
  if (!panel.view.live) return;
  for (const ev of events) { const el = rows.get(ev); if (el) fillRow(el, ev); }
  panel.unknownN = -1;   // panel nierozpoznanych odświeża się także, gdy liczba pozycji się nie zmieniła
  scheduleRender(panel);
}
function redrawLog(panel) {
  for (const el of panel.q('log').children) rows.delete(el._ev);
  panel.q('log').innerHTML = '';
  panel.logBatch = true;
  for (const ev of panel.view.events.filter(e => logShows(panel, e)).slice(-LOG_MAX)) renderEvent(panel, ev);
  panel.logBatch = false; logMore(panel);
}

L2GL.dashboard = { create, setView, addEvents, updateEvents, scheduleRender, render, redrawLog, priceOf, canonNames, wikiUrl };
})();
