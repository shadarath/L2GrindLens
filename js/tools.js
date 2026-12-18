// Powiadomienia (okienko pod przyciskiem z dzwonkiem na pasku sesji) i pigułka celu:
// - z okna statusu (js/screen.js): regeneracja życia i many, mało życia, mało many;
// - z okna czatu (js/chatwatch.js): szept i wiadomości drużyny, klanu, okrzyki (po kolorze linii);
// - okno celu (js/screen.js): pigułka z nazwą (kolor: agresywny / nieagresywny), czas zabicia jako zdarzenie sesji.
// Każde powiadomienie osobno włączane, z wyborem dzwonek / głos (synteza mowy) / oba. Domyślnie włączone tylko
// "mało życia".
(() => {
const { settings, fmt } = L2GL;
const $ = id => document.getElementById(id);
const CFG_VERSION = 2;   // 2: domyślnie wyłączone wszystko poza "mało życia" (zapisane wcześniej włączenia są zerowane raz)
const DEF = {
  hpFull: false, hpFullPct: 95, mpFull: false, mpFullPct: 95, hpLow: true, hpLowPct: 30, mpLow: false, mpLowPct: 15,
  target: true,
  whisper: false, partyChat: false, clanChat: false, shout: false,
};
const KINDS = ['hpFull', 'mpFull', 'hpLow', 'mpLow', 'whisper', 'partyChat', 'clanChat', 'shout'];
const saved = settings.get('tools', {}) || {};
const cfg = { ...DEF, ...saved };
if ((saved.v || 1) < CFG_VERSION) for (const k of KINDS) cfg[k] = DEF[k];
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
      g.gain.setValueAtTime(0.0001, t + i * 0.18); g.gain.exponentialRampToValueAtTime(0.25, t + i * 0.18 + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + i * 0.18 + 0.16);
      o.start(t + i * 0.18); o.stop(t + i * 0.18 + 0.17);
    }
  } catch (e) { /* bez dźwięku */ }
}
function speak(text) {
  if (!window.speechSynthesis) return;
  const u = new SpeechSynthesisUtterance(text);
  u.lang = 'pl-PL'; u.rate = 1.1;
  const v = speechSynthesis.getVoices().find(x => x.lang && x.lang.toLowerCase().startsWith('pl'));
  if (v) u.voice = v;
  speechSynthesis.speak(u);
}
/**
 * Powiadomienie sposobem wybranym dla rodzaju `kind` (cfg.modes); `key` ogranicza powtórki tego samego
 * (np. 'mpFull', 'chat:whisper'); `warn`: niższy, podwójny dzwonek.
 */
function notify(kind, key, text, warn = false, force = false) {
  const now = Date.now();
  if (!force && now - (recent.get(key) || 0) < REPEAT_MS) return;
  recent.set(key, now);
  logLines.unshift(`${new Date(now).toLocaleTimeString('pl-PL')}  ${text}`); logLines.length = Math.min(logLines.length, 8);
  if ($('toolsLog')) $('toolsLog').textContent = logLines.join('\n');
  const mode = cfg.modes[kind] || 'both';
  if (key !== 'test') L2GL.track('gl_notify', { kind, mode });
  if (mode !== 'voice') beep(warn);
  if (mode !== 'sound') speak(text);
}

// ---------- okno statusu ----------
const arm = { hpFull: false, mpFull: false, hpLow: true, mpLow: true };
const pctOf = (v, max) => v != null && max ? 100 * v / max : null;
function onStatus(r) {
  const box = $('toolsStatus');
  if (!r) { if (box) box.textContent = L2GL.screen.st.geo ? 'brak odczytu' : 'okno statusu nie znalezione'; return; }
  const hp = pctOf(r.hp, r.hpMax), mp = pctOf(r.mp, r.mpMax);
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
    passive: 'Nieagresywny: atakuje dopiero wtedy, gdy go zaatakujesz.' + (social === undefined ? ' Baza gry nie mówi, czy pomaga potworom ze swojej grupy (socjalny).' : ''),
    unknown: 'Tej nazwy nie ma w bazie potworów (albo odczytała się z błędem), więc nie wiadomo, czy jest agresywny.',
  }[kind];
  el.dataset.tip = `${r.name || '?'}${mon ? `, poziom ${mon[1]}, XP ${fmt.n(mon[3])}` : ''}, HP ${r.hp}%.\n${why}`;
  L2GL.tip.refresh(el);
}
function onTarget(r) {
  const gd = window.L2_GAMEDATA, mon = r && r.id && gd && gd.monsters[r.id];
  targetPill(r, mon);
  if (!r) { fight.key = null; return; }
  const now = Date.now(), key = r.name;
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
      cfg[k] = el.type === 'checkbox' ? el.checked : Math.max(+el.min || 0, Math.min(+el.max || 1e9, +el.value || DEF[k]));
      if (el.type !== 'checkbox') el.value = cfg[k];
      save(); onChange();
      L2GL.track('gl_notify_setting', { setting: k, value: String(cfg[k]) });
    });
  }
  for (const el of document.querySelectorAll('[data-mode]')) {
    el.value = cfg.modes[el.dataset.mode] || 'both';
    el.addEventListener('change', () => { cfg.modes[el.dataset.mode] = el.value; save(); L2GL.track('gl_notify_setting', { setting: el.dataset.mode + '_mode', value: el.value }); notify(el.dataset.mode, 'test', el.options[el.selectedIndex].text, false, true); });
  }
  $('toolsTest').addEventListener('click', () => notify('test', 'test', 'Test powiadomienia', false, true));
  if (window.speechSynthesis) speechSynthesis.getVoices();   // lista głosów wczytuje się asynchronicznie
  setInterval(() => { if ($('notifyDlg').open) renderChat(); }, 5000);
  L2GL.chatWatch.state.onLine = onChatLine;
}
function resetSession() { Object.assign(fight, { key: null, full: 0, start: 0, done: false }); }

L2GL.tools = { cfg, init, notify, onStatus, onTarget, needsScreen, needsChat, resetSession, renderChat };
})();
