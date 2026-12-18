// Spięcie całości: zakładki, bramki między krokami, przyciski, ustawienia, inicjalizacja.
(() => {
const { $, status, settings } = L2GL;
const cap = L2GL.capture, ocr = L2GL.ocr, dash = L2GL.dashboard, files = L2GL.files, msgs = L2GL.messages;
const TABS = [1, 2, 3, 4, 5];   // 1 źródło, 2 podgląd OCR, 3 ustawienia, 4 aktualna sesja, 5 historia

// ---------- dwie instancje dashboardu ----------
function mountDashboard(containerId) {
  const root = $(containerId);
  root.append($('dashTpl').content.cloneNode(true));
  const panel = dash.create(root);
  const run = (fn, errPrefix) => async () => { try { status(await fn(), 'ok'); } catch (e) { status(errPrefix + e.message, 'bad'); } };
  panel.q('btnJsonl').addEventListener('click', run(() => files.exportJsonl(panel.view), 'Eksport nie powiódł się: '));
  panel.q('btnCsv').addEventListener('click', run(() => files.exportCsv(panel.view), 'Eksport nie powiódł się: '));
  panel.q('btnUnknown').addEventListener('click', run(() => files.exportUnknown(panel.view), 'Eksport nie powiódł się: '));
  panel.q('btnSqlite').addEventListener('click', run(() => files.saveSqlite(false), 'Zapis SQLite nie powiódł się: '));
  for (const [b, format] of [['btnJsonl', 'jsonl'], ['btnCsv', 'csv'], ['btnUnknown', 'unknown'], ['btnSqlite', 'sqlite']]) panel.q(b).addEventListener('click', () => L2GL.track('gl_export', { format }));
  panel.q('btnFolder').addEventListener('click', run(async () => { const m = await files.repickFolder(); showFolder(); updateButtons(); return m; }, 'Nie udało się wybrać folderu: '));
  return panel;
}
const current = mountDashboard('dashCurrent');
const history = mountDashboard('dashHistory');
dash.current = current; dash.history = history;
function showFolder() {
  const t = files.folderName() ? `folder: ${files.folderName()}` : 'folder nie wybrany, pliki trafiają do Pobranych';
  current.q('folderInfo').textContent = t; history.q('folderInfo').textContent = t;
  // podpowiedź przy stanie magazynu w nagłówku: gdzie trafiają dane
  const el = $('storeState');
  const store = el.classList.contains('on')
    ? 'Zdarzenia sesji: baza IndexedDB przeglądarki dla tego adresu strony (w profilu przeglądarki, bez własnego pliku).'
    : 'Zdarzenia sesji: tylko w pamięci strony, znikną po jej zamknięciu.';
  const copy = files.folderGranted()
    ? `Kopia SQLite: ${files.folderName()}/l2grindlens.sqlite, odświeżana co minutę w trakcie sesji i przy zatrzymaniu (przeglądarka nie zdradza pełnej ścieżki folderu).`
    : files.folderName()
      ? `Kopia SQLite: folder ${files.folderName()} bez zgody na zapis, kopia się nie odświeża; wybierz folder ponownie ("Folder danych…").`
      : 'Kopia SQLite: folder danych nie wybrany, "Zapisz bazę SQLite" pobiera plik do Pobranych.';
  el.title = store + '\n' + copy + (L2GL.db.openInfo ? '\n' + L2GL.db.openInfo : '');
}

// ---------- stan kroków ----------
const sourceReady = () => !!cap.state.source && !!cap.state.region;
const canRun = () => sourceReady() && cap.state.kind === 'video';
const hasSession = () => !!ocr.state.session;
const hasName = () => !!(msgs.opts.playerName || '').trim();
/** Krok po źródle obrazu: ustawienia, a gdy imię postaci jest już ustawione, od razu aktualna sesja. */
const nextAfterSource = () => hasName() ? 4 : 3;

// ---------- zakładki i bramki ----------
const liveViews = () => ({ raw: $('ocrRaw'), mask: $('ocrMask'), ocr: $('ocrView') });
const TAB_NAMES = { 1: 'source', 2: 'ocr_preview', 3: 'settings', 4: 'session', 5: 'history' };
let trackedTab = 0;
function showTab(n) {
  if (n !== trackedTab) { trackedTab = n; L2GL.track('gl_tab', { tab: TAB_NAMES[n] }); }
  for (const i of TABS) { $('tab' + i).hidden = i !== n; $('nav' + i).classList.toggle('current', i === n); }
  updateGates();
  if (n === 2 && sourceReady()) ocr.startLive(liveViews()); else ocr.stopLive();
  updateScreen();
  watchWindows(n === 1 && !!cap.state.source);
  if (n === 4) dash.scheduleRender(current, true);
  if (n === 5) refreshHistory();
  cap.drawPreview();
}
/** Podgląd (2) wymaga źródła i obszaru; sesja (4) wymaga okna gry albo już istniejącej sesji. */
function updateGates() {
  const g2 = !sourceReady();
  $('gate2').hidden = !g2; $('body2').hidden = g2;

  let g4 = null;
  if (!hasSession() && !canRun()) {
    g4 = sourceReady()
      ? { title: 'Potrzebne okno gry', text: 'Nasłuch działa tylko na obrazie z okna gry. Zrzut ekranu służy wyłącznie do sprawdzenia podglądu. Wróć do kroku 1 i wybierz okno gry.' }
      : { title: 'Najpierw źródło obrazu', text: 'Sesję można zacząć dopiero, gdy jest obraz z gry i zaznaczony obszar czatu. Wróć do kroku 1.' };
  }
  $('gate4').hidden = !g4; $('body4').hidden = !!g4;
  if (g4) { $('gate4Title').textContent = g4.title; $('gate4Text').textContent = g4.text; }
}
for (const i of TABS) $('nav' + i).addEventListener('click', () => showTab(i));
for (const id of ['btnNext1', 'btnNext2', 'btnNext3']) $(id).addEventListener('click', () => showTab(4));
for (const b of document.querySelectorAll('button[data-goto]')) b.addEventListener('click', () => showTab(+b.dataset.goto));

// ---------- stan przycisków ----------
function updateButtons() {
  const running = ocr.state.running;
  $('btnNext1').disabled = !sourceReady();
  $('btnStart4').disabled = !canRun() || running;
  $('btnStop').disabled = !running;
  // debug: najpierw folder danych z zgodą na zapis (przycisk obok), potem okno gry
  const folderOk = files.folderGranted();
  $('debugFolder').textContent = folderOk ? `folder: ${files.folderName()}` : files.folderName() ? `folder: ${files.folderName()} (wybierz ponownie)` : 'folder: nie wybrany';
  $('debugFolder').className = folderOk ? 'pill on' : 'pill';
  $('btnDebugFolder').classList.toggle('primary', !folderOk);
  $('btnDebug').disabled = !(canRun() && folderOk) && !L2GL.debug.state.running;
  const NEED = !folderOk ? 'Najpierw wybierz folder danych: tam trafią próbki debugu.'
    : 'Debug wymaga wybranego okna gry i zaznaczonego obszaru czatu (krok Źródło obrazu).';
  const NEEDS = ['Najpierw wybierz folder danych: tam trafią próbki debugu.', 'Debug wymaga wybranego okna gry i zaznaczonego obszaru czatu (krok Źródło obrazu).'];
  if ($('btnDebug').disabled) { $('debugMsg').textContent = NEED; $('debugMsg').className = 'hint'; }
  else if (NEEDS.includes($('debugMsg').textContent)) $('debugMsg').textContent = '';
  $('btnDebug').textContent = L2GL.debug.state.running ? 'Debug: zatrzymaj' : 'Debug: zbieraj próbki';
  $('liveState').textContent = running ? 'nasłuch trwa' : 'zatrzymany';
  $('liveState').className = 'pill' + (running ? ' on' : '');
  $('currentInfo').textContent = ocr.state.session
    ? (running ? `sesja od ${new Date(ocr.state.session).toLocaleTimeString('pl-PL')}` : `ostatnia sesja od ${new Date(ocr.state.session).toLocaleTimeString('pl-PL')}, zakończona`)
    : 'brak sesji, kliknij Start';
  updateGates();
}
let lastSource = null;
cap.onChange(() => {
  if (cap.state.source !== lastSource) { lastSource = cap.state.source; L2GL.screen.resetSource(); L2GL.chatWatch.resetSource(); cap.state.marks = []; watchWindows(!$('tab1').hidden && !!cap.state.source); updateScreen(); } $('preview').classList.toggle('empty', !cap.state.source); if (!cap.state.source && ocr.state.running) { endReason = 'source_ended'; ocr.stop(); } updateButtons(); if (!$('tab2').hidden && sourceReady()) ocr.startLive(liveViews()); });

// ---------- źródło ----------
cap.bind($('preview'));
$('btnShare').addEventListener('click', async () => {
  // okno wyboru rysuje przeglądarka i potrafi się otwierać kilka sekund (miniatury wszystkich okien): od razu znać, że coś się dzieje
  status('Otwieram okno wyboru… przeglądarka może potrzebować kilku sekund na miniatury okien.');
  try {
    const restored = await cap.shareWindow();
    if (cap.state.source) L2GL.track('gl_source', { source_kind: 'window', region_restored: !!restored });
    if (restored) { status('Obszar komunikatów przywrócony.', 'ok'); showTab(nextAfterSource()); setTimeout(checkRestored, 800); }
    else autoDetect();
  } catch (e) { status('Nie udało się przechwycić okna: ' + e.message, 'bad'); L2GL.track('gl_source_fail', { error_name: e.name || 'Error' }); }
});
$('btnRegionReset').addEventListener('click', () => { stopRetry(); cap.setRegion(null, false); });

// ---------- okna gry na podglądzie źródła (js/layout.js) ----------
// Co WINDOWS_MS, gdy widać krok Źródło obrazu: wszystkie rozpoznane okna w kolorach wg rodzaju. Okno komunikatów
// (bez zakładek pod tekstem) to źródło statystyk; okna czatu z zakładkami tylko dla orientacji.
const WINDOWS_MS = 4000;
const WIN_COLORS = { log: '#2ee87a', chat: '#a8a8a8', status: '#ff5252', target: '#ffab40' };
const WIN_PALETTE = ['#40c4ff', '#e040fb', '#ffd740', '#18ffff', '#b2ff59', '#ff80ab', '#8c9eff', '#ffab91'];
const WIN_MIN_CHAT = 8;   // mniejsze kolumny tekstu bez ramki to zwykle fragmenty innych okien: bez podpisu "czat"
const scanCanvas = document.createElement('canvas');
let winTimer = null;
/** Pełna analiza bieżącej klatki: kandydaci na okno komunikatów i znaczniki okien na podglądzie. */
function analyzeFrame() {
  const [w, h] = cap.srcSize();
  if (!cap.state.source || !w || !h) return null;
  const img = L2GL.image.grabRegion(cap.state.source, { x: 0, y: 0, w, h }, scanCanvas);
  const a = L2GL.layout.analyze(img, L2GL.screen.st.geo || L2GL.screen.findStatus(img));
  let k = 0;
  cap.state.marks = a.windows.filter(o => o.kind !== 'chat' || o.n >= WIN_MIN_CHAT).map(o => ({ ...o.rect, label: o.label,
    color: WIN_COLORS[o.kind] || WIN_PALETTE[k++ % WIN_PALETTE.length] }));
  cap.drawPreview();
  return a;
}
function watchWindows(on) {
  clearInterval(winTimer); winTimer = null;
  if (!on) return;
  analyzeFrame();
  winTimer = setInterval(() => { if ($('tab1').hidden || !cap.state.source) watchWindows(false); else analyzeFrame(); }, WINDOWS_MS);
}

// ---------- automatyczne wykrywanie czatu (js/layout.js) ----------
const found = { cands: [], i: 0, retry: null };
/**
 * Szuka okna komunikatów na bieżącej klatce i ustawia obszar; `next`: kolejny kandydat z poprzedniego wyszukiwania.
 * `logOnly` (wykrywanie automatyczne): okna czatu z zakładkami nie ustawia, zwraca null, a found.chatOnly mówi, że
 * widać tylko czat. Wcześniej, gdy okno komunikatów miało jeszcze za mało linii, obszar trafiał na czat graczy,
 * zapamiętywał się i kolejne sesje czytały ogłoszenia WTB/WTS zamiast walki (sesja 2026-12-13 19:42).
 */
function detectChat(next, logOnly = false) {
  const [w, h] = cap.srcSize();
  if (!cap.state.source || !w || !h) return null;
  if (next && found.cands.length > 1) found.i = (found.i + 1) % found.cands.length;
  else { const a = analyzeFrame(); found.cands = a ? a.chats : []; found.i = 0; }
  const c = found.cands[found.i];
  found.chatOnly = !!(logOnly && c && c.tabs);
  if (found.chatOnly) return null;
  if (c) cap.setRegion(c.rect, true);
  return c ? { c, k: found.i + 1, of: found.cands.length } : null;
}
const foundMsg = d => `Wykryto ${d.c.tabs ? 'okno czatu (z zakładkami, raczej nie komunikaty)' : 'okno komunikatów'}: ${d.c.n} linii, obszar ${d.c.rect.w}×${d.c.rect.h} przy (${d.c.rect.x}, ${d.c.rect.y})`
  + (d.of > 1 ? `, kandydat ${d.k} z ${d.of}` : '') + '. Sprawdź zaznaczenie na podglądzie: to ma być okno komunikatów systemowych (obrażenia, XP, łupy), bez zakładek General/Trade pod spodem. '
  + (d.of > 1 ? 'Inny panel: kliknij "Wykryj komunikaty" jeszcze raz. ' : '') + 'Możesz też zaznaczyć obszar myszą.';
const stopRetry = () => { clearInterval(found.retry); found.retry = null; };
/** Po wybraniu okna bez zapamiętanego obszaru: wykrywanie od razu, a gdy czat jest jeszcze pusty, ponawiane co 3 s przez minutę. */
function autoDetect() {
  stopRetry();
  const d = detectChat(false, true);
  if (d) { status(foundMsg(d), 'ok'); L2GL.track('gl_region', { method: 'auto', lines: d.c.n, candidates: d.of }); return; }
  const waiting = () => status(found.chatOnly
    ? 'Widzę tylko okno czatu z zakładkami (General, Trade...), a statystyki potrzebują osobnego okna komunikatów systemowych. Szukam go dalej: włącz je w grze albo zaczekaj na kilka komunikatów. Możesz też zaznaczyć jego tekst myszą.'
    : 'Szukam okna komunikatów… potrzeba co najmniej 5 linii komunikatów (np. po kilku ciosach). Możesz też zaznaczyć ich tekst myszą na podglądzie.', found.chatOnly ? 'bad' : '');
  waiting();
  let left = 40;
  found.retry = setInterval(() => {
    if (cap.state.region || !cap.state.source) { stopRetry(); return; }
    if (--left < 0) { stopRetry(); L2GL.track('gl_region', { method: 'auto_fail', chat_only: !!found.chatOnly }); status('Nie znalazłem okna komunikatów w ciągu 2 minut. Kliknij "Wykryj komunikaty", gdy będzie widoczne, albo zaznacz jego tekst myszą.', 'bad'); return; }
    const r = detectChat(false, true);
    if (r) { stopRetry(); status(foundMsg(r), 'ok'); L2GL.track('gl_region', { method: 'auto_retry', lines: r.c.n, attempt: 40 - left }); } else waiting();
  }, 3000);
}
const area = r => r.w * r.h;
const overlap = (a, b) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
/** Zapamiętany obszar po wyborze okna gry: jeśli to okno czatu z zakładkami, przestawia na okno komunikatów (gdy widać). */
function checkRestored() {
  const r = cap.state.region, a = r && analyzeFrame();
  if (!a) return;
  const hit = a.chats.find(c => overlap(c.rect, r) > 0.5 * Math.min(area(c.rect), area(r)));
  if (!hit || !hit.tabs) return;
  const log = a.chats.find(c => !c.tabs);
  L2GL.track('gl_region', { method: log ? 'restored_fixed' : 'restored_chat' });
  if (log) { cap.setRegion(log.rect, true); status(`Zapamiętany obszar był oknem czatu z zakładkami, przestawiłem go na okno komunikatów (${log.n} linii przy (${log.rect.x}, ${log.rect.y})). Sprawdź na podglądzie.`, 'ok'); }
  else status('Zapamiętany obszar to okno czatu z zakładkami, nie okno komunikatów systemowych: statystyki będą puste. Włącz okno komunikatów w grze i kliknij "Wykryj komunikaty" albo zaznacz jego tekst myszą.', 'bad');
}
$('btnRegionAuto').addEventListener('click', () => {
  stopRetry();
  if (!cap.state.source) { status('Najpierw wybierz okno gry.', 'bad'); return; }
  // kolejne kliknięcie, gdy obszar to wciąż wykryty kandydat: następny kandydat
  const cur = found.cands[found.i], r = cap.state.region;
  const same = cur && r && ['x', 'y', 'w', 'h'].every(k => cur.rect[k] === r[k]);
  const d = detectChat(same);
  L2GL.track('gl_region', { method: d ? (same ? 'button_next' : 'button') : 'button_fail', lines: d ? d.c.n : 0 });
  status(d ? foundMsg(d) : 'Nie znalazłem okna komunikatów: na ekranie musi być co najmniej 5 linii komunikatów jedna pod drugą. Zaznacz ich tekst myszą.', d ? 'ok' : 'bad');
});
{ const q = new URLSearchParams(location.search).get('img');
  if (q) cap.loadImage(q).then(() => { const [w, h] = cap.srcSize(); cap.setRegion({ x: 0, y: 0, w, h }, false); }).catch(() => {}); }

// ---------- OCR: zdarzenia i sesje ----------
ocr.hooks.onEvents = events => { dash.addEvents(current, events); updateButtons(); chatGuard(events); L2GL.tools.onEvents(events); };
/**
 * Straż obszaru w trakcie sesji: gdy większość odczytanych linii wygląda na wypowiedzi graczy ("Nick: tekst"),
 * obszar to raczej okno czatu niż komunikatów; jedno ostrzeżenie na sesję.
 */
const guard = { recent: [], warned: false };
L2GL.app = { autoDetect, detectChat, checkRestored, chatGuard, guard, found, stopRetry };   // do diagnostyki z konsoli
const CHAT_LINE = /^[^\s:]{2,20}: \S/;
function chatGuard(events) {
  if (guard.warned) return;
  for (const ev of events) {
    if (!ev.text || /^(status|target_kill|buff_on|buff_off|mark)$/.test(ev.type)) continue;
    guard.recent.push((ev.type === 'other' || ev.type === 'msg') && CHAT_LINE.test(ev.text));
  }
  guard.recent = guard.recent.slice(-20);
  if (guard.recent.length >= 15 && guard.recent.filter(Boolean).length >= 0.7 * guard.recent.length) {
    guard.warned = true;
    L2GL.track('gl_chat_guard', {});
    status('Odczytywane linie wyglądają na wypowiedzi graczy ("Nick: tekst"): obszar to chyba okno czatu, nie komunikatów systemowych. Zatrzymaj sesję, kliknij "Wykryj komunikaty" w kroku Źródło obrazu albo zaznacz tekst komunikatów myszą.', 'bad');
  }
}
/**
 * Odczyt okien gry (statusu i celu, js/screen.js) co sekundę: w trakcie sesji, na podglądzie OCR (do sprawdzenia)
 * i wtedy, gdy potrzebują ich powiadomienia o HP/MP albo pigułka celu na pasku sesji.
 */
function updateScreen() {
  const want = !!cap.state.source && (ocr.state.running || !$('tab2').hidden || L2GL.tools.needsScreen());
  if (want) L2GL.screen.start(); else { L2GL.screen.stop(); L2GL.tools.onTarget(null); }
  L2GL.chatWatch.run(!!cap.state.source && L2GL.tools.needsChat());
}
L2GL.screen.tgt.onRead = r => L2GL.tools.onTarget(L2GL.tools.cfg.target ? r : null);
ocr.hooks.onEventsUpdated = events => dash.updateEvents(current, events);
ocr.hooks.onFrame = s => { $('rawOcr').textContent = s.last ? s.last.raw : ''; };
L2GL.screen.st.onRead = r => {
  L2GL.tools.onStatus(r);
  const g = L2GL.screen.st.geo, pct = v => Math.round(v * 100) + '%';
  $('statusRead').textContent = !g ? 'Okno statusu nie znalezione (szukam co 10 s: potrzebny widoczny pasek HP z paskiem MP tuż pod nim).'
    : !r ? '' : `Okno przy (${g.x0}, ${g.hp[0]}), paski ${g.x1 - g.x0 + 1} px${g.frame ? '' : ' (bez ramki okna: szerokość przybliżona)'}\n`
      + `HP ${r.hp ?? '?'}/${r.hpMax ?? '?'}  odczyt "${r.raw.hp}", pasek ${pct(r.fill.hp)}\n`
      + `MP ${r.mp ?? '?'}/${r.mpMax ?? '?'}  odczyt "${r.raw.mp}", pasek ${pct(r.fill.mp)}\n`
      + `XP ${r.xp ?? '?'}%  odczyt "${r.raw.xp}", pasek ${pct(r.fill.xp)}`;
};
ocr.hooks.onSessionStart = async id => {
  endSent = false; endReason = 'stop';
  L2GL.track('gl_session_start', { msg_set: msgs.activeSet() || 'default', has_character: hasName(), notifications: ['hpFull', 'mpFull', 'hpLow', 'mpLow', 'whisper', 'partyChat', 'clanChat', 'shout'].filter(k => L2GL.tools.cfg[k]).join(',') || 'none' }); guard.recent = []; guard.warned = false; L2GL.screen.resetSession(); L2GL.tools.resetSession(); updateScreen(); await dash.setView(current, id, true); updateButtons(); showTab(4); status('Nasłuch trwa.', 'ok'); };
ocr.hooks.onSessionStop = async id => {
  trackSessionEnd(endReason);
  updateScreen();
  current.view.live = false; updateButtons(); dash.scheduleRender(current, true); status('Zatrzymano. Sesja jest w historii.');
  // podsumowanie i nazwa zakończonej sesji
  await L2GL.sessions.askName(id, current.view.events).catch(e => status('Podsumowanie sesji: ' + e.message, 'bad'));
  if (!$('tab5').hidden) refreshHistory();
};
/**
 * Podsumowanie sesji do statystyk, raz na sesję: długość (od startu nasłuchu), liczba komunikatów i udział
 * nierozpoznanych (jakość odczytu). end_reason: stop (przycisk), source_ended (koniec udostępniania okna, także
 * zamknięcie gry), page_closed (zamknięcie lub przeładowanie karty w trakcie nasłuchu).
 */
let endSent = true, endReason = 'stop';
function trackSessionEnd(reason) {
  if (endSent) return;
  endSent = true;
  const evs = current.view.events || [], t0 = Date.parse(ocr.state.session);
  let n = 0, unknown = 0, exp = 0, loot = 0;
  for (const e of evs) {
    if (e.type === 'status' || e.type === 'mark') continue;
    n++;
    if (L2GL.isUnknown(e)) unknown++;
    if (e.type === 'exp') exp++;
    if (e.type === 'item' || e.type === 'item_party') loot++;
  }
  L2GL.track('gl_session_end', { end_reason: reason, duration_min: t0 ? Math.round((Date.now() - t0) / 60000) : 0, messages: n, exp_messages: exp, loot_messages: loot, unknown_pct: n ? Math.round(100 * unknown / n) : 0 });
}
const start = () => ocr.start().catch(e => status(e.message, 'bad'));
$('btnStart4').addEventListener('click', start);
$('btnStop').addEventListener('click', () => { endReason = 'stop'; ocr.stop(); });
// zamknięcie karty w trakcie nasłuchu: onSessionStop już się nie wykona, podsumowanie idzie od razu (GA wysyła
// zaległe zdarzenia przy zamykaniu strony)
window.addEventListener('pagehide', () => { if (ocr.state.running) trackSessionEnd('page_closed'); });
// komunikaty debugu także przy przycisku: panel jest na dole podglądu OCR, a pasek statusu u góry strony bywa poza ekranem
const debugMsg = (msg, cls) => { status(msg, cls); const el = $('debugMsg'); el.textContent = msg; el.className = cls === 'bad' ? 'hint bad' : 'hint'; };
$('btnDebugFolder').addEventListener('click', async () => {
  try { debugMsg(await files.repickFolder(), 'ok'); showFolder(); } catch (e) { console.error(e); debugMsg(`Folder danych: ${e.name}: ${e.message}`, 'bad'); }
  updateButtons();
});
$('btnDebug').addEventListener('click', async () => {
  L2GL.track('gl_debug', { action: L2GL.debug.state.running ? 'stop' : 'start' });
  try { debugMsg(L2GL.debug.state.running ? L2GL.debug.stop() : await L2GL.debug.start(), 'ok'); showFolder(); }
  catch (e) { console.error(e); debugMsg(`Debug: ${e.name && e.name !== 'Error' ? e.name + ': ' : ''}${e.message}`, 'bad'); }
  updateButtons();
});

// ---------- historia ----------
async function refreshHistory() {
  const running = ocr.state.running ? ocr.state.session : null;
  const sel = await L2GL.sessions.renderList(running);
  if (sel !== history.view.session) await dash.setView(history, sel || null, false);
  else dash.scheduleRender(history, true);
}
L2GL.sessions.list.onSelect = id => dash.setView(history, id || null, false);
$('sessionSel').addEventListener('change', () => L2GL.sessions.select($('sessionSel').value));
$('btnRename').addEventListener('click', () => L2GL.sessions.rename());

function confirmBox(text, onYes) {
  const box = $('confirmBox'); box.hidden = false; box.innerHTML = '';
  box.append(text + ' ');
  const yes = document.createElement('button'); yes.textContent = 'Tak, usuń'; yes.className = 'danger';
  const no = document.createElement('button'); no.textContent = 'Anuluj'; no.style.marginLeft = '6px';
  yes.onclick = async () => { box.hidden = true; await onYes(); }; no.onclick = () => { box.hidden = true; };
  box.append(yes, no);
}
$('btnClearSession').addEventListener('click', () => {
  const id = history.view.session;
  if (!id) return;
  confirmBox('Usunąć wszystkie zdarzenia tej sesji z magazynu? Tego nie da się cofnąć.', async () => {
    await L2GL.db.clearSession(id);
    if (id === ocr.state.session) { ocr.state.session = null; ocr.state.sessionCount = 0; await dash.setView(current, null, false); updateButtons(); }
    history.view.session = null; L2GL.sessions.list.selected = null; await refreshHistory(); status('Sesja usunięta.');
  });
});
$('btnClearAll').addEventListener('click', () => {
  if (ocr.state.running) { status('Najpierw zatrzymaj nasłuch.', 'bad'); return; }
  confirmBox('Usunąć wszystkie sesje i zdarzenia z magazynu przeglądarki? Tego nie da się cofnąć.', async () => {
    await L2GL.db.clearAll(); ocr.state.session = null; ocr.state.sessionCount = 0;
    await dash.setView(current, null, false); history.view.session = null; await refreshHistory(); updateButtons(); status('Magazyn wyczyszczony.');
  });
});

// ---------- ustawienia ----------
$('playerName').addEventListener('change', () => { msgs.opts.playerName = $('playerName').value.trim(); settings.set('playerName', msgs.opts.playerName); updateButtons(); charPill(); L2GL.track('gl_character', { has_character: hasName() }); });
// ---------- pasek sesji: postać, powiadomienia ----------
/** Pigułka z imieniem postaci z ustawień: zielona, gdy wybrana, czerwona, gdy nie; kliknięcie: ustawienia. */
function charPill() {
  const name = (msgs.opts.playerName || '').trim(), el = $('charPill');
  el.textContent = name || 'postać nie wybrana';
  el.className = 'pill char ' + (name ? 'ok' : 'bad');
  el.title = name ? `Postać: ${name}. Kliknij, żeby zmienić w ustawieniach.` : 'Imię postaci nie jest ustawione: bez niego obrażenia i łupy innych graczy mieszają się z Twoimi. Kliknij, żeby je wpisać.';
}
$('charPill').addEventListener('click', () => { showTab(3); $('playerName').focus(); $('playerName').scrollIntoView({ block: 'center' }); });
const notifyDlg = $('notifyDlg');
$('btnNotify').addEventListener('click', () => { L2GL.track('gl_notify_open', {}); notifyDlg.showModal(); L2GL.tools.renderChat(); });
$('notifyClose').addEventListener('click', () => notifyDlg.close());
notifyDlg.addEventListener('click', e => { if (e.target === notifyDlg) notifyDlg.close(); });   // kliknięcie w tło poza okienkiem
/** Tabela cen shotów: wiersze Soulshot / Spiritshot / Blessed Spiritshot, kolumny klas; domyślnie cena sklepowa, nadpisanie w ustawieniach. */
function buildShotPrices() {
  const table = $('shotPrices'), gd = window.L2_GAMEDATA;
  table.innerHTML = '';
  if (!gd) { table.innerHTML = '<tr><td>brak bazy gry</td></tr>'; return; }
  const saved = settings.get('shotPrices', {});
  const KINDS = ['Soulshot', 'Spiritshot', 'Blessed Spiritshot'], GRADES = ['', 'D', 'C', 'B', 'A', 'S'];
  const byCell = new Map();   // "rodzaj|klasa" -> [id, wpis]
  for (const [id, v] of Object.entries(gd.items)) {
    const m = /^(Blessed Spiritshot|Spiritshot|Soulshot)\b/.exec(v[0]);
    if (m) byCell.set(`${m[1]}|${v[2] || ''}`, [id, v]);
  }
  const head = document.createElement('tr'); head.innerHTML = '<th></th>' + GRADES.map(g => `<th class="num">${g || 'No Grade'}</th>`).join('');
  table.append(head);
  for (const kind of KINDS) {
    const tr = document.createElement('tr'); const th = document.createElement('th'); th.textContent = kind; tr.append(th);
    for (const g of GRADES) {
      const td = document.createElement('td'); tr.append(td);
      const cell = byCell.get(`${kind}|${g}`);
      if (!cell) { td.textContent = '–'; continue; }
      const [id, v] = cell;
      const inp = document.createElement('input'); inp.type = 'number'; inp.min = '0'; inp.step = '1';
      inp.value = saved[id] !== undefined && saved[id] !== '' ? saved[id] : (v[3] || 0);
      inp.title = `${v[0]}, cena sklepowa: ${v[3] || 0}`;
      inp.addEventListener('change', () => {
        const cur = settings.get('shotPrices', {});
        if (inp.value === '' || +inp.value === (v[3] || 0)) delete cur[id]; else cur[id] = +inp.value;
        settings.set('shotPrices', cur); dash.scheduleRender(current, true); dash.scheduleRender(history, true);
      });
      td.append(inp);
    }
    table.append(tr);
  }
}
$('shotsPerUse').addEventListener('change', () => { settings.set('shotsPerUse', +$('shotsPerUse').value || 1); dash.scheduleRender(current, true); dash.scheduleRender(history, true); });

function loadSettings() {
  buildShotPrices();
  $('playerName').value = settings.get('playerName', ''); msgs.opts.playerName = $('playerName').value; charPill();
  $('shotsPerUse').value = settings.get('shotsPerUse', 1);
  const r = settings.get('region', null);
  if (r) $('regionInfo').textContent = `${r.w}×${r.h} przy (${r.x}, ${r.y}), zapamiętany, zostanie przywrócony po wyborze okna`;
}

// ---------- start ----------
(async () => {
  loadSettings();
  if (window.L2_SYSTEMMSG) { msgs.build(window.L2_SYSTEMMSG); L2GL.templates.applySaved(); }
  else status('Brak pliku systemmsg.js obok strony: bez bazy komunikatów żadna linia nie zostanie rozpoznana.', 'bad');
  if (window.L2_GAMEDATA) msgs.buildDicts(window.L2_GAMEDATA);
  else status('Brak pliku gamedata.js obok strony: nazwy przedmiotów i potworów zostaną takie, jak odczytał OCR.', 'bad');
  // Otwarcie magazynu potrafi trwać kilka sekund (duża baza zdarzeń); w tym czasie przeglądarka wolniej reaguje też
  // na okno wyboru źródła, więc stan i czas otwarcia są widoczne w pigułce magazynu.
  const t0 = performance.now();
  try {
    await L2GL.db.open();
    const ms = performance.now() - t0, n = await L2GL.db.countEvents().catch(() => null);
    $('storeState').textContent = 'magazyn: IndexedDB'; $('storeState').className = 'pill on';
    L2GL.db.openInfo = `Otwarcie magazynu: ${(ms / 1000).toFixed(1)} s${n !== null ? `, zdarzeń w magazynie: ${n.toLocaleString('pl-PL')}` : ''}.`;
    if (ms > 1500) console.info(`L2GL: magazyn IndexedDB otwierał się ${(ms / 1000).toFixed(1)} s (zdarzeń: ${n})`);
  } catch (e) { $('storeState').textContent = 'magazyn: niedostępny, dane tylko w pamięci'; }
  // wybór źródła dopiero po połączeniu z magazynem: wcześniej przeglądarka otwierała okno wyboru z kilkusekundowym opóźnieniem
  $('btnShare').disabled = false; $('shareWait').hidden = true;
  try { await files.restoreFolder(); } catch (e) { console.warn('folder danych', e); }   // błąd nie blokuje dalszego startu
  showFolder();
  updateButtons();
  showTab(1);
  L2GL.lineFrames.init(); L2GL.marks.init(); L2GL.templates.init(); L2GL.importShots.init(showTab); L2GL.tips.init(); L2GL.tools.init(updateScreen);
  window.addEventListener('resize', () => { dash.scheduleRender(current); dash.scheduleRender(history); });
  window.l2gl = { cleanLines: L2GL.lines.clean, classify: msgs.classify, matchTemplate: msgs.match, db: L2GL.db, current, history, state: ocr.state, showTab }; // do testów z konsoli
})();
})();
