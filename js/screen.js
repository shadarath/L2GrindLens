// Okna gry poza czatem, czytane z obrazu okna gry: na razie okno statusu (paski HP, MP i XP z liczbami).
// Okno jest szukane na pełnej klatce raz (potem co LOCATE_MS, dopóki się nie znajdzie), a odczyt co READ_MS bierze
// tylko jego mały wycinek. Wartości z liczb na paskach ("74/183", "87,12%"), czytanych wzorcami znaków fontu gry
// (Tesseract tylko, gdy znak do żadnego nie pasuje, np. inna skala interfejsu); długość wypełnienia paska jest tylko
// kontrolą, bo przy niskim HP pasek miga i bywa ciemnoczerwony (64,34,26 zamiast 140,55,50).
(() => {
const { status, settings } = L2GL;
const cap = L2GL.capture.state;
const READ_MS = 1000;      // odczyt okna statusu co tyle ms
const LOCATE_MS = 10000;   // ponowne szukanie okna, gdy nie jest znalezione
const LOST_READS = 5;      // tyle kolejnych odczytów bez żadnej liczby: okno uznane za przesunięte, szukamy od nowa
const LABEL_W = 28;        // napis "HP"/"MP" na początku paska (od lewej krawędzi paska), pomijany w OCR liczb
const OCR_SCALE = 3;

// ---------- lokalizacja ----------
// Kolory wypełnienia pasków (sesje debug 2026-11-14 i 2026-11-15, 3440x1440): HP 140,55,50, MP 10,64,152.
// Przy niskim HP pasek miga ciemniejszą czerwienią (do 64,34,26): luźny próg tylko, gdy ścisły nie da pary, bo luźny
// łapie też czerwonawy świat gry obok okna (pas sklejony z tłem od x=1853 do końca paska).
const isRed = (r, g, b) => r >= 90 && r > 1.8 * g && r > 1.8 * b;
const isDimRed = (r, g, b) => r >= 50 && r >= 1.5 * g && r >= 1.5 * b;
const isBlue = (r, g, b) => b >= 100 && b > g + 50 && b > r + 60;

/**
 * Poziome pasy pikseli spełniających `test`: odcinki w wierszach (przerwy do maxGap px, np. cyfry na pasku) łączone
 * z odcinkami wierszy niżej, gdy pokrywają się w poziomie; potem pasy w tych samych wierszach rozcięte napisem "HP"
 * sklejane w jeden. Zwraca pasy wysokości 6-14 px: {x0, x1, y0, y1}.
 */
function bands(img, test, minLen = 4, maxGap = 10, minH = 6, maxH = 14) {
  const { width: w, height: h, data: d } = img, open = [], done = [];
  const overlaps = (b, a, z) => Math.min(b.x1, z) - Math.max(b.x0, a) >= 0.7 * Math.min(b.x1 - b.x0, z - a);
  for (let y = 0; y < h; y++) {
    const runs = [];
    let x0 = -1, last = -1;
    for (let x = 0, p = y * w * 4; x < w; x++, p += 4) {
      if (!test(d[p], d[p + 1], d[p + 2])) continue;
      if (x0 < 0 || x - last > maxGap) { if (x0 >= 0 && last - x0 + 1 >= minLen) runs.push([x0, last]); x0 = x; }
      last = x;
    }
    if (x0 >= 0 && last - x0 + 1 >= minLen) runs.push([x0, last]);
    for (const b of open) b.hit = false;
    for (const [a, z] of runs) {
      const b = open.find(o => !o.hit && overlaps(o, a, z));
      if (b) { b.hit = true; b.y1 = y + 1; b.x0 = Math.min(b.x0, a); b.x1 = Math.max(b.x1, z); }
      else open.push({ x0: a, x1: z, y0: y, y1: y + 1, hit: true });
    }
    for (let i = open.length - 1; i >= 0; i--) if (!open[i].hit) { done.push(open[i]); open.splice(i, 1); }
  }
  done.push(...open);
  const out = done.filter(b => b.y1 - b.y0 >= minH && b.y1 - b.y0 <= maxH).sort((a, b) => a.x0 - b.x0);
  // sklejanie kawałków jednego paska (napis "HP" rozcina krótki pasek przy niskim HP)
  const merged = [];
  for (const b of out) {
    const m = merged.find(o => Math.abs(o.y0 - b.y0) <= 2 && Math.abs(o.y1 - b.y1) <= 2 && b.x0 - o.x1 <= 24 && b.x0 >= o.x0);
    if (m) { m.x1 = Math.max(m.x1, b.x1); m.y0 = Math.min(m.y0, b.y0); m.y1 = Math.max(m.y1, b.y1); }
    else merged.push({ x0: b.x0, x1: b.x1, y0: b.y0, y1: b.y1 });
  }
  return merged;
}

const lum = (d, p) => 0.299 * d[p] + 0.587 * d[p + 1] + 0.114 * d[p + 2];

/**
 * Prawa krawędź okna statusu: pionowa jasna linia ramki o szerokości 1 px (x=2711 przy paskach kończących się na 2706,
 * jasność 130-160), z ciemną kolumną tuż za nią (ok. 85) i ciemniejszym końcem pasków przed nią. Porównanie z sąsiadami
 * o 1 px, bo dalej za ramką bywa jasny świat gry (150-200). Cyfry na paskach też są jasne, ale nie w tej samej kolumnie
 * w większości wierszy od paska HP do paska XP.
 */
function frameRight(img, x0, yA, yB, from) {
  const { width: w, data: d } = img;
  for (let x = Math.max(from, x0 + 60); x < Math.min(w - 2, x0 + 700); x++) {
    let hits = 0;
    for (let y = yA; y < yB; y++) {
      const p = (y * w + x) * 4, v = lum(d, p);
      if (v >= 110 && v > lum(d, p - 4) + 30 && v > lum(d, p + 4) + 30) hits++;
    }
    if (hits >= 0.6 * (yB - yA)) return x;
  }
  return -1;
}

/**
 * Okno statusu na pełnej klatce: pas czerwony (HP), tuż pod nim pas niebieski (MP) o tej samej lewej krawędzi (z dokładnością
 * do napisu "HP"/"MP": pełny pasek bywa rozcięty napisem tak, że jego pas zaczyna się dopiero za napisem); pasek XP
 * w tym samym odstępie niżej. Z kilku par (okno drużyny ma podobne paski) najszersza. Zwraca geometrię albo null:
 * {x0, x1 (koniec pasków), hp: [y0, y1], mp, xp, sw, sh (rozmiar źródła)}.
 */
function findStatus(img) {
  const B = bands(img, isBlue);
  return statusFrom(img, bands(img, isRed), B) || statusFrom(img, bands(img, isDimRed), B);
}

function statusFrom(img, R, B) {
  const pairs = [];
  for (const hp of R) for (const mp of B) {
    if (Math.abs(hp.x0 - mp.x0) > LABEL_W || mp.y0 < hp.y1 - 1 || mp.y0 - hp.y1 > 8) continue;
    const width = Math.max(hp.x1, mp.x1) - Math.min(hp.x0, mp.x0);
    if (width >= 60) pairs.push({ hp, mp, width });
  }
  if (!pairs.length) return null;
  let { hp, mp } = pairs.sort((a, b) => b.width - a.width)[0];
  // odstęp pasków ze środków pasów (pas HP bywa o wiersz wyższy, gdy łapie ciemniejsze brzegi); HP i XP jak pas MP
  const x0 = Math.min(hp.x0, mp.x0), pitch = Math.round((mp.y0 + mp.y1 - hp.y0 - hp.y1) / 2);
  const xp = [mp.y0 + pitch, mp.y1 + pitch];
  hp = { ...hp, y0: mp.y0 - pitch, y1: mp.y1 - pitch };
  const longest = Math.max(hp.x1, mp.x1);
  const frame = frameRight(img, x0, hp.y0, Math.min(img.height, xp[1]), longest + 1);
  // koniec pasków: ostatnia kolumna przed ramką o kolorze jak środek pustej części paska XP (jednolite wypełnienie)
  let x1 = longest;
  if (frame > 0) {
    const { width: w, data: d } = img, y = Math.round((xp[0] + xp[1]) / 2), ref = (y * w + frame - 15) * 4;
    x1 = frame - 15;
    while (x1 + 1 < frame) { const p = (y * w + x1 + 1) * 4; if (Math.abs(d[p] - d[ref]) + Math.abs(d[p + 1] - d[ref + 1]) + Math.abs(d[p + 2] - d[ref + 2]) > 45) break; x1++; }
  }
  return { x0, x1, hp: [hp.y0, hp.y1], mp: [mp.y0, mp.y1], xp, frame: frame > 0, sw: img.width, sh: img.height };
}

// ---------- odczyt ----------
const labelW = geo => Math.round(LABEL_W * (geo.mp[1] - geo.mp[0]) / 8);   // napis HP/MP rośnie ze skalą interfejsu (pas MP 8 px przy 100%)
// wypełnienie: HP także w migającym, ciemniejszym czerwonym; MP niebieskie; XP jasne szaroniebieskie (pusta część ciemna)
const FILLED = {
  hp: (r, g, b) => r >= 50 && r >= 1.5 * g && r >= 1.5 * b,
  mp: (r, g, b) => b >= 90 && b >= 1.6 * r && b >= g + 40,
  xp: (r, g, b) => 0.299 * r + 0.587 * g + 0.114 * b >= 90 && b >= r,
};
/** Część paska wypełniona: najdłuższy ciąg kolumn od lewej (przerwy do 14 px na cyfry), w których większość wierszy paska ma kolor wypełnienia. */
function fillOf(img, geo, key, ox, oy) {
  const { width: w, data: d } = img, [y0, y1] = geo[key], test = FILLED[key];
  // kolumny napisu "HP"/"MP" (od x0+2 do x0+LABEL_W) nie rozstrzygają: wypełnienie za napisem albo tylko przed nim
  const label = key === 'xp' ? 0 : labelW(geo);
  let last = -1;
  for (let x = geo.x0; x <= geo.x1; x++) {
    let k = 0;
    for (let y = y0 + 1; y < y1 - 1; y++) { const p = ((y - oy) * w + (x - ox)) * 4; if (test(d[p], d[p + 1], d[p + 2])) k++; }
    const filled = k >= (y1 - y0 - 2) / 2, inLabel = x >= geo.x0 + 2 && x < geo.x0 + label;
    if (filled) last = x;
    else if (inLabel) continue;
    else if (x - Math.max(last, geo.x0 + label) > 14) break;
  }
  return last < 0 ? 0 : Math.min(1, (last - geo.x0 + 1) / (geo.x1 - geo.x0 + 1));
}

const st = { geo: null, worker: null, workerPromise: null, timer: null, busy: false, lastLocate: 0, misses: 0, last: null, emitted: null, cache: {}, onRead: null };
const grab = document.createElement('canvas'), lineCanvas = document.createElement('canvas');

function ensureWorker() {
  if (st.worker) return Promise.resolve(st.worker);
  if (st.workerPromise) return st.workerPromise;
  if (typeof Tesseract === 'undefined') return Promise.reject(new Error('Biblioteka OCR nie została wczytana.'));
  st.workerPromise = (async () => {
    const w = await Tesseract.createWorker('eng', 1);
    await w.setParameters({ tessedit_pageseg_mode: '7', tessedit_char_whitelist: '0123456789/.,%' });
    st.worker = w; return w;
  })().finally(() => { st.workerPromise = null; });
  return st.workerPromise;
}

/**
 * Obraz liczb na pasku dla OCR: cyfry są prawie białe (najmniejszy kanał 200-255), a żaden kolor paska nie jest
 * (czerwony 140,55,50, niebieski 10,64,152, wypełnienie XP 130,136,148), więc ciemność piksela w obrazie to jasność
 * jego najciemniejszego kanału ponad WHITE_LO. Maska czatu (jasne litery z ciemną obwódką) zawodziła na pełnym
 * czerwonym pasku: jasne tło nie liczyło się jako obwódka i z "241/241" zostawały śmieci.
 * Kadr: kolumny z bielą, najdłuższe skupisko (przerwy do 8 px) z marginesem.
 */
const WHITE = { lo: 140, hi: 220, scale: OCR_SCALE };
function barImage(img, left, top, width, height, canvas) {
  const WHITE_LO = WHITE.lo, WHITE_HI = WHITE.hi, OCR_SCALE = WHITE.scale;
  const { width: w, data: d } = img, ink = new Float32Array(width * height), col = new Int32Array(width);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const p = ((top + y) * w + left + x) * 4, m = Math.min(d[p], d[p + 1], d[p + 2]);
    const v = Math.max(0, Math.min(1, (m - WHITE_LO) / (WHITE_HI - WHITE_LO)));
    ink[y * width + x] = v; if (v > 0.5) col[x]++;
  }
  // skupiska kolumn z bielą; najdłuższe to liczby
  let best = null, cur = null, gap = 0;
  for (let x = 0; x < width; x++) {
    if (col[x]) { if (!cur) cur = [x, x]; cur[1] = x; gap = 0; }
    else if (cur && ++gap > 8) { if (!best || cur[1] - cur[0] > best[1] - best[0]) best = cur; cur = null; }
  }
  if (cur && (!best || cur[1] - cur[0] > best[1] - best[0])) best = cur;
  if (!best || best[1] - best[0] < 4) return null;
  const pad = 4, x0 = Math.max(0, best[0] - 2), x1 = Math.min(width - 1, best[1] + 2), cw = x1 - x0 + 1;
  canvas.width = (cw + pad * 2) * OCR_SCALE; canvas.height = (height + pad * 2) * OCR_SCALE;
  const small = document.createElement('canvas'); small.width = cw + pad * 2; small.height = height + pad * 2;
  const sctx = small.getContext('2d'), out = sctx.createImageData(small.width, small.height);
  out.data.fill(255);
  for (let y = 0; y < height; y++) for (let x = 0; x < cw; x++) {
    const v = Math.round(255 * (1 - ink[y * width + x0 + x])), p = ((y + pad) * small.width + x + pad) * 4;
    out.data[p] = out.data[p + 1] = out.data[p + 2] = v;
  }
  sctx.putImageData(out, 0, 0);
  const ctx = canvas.getContext('2d'); ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(small, 0, 0, canvas.width, canvas.height);
  return canvas;
}

/**
 * Wzorce znaków liczb na paskach (font klienta przy 3440x1440, okno statusu w skali 100%): piksel '#' ma najciemniejszy
 * kanał co najmniej GLYPH_LO, wiersz 0 to góra linii cyfr; '/' i ',' wychodzą poza 8 wierszy cyfr. Zebrane głosowaniem
 * pikseli z 15 pasków o znanych wartościach z sesji debug (np. 241/241, 74/183, 54/503, 142/154, 87,12%, 56,90%).
 * Na wszystkich 102 paskach 34 zrzutów odczyt ma poprawny format, najgorszy znak różni się od wzorca o 3 piksele.
 * Tesseract na tych samych obrazach: 53/102 (ukośnik czytany jako "1", gubione przecinki i pierwsze cyfry).
 */
const FONT = {
  '0': '..##..|.#..#.|#....#|#....#|#....#|#....#|.#..#.|..##..',
  '1': '#|#|#|#|#|#|#|#',
  '2': '.###.|#...#|....#|...#.|..#..|.#...|#....|#####',
  '3': '.###.|#...#|....#|...#.|....#|....#|#...#|.###.',
  '4': '....#|...##|..#.#|..#.#|.#..#|#####|....#|....#',
  '5': '.###.|#....|#....|####.|....#|....#|#...#|.###.',
  '6': '...#.|..#..|.#...|.###.|#...#|#...#|#...#|.###.',
  '7': '#####|#...#|.....|...#.|...#.|..#..|..#..|..#..',
  '8': '.###.|#...#|#...#|.#.#.|#.##.|#...#|#...#|.#.#.',
  '9': '.###.|#...#|#...#|#...#|.###.|...#.|.....|..#..',
  '%': '.#...#.|#.#....|#.#.#..|.#.#...|...#.#.|..#.#.#|..#.#.#|.....#.',
  ',': '.|.|.|.|.|.|.|#|#',
  '/': '..|.#|.#|.#|#.|#.|#.|..',
};
const GLYPH_LO = 170;   // próg bieli znaku (wypełnienie paska XP ma najciemniejszy kanał do ok. 150)
const GLYPH_MAX = 8;    // najwyżej tyle różnych pikseli od wzorca; gorszy znak: odczyt przez Tesseract
/**
 * Wzorce wg wysokości cyfr (w pikselach): 8 to font wbudowany (skala interfejsu 100%). Inna skala interfejsu rysuje inny
 * font (przy 120%: cyfry 9 px, "7" z szeryfem), więc jego wzorce powstają w locie: gdy znaki nie pasują, pasek czyta
 * Tesseract, a jego odczyt o poprawnym formacie i tej samej liczbie znaków co na obrazie daje wzorce brakujących znaków.
 * Wyuczone wzorce zapisują się w ustawieniach (statusFont), więc kolejne odczyty idą już bez Tesseracta.
 */
const FONTS = { 8: Object.entries(FONT).map(([c, s]) => [c, s.split('|')]) };
for (const [h, chars] of Object.entries(settings.get('statusFont', {}) || {})) {
  FONTS[h] = FONTS[h] || [];
  for (const [c, rows] of Object.entries(chars)) if (!FONTS[h].some(t => t[0] === c)) FONTS[h].push([c, rows.split('|')]);
}
const glyphH = gs => { const hs = gs.map(g => g.y1 - g.y0 + 1).sort((a, b) => a - b); return hs[hs.length >> 1]; };   // mediana: cyfry

/** Znaki liczb na pasku: kolumny z bielą rozdzielone pustymi kolumnami, najdłuższe skupisko (przerwy do 9 px). */
function cutGlyphs(img, left, top, width, height) {
  const { width: w, data: d } = img;
  const on = (x, y) => { const p = ((top + y) * w + left + x) * 4; return Math.min(d[p], d[p + 1], d[p + 2]) >= GLYPH_LO; };
  const gs = [];
  let x0 = -1;
  for (let x = 0; x <= width; x++) {
    let any = false;
    if (x < width) for (let y = 0; y < height && !any; y++) any = on(x, y);
    if (any) { if (x0 < 0) x0 = x; continue; }
    if (x0 < 0) continue;
    let y0 = height, y1 = -1;
    for (let xx = x0; xx < x; xx++) for (let y = 0; y < height; y++) if (on(xx, y)) { if (y < y0) y0 = y; if (y > y1) y1 = y; }
    gs.push({ x0, x1: x - 1, y0, y1 }); x0 = -1;
  }
  let best = [], cur = [];
  for (const g of gs) { if (cur.length && g.x0 - cur[cur.length - 1].x1 > 9) { if (cur.length > best.length) best = cur; cur = []; } cur.push(g); }
  if (cur.length > best.length) best = cur;
  return { gs: best, top: best.length ? Math.min(...best.map(g => g.y0)) : 0, on };
}

/** Najbliższy wzorzec znaku: [znak, liczba różnych pikseli + 2 za każdy piksel różnicy szerokości]. */
function classify(on, g, top, height, templates, rowsN) {
  const w = g.x1 - g.x0 + 1, px = (x, y) => x >= 0 && x < w && top + y < height && on(g.x0 + x, top + y);
  let best = ['?', Infinity];
  for (const [c, t] of templates) {
    const tw = t[0].length, th = t.length, span = Math.max(w, tw);
    for (let dx = tw - span; dx <= span - tw; dx++) {   // przesunięcie wzorca względem znaku
      let mis = 2 * Math.abs(w - tw);
      for (let y = 0; y < rowsN && mis < best[1]; y++) for (let x = Math.min(0, dx); x < Math.max(w, tw + dx); x++) {
        const a = px(x, y), b = y < th && x - dx >= 0 && x - dx < tw && t[y][x - dx] === '#';
        if (a !== b) mis++;
      }
      if (mis < best[1]) best = [c, mis];
    }
  }
  return best;
}

/** Odczyt liczb wzorcami znaków: {text (null, gdy któryś znak nie pasuje do żadnego wzorca), gs, top, h, on}. */
function readGlyphs(img, left, top, width, height) {
  const cut = cutGlyphs(img, left, top, width, height);
  if (!cut.gs.length) return { ...cut, text: '' };
  const h = glyphH(cut.gs), templates = FONTS[h];
  if (!templates) return { ...cut, h, text: null };
  let text = '';
  for (const g of cut.gs) { const [c, mis] = classify(cut.on, g, cut.top, height, templates, h + 2); if (mis > GLYPH_MAX) return { ...cut, h, text: null }; text += c; }
  return { ...cut, h, text };
}

/** Wzorce brakujących znaków z odczytu Tesseracta, gdy ma poprawny format i tyle znaków, ile wycięto z obrazu. */
function learnGlyphs(cut, text, key, height) {
  const ok = key === 'xp' ? /^\d{1,3}[.,]\d{2}%$/.test(text) : pair(text) !== null;
  if (!ok || !cut.h || text.length !== cut.gs.length) return;
  const font = FONTS[cut.h] = FONTS[cut.h] || [], saved = settings.get('statusFont', {}) || {};
  let added = false;
  cut.gs.forEach((g, i) => {
    const c = text[i];
    if (font.some(t => t[0] === c)) return;
    const rows = [];
    for (let y = 0; y < cut.h + 2; y++) { let r = ''; for (let x = g.x0; x <= g.x1; x++) r += cut.top + y < height && cut.on(x, cut.top + y) ? '#' : '.'; rows.push(r); }
    font.push([c, rows]);
    (saved[cut.h] = saved[cut.h] || {})[c] = rows.join('|'); added = true;
  });
  if (added) settings.set('statusFont', saved);
}

/** Tekst liczb na pasku (bez napisu HP/MP): wzorce znaków, w razie niepewności Tesseract; bez zmian w pikselach paska poprzedni odczyt. */
async function readBar(img, geo, key, ox, oy) {
  const [y0, y1] = geo[key], xa = geo.x0 + (key === 'xp' ? 0 : labelW(geo)), xb = geo.x1;
  const top = Math.max(0, y0 - 2 - oy), bottom = Math.min(img.height, y1 + 2 - oy), left = xa - ox, width = xb - xa + 1;
  // bez zmian w pikselach paska: poprzedni odczyt
  let sig = 0; for (let y = top; y < bottom; y++) for (let x = left; x < left + width; x += 3) sig = (sig * 31 + img.data[(y * img.width + x) * 4 + 1]) | 0;
  const c = st.cache[key];
  if (c && c.sig === sig) return c.text;
  const cut = readGlyphs(img, left, top, width, bottom - top);
  let text = cut.text;
  if (text === null) {
    text = '';
    if (barImage(img, left, top, width, bottom - top, lineCanvas)) {
      const { data } = await (await ensureWorker()).recognize(lineCanvas.toDataURL('image/png'));
      text = data.text.replace(/\s+/g, '').trim();
      learnGlyphs(cut, text, key, bottom - top);
    }
  }
  st.cache[key] = { sig, text };
  return text;
}

const pair = t => { const m = /(\d+)\/(\d+)/.exec(t || ''); if (!m) return null; const v = +m[1], max = +m[2]; return max > 0 && v <= max ? [v, max] : null; };
const percent = t => { const m = /(\d{1,3})[.,](\d{1,2})/.exec(t || ''); if (!m) return null; const v = parseFloat(`${m[1]}.${m[2]}`); return v <= 100 ? v : null; };

/** Odczyt okna statusu z bieżącej klatki źródła: {hp, hpMax, mp, mpMax, xp, fill: {hp, mp, xp}, raw}. */
async function readStatus(geo) {
  const ox = Math.max(0, geo.x0 - 2), oy = Math.max(0, geo.hp[0] - 4);
  const region = { x: ox, y: oy, w: Math.min(geo.sw, geo.x1 + 3) - ox, h: Math.min(geo.sh, geo.xp[1] + 4) - oy };
  const img = L2GL.image.grabRegion(cap.source, region, grab);
  const raw = {}, fill = {};
  for (const key of ['hp', 'mp', 'xp']) { fill[key] = fillOf(img, geo, key, ox, oy); raw[key] = await readBar(img, geo, key, ox, oy); }
  const hp = pair(raw.hp), mp = pair(raw.mp), xp = percent(raw.xp);
  return { hp: hp && hp[0], hpMax: hp && hp[1], mp: mp && mp[0], mpMax: mp && mp[1], xp, fill, raw };
}

/** Szukanie okna na pełnej klatce; zapamiętane dla okna gry (jak obszar czatu), przywracane przy tym samym rozmiarze. */
function locate() {
  const sw = cap.source.videoWidth || cap.source.naturalWidth || cap.source.width, sh = cap.source.videoHeight || cap.source.naturalHeight || cap.source.height;
  if (!sw || !sh) return null;
  st.lastLocate = Date.now();
  const geo = findStatus(L2GL.image.grabRegion(cap.source, { x: 0, y: 0, w: sw, h: sh }, document.createElement('canvas')));
  setGeo(geo, true);
  return geo;
}
function setGeo(geo, remember) {
  st.geo = geo; st.misses = 0; st.cache = {};
  if (remember && geo && cap.kind === 'video') settings.set('statusGeo', geo);
}

/** Jeden krok: okno statusu (znalezienie, gdy trzeba, odczyt, zdarzenie przy zmianie w trakcie sesji) i okno celu. */
async function tick() {
  if (st.busy || !cap.source) return;
  st.busy = true;
  try { await tickStatus(); } catch (e) { status('Okno statusu: ' + e.message, 'bad'); }
  try { await tickTarget(); } catch (e) { status('Okno celu: ' + e.message, 'bad'); }
  finally { st.busy = false; }
}
async function tickStatus() {
  if (!st.geo) {
    const saved = settings.get('statusGeo', null), [sw, sh] = L2GL.capture.srcSize();
    if (saved && cap.kind === 'video' && saved.sw === sw && saved.sh === sh && !st.lastLocate) setGeo(saved, false);
    else if (Date.now() - st.lastLocate >= LOCATE_MS) locate();
    if (!st.geo) { st.last = null; if (st.onRead) st.onRead(null); return; }
  }
  const r = await readStatus(st.geo);
  st.last = r;
  if (r.hp === null && r.mp === null && r.xp === null) { if (++st.misses >= LOST_READS) { setGeo(null); st.lastLocate = 0; } }
  else st.misses = 0;
  if (st.onRead) st.onRead(r);
  if (L2GL.ocr.state.running) emitIfChanged(r);
}

// ---------- okno celu ----------
// Okno celu (domyślnie u góry na środku): nazwa celu w pasku tytułu, pod nią cienki (3-4 px) czerwony pasek HP bez
// liczb i bez paska MP pod spodem (tym różni się od okna statusu i okna drużyny). Okno znika, gdy nic nie jest celem.
// Szukane w górnej części klatki (TARGET_TOP), co sekundę, gdy nie ma celu; odczyt: nazwa (OCR, tylko gdy piksele
// nazwy się zmieniły) i HP w procentach z długości czerwieni względem najdłuższej widzianej dla tego okna.
const TARGET_TOP = 0.35;     // część wysokości klatki od góry, w której szukamy okna celu
const TARGET_MIN_W = 150;    // najkrótszy pełny pasek HP celu
const TARGET_LOST = 3;
const NAME_PAD = 34;         // pomijane px po obu stronach nazwy (ikonka zwoju po lewej, przycisk zamknięcia po prawej)       // tyle odczytów bez czerwieni i bez nazwy: brak celu
const tgt = { geo: null, misses: 0, last: null, worker: null, workerPromise: null, nameSig: null, name: '', onRead: null, lastFind: 0 };
const nameCanvas = document.createElement('canvas'), tgrab = document.createElement('canvas');

function ensureTextWorker() {
  if (tgt.worker) return Promise.resolve(tgt.worker);
  if (tgt.workerPromise) return tgt.workerPromise;
  tgt.workerPromise = (async () => {
    const w = await Tesseract.createWorker('eng', 1);
    await w.setParameters({ tessedit_pageseg_mode: '7', tessedit_char_whitelist: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz '-" });
    tgt.worker = w; return w;
  })().finally(() => { tgt.workerPromise = null; });
  return tgt.workerPromise;
}

// Czerwień paska celu ma kanały zielony i niebieski prawie równe (141,73,70 / 118,33,30 / 72,16,3); pomarańczowo-brązowe
// dachy i drewno w świecie gry, łapane samą przewagą czerwieni, mają niebieski dużo niższy od zielonego (142,72,38).
const isTargetRed = (r, g, b) => r >= 50 && r >= 1.5 * g && Math.abs(g - b) <= 15;

/** Pasek HP celu w obrazie górnej części klatki: najszerszy cienki czerwony pas bez niebieskiego tuż pod nim. */
function findTarget(img, status) {
  const R = bands(img, (r, g, b) => r >= 90 && isTargetRed(r, g, b), 4, 6, 2, 6), B = bands(img, isBlue, 4, 10, 2, 14);
  const c = R.filter(r => r.x1 - r.x0 + 1 >= TARGET_MIN_W && r.y0 >= 12
    && !B.some(b => Math.abs(b.x0 - r.x0) <= LABEL_W && b.y0 >= r.y1 - 1 && b.y0 - r.y1 <= 8)
    && !(status && r.x0 >= status.x0 - 4 && r.x0 <= status.x1 && r.y0 >= status.hp[0] - 4 && r.y0 <= status.xp[1]));
  if (!c.length) return null;
  const r = c.sort((a, b) => (b.x1 - b.x0) - (a.x1 - a.x0))[0];
  return { x0: r.x0, x1: r.x1, y0: r.y0, y1: r.y1, full: r.x1 - r.x0 + 1 };
}

/** Odczyt okna celu: {name, id, hp (0-100), raw} albo null (brak okna). */
async function readTarget(geo) {
  const nameH = 18, top = Math.max(0, geo.y0 - nameH - 3);
  const [sw] = L2GL.capture.srcSize();
  const region = { x: geo.x0, y: top, w: Math.min(sw - geo.x0, Math.max(geo.full + 40, 520)), h: geo.y1 + 3 - top };
  const img = L2GL.image.grabRegion(cap.source, region, tgrab), { width: w, data: d } = img;
  // czerwień w wierszach paska: najdalsza kolumna z czerwienią w ciągu od lewej (przerwy do 6 px)
  let last = -1;
  const by0 = geo.y0 - top, by1 = geo.y1 - top;
  for (let x = 0; x < w; x++) {
    let k = 0;
    for (let y = by0; y < by1; y++) { const p = (y * w + x) * 4; if (isTargetRed(d[p], d[p + 1], d[p + 2])) k++; }
    if (k) last = x; else if (x - last > 6) break;
  }
  // pusta część paska: ciemniejsza, lekko czerwonawa linia (61,51,41) od końca czerwieni do końca paska; jej koniec
  // to pełna długość paska (cel znaleziony przy niepełnym HP ma krótszą czerwień niż pasek)
  const my = Math.round((by0 + by1) / 2), at = x => { const p = (my * w + x) * 4; return [d[p], d[p + 1], d[p + 2]]; };
  if (last >= 0 && last + 3 < w) {
    const ref = at(last + 3), lum0 = 0.299 * ref[0] + 0.587 * ref[1] + 0.114 * ref[2];
    if (ref[0] >= 35 && ref[0] - ref[2] >= 8 && lum0 < 85) {
      let end = last + 3, bad = 0;
      for (let x = last + 4; x < w && bad < 2; x++) { const c = at(x); if (Math.abs(c[0] - ref[0]) + Math.abs(c[1] - ref[1]) + Math.abs(c[2] - ref[2]) < 40) { end = x; bad = 0; } else bad++; }
      if (end + 1 > geo.full) geo.full = end + 1;
    }
  }
  if (last + 1 > geo.full) geo.full = last + 1;
  const hp = last < 0 ? 0 : Math.min(100, Math.round(100 * (last + 1) / (geo.full - 2)));   // koniec pustej części łapie 1-2 px ramki
  // nazwa nad paskiem (jasna, w kolorze zależnym od poziomu celu, z ciemną obwódką): maska tekstu jak dla linii czatu,
  // bo okno jest półprzezroczyste i za nazwą bywa jasne niebo; OCR tylko po zmianie pikseli nazwy
  // bez ikonki po lewej (zwój) i przycisku zamknięcia po prawej
  const nh = by0 - 2, nx = NAME_PAD, nw = Math.min(w, geo.full) - 2 * NAME_PAD;
  let sig = 0; for (let y = 0; y < nh; y++) for (let x = nx; x < nx + nw; x += 2) sig = (sig * 31 + d[(y * w + x) * 4 + 2]) | 0;
  if (sig !== tgt.nameSig) {
    tgt.nameSig = sig; tgt.name = '';
    const sub = new ImageData(nw, nh);
    for (let y = 0; y < nh; y++) sub.data.set(d.subarray((y * w + nx) * 4, (y * w + nx + nw) * 4), y * nw * 4);
    const lines = L2GL.image.segmentLines(L2GL.image.textMask(sub), 5, 2);
    if (lines.length) {
      L2GL.image.renderLine(lines.reduce((a, b) => b.ink > a.ink ? b : a), OCR_SCALE, nameCanvas);
      const { data } = await (await ensureTextWorker()).recognize(nameCanvas.toDataURL('image/png'));
      // resztki ikon na brzegach ("x", "ve"): krótkie słowa na początku i końcu
      tgt.name = data.text.replace(/\s+/g, ' ').trim().replace(/^(\S{1,2} )+/, '').replace(/( \S{1,2})+$/, '');
    }
  }
  if (last < 0 && !tgt.name) return null;
  const c = tgt.name && L2GL.messages.canon(tgt.name, 'monsters');
  return { name: c ? c.name : tgt.name, id: c ? c.id : null, hp, raw: tgt.name };
}

async function tickTarget() {
  if (!tgt.geo) {
    if (Date.now() - tgt.lastFind < READ_MS) return;
    tgt.lastFind = Date.now();
    const [sw, sh] = L2GL.capture.srcSize();
    if (!sw || !sh) return;
    tgt.geo = findTarget(L2GL.image.grabRegion(cap.source, { x: 0, y: 0, w: sw, h: Math.round(sh * TARGET_TOP) }, tgrab), st.geo);
    tgt.nameSig = null; tgt.misses = 0;
    if (!tgt.geo) { if (tgt.last) { tgt.last = null; if (tgt.onRead) tgt.onRead(null); } return; }
  }
  const r = await readTarget(tgt.geo);
  if (!r) { if (++tgt.misses >= TARGET_LOST) { tgt.geo = null; tgt.last = null; if (tgt.onRead) tgt.onRead(null); } return; }
  tgt.misses = 0; tgt.last = r;
  if (tgt.onRead) tgt.onRead(r);
}

/** Zdarzenie "status" przy zmianie którejś z odczytanych wartości; nieodczytane pole zostaje z poprzedniego zdarzenia. */
function emitIfChanged(r) {
  const prev = st.emitted || {}, next = { ...prev };
  for (const k of ['hp', 'hpMax', 'mp', 'mpMax', 'xp']) if (r[k] !== null && r[k] !== undefined) next[k] = r[k];
  if (!['hp', 'mp', 'xp'].some(k => next[k] !== undefined)) return;
  if (['hp', 'hpMax', 'mp', 'mpMax', 'xp'].every(k => next[k] === prev[k])) return;
  st.emitted = next;
  const parts = [];
  if (next.hp !== undefined) parts.push(`HP ${next.hp}/${next.hpMax}`);
  if (next.mp !== undefined) parts.push(`MP ${next.mp}/${next.mpMax}`);
  if (next.xp !== undefined) parts.push(`XP ${next.xp.toFixed(2)}%`);
  const fields = { ...next, hpFill: Math.round(r.fill.hp * 1000) / 1000, mpFill: Math.round(r.fill.mp * 1000) / 1000, xpFill: Math.round(r.fill.xp * 1000) / 1000 };
  L2GL.ocr.addEvents([{ text: parts.join(', '), type: 'status', fields }]);
}

/** Odczyt co READ_MS, dopóki trwa sesja albo podgląd (zakładka Podgląd OCR). */
function start() { if (!st.timer) { st.timer = setInterval(tick, READ_MS); tick(); } }
function stop() { clearInterval(st.timer); st.timer = null; }
/** Nowa sesja: pierwsze zdarzenie zawsze z pełnymi wartościami. */
function resetSession() { st.emitted = null; }
/** Nowe źródło obrazu: okno szukane od nowa (albo przywrócone z ustawień). */
function resetSource() { setGeo(null); st.lastLocate = 0; st.last = null; tgt.geo = null; tgt.last = null; }

L2GL.screen = { st, tgt, findTarget, readTarget, FONTS, WHITE, barImage, findStatus, readStatus, locate, start, stop, tick, resetSession, resetSource, bands, ensureWorker };
})();
