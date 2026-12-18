// Obserwator okna czatu (tego z zakładkami, nie okna komunikatów): bez OCR, tylko kolor nowych linii, który
// w Lineage 2 wyznacza kanał (szept, drużyna, klan, okrzyk...). Do powiadomień (okienko pod dzwonkiem na pasku sesji).
// Kolory komunikatów systemowych gracz ustawia sam i bywają te same (np. purpurowy jak szept), więc rozróżnienie
// działa tylko w oknie czatu; w okno komunikatów nie zaglądamy.
(() => {
const im = () => L2GL.image;
// [klucz, nazwa, r, g, b]: barwy kanałów z ustawień czatu w grze (Options → Chat); czat świata zmierzony na zrzutach
// (w grze jest przygaszony różowy, jaśniejszy w oknie ustawień)
const CHANNELS = [
  ['general', 'ogólny', 255, 255, 255], ['trade', 'handel', 230, 150, 240], ['party', 'drużyna', 40, 255, 40],
  ['clan', 'klan', 125, 125, 255], ['alliance', 'sojusz ($)', 120, 255, 150], ['alliance2', 'sojusz (`)', 255, 255, 170],
  ['shout', 'okrzyk', 255, 120, 40], ['whisper', 'szept', 255, 40, 255], ['hero', 'głos bohatera', 60, 160, 255],
  ['world', 'czat świata', 188, 120, 117],
];
const REF = CHANNELS.map(([key, name, r, g, b]) => { const m = Math.max(r, g, b); return { key, name, v: [r / m, g / m, b / m] }; });
const MAX_DIST = 0.3;     // odległość barwy (składowe podzielone przez największą) do wzorca kanału
const TICK_MS = 1500;
const FIND_MS = 10000;    // szukanie okna czatu na całej klatce, gdy go nie ma, i kontrola co tyle ms
const MAX_NEW = 4;        // więcej nowych linii naraz: raczej przewinięcie albo zmiana okna, bez powiadomień

/** Kanał z barwy tekstu: {key, name} albo null. */
function channelOf(r, g, b) {
  const m = Math.max(r, g, b); if (m < 60) return null;
  const v = [r / m, g / m, b / m];
  let best = null, bd = MAX_DIST;
  for (const c of REF) { const d = Math.hypot(v[0] - c.v[0], v[1] - c.v[1], v[2] - c.v[2]); if (d < bd) { bd = d; best = c; } }
  return best;
}
/**
 * Kanał linii: głosowanie jasnych pikseli maski (co najmniej 70% najjaśniejszego), każdy wskazuje najbliższy kanał.
 * Średnia z pikseli nie działała: białe ikony przedmiotów [?] i żółte "(8/12)" wyszukiwarki drużyn przesuwały barwę
 * linii czatu świata na biały albo jasnożółty. Zwraca {ch, share, rgb} (ch null, gdy żaden kanał nie ma 50% głosów).
 */
function lineChannel(img, line) {
  const d = img.data, w = img.width;
  let top = 0;
  for (let y = 0; y < line.h; y++) for (let x = 0; x < line.w; x++) {
    if (!line.mask[y * line.w + x]) continue;
    const i = ((line.y0 + y) * w + x) * 4, v = Math.max(d[i], d[i + 1], d[i + 2]); if (v > top) top = v;
  }
  const votes = new Map();
  let n = 0;
  for (let y = 0; y < line.h; y++) for (let x = 0; x < line.w; x++) {
    if (!line.mask[y * line.w + x]) continue;
    const i = ((line.y0 + y) * w + x) * 4;
    if (Math.max(d[i], d[i + 1], d[i + 2]) < 0.7 * top) continue;
    n++;
    const c = channelOf(d[i], d[i + 1], d[i + 2]);
    if (c) { const v = votes.get(c) || { k: 0, r: 0, g: 0, b: 0 }; v.k++; v.r += d[i]; v.g += d[i + 1]; v.b += d[i + 2]; votes.set(c, v); }
  }
  let best = null, bv = null;
  for (const [c, v] of votes) if (!bv || v.k > bv.k) { best = c; bv = v; }
  if (!bv) return { ch: null, share: 0, rgb: null };
  const share = bv.k / n;
  return { ch: share >= 0.5 ? best : null, share, rgb: [bv.r / bv.k, bv.g / bv.k, bv.b / bv.k].map(Math.round) };
}

const state = { rect: null, prev: null, timer: null, lastFind: 0, onLine: null, canvas: document.createElement('canvas'), counts: {} };

function find() {
  const cap = L2GL.capture, [w, h] = cap.srcSize();
  state.lastFind = Date.now();
  if (!cap.state.source || !w || !h) return null;
  const img = im().grabRegion(cap.state.source, { x: 0, y: 0, w, h }, state.canvas);
  const chats = L2GL.layout.analyze(img, L2GL.screen.st.geo).chats.filter(c => c.tabs);
  chats.sort((a, b) => b.n - a.n);
  const c = chats[0];
  if (!c) { state.rect = null; state.prev = null; return null; }
  const moved = !state.rect || Math.abs(state.rect.x - c.rect.x) + Math.abs(state.rect.y - c.rect.y) + Math.abs(state.rect.h - c.rect.h) > 8;
  if (moved) { state.rect = c.rect; state.prev = null; }
  return c;
}

function tick() {
  const cap = L2GL.capture;
  if (!cap.state.source) return;
  if (!state.rect || Date.now() - state.lastFind > FIND_MS) find();
  if (!state.rect) return;
  const img = im().grabRegion(cap.state.source, state.rect, state.canvas);
  const lines = im().segmentLines(im().textMask(img));
  const prev = state.prev;
  state.prev = lines;
  if (!prev || !lines.length) return;
  let fresh;
  const al = prev.length >= 3 && lines.length >= 3 ? im().alignFrames(prev, lines) : null;
  if (al) fresh = al.k >= 0 ? lines.slice(al.overlap) : [];   // jak w js/ocr.js: nowe są pod częścią wspólną
  else {
    // mało linii albo brak dopasowania: nowe to końcowe linie, których nie było w poprzedniej klatce
    fresh = [];
    for (let i = lines.length - 1; i >= 0 && !im().presentIn(lines[i], prev); i--) fresh.unshift(lines[i]);
    if (fresh.length === lines.length && prev.length) fresh = [];   // wszystko inne: inne okno albo przewinięcie
  }
  if (!fresh.length || fresh.length > MAX_NEW) return;
  for (const l of fresh) {
    const { ch } = lineChannel(img, l);
    if (!ch) continue;
    state.counts[ch.key] = (state.counts[ch.key] || 0) + 1;
    if (state.onLine) state.onLine(ch, l);
  }
}

function run(on) {
  if (on && !state.timer) { state.lastFind = 0; state.timer = setInterval(() => { try { tick(); } catch (e) { console.warn('chatwatch', e); } }, TICK_MS); }
  if (!on && state.timer) { clearInterval(state.timer); state.timer = null; state.prev = null; }
}
function resetSource() { state.rect = null; state.prev = null; state.lastFind = 0; }

L2GL.chatWatch = { CHANNELS, channelOf, lineChannel, state, run, resetSource, find, tick };
})();
