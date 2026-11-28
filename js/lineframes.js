// Podgląd OCR, panel "Klatki jednej linii": śledzi jedną linię czatu przez kolejne klatki podglądu (tak jak potok
// śledzi obserwowane linie: pozycja z dopasowania klatek, wyszukanie w oknie przy niepewnym dopasowaniu), zbiera
// do MAX_FRAMES jej zrzutów z różnym tłem i pokazuje każdy (wycinek, maska, obraz dla OCR, odczyt) oraz wynik
// ich połączenia: minimum (to robi potok), medianę (dla porównania) i minimum tylko z klatek, które wziąłby potok.
(() => {
const { $ } = L2GL;
const MAX_FRAMES = 16;   // tyle zrzutów linii zbieramy; potem śledzenie staje, żeby obraz się nie zmieniał w trakcie oglądania
const PAD = 2;           // margines pasa linii w pionie (jak w obrazie minimum potoku)
const DIFF = 6;          // nowy zrzut, gdy tło różni się od poprzedniego średnio o tyle poziomów (0-255) na kanał
const st = { prev: null, track: null, pick: null, regionH: 0, gen: 0 };

function start(line, idx) {
  st.gen++;
  st.track = { line, idx, first: line, miss: 0, strips: [], combos: [], potokAcc: null, t0: Date.now(), gone: false, full: false, dirty: true, gen: st.gen };
}

/** Pas linii wyrównany w pionie do pierwszego zrzutu (±2 px po pokryciu masek, jak accumulate w potoku). */
function alignedStrip(t, cur, img) {
  const W = cur.w, h = t.first.h, hh = h + PAD * 2;
  let best = { dy: 0, inter: -1 };
  for (let dy = -2; dy <= 2; dy++) {
    let inter = 0;
    for (let y = 0; y < h; y++) { const yy = y + dy; if (yy < 0 || yy >= cur.h) continue; for (let x = 0; x < W; x++) if (t.first.mask[y * W + x] && cur.mask[yy * W + x]) inter++; }
    if (inter > best.inter) best = { dy, inter };
  }
  const out = new Uint8ClampedArray(W * hh * 4), d = img.data;
  for (let y = 0; y < hh; y++) {
    const sy = cur.y0 - PAD + y + best.dy;
    if (sy < 0 || sy >= img.height) { for (let x = 0; x < W; x++) out[(y * W + x) * 4 + 3] = 255; continue; }
    out.set(d.subarray(sy * W * 4, (sy + 1) * W * 4), y * W * 4);
  }
  return new ImageData(out, W, hh);
}
function meanDiff(a, b) {
  let s = 0, n = 0;
  for (let i = 0; i < a.data.length; i += 4) { s += Math.abs(a.data[i] - b.data[i]) + Math.abs(a.data[i + 1] - b.data[i + 1]) + Math.abs(a.data[i + 2] - b.data[i + 2]); n += 3; }
  return n ? s / n : 0;
}
/** Linia tekstu z obrazu pasa (maska i obraz dla OCR liczone na nim jak na zwykłej klatce) albo null. */
function lineOf(data) {
  const ls = L2GL.image.segmentLines(L2GL.image.textMask(data));
  const l = ls.length ? ls.reduce((a, b) => b.ink > a.ink ? b : a) : null;
  return l && l.ink > 20 ? l : null;
}
/** Połączenie pasów piksel po pikselu: minimum albo mediana każdego kanału. */
function combine(strips, kind) {
  const { width: W, height: H } = strips[0], out = new Uint8ClampedArray(W * H * 4), vals = new Array(strips.length);
  for (let p = 0; p < out.length; p += 4) {
    for (let c = 0; c < 3; c++) {
      if (kind === 'min') { let m = 255; for (const s of strips) if (s.data[p + c] < m) m = s.data[p + c]; out[p + c] = m; }
      else { for (let k = 0; k < strips.length; k++) vals[k] = strips[k].data[p + c]; vals.sort((a, b) => a - b); out[p + c] = vals[(strips.length - 1) >> 1]; }
    }
    out[p + 3] = 255;
  }
  return new ImageData(out, W, H);
}

/** Klatka z podglądu na żywo (img: wycinek 1:1, tm: maska) i płótna podglądu do zaznaczenia śledzonej linii. */
function feed(img, tm, views) {
  const box = $('lineFrames');
  if (!box || box.closest('[hidden]')) { st.prev = null; return; }
  const im = L2GL.image, h = L2GL.ocr.trackHelpers, lines = im.segmentLines(tm);
  st.regionH = tm.h;
  const al = st.prev ? im.alignFrames(st.prev, lines, L2GL.ocr.THRESHOLD) : null;
  const shift = st.prev && al ? al.k : null;
  st.prev = lines;
  let fresh = false;
  if (st.pick !== null) {   // kliknięta linia w podglądzie
    const i = lines.findIndex(l => st.pick >= l.y0 && st.pick < l.y1); st.pick = null;
    if (i >= 0) { start(lines[i], i); fresh = true; }
  }
  if (!st.track && lines.length) { start(lines[lines.length - 1], lines.length - 1); fresh = true; }
  if (st.track && lines.length && st.track.first.w !== lines[0].w) st.track = null;   // inna szerokość obszaru: śledzenie od nowa
  const t = st.track;
  if (t && !t.gone && !t.full) {
    const loc = fresh ? { line: t.line, idx: t.idx } : h.locate(t, lines, shift);
    if (!loc) { if (h.missed(t, lines, shift)) { t.gone = true; t.dirty = true; } }
    else {
      t.line = loc.line; t.idx = loc.idx; t.miss = 0;
      const strip = alignedStrip(t, loc.line, img), last = t.strips[t.strips.length - 1];
      if (!last || meanDiff(strip, last.data) > DIFF) {
        // potok bierze klatkę do obrazu minimum, gdy maska linii różni się od ostatnio wziętej (ACC_DIST)
        const potok = !t.potokAcc || im.lineDistance(loc.line, t.potokAcc) > h.ACC_DIST;
        if (potok) t.potokAcc = loc.line;
        t.strips.push({ dt: Date.now() - t.t0, line: loc.line, data: strip, potok, read: null });
        if (t.strips.length >= MAX_FRAMES) t.full = true;
        t.combos = combos(t);
        t.dirty = true;
      }
    }
  }
  // zaznaczenie śledzonej linii na obrazach podglądu
  if (t && !t.gone && !t.full) for (const v of Object.values(views || {})) {
    if (!v || !v.height) continue;
    const k = v.height / tm.h, ctx = v.getContext('2d');
    ctx.strokeStyle = '#ff9f1a'; ctx.lineWidth = 1;
    ctx.strokeRect(0.5, Math.round(t.line.y0 * k) - 0.5, v.width - 1, Math.max(2, Math.round(t.line.h * k)) + 1);
  }
  if (t && t.dirty) { t.dirty = false; draw(); readPending(); }
}

function combos(t) {
  const all = t.strips.map(s => s.data), pot = t.strips.filter(s => s.potok).map(s => s.data), out = [];
  if (all.length < 2) return out;
  const mk = (label, data) => ({ label, data, line: lineOf(data), read: null });
  out.push(mk(`minimum z ${all.length}`, combine(all, 'min')));
  out.push(mk(`mediana z ${all.length}`, combine(all, 'median')));
  if (pot.length >= 2 && pot.length < all.length) out.push(mk(`minimum jak potok (${pot.length})`, combine(pot, 'min')));
  return out;
}

// ---------- odczyt OCR zrzutów i połączeń, po kolei w tle ----------
let reading = false;
async function readPending() {
  if (reading) return;
  reading = true;
  try {
    await L2GL.ocr.ensureWorker();
    for (;;) {
      const t = st.track; if (!t) break;
      if ($('lineFrames').closest('[hidden]')) break;   // panel niewidoczny: silnik OCR zostaje dla nasłuchu
      const item = t.strips.find(s => !s.read) || t.combos.find(c => !c.read);
      if (!item) break;
      const gen = t.gen;
      item.read = item.line ? await L2GL.ocr.readLine(item.line) : { text: '', conf: 0 };
      if (st.track && st.track.gen === gen) fillReads();
    }
  } catch (e) { L2GL.status('Klatki linii: ' + e.message, 'bad'); }
  finally { reading = false; }
}

const canvasOf = data => { const c = document.createElement('canvas'); c.width = data.width; c.height = data.height; c.getContext('2d').putImageData(data, 0, 0); return c; };
function maskCanvas(line) {
  const d = new ImageData(line.w, line.h);
  for (let i = 0; i < line.w * line.h; i++) { const v = line.mask[i] ? 255 : 0; d.data[i * 4] = d.data[i * 4 + 1] = d.data[i * 4 + 2] = v; d.data[i * 4 + 3] = 255; }
  return canvasOf(d);
}
function ocrCanvas(line) { const c = document.createElement('canvas'); L2GL.image.renderLine(line, 1, c); return c; }
function cell(el, cls) { const d = document.createElement('div'); d.className = cls || 'lf-cell'; if (typeof el === 'string') d.textContent = el; else if (el) d.append(el); return d; }
const readText = r => !r ? '…' : r.text ? `${r.text}  [${Math.round(r.conf)}]` : '(pusty odczyt)';

function row(rows, label, labelCls, data, line, item) {
  const txt = cell(readText(item.read), 'lf-cell lf-read');
  item.el = txt;
  rows.append(cell(label, labelCls), cell(canvasOf(data)), cell(line ? maskCanvas(line) : 'brak tekstu'), cell(line ? ocrCanvas(line) : ''), txt);
}
function draw() {
  const t = st.track, rows = $('lfRows'), info = $('lfInfo');
  if (!rows) return;
  rows.innerHTML = '';
  if (!t) { info.textContent = 'Brak linii w wycinku.'; return; }
  const n = t.strips.length, pot = t.strips.filter(s => s.potok).length;
  info.textContent = (t.gone ? 'Linia zniknęła z czatu. ' : t.full ? `Zebrano ${MAX_FRAMES} zrzutów, śledzenie zatrzymane. ` : 'Zbieram zrzuty: nowy, gdy tło pod linią się zmieni. ')
    + `Zrzuty: ${n}, z tego ${pot} wziąłby potok (oznaczone ●). Kliknij linię na obrazach wyżej, żeby śledzić inną.`;
  for (const s of ['', 'wycinek', 'maska', 'obraz dla OCR', 'odczyt [pewność]']) rows.append(cell(s, 'lf-head'));
  for (const c of t.combos) row(rows, c.label, 'lf-label min', c.data, c.line, c);
  if (t.combos.length) rows.append(cell('', 'lf-sep'));
  for (const s of t.strips) row(rows, `${s.potok ? '● ' : ''}+${(s.dt / 1000).toFixed(1).replace('.', ',')} s`, 'lf-label', s.data, s.line, s);
}
function fillReads() {
  const t = st.track; if (!t) return;
  for (const it of t.strips.concat(t.combos)) if (it.el) it.el.textContent = readText(it.read);
}

function init() {
  const box = $('lineFrames'); if (!box) return;
  $('lfNewest').addEventListener('click', () => { st.track = null; st.prev = null; });
  for (const id of ['ocrRaw', 'ocrMask', 'ocrView']) {
    const c = $(id);
    c.addEventListener('click', e => {
      if (!st.regionH) return;
      st.pick = Math.floor(e.offsetY / c.clientHeight * st.regionH);
    });
  }
}

L2GL.lineFrames = { feed, init, pause: () => { st.prev = null; }, MAX_FRAMES, state: st };   // state: do diagnostyki z konsoli
})();
