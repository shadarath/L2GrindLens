// Własne znaczniki na linii czasu: zdarzenie typu "mark" w sesji ({label, color} w polach), dodawane przyciskiem
// przy pasku linii czasu w chwili kliknięcia i edytowane kliknięciem znacznika (nazwa, kolor, usunięcie).
// Zapisują się w magazynie jak inne zdarzenia, więc są też w historii, dzienniku i eksportach.
(() => {
const { $, settings, status } = L2GL;
const COLORS = ['#e5534b', '#f0a030', '#e8d44d', '#57ab5a', '#39c5cf', '#539bf5', '#b083f0', '#e6e6e6'];
const RECENT_MAX = 12;   // tyle ostatnich nazw podpowiada pole nazwy

let editing = null;   // { ev, panel, fresh }

function swatches(sel) {
  const box = $('markColors'); box.innerHTML = '';
  for (const c of COLORS) {
    const b = document.createElement('button'); b.type = 'button'; b.className = 'swatch' + (c === sel ? ' on' : '');
    b.style.background = c; b.title = c; b.dataset.color = c;
    b.addEventListener('click', () => { for (const x of box.children) x.classList.toggle('on', x === b); });
    box.append(b);
  }
}
const chosenColor = () => { const on = $('markColors').querySelector('.on'); return on ? on.dataset.color : COLORS[0]; };

function openDialog(ev, fresh) {
  const f = ev.fields || {};
  $('markTitle').textContent = fresh ? `Nowy znacznik (${new Date(ev.ts).toLocaleTimeString('pl-PL')})` : `Znacznik z ${new Date(ev.ts).toLocaleTimeString('pl-PL')}`;
  $('markName').value = f.label || '';
  const dl = $('markRecent'); dl.innerHTML = '';
  for (const n of settings.get('markLabels', [])) dl.append(new Option(n));
  swatches(f.color || settings.get('markColor', COLORS[0]));
  $('markDelete').hidden = fresh;
  $('markOverlay').hidden = false;
  setTimeout(() => { $('markName').focus(); $('markName').select(); });
}
const close = () => { $('markOverlay').hidden = true; editing = null; };

/** Przycisk przy linii czasu: znacznik w chwili kliknięcia (nazwa i kolor wybierane potem w okienku). */
function add(panel) {
  const session = L2GL.ocr.state.session;
  if (!session || !L2GL.ocr.state.running) { status('Znaczniki dodaje się w trakcie nasłuchu.', 'bad'); return; }
  const ts = Date.now();
  editing = { ev: { session, ts, time: new Date(ts).toISOString(), type: 'mark', text: '', fields: {} }, panel, fresh: true };
  openDialog(editing.ev, true);
}
/** Kliknięcie znacznika na linii czasu: edycja nazwy i koloru albo usunięcie. */
function edit(panel, ev) {
  editing = { ev, panel, fresh: false };
  openDialog(ev, false);
}

async function save() {
  if (!editing) return;
  const { ev, panel, fresh } = editing, label = $('markName').value.trim() || 'znacznik', color = chosenColor();
  ev.fields = { ...ev.fields, label, color }; ev.text = label;
  settings.set('markColor', color);
  settings.set('markLabels', [label, ...settings.get('markLabels', []).filter(n => n !== label)].slice(0, RECENT_MAX));
  close();
  const D = L2GL.dashboard, db = L2GL.db;
  try {
    if (fresh) {
      const id = await db.add(ev); if (id !== undefined) ev.id = id;
      const st = L2GL.ocr.state; st.sessionCount++;
      db.patchSession({ id: ev.session, end: Date.now(), count: st.sessionCount }).catch(() => {});
      D.addEvents(panel, [ev]);
      // znacznik ma czas kliknięcia, a zapisuje się po okienku: na swoje miejsce w kolejności czasu
      const evs = panel.view.events;
      if (evs.length > 1 && evs[evs.length - 1] === ev && evs[evs.length - 2].ts > ev.ts) { evs.sort((a, b) => a.ts - b.ts); D.redrawLog(panel); }
      D.scheduleRender(panel, true);   // znacznik od razu widoczny na pasku
      status(`Znacznik „${label}” dodany.`, 'ok');
    } else {
      await db.put(ev);
      // ta sama sesja bywa w obu widokach jako osobne obiekty (aktualna i historia): zmiana w obu
      for (const p of [D.current, D.history]) {
        const other = p && p.view.events.find(e => e === ev || (ev.id !== undefined && e.id === ev.id));
        if (!other) continue;
        if (other !== ev) { other.text = ev.text; other.fields = { ...ev.fields }; }
        D.redrawLog(p); D.scheduleRender(p, true);
      }
    }
  } catch (e) { status('Zapis znacznika: ' + e.message, 'bad'); }
}

async function remove() {
  if (!editing || editing.fresh) return;
  const { ev } = editing;
  close();
  const D = L2GL.dashboard, db = L2GL.db;
  try {
    if (ev.id !== undefined) await db.deleteEvent(ev.id);
    for (const p of [D.current, D.history]) {
      if (!p) continue;
      const i = p.view.events.findIndex(e => e === ev || (ev.id !== undefined && e.id === ev.id));
      if (i >= 0) { p.view.events.splice(i, 1); D.redrawLog(p); D.scheduleRender(p, true); }
    }
    // liczba zdarzeń w rekordzie sesji (od niej zależy aktualność podsumowania w historii)
    const st = L2GL.ocr.state;
    if (ev.session === st.session) { st.sessionCount = Math.max(0, st.sessionCount - 1); await db.patchSession({ id: ev.session, count: st.sessionCount }); }
    else { const s = (await db.sessions()).find(x => x.id === ev.session); if (s) await db.patchSession({ id: s.id, count: Math.max(0, (s.count || 1) - 1) }); }
    status(`Znacznik „${ev.fields.label}” usunięty.`, 'ok');
  } catch (e) { status('Usuwanie znacznika: ' + e.message, 'bad'); }
}

function init() {
  $('markSave').addEventListener('click', save);
  $('markCancel').addEventListener('click', close);
  $('markDelete').addEventListener('click', remove);
  $('markName').addEventListener('keydown', e => { if (e.key === 'Enter') save(); if (e.key === 'Escape') close(); });
  $('markOverlay').addEventListener('click', e => { if (e.target === $('markOverlay')) close(); });
}

L2GL.marks = { init, add, edit, COLORS };
})();
