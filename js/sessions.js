// Historia sesji: podsumowanie każdej sesji (XP, bilans, zabite), lista sesji z własnymi nazwami i okienko
// nadania nazwy po zatrzymaniu nasłuchu. Podsumowanie liczy się raz z zdarzeń sesji i zostaje zapisane w rekordzie
// sesji (summary); liczy się od nowa, gdy zmieni się liczba zdarzeń albo ceny shotów w ustawieniach.
(() => {
const { $, fmt, settings } = L2GL;
const SUMMARY_V = 1;
const HOUR = 3600000;

/** Klucz cen, od których zależy bilans: przy zmianie ustawień podsumowania liczą się od nowa. */
const priceKey = () => JSON.stringify([settings.get('shotPrices', {}), $('shotsPerUse') ? +$('shotsPerUse').value || 1 : 1]);

/**
 * Podsumowanie zdarzeń sesji: XP, SP, bilans (moje łupy po cenach sklepowych minus zużyte shoty, jak "mój zysk" na
 * wykresie), sama Adena, zabite potwory (komunikat o XP do 15 s po trafieniu, jak w panelach sesji) i czas od
 * pierwszego do ostatniego zdarzenia.
 */
function summarize(events) {
  const priceOf = L2GL.dashboard.priceOf, shotsPerUse = Math.max(1, parseInt($('shotsPerUse').value, 10) || 1);
  let exp = 0, sp = 0, profit = 0, adena = 0, kills = 0, lastHit = 0, hasTarget = false;
  for (const ev of events) {
    const f = ev.fields || {};
    if (ev.type === 'dmg_dealt' && f.dmg && f.target) { hasTarget = true; lastHit = ev.ts; }
    else if (ev.type === 'exp') {
      if (f.exp) { exp += f.exp; if (hasTarget && ev.ts - lastHit < 15000) { kills++; hasTarget = false; } }
      if (f.sp) sp += f.sp;
    } else if (ev.type === 'item') {
      const qty = f.qty || 1;
      profit += qty * priceOf(f);
      if ((f.item || '').toLowerCase() === 'adena') adena += qty;
    } else if (ev.type === 'shot' && f.item) profit -= shotsPerUse * priceOf(f);
  }
  const first = events.length ? events[0].ts : 0, last = events.length ? events[events.length - 1].ts : 0;
  return { v: SUMMARY_V, count: events.length, prices: priceKey(), exp, sp, profit: Math.round(profit), adena, kills, first, last };
}
/** Czas sesji jak w panelach szczegółów: od pierwszego do ostatniego zdarzenia (gdy jest podsumowanie), inaczej z rekordu. */
const spanOf = s => s.summary && s.summary.count ? s.summary.last - s.summary.first : s.end - s.start;
const fresh = s => s.summary && s.summary.v === SUMMARY_V && s.summary.count === s.count && s.summary.prices === priceKey();

/** Podsumowanie sesji z rekordu albo policzone od nowa (i zapisane). */
async function summaryOf(s) {
  if (fresh(s)) return s.summary;
  const events = (await L2GL.db.eventsOf(s.id)).sort((a, b) => a.ts - b.ts);   // magazyn oddaje w kolejności zapisu
  const summary = summarize(events);
  // liczba zdarzeń w rekordzie poprawiona razem z podsumowaniem, żeby przy rozjechaniu nie liczyć go przy każdej wizycie
  s.summary = summary; s.count = events.length;
  await L2GL.db.patchSession({ id: s.id, summary, count: events.length }).catch(() => {});
  return summary;
}

const dateOf = s => { const d = new Date(s.start); return `${d.toLocaleDateString('pl-PL')} ${d.toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' })}`; };
/** Nazwa sesji do wyświetlenia: własna albo data i godzina początku. */
const signed = v => (v > 0 ? '+' : v < 0 ? '−' : '') + fmt.n(Math.abs(v));
const num = v => (v < 0 ? '−' : '') + fmt.n(Math.abs(v));
const perHour = (v, ms) => ms >= 60000 ? num(v / (ms / HOUR)) : '–';
/** Czas sesji: "2 h 05 min" albo "25 min". */
const dur = ms => { const m = Math.round(ms / 60000), h = Math.floor(m / 60); return h ? `${h} h ${String(m % 60).padStart(2, '0')} min` : `${m} min`; };

// ---------- lista sesji w historii (pole wyboru) ----------
const list = { rows: [], selected: null, onSelect: null };

/** Tekst pozycji listy: nazwa, data, czas, XP, bilans, zabite (podsumowanie dochodzi w tle, do tego czasu liczba zdarzeń). */
function optionText(s) {
  const sum = fresh(s) ? s.summary : null, head = s.name ? `${s.name} · ${dateOf(s)}` : dateOf(s);
  if (!sum) return `${head} · ${dur(s.end - s.start)} · ${fmt.n(s.count)} zdarzeń · liczę…`;
  return `${head} · ${dur(spanOf(s))} · ${signed(sum.exp)} XP · bilans ${signed(sum.profit)} · ${fmt.n(sum.kills)} zabitych`;
}

/** Wypełnia pole wyboru sesji (bez trwającej `exclude`); zwraca identyfikator wybranej. Podsumowania dochodzą w tle. */
async function renderList(exclude) {
  const sel = $('sessionSel'), rows = (await L2GL.db.sessions()).filter(s => s.id !== exclude).sort((a, b) => b.start - a.start);
  list.rows = rows;
  const prev = sel.value || list.selected;
  sel.innerHTML = '';
  if (!rows.length) sel.append(new Option('brak zapisanych sesji', ''));
  for (const s of rows) sel.append(new Option(optionText(s), s.id));
  if (prev && rows.some(s => s.id === prev)) sel.value = prev;
  list.selected = sel.value || null;
  showSelected();
  (async () => {
    for (const s of rows) {
      if (fresh(s)) continue;
      await summaryOf(s);
      if (list.rows !== rows) return;   // lista przebudowana w międzyczasie
      const o = [...sel.options].find(o => o.value === s.id); if (o) o.textContent = optionText(s);
      if (s.id === list.selected) showSelected();
    }
  })().catch(e => L2GL.status('Podsumowania sesji: ' + e.message, 'bad'));
  return list.selected;
}

/** Pod listą: podsumowanie wybranej sesji z tempem na godzinę. */
function showSelected() {
  const s = list.rows.find(r => r.id === list.selected), box = $('sessionInfo');
  $('btnRename').disabled = !s;
  if (!s) { box.innerHTML = ''; return; }
  const sum = fresh(s) ? s.summary : null, ms = spanOf(s);
  box.innerHTML = sum
    ? `<b class="xp">${signed(sum.exp)}</b> XP (${perHour(sum.exp, ms)} / h) · bilans <b class="bal ${sum.profit > 0 ? 'pos' : sum.profit < 0 ? 'neg' : ''}">${signed(sum.profit)}</b> Adeny (${perHour(sum.profit, ms)} / h) · ${fmt.n(sum.kills)} zabitych · ${dur(ms)} · ${fmt.n(s.count)} zdarzeń`
    : 'liczę podsumowanie…';
}

function select(id) {
  list.selected = id || null;
  showSelected();
  if (list.onSelect) list.onSelect(list.selected);
}

/** Zmiana nazwy wybranej sesji: pole w miejscu podsumowania, Enter zapisuje, Esc anuluje. */
function rename() {
  const s = list.rows.find(r => r.id === list.selected);
  if (!s) return;
  const box = $('sessionRename'), inp = $('renameInput');
  box.hidden = false; $('sessionInfo').hidden = true; inp.value = s.name || ''; inp.placeholder = dateOf(s); inp.focus(); inp.select();
  const done = async save => {
    box.hidden = true; $('sessionInfo').hidden = false; inp.onkeydown = $('renameSave').onclick = $('renameCancel').onclick = null;
    if (!save) return;
    s.name = inp.value.trim();
    await L2GL.db.patchSession({ id: s.id, name: s.name }).catch(() => {});
    const o = [...$('sessionSel').options].find(o => o.value === s.id); if (o) o.textContent = optionText(s);
  };
  inp.onkeydown = e => { if (e.key === 'Enter') done(true); if (e.key === 'Escape') done(false); };
  $('renameSave').onclick = () => done(true); $('renameCancel').onclick = () => done(false);
}

// ---------- okienko po zatrzymaniu: podsumowanie i nazwa sesji ----------
/** Pokazuje podsumowanie zakończonej sesji i pole nazwy; `events` to zdarzenia z żywego widoku (bez czytania magazynu). */
async function askName(id, events) {
  const rec = (await L2GL.db.sessions()).find(s => s.id === id);
  if (!rec) return;
  const sum = summarize(events.slice().sort((a, b) => a.ts - b.ts));
  if (sum.count === rec.count) await L2GL.db.patchSession({ id, summary: sum }).catch(() => {});
  const ms = sum.count ? sum.last - sum.first : rec.end - rec.start;   // jak w historii i panelach: od pierwszego do ostatniego zdarzenia
  // propozycja nazwy: najczęściej zabijany potwór
  const by = new Map(); let last = null, lastTs = 0;
  for (const ev of events) { const f = ev.fields || {}; if (ev.type === 'dmg_dealt' && f.dmg && f.target) { last = f.target; lastTs = ev.ts; } else if (ev.type === 'exp' && f.exp && last && ev.ts - lastTs < 15000) { by.set(last, (by.get(last) || 0) + 1); last = null; } }
  const top = [...by.entries()].sort((a, b) => b[1] - a[1])[0];
  $('stopSummary').innerHTML = `<div class="stop-pairs">`
    + `<div class="stat"><b>${dur(ms)}</b><span>czas sesji</span></div><div class="stat"><b>${fmt.n(sum.kills)}</b><span>zabitych potworów</span></div>`
    + `<div class="stat"><b class="xp">${signed(sum.exp)}</b><span>XP, ${perHour(sum.exp, ms)} na godzinę</span></div>`
    + `<div class="stat"><b class="bal ${sum.profit > 0 ? 'pos' : sum.profit < 0 ? 'neg' : ''}">${signed(sum.profit)}</b><span>bilans w Adenie, ${perHour(sum.profit, ms)} na godzinę</span></div></div>`;
  const inp = $('stopName'); inp.value = rec.name || ''; inp.placeholder = top ? `np. ${top[0]}` : dateOf(rec);
  const ov = $('stopOverlay'); ov.hidden = false; setTimeout(() => inp.focus());
  return new Promise(res => {
    const close = async save => {
      ov.hidden = true; $('stopSave').onclick = $('stopSkip').onclick = inp.onkeydown = null;
      if (save) await L2GL.db.patchSession({ id, name: inp.value.trim() }).catch(() => {});
      res(save);
    };
    $('stopSave').onclick = () => close(true); $('stopSkip').onclick = () => close(false);
    inp.onkeydown = e => { if (e.key === 'Enter') close(true); if (e.key === 'Escape') close(false); };
  });
}

L2GL.sessions = { summarize, summaryOf, renderList, select, rename, askName, list };
})();
