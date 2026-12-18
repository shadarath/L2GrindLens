// Ustawienia, panel "Szablony komunikatów": wyszukiwanie szablonów z bazy, zmiana treści, typu zdarzenia i pól,
// wyłączanie, własne szablony i sprawdzenie linii. Zmiany trafiają do ustawień (klucz "templates") i od razu
// przebudowują bazę szablonów (L2GL.messages.setUser).
(() => {
const { $, settings, status } = L2GL;
const msgs = () => L2GL.messages;

// typ zdarzenia -> opis; "msg" to komunikat bez wpływu na statystyki
const TYPES = [
  ['msg', 'zwykły komunikat (bez statystyk)'], ['dmg_dealt', 'obrażenia zadane'], ['dmg_received', 'obrażenia otrzymane'],
  ['crit', 'trafienie krytyczne'], ['miss', 'pudło'], ['resist', 'odporność'], ['block', 'blok'], ['exp', 'XP i SP'],
  ['item', 'mój łup'], ['item_party', 'łup drużyny'], ['shot', 'zużycie shota'], ['use_item', 'użycie przedmiotu'],
  ['skill', 'użycie umiejętności'], ['cooldown', 'odnowienie umiejętności'], ['cast_fail', 'przerwane rzucanie'],
  ['range', 'cel poza zasięgiem'], ['resource', 'brak HP/MP/strzał'], ['inventory', 'pełny ekwipunek'],
  ['pickup_fail', 'nieudane podniesienie'], ['sweep_fail', 'nieudany sweeper'], ['level_up', 'nowy poziom'], ['death', 'śmierć'],
  ['party', 'skład drużyny'], ['dmg_pet', 'obrażenia zadane przez zwierzaka'], ['exp_pet', 'XP zwierzaka'], ['crit_pet', 'krytyk zwierzaka'],
];
// pole zdarzenia -> opis (do przypisania placeholderów $s1, $c1 ...)
const FIELDS = [
  ['', '(pomiń)'], ['dmg', 'obrażenia (liczba)'], ['exp', 'XP (liczba)'], ['sp', 'SP (liczba)'], ['qty', 'ilość (liczba)'],
  ['sec', 'sekundy (liczba)'], ['item', 'przedmiot'], ['skill', 'umiejętność'], ['target', 'cel (potwór)'], ['src', 'źródło (potwór lub postać)'],
  ['who', 'postać'], ['what', 'tekst'],
];
const placeholders = text => [...new Set((text.match(/\$[sc]\d/g) || []).map(p => p.slice(1)))];

/** Klucz ustawień ze zmianami użytkownika: osobno dla każdego zestawu komunikatów. */
const userKey = set => set ? `templates@${set}` : 'templates';
function saveUser(id, entry) {
  const key = userKey(msgs().activeSet()), all = settings.get(key, {});
  if (entry) all[id] = entry; else delete all[id];
  settings.set(key, all);
  const n = msgs().setUser(all);
  status(`Szablony zapisane, w bazie ${n} szablonów.`, 'ok');
}

/** Edytor jednego szablonu: treść, typ, pola dla placeholderów, stałe pola z bazy (np. item = Adena), wyłączenie. */
function editor(t, fresh) {
  const box = document.createElement('div'); box.className = 'tpl';
  const head = document.createElement('div'); head.className = 'tpl-head';
  const tag = t.own ? 'własny' : t.user ? (t.user.off ? 'wyłączony' : 'zmieniony') : msgs().activeSet() ? 'z zestawu' : 'z bazy';
  // numer, źródło i treść w jednej linii; treść z bazy (przy zmienionej) w dymku plakietki
  head.innerHTML = `<b>#${t.id}</b><span class="pill${t.user ? ' on' : ''}">${tag}</span>`;
  if (t.user && t.base !== null && t.user.text) head.querySelector('.pill').title = `${msgs().activeSet() ? 'w zestawie' : 'w bazie'}: ${t.base}`;
  const text = document.createElement('input'); text.type = 'text'; text.value = t.text || ''; text.className = 'tpl-text';
  text.placeholder = 'np. $c1 has obtained $s2 by using sweeper.';
  const type = document.createElement('select');
  for (const [v, l] of TYPES) type.append(new Option(l, v));
  if (!TYPES.some(([v]) => v === t.type)) type.append(new Option(t.type, t.type));
  type.value = t.type;
  const consts = Object.entries(t.fields).filter(([, v]) => v.startsWith('='));   // pola stałe z bazy zostają
  const map = document.createElement('span'); map.className = 'tpl-map';
  const drawMap = () => {
    map.innerHTML = '';
    for (const ph of placeholders(text.value)) {
      const cur = Object.entries(t.fields).find(([, v]) => v === ph);
      const sel = document.createElement('select'); sel.dataset.ph = ph;
      for (const [v, l] of FIELDS) sel.append(new Option(l, v));
      sel.value = cur ? cur[0] : '';
      const lab = document.createElement('label'); lab.append(`$${ph} `, sel); map.append(lab);
    }
    for (const [k, v] of consts) { const c = document.createElement('span'); c.className = 'pill'; c.textContent = `${k} = ${v.slice(1)}`; c.title = 'pole stałe z bazy'; map.append(c); }
  };
  drawMap();
  text.addEventListener('input', drawMap);
  const off = document.createElement('label'); off.className = 'hint';
  const offBox = document.createElement('input'); offBox.type = 'checkbox'; offBox.checked = !!(t.user && t.user.off);
  off.append(offBox, ' wyłączony');
  const save = document.createElement('button'); save.className = 'primary mini'; save.textContent = fresh ? 'Dodaj' : 'Zapisz';
  const undo = document.createElement('button'); undo.className = 'mini';
  undo.textContent = t.own || fresh ? 'Usuń' : 'Przywróć z bazy'; undo.disabled = !t.user && !fresh;
  const err = document.createElement('span'); err.className = 'hint bad';

  save.addEventListener('click', () => {
    const v = text.value.trim();
    // ta sama reguła co przy budowie bazy: co najmniej 3 litery albo symbol + / > (krótkie szablony zestawów)
    const rest = v.replace(/\$[sc]\d/g, ''), literal = rest.replace(/[^A-Za-z]/g, '').length;
    if (literal < 3 && !/[+>]/.test(rest) && !offBox.checked) { err.textContent = 'Szablon potrzebuje co najmniej 3 liter albo symbolu + lub > poza placeholderami.'; return; }
    const phs = v.match(/\$[sc]\d/g) || [];
    if (new Set(phs).size !== phs.length) { err.textContent = 'Każdy placeholder może wystąpić tylko raz.'; return; }
    const fields = Object.fromEntries(consts);
    for (const sel of map.querySelectorAll('select')) if (sel.value) {
      if (fields[sel.value]) { err.textContent = `Pole „${sel.value}” przypisane dwa razy.`; return; }
      fields[sel.value] = sel.dataset.ph;
    }
    // zapisujemy tylko różnice względem bazy; własny szablon zawsze w całości
    const entry = {};
    if (t.own || fresh || v !== t.base) entry.text = v;
    // porównanie pól bez znaczenia kolejności i tylko dla zmiennych obecnych w treści (Buskola: "You hit $c2 for $s3." nie ma $c1)
    const inText = new Set(placeholders(v)), norm = f => JSON.stringify(Object.entries(f).filter(([, p]) => p.startsWith('=') || inText.has(p)).sort());
    if (t.own || fresh || type.value !== t.baseType || norm(fields) !== norm(t.baseFields)) { entry.type = type.value; entry.fields = fields; }
    if (offBox.checked) entry.off = true;
    saveUser(t.id, Object.keys(entry).length ? entry : null);
    search();
  });
  undo.addEventListener('click', () => { if (!fresh) saveUser(t.id, null); search(); });
  head.append(text);
  const row2 = document.createElement('div'); row2.className = 'row';
  const tl = document.createElement('label'); tl.append('typ ', type);
  row2.append(tl, map, document.createElement('span'), off, save, undo, err);
  row2.children[2].style.flex = '1';
  box.append(head, row2);
  return box;
}

function search() {
  const r = msgs().searchTemplates($('tplSearch').value, $('tplOnlyUser').checked, 40, $('tplOnlyStats').checked);
  const list = $('tplList'); list.innerHTML = '';
  $('tplCount').textContent = r.total > r.items.length ? `pokazane ${r.items.length} z ${r.total}, zawęź wyszukiwanie` : `${r.total} szablonów`;
  for (const t of r.items) list.append(editor(t, false));
}

function test() {
  const line = $('tplTest').value.trim(), out = $('tplTestOut');
  if (!line) { out.textContent = ''; return; }
  const r = msgs().explain(line), f = { ...r.fields }; delete f.conf;
  const id = f.id; delete f.id;
  out.textContent = r.type === 'other' && !r.template
    ? `Brak pasującego szablonu (${r.reason || 'brak szablonu'}).`
    : `#${id}: ${r.template || '?'}  →  ${r.type}${Object.keys(f).length ? '  ' + Object.entries(f).map(([k, v]) => `${k}=${v}`).join(' ') : ''}`;
}

function init() {
  if (!$('tplSearch')) return;
  let timer = null;
  $('tplSearch').addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(search, 200); });
  $('tplOnlyUser').addEventListener('change', search);
  $('tplOnlyStats').addEventListener('change', search);
  $('tplAdd').addEventListener('click', () => {
    const t = { id: msgs().nextUserId(), base: null, text: '', type: 'msg', fields: {}, user: null, own: true };
    $('tplList').prepend(editor(t, true));
    $('tplList').firstChild.querySelector('input').focus();
  });
  $('tplTest').addEventListener('input', test);
  // wybór zestawu komunikatów
  const sel = $('tplSet');
  sel.append(new Option('Domyślny (baza serwera)', ''));
  for (const n of msgs().setNames()) sel.append(new Option(n, n));
  sel.value = msgs().activeSet();
  sel.addEventListener('change', () => {
    settings.set('msgSet', sel.value);
    L2GL.track('gl_msg_set', { msg_set: sel.value || 'default' });
    const n = msgs().useSet(sel.value, settings.get(userKey(sel.value), {}));
    status(`Zestaw komunikatów: ${sel.value || 'domyślny'} (${n} szablonów).`, 'ok');
    $('tplOnlyUser').checked = Object.keys(settings.get(userKey(sel.value), {})).length > 0;
    search(); test();
  });
  $('tplOnlyUser').checked = Object.keys(settings.get(userKey(msgs().activeSet()), {})).length > 0;
  search();
}

// zestawy przemianowane (wersja w nazwie, bo bywają kolejne wersje): stara nazwa -> nowa; zmiany użytkownika przechodzą
// razem z nią, także przez kilka zmian nazwy po kolei (Buskola -> 20261127 -> 20261128)
const RENAMED = { Buskola: 'Buskola 20261127', 'Buskola 20261127': 'Buskola 20261128' };
/** Zestaw z ustawień przy starcie strony (po zbudowaniu bazy). */
function applySaved() {
  let set = settings.get('msgSet', '');
  for (let guard = 0; RENAMED[set] && guard < 10; guard++) {
    const old = settings.get(userKey(set), null);
    set = RENAMED[set]; settings.set('msgSet', set);
    if (old && !settings.get(userKey(set), null)) settings.set(userKey(set), old);
  }
  return msgs().useSet(set, settings.get(userKey(msgs().setNames().includes(set) ? set : ''), {}));
}

L2GL.templates = { init, search, applySaved };
})();
