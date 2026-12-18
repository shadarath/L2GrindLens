// Powiadomienia (okienko pod przyciskiem z dzwonkiem na pasku sesji) i pigułka celu:
// - z okna statusu (js/screen.js): regeneracja życia i many, mało życia, mało many;
// - z okna czatu (js/chatwatch.js): szept i wiadomości drużyny, klanu, okrzyki (po kolorze linii);
// - okno celu (js/screen.js): pigułka z nazwą (kolor: agresywny / nieagresywny), czas zabicia jako zdarzenie sesji;
// - alarm (domyślnie wyłączony): obrażenia, a Ty od 4 s nic nie robisz (komunikaty sesji + okno statusu i celu).
// Każde powiadomienie osobno włączane, z wyborem dzwonek / głos (synteza mowy) / oba. Domyślnie włączone tylko
// "mało życia".
(() => {
const { settings, fmt } = L2GL;
const $ = id => document.getElementById(id);
// 2: domyślnie wyłączone wszystko poza "mało życia" (zapisane wcześniej włączenia są zerowane raz);
// 3: domyślna głośność 100% (zapisane dawne domyślne 80% podnoszone raz)
const CFG_VERSION = 3;
const DEF = {
  hpFull: false, hpFullPct: 95, mpFull: false, mpFullPct: 95, hpLow: true, hpLowPct: 30, mpLow: false, mpLowPct: 15,
  target: true, alarm: false,
  volume: 100, mute: false,   // wspólne dla wszystkich powiadomień, także alarmu
  whisper: false, partyChat: false, clanChat: false, shout: false,
};
const KINDS = ['hpFull', 'mpFull', 'hpLow', 'mpLow', 'whisper', 'partyChat', 'clanChat', 'shout'];
const saved = settings.get('tools', {}) || {};
const cfg = { ...DEF, ...saved };
if ((saved.v || 1) < 2) for (const k of KINDS) cfg[k] = DEF[k];
if ((saved.v || 1) < 3 && cfg.volume === 80) cfg.volume = DEF.volume;
cfg.v = CFG_VERSION;
// sposób powiadomienia dla każdego rodzaju: 'sound' (dzwonek), 'voice' (głos), 'both'; dawniej wspólne pola sound i voice
const oldMode = cfg.sound === false && cfg.voice !== false ? 'voice' : cfg.voice === false ? 'sound' : 'both';
cfg.modes = { ...Object.fromEntries(KINDS.map(k => [k, /Chat$|^whisper$|^shout$/.test(k) ? 'sound' : oldMode])), ...(cfg.modes || {}) };
for (const k of ['sound', 'voice', 'system', 'buffWarn', 'buffWarnSec', 'buffEnd', 'aggro']) delete cfg[k];   // opcje usunięte
const save = () => settings.set('tools', cfg);
save();
const REPEAT_MS = 15000;          // to samo powiadomienie najwyżej raz na tyle ms
const HYST = 5;                   // punkty procentowe: próg musi zostać przekroczony w drugą stronę, żeby znów powiadomić

// ---------- powiadomienia ----------
const recent = new Map(), logLines = [];
let audio = null;
/** Krótki sygnał: wyższy dla informacji, niższy podwójny dla ostrzeżeń. */
function beep(warn) {
  try {
    audio = audio || new (window.AudioContext || window.webkitAudioContext)();
    const t = audio.currentTime;
    for (const [i, f] of (warn ? [440, 330] : [880]).entries()) {
      const o = audio.createOscillator(), g = audio.createGain();
      o.frequency.value = f; o.connect(g); g.connect(audio.destination);
      g.gain.setValueAtTime(0.0001, t + i * 0.18); g.gain.exponentialRampToValueAtTime(0.0001 + 0.3 * cfg.volume / 100, t + i * 0.18 + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + i * 0.18 + 0.16);
      o.start(t + i * 0.18); o.stop(t + i * 0.18 + 0.17);
    }
  } catch (e) { /* bez dźwięku */ }
}
const audible = () => !cfg.mute && cfg.volume > 0;
function speak(text) {
  if (!window.speechSynthesis || !audible()) return null;
  const u = new SpeechSynthesisUtterance(text);
  u.lang = 'pl-PL'; u.rate = 1.1; u.volume = cfg.volume / 100;
  const v = speechSynthesis.getVoices().find(x => x.lang && x.lang.toLowerCase().startsWith('pl'));
  if (v) u.voice = v;
  speechSynthesis.speak(u);
  return u;
}
function logLine(text) {
  logLines.unshift(`${new Date().toLocaleTimeString('pl-PL')}  ${text}`); logLines.length = Math.min(logLines.length, 8);
  if ($('toolsLog')) $('toolsLog').textContent = logLines.join('\n');
}
/**
 * Powiadomienie sposobem wybranym dla rodzaju `kind` (cfg.modes); `key` ogranicza powtórki tego samego
 * (np. 'mpFull', 'chat:whisper'); `warn`: niższy, podwójny dzwonek.
 */
function notify(kind, key, text, warn = false, force = false) {
  const now = Date.now();
  if (!force && now - (recent.get(key) || 0) < REPEAT_MS) return;
  recent.set(key, now);
  logLine(text);
  const mode = cfg.modes[kind] || 'both';
  if (key !== 'test') L2GL.track('gl_notify', { kind, mode });
  if (mode !== 'voice' && audible()) beep(warn);
  if (mode !== 'sound') speak(text);
}

// ---------- okno statusu ----------
const arm = { hpFull: false, mpFull: false, hpLow: true, mpLow: true };
const pctOf = (v, max) => v != null && max ? 100 * v / max : null;
let lastMp = null, lastHp = null;
function onStatus(r) {
  const box = $('toolsStatus');
  if (!r) { if (box) box.textContent = L2GL.screen.st.geo ? 'brak odczytu' : 'okno statusu nie znalezione'; return; }
  const hp = pctOf(r.hp, r.hpMax), mp = pctOf(r.mp, r.mpMax);
  if (hp != null) {
    if (r.hp === 0 && lastHp > 0 && (!r.fill || r.fill.hp < 0.02)) onDeath();   // pusty pasek: nie pomyłka odczytu liczby
    else if (r.hp > 0) dead = false;
    if (r.hp != null && lastHp != null && r.hp < lastHp) alarm.hpDropAt = Date.now();   // życie spada: alarm trwa
    if (r.hp != null) lastHp = r.hp;
    alarm.hp = hp;
  }
  // spadek MP (więcej niż 1% i 2 punkty): użyta umiejętność, także gdy jej komunikat się nie odczytał
  if (r.mp != null && lastMp != null && r.mp < lastMp - Math.max(2, 0.01 * (r.mpMax || 0))) playerAction();
  if (r.mp != null) lastMp = r.mp;
  if (box) box.textContent = `HP ${r.hp ?? '?'}/${r.hpMax ?? '?'}${hp != null ? ` (${Math.round(hp)}%)` : ''}   MP ${r.mp ?? '?'}/${r.mpMax ?? '?'}${mp != null ? ` (${Math.round(mp)}%)` : ''}   XP ${r.xp != null ? String(r.xp).replace('.', ',') + '%' : '?'}`;
  if (mp != null) {
    if (mp < cfg.mpFullPct - HYST) arm.mpFull = true;
    else if (mp >= cfg.mpFullPct && arm.mpFull) { arm.mpFull = false; if (cfg.mpFull) notify('mpFull', 'mpFull', 'Mana zregenerowana'); }
    if (mp >= cfg.mpLowPct + HYST) arm.mpLow = true;
    else if (mp < cfg.mpLowPct && arm.mpLow) { arm.mpLow = false; if (cfg.mpLow) notify('mpLow', 'mpLow', 'Mało many', true); }
  }
  if (hp != null) {
    if (hp < cfg.hpFullPct - HYST) arm.hpFull = true;
    else if (hp >= cfg.hpFullPct && arm.hpFull) { arm.hpFull = false; if (cfg.hpFull) notify('hpFull', 'hpFull', 'Życie zregenerowane'); }
    if (hp >= cfg.hpLowPct + HYST) arm.hpLow = true;
    else if (hp < cfg.hpLowPct && hp > 0 && arm.hpLow) { arm.hpLow = false; if (cfg.hpLow) notify('hpLow', 'hpLow', 'Mało życia', true); }
  }
}

// ---------- alarm ----------
// Obrażenia, a gracz nic nie robi: po ALARM_IDLE_MS od pierwszego trafienia bez żadnej własnej akcji (i od ostatniej
// akcji) co 8 s ostrzeżenie: dwa razy "Uwaga, jesteś atakowany", potem zwroty z ATTACK_MORE w losowej kolejności.
// HP poniżej 1/3: raz dłuższa fraza, potem co 3 s "mejdej" (fonetycznie, żeby polski głos przeczytał "Mayday"),
// a poniżej 5% HP "Achtung!".
// HP 0 albo komunikat o śmierci: koniec alarmu (zdanie "Pozostaje załkać." mówi onDeath przy każdej śmierci, gdy
// włączone jest powiadomienie "mało życia"). Każda akcja gracza (cios, umiejętność, użycie
// przedmiotu, shot, zmiana celu, spadek MP) od razu ucisza alarm; cichnie też, gdy życie od ALARM_CALM_MS nie spadło
// (bez odczytu HP z okna statusu: gdy od tyle czasu nie było komunikatu o obrażeniach).
// Działa tylko w trakcie nasłuchu (komunikaty o obrażeniach i akcjach pochodzą z sesji). Ruchu postaci nie widać.
const ALARM_IDLE_MS = 4000, ALARM_CALM_MS = 6000, ALARM_TICK_MS = 250;
const ATTACK_MORE = ['Jesteś atakowany!', 'Biją cię!', 'Spuszczają ci manto!', 'Jesteś workiem treningowym!', 'Dostajesz po głowie!',
  'Obrywasz!', 'Ktoś cię tłucze!', 'Ktoś się do ciebie dobiera!'];
let attackBag = [];
/** Kolejny zwrot z ATTACK_MORE: losowa kolejność bez powtórzeń, aż lista się wyczerpie (i nie ten sam dwa razy z rzędu). */
function nextAttackText() {
  if (!attackBag.length) {
    const last = attackBag.last;
    attackBag = ATTACK_MORE.slice().sort(() => Math.random() - 0.5);
    if (attackBag[0] === last) attackBag.push(attackBag.shift());
  }
  const t = attackBag.shift(); attackBag.last = t; return t;
}
const ALARM_TEXT = { attack: 'Uwaga, jesteś atakowany.', low: 'Ło matko przenajświętsza, już dwie trzecie życia znikły!', mayday: 'Mejdej!', achtung: 'Achtung!', dead: 'Pozostaje załkać.' };
// stage: 0 atak, 1 fraza o HP, 2 mejdej; said: ile ostrzeżeń o ataku padło; hpDropAt / lastHitAt: ostatni spadek HP / komunikat o obrażeniach
const alarm = { on: false, stage: 0, next: 0, said: 0, firstHit: 0, lastAction: 0, hp: null, hpDropAt: 0, lastHitAt: 0 };
// akcje gracza wg typów zdarzeń z komunikatów (js/messages.js); chybienie tylko własne (bez pola src)
const ACTION_TYPES = new Set(['dmg_dealt', 'skill', 'use_item', 'crit', 'cast_fail', 'cooldown', 'shot', 'sweep_fail', 'pickup_fail', 'range', 'resource']);
function playerAction() {
  alarm.lastAction = Date.now(); alarm.firstHit = 0; dead = false;   // akcja: postać żyje
  if (alarm.on) stopAlarm();
}
function stopAlarm(keepSpeech) {
  alarm.on = false; alarm.firstHit = 0;
  if (!keepSpeech && window.speechSynthesis) speechSynthesis.cancel();
}
function alarmSay(text) {
  if (window.speechSynthesis) speechSynthesis.cancel();   // bez kolejki: alarm mówi zawsze to, co aktualne
  return speak(text);
}
function alarmTick() {
  if (!cfg.alarm || !L2GL.ocr.state.running) { if (alarm.on) stopAlarm(); if (!L2GL.ocr.state.running) alarm.firstHit = 0; return; }
  const now = Date.now();
  // spokój: życie od ALARM_CALM_MS nie spada (bez odczytu HP: brak nowych komunikatów o obrażeniach)
  const calm = now - (alarm.hp != null ? alarm.hpDropAt : alarm.lastHitAt) >= ALARM_CALM_MS;
  if (calm && alarm.hp !== 0) {
    if (alarm.on) { stopAlarm(); logLine('Alarm: życie przestało spadać'); }
    alarm.firstHit = 0;
    return;
  }
  if (!alarm.on) {
    if (!alarm.firstHit || now - alarm.firstHit < ALARM_IDLE_MS || now - alarm.lastAction < ALARM_IDLE_MS) return;
    Object.assign(alarm, { on: true, stage: 0, next: 0, said: 0 });
    logLine('Alarm: obrażenia bez Twojej akcji');
  }
  if (alarm.hp === 0) { onDeath(); return; }
  if (alarm.stage === 0 && alarm.hp != null && alarm.hp < 100 / 3) {
    alarm.stage = 1; alarm.next = Infinity;
    const u = alarmSay(ALARM_TEXT.low);
    const after = () => { if (alarm.on && alarm.stage === 1) { alarm.stage = 2; alarm.next = Date.now(); } };
    if (u) { u.onend = after; u.onerror = after; } else after();
    return;
  }
  if (now < alarm.next) return;
  if (alarm.stage === 0) { alarmSay(alarm.said++ < 2 ? ALARM_TEXT.attack : nextAttackText()); alarm.next = now + 8000; }
  else if (alarm.stage === 2) { alarmSay(alarm.hp != null && alarm.hp < 5 ? ALARM_TEXT.achtung : ALARM_TEXT.mayday); alarm.next = now + 3000; }
}
/**
 * Śmierć postaci (HP spada do 0 w oknie statusu albo komunikat o śmierci), raz na śmierć: kończy alarm, a gdy włączone
 * jest powiadomienie "mało życia", głos mówi "Pozostaje załkać." (także bez alarmu i poza sesją, jeśli widać okno statusu).
 */
let dead = false;
function onDeath() {
  if (dead) return;
  dead = true; alarm.hp = 0; alarm.firstHit = 0;
  if (alarm.on) stopAlarm();
  if (cfg.hpLow) { logLine(ALARM_TEXT.dead); alarmSay(ALARM_TEXT.dead); }
}
/** Zdarzenia z komunikatów sesji: obrażenia otrzymane uzbrajają alarm, własne akcje go uciszają. */
function onEvents(events) {
  const me = (L2GL.messages.opts.playerName || '').trim();
  for (const ev of events) {
    const f = ev.fields || {};
    if (ACTION_TYPES.has(ev.type) || (ev.type === 'miss' && !f.src && !f.who)) playerAction();
    else if (ev.type === 'dmg_received' && f.dmg && (!f.target || f.target === me || /^you$/i.test(f.target))) { alarm.lastHitAt = Date.now(); if (!alarm.firstHit) alarm.firstHit = alarm.lastHitAt; }
    else if (ev.type === 'death') onDeath();
  }
}

// ---------- okno celu ----------
// Czas zabicia: od ostatniego odczytu z pełnym HP (początek walki) do odczytu z HP 0 tego samego celu; w trakcie
// sesji jako zdarzenie target_kill (w dzienniku: "czasy zabicia").
const fight = { key: null, full: 0, start: 0, done: false };
/**
 * Pigułka celu na pasku sesji: nazwa na pomarańczowo (agresywny), żółto (socjalny: pomaga potworom ze swojej grupy)
 * albo niebiesko (nieagresywny); szara, gdy potwora nie ma w bazie. Dół pigułki to pasek HP. Dymek: poziom, XP, HP
 * i wyjaśnienie statusu. Socjalność: monsters[id][9], jeśli baza ją kiedyś poda (dziś jej nie ma).
 */
function targetPill(r, mon) {
  const el = $('targetPill'); if (!el) return;
  el.hidden = !r;
  if (!r) { L2GL.tip.refresh(el); return; }
  const social = mon && mon[9];
  const kind = !mon ? 'unknown' : mon[5] ? 'aggro' : social ? 'social' : 'passive';
  el.className = 'pill tgt has-tip ' + kind;
  el.textContent = r.name || '?';
  el.style.setProperty('--hp', r.hp + '%');
  const why = {
    aggro: 'Agresywny: atakuje sam, gdy znajdziesz się w jego zasięgu.',
    social: 'Socjalny: sam nie zaczyna walki, ale rusza na pomoc, gdy w pobliżu atakujesz potwora z jego grupy.',
    passive: 'Nieagresywny: atakuje dopiero wtedy, gdy go zaatakujesz.',
    unknown: 'Nieznany potwór: nie wiadomo, czy jest agresywny.',
  }[kind];
  el.dataset.tip = `${r.name || '?'}${mon ? `, poziom ${mon[1]}, XP ${fmt.n(mon[3])}` : ''}, HP ${r.hp}%.\n${why}`;
  L2GL.tip.refresh(el);
}
function onTarget(r) {
  const gd = window.L2_GAMEDATA, mon = r && r.id && gd && gd.monsters[r.id];
  targetPill(r, mon);
  if (!r) { fight.key = null; return; }
  const now = Date.now(), key = r.name;
  if (fight.key && fight.key !== key) playerAction();   // wybór innego celu
  if (fight.key !== key) Object.assign(fight, { key, full: r.hp >= 99 ? now : 0, start: 0, done: false });
  if (r.hp >= 99) { fight.full = now; fight.done = false; }
  else if (!fight.start && fight.full) fight.start = fight.full;
  if (r.hp === 0 && fight.start && !fight.done) {
    fight.done = true;
    const sec = Math.round((now - fight.start) / 100) / 10;
    if (L2GL.ocr.state.running) L2GL.ocr.addEvents([{ text: `${key}: zabity w ${sec.toFixed(1).replace('.', ',')} s`, type: 'target_kill', fields: { target: key, targetId: r.id || undefined, sec } }]);
  }
}

// ---------- okno czatu ----------
const CHAT_CFG = { whisper: 'whisper', party: 'partyChat', clan: 'clanChat', shout: 'shout' };
const CHAT_TEXT = { whisper: 'Szept', party: 'Wiadomość od drużyny', clan: 'Wiadomość od klanu', shout: 'Okrzyk na czacie' };
const needsChat = () => Object.values(CHAT_CFG).some(k => cfg[k]);
function onChatLine(ch) {
  const k = CHAT_CFG[ch.key];
  if (k && cfg[k]) notify(k, 'chat:' + ch.key, CHAT_TEXT[ch.key], false);
  renderChat();
}
function renderChat() {
  const box = $('toolsChat'); if (!box) return;
  const st = L2GL.chatWatch.state;
  if (!needsChat()) { box.textContent = ''; return; }
  if (!L2GL.capture.state.source) { box.textContent = 'brak obrazu gry'; return; }
  if (!st.rect) { box.textContent = 'Nie widzę okna czatu z zakładkami (szukam co 10 s).'; return; }
  const counts = L2GL.chatWatch.CHANNELS.filter(c => st.counts[c[0]]).map(c => `${c[1]} ${st.counts[c[0]]}`);
  box.textContent = `Okno czatu ${st.rect.w}×${st.rect.h} przy (${st.rect.x}, ${st.rect.y}). Nowe linie: ${counts.join(', ') || 'jeszcze żadnej'}.`;
}

// ---------- ustawienia w okienku ----------
/** Czy potrzebny odczyt okien gry (okno statusu i celu) poza sesją i podglądem OCR. */
const needsScreen = () => cfg.hpFull || cfg.mpFull || cfg.hpLow || cfg.mpLow || cfg.target;
let onChange = () => {};
function init(changed) {
  onChange = changed || onChange;
  for (const el of document.querySelectorAll('[data-tool]')) {
    const k = el.dataset.tool;
    if (el.type === 'checkbox') el.checked = !!cfg[k]; else el.value = cfg[k];
    el.addEventListener('change', () => {
      const v = el.value === '' ? NaN : +el.value;
      cfg[k] = el.type === 'checkbox' ? el.checked : Math.max(+el.min || 0, Math.min(+el.max || 1e9, Number.isFinite(v) ? v : DEF[k]));
      if (el.type !== 'checkbox') el.value = cfg[k];
      save(); onChange(); showVolume();
      if (k === 'mute' && cfg.mute && window.speechSynthesis) speechSynthesis.cancel();   // wyciszenie przerywa też trwającą wypowiedź (alarm)
      if (k === 'volume') notify('test', 'test', 'Głośność ' + cfg.volume + ' procent', false, true);
      L2GL.track('gl_notify_setting', { setting: k, value: String(cfg[k]) });
    });
  }
  for (const el of document.querySelectorAll('[data-mode]')) {
    el.value = cfg.modes[el.dataset.mode] || 'both';
    el.addEventListener('change', () => { cfg.modes[el.dataset.mode] = el.value; save(); L2GL.track('gl_notify_setting', { setting: el.dataset.mode + '_mode', value: el.value }); notify(el.dataset.mode, 'test', el.options[el.selectedIndex].text, false, true); });
  }
  document.querySelector('[data-tool="volume"]').addEventListener('input', e => { $('toolsVolume').textContent = e.target.value + '%'; });
  showVolume();
  $('toolsTest').addEventListener('click', () => notify('test', 'test', 'Test powiadomienia', false, true));
  if (window.speechSynthesis) speechSynthesis.getVoices();   // lista głosów wczytuje się asynchronicznie
  setInterval(() => { if ($('notifyDlg').open) renderChat(); }, 5000);
  setInterval(alarmTick, ALARM_TICK_MS);
  L2GL.chatWatch.state.onLine = onChatLine;
}
/** Głośność obok suwaka; przy wyciszeniu przycisk na pasku zakładek mówi o tym, żeby nie zapomnieć o włączeniu. */
function showVolume() {
  if ($('toolsVolume')) $('toolsVolume').textContent = cfg.volume + '%';
  const b = $('btnNotify'); if (!b) return;
  b.classList.toggle('muted', !audible());
  b.lastChild.textContent = audible() ? ' Powiadomienia' : ' Powiadomienia wyciszone';
}
function resetSession() { Object.assign(fight, { key: null, full: 0, start: 0, done: false }); stopAlarm(); Object.assign(alarm, { lastAction: 0, hp: null, hpDropAt: 0, lastHitAt: 0 }); lastMp = lastHp = null; dead = false; }

L2GL.tools = { cfg, init, notify, onStatus, onTarget, onEvents, alarm, needsScreen, needsChat, resetSession, renderChat };
})();
