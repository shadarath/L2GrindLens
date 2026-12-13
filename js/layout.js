// Układ ekranu gry: automatyczne wyszukiwanie okien na pełnej klatce, bez modeli, na masce tekstu z image.js.
// Czat: linie tekstu wyrównane do wspólnej lewej krawędzi, jedna pod drugą w stałym odstępie. Napisy nad postaciami,
// etykiety mapy i inne okna też są tekstem, ale nie tworzą tak długiej i regularnej kolumny.
(() => {
const GAP_X = 12;         // przerwa w poziomie scalana w jedną linię (spacja ma 3-5 px, ale maska gubi cienkie litery)
const LINE_H = [6, 22];   // wysokość pasa tekstu jednej linii (bez interlinii)
const ALIGN = 3;          // tolerancja wyrównania lewej krawędzi linii
const MIN_LINES = 5;      // najmniej tyle linii w kolumnie, żeby uznać ją za okno czatu
const SPLIT = 1.5;        // wolne miejsce między liniami większe niż tyle odstępów linii dzieli kolumnę na osobne okna
                          // (panele czatu jeden nad drugim: 32-37 px przy odstępie 19; brak jednej linii: ok. 25)
const MARGIN = { left: 4, top: 3, right: 6, bottom: 3 };

/** Linie tekstu na masce: składowe spójne po scaleniu w poziomie przerw do GAP_X px; {x0, x1, y0, y1, ink}. */
function textLines({ mask, w, h }) {
  const runs = [], parent = [];   // odcinek: [y, x0, x1, ink]
  const find = a => { while (parent[a] !== a) a = parent[a] = parent[parent[a]]; return a; };
  let prevStart = 0, prevEnd = 0;
  for (let y = 0; y < h; y++) {
    const rowStart = runs.length, o = y * w;
    let x = 0;
    while (x < w) {
      if (!mask[o + x]) { x++; continue; }
      const x0 = x; let last = x, ink = 0;
      while (x < w && x - last <= GAP_X) { if (mask[o + x]) { last = x; ink++; } x++; }
      parent.push(runs.length); runs.push([y, x0, last, ink]);
    }
    // łączenie z odcinkami wiersza wyżej, które zachodzą w poziomie (oba wiersze posortowane po x)
    let j = prevStart;
    for (let i = rowStart; i < runs.length; i++) {
      const r = runs[i];
      while (j < prevEnd && runs[j][2] < r[1]) j++;
      for (let k = j; k < prevEnd && runs[k][1] <= r[2]; k++) { const a = find(i), b = find(k); if (a !== b) parent[a] = b; }
    }
    prevStart = rowStart; prevEnd = runs.length;
  }
  const comps = new Map();
  for (let i = 0; i < runs.length; i++) {
    const [y, x0, x1, ink] = runs[i], c = find(i), b = comps.get(c);
    if (!b) comps.set(c, { x0, x1, y0: y, y1: y + 1, ink });
    else { if (x0 < b.x0) b.x0 = x0; if (x1 > b.x1) b.x1 = x1; b.y1 = y + 1; b.ink += ink; }
  }
  const out = [];
  for (const c of comps.values()) {
    const lw = c.x1 - c.x0 + 1, lh = c.y1 - c.y0;
    if (lh >= LINE_H[0] && lh <= LINE_H[1] && lw >= 10 && c.ink >= 0.08 * lw * lh) out.push(c);
  }
  return out;
}

const median = a => { const s = a.slice().sort((p, q) => p - q); return s.length ? s[s.length >> 1] : 0; };

/**
 * Kolumny linii: linie o lewej krawędzi w oknie 2*ALIGN px, podzielone na bloki w miejscach dużych przerw.
 * Do kolumny należą też linie, które przecinają jej lewą krawędź: pierwsza i ostatnia linia czatu sklejają się
 * ze strzałkami przewijania po lewej (sesje debug 2026-11-15: tekst od x=23, strzałki od x=6), a bez nich
 * kolumna traciła skrajne linie albo dzieliła się na dwie. Podobnie linie zaczynające się do 40 px na prawo od krawędzi
 * (pierwsza litera w ciemniejszym kolorze nie przechodzi przez jasną maskę). Takie linie liczą się do ciągłości
 * i wysokości bloku, ale nie do lewej i prawej krawędzi ani do wymaganej liczby linii.
 * Blok: {x0, x1, y0, y1, n, pitch, lines, colX1}; colX1 to prawa krawędź najszerszej linii całej kolumny (okna czatu
 * jedno nad drugim mają wspólną szerokość, a linie zawijają się przy prawej krawędzi okna).
 */
function columns(lines) {
  const sorted = lines.slice().sort((a, b) => a.x0 - b.x0);
  const wins = sorted.map((l, i) => { let j = i; while (j < sorted.length && sorted[j].x0 - l.x0 <= 2 * ALIGN) j++; return [i, j]; })
    .sort((a, b) => (b[1] - b[0]) - (a[1] - a[0]));
  const used = new Set(), blocks = [];
  for (const [i, j] of wins) {
    if (j - i < MIN_LINES) break;
    const aligned = sorted.slice(i, j).filter(l => !used.has(l));
    if (aligned.length < MIN_LINES) continue;
    const ax = sorted[i].x0, isAligned = new Set(aligned);
    const ys = aligned.map(l => l.y0), yMin = Math.min(...ys), yMax = Math.max(...ys);
    const crossing = sorted.filter(l => !isAligned.has(l) && !used.has(l) && l.x0 < ax + 40 && l.x1 >= ax + 30 && l.y0 >= yMin - 60 && l.y0 <= yMax + 60);
    const members = aligned.concat(crossing).sort((a, b) => a.y0 - b.y0);
    const pitch = Math.max(10, median(members.slice(1).map((l, k) => l.y0 - members[k].y0).filter(d => d > 4)));
    const colX1 = Math.max(...aligned.map(l => l.x1));
    let run = [members[0]];
    const flush = () => {
      // skrajne linie przecinające kolumnę tylko wtedy, gdy przylegają do linii wyrównanych
      while (run.length && !isAligned.has(run[0]) && !(run[1] && run[1].y0 - run[0].y0 <= 1.25 * pitch && isAligned.has(run[1]))) run.shift();
      while (run.length && !isAligned.has(run[run.length - 1]) && !(run.length > 1 && run[run.length - 1].y0 - run[run.length - 2].y0 <= 1.25 * pitch)) run.pop();
      const own = run.filter(l => isAligned.has(l));
      if (own.length >= MIN_LINES) {
        // regularność: większość odstępów to jeden odstęp linii (dopuszczalne pojedyncze dziury)
        const diffs = run.slice(1).map((l, k) => l.y0 - run[k].y0);
        const regular = diffs.filter(d => d >= 0.8 * pitch && d <= 1.25 * pitch).length;
        if (regular >= 0.6 * diffs.length) {
          blocks.push({ x0: Math.min(...own.map(l => l.x0)), x1: Math.max(...own.map(l => l.x1)), y0: run[0].y0, y1: Math.max(...run.map(l => l.y1)),
            n: run.length, pitch, lines: run, colX1 });
          for (const l of run) used.add(l);
        }
      }
    };
    for (let k = 1; k < members.length; k++) {
      if (members[k].y0 - Math.max(...run.map(l => l.y1)) > SPLIT * pitch) { flush(); run = []; }
      run.push(members[k]);
    }
    flush();
  }
  // kolumna drugiego słowa (wiele linii zaczyna się tak samo, np. "Arath has") leży wewnątrz właściwej: odrzucamy
  // bloki, które w większości pokrywają się z lepszym
  blocks.sort((a, b) => b.n - a.n || b.y0 - a.y0);
  const keep = [];
  for (const b of blocks) if (!keep.some(k => overlap(b, k) > 0.5)) keep.push(b);
  return keep;
}

/** Część bloku `a` pokryta przez prostokąt bloku `b` (z prawą krawędzią kolumny). */
function overlap(a, b) {
  const x0 = Math.max(a.x0, b.x0), x1 = Math.min(Math.max(a.x1, a.colX1), Math.max(b.x1, b.colX1)), y0 = Math.max(a.y0, b.y0), y1 = Math.min(a.y1, b.y1);
  const area = (Math.max(a.x1, a.colX1) - a.x0) * (a.y1 - a.y0);
  return area > 0 ? Math.max(0, x1 - x0) * Math.max(0, y1 - y0) / area : 0;
}

/**
 * Prawa krawędź okna czatu: mały znacznik (ok. 10x10 px) tuż nad prawym górnym rogiem panelu, np. x 336-345 przy
 * tekście od x=23 we wszystkich sesjach debug; zaznaczenia gracza kończyły się dokładnie na nim. Bez znacznika
 * krawędź wyznacza najszersza linia kolumny, a ta bywa o kilkadziesiąt px węższa od okna.
 */
function cornerMark(b, lines) {
  const right = Math.max(b.x1, b.colX1);
  const m = lines.filter(l => l.x1 - l.x0 <= 14 && l.y1 - l.y0 <= 14 && l.y1 <= b.y0 + 4 && l.y0 >= b.y0 - 2.5 * b.pitch
    && l.x0 >= right - 20 && l.x0 <= right + 150);
  return m.length ? Math.max(...m.map(l => l.x1)) : null;
}

/** Obszar do OCR dla bloku linii, z marginesem, w granicach obrazu. */
function blockRect(b, w, h, mark) {
  const x = Math.max(0, b.x0 - MARGIN.left), y = Math.max(0, b.y0 - MARGIN.top);
  const x1 = Math.min(w, mark !== null ? mark + 1 : Math.max(b.x1, b.colX1) + 1 + MARGIN.right), y1 = Math.min(h, b.y1 + MARGIN.bottom);
  return { x, y, w: x1 - x, h: y1 - y };
}

/**
 * Kandydaci na okno czatu na pełnej klatce (ImageData), od najlepszego: [{rect, n, pitch}]. Maska w trybie 'bright':
 * dokładanie ciemniejszych linii działa w pasach wierszy całej szerokości, a na pełnej klatce pas obejmuje też scenę.
 */
function findChat(img) {
  const lines = textLines(L2GL.image.textMask(img, 'bright'));
  const out = columns(lines).map(b => { const mark = cornerMark(b, lines); return { rect: blockRect(b, img.width, img.height, mark), n: b.n, pitch: b.pitch, mark: mark !== null, tabs: hasTabs(b, lines, mark) }; });
  // okno komunikatów (bez zakładek) przed czatami z zakładkami; dalej wg liczby linii jak w columns
  return out.filter(c => !c.tabs).concat(out.filter(c => c.tabs));
}

/**
 * Zakładki pod oknem: okna czatu mają pod tekstem rząd zakładek ("General", "+Trade", "@Clan", "#Party"), a okno
 * komunikatów systemowych (statystyki: obrażenia, XP, łupy) nie ma żadnej. Pierwszy tekst pod blokiem w jego kolumnie:
 * linia wyrównana do bloku albo zaczynająca się na lewo od niego (pierwsza linia następnego okna sklejona ze strzałką
 * przewijania) to początek następnego okna, czyli brak zakładek; linia zaczynająca się wyraźnie na prawo (zakładka
 * "General" kilkanaście px za początkiem tekstu, "#Party" na środku) to zakładka. Pomijane są same strzałki na lewo
 * od tekstu. Szukamy do TAB_SEARCH px w dół, bo okno bywa wyższe niż jego tekst (zakładka na dole pustego okna).
 */
const TAB_SEARCH = 420;
function hasTabs(b, lines, mark) {
  const right = mark !== null ? mark : Math.max(b.x1, b.colX1), own = new Set(b.lines);
  // bez drobnych ikon (znacznik rogu następnego okna, ikonka "T" przed zakładkami, strzałki)
  const below = lines.filter(l => !own.has(l) && l.y0 > b.y1 && l.y0 < b.y1 + TAB_SEARCH && l.x1 > b.x0 + 4 && l.x0 < right
    && (l.x1 - l.x0 > 16 || l.y1 - l.y0 > 16)).sort((p, q) => p.y0 - q.y0);
  if (!below.length) return false;
  // pierwszy rząd pod blokiem: linia wyrównana albo przecinająca lewą krawędź (sklejona ze strzałką) to następne okno
  const row = below.filter(l => l.y0 - below[0].y0 <= b.pitch / 2);
  if (row.some(l => Math.abs(l.x0 - b.x0) <= 2 * ALIGN || (l.x0 < b.x0 && l.x1 >= b.x0 + 30))) return false;
  return row.some(l => l.x0 > b.x0 + 2 * ALIGN);
}

// ---------- okna z ramkami ----------
// Okna gry (Quest, Map, Inventory, Character Status, okno statusu i celu, pasek skrótów...) mają ramkę z cienkiej
// jasnoszarej linii wokół ciemnego wnętrza. Krawędź to ciąg pikseli szarych (rozpiętość kanałów < 45), jasnych (>= 60)
// i jaśniejszych o EDGE_T od sąsiada po stronie wnętrza, który jest ciemny (< EDGE_DARK); po drugiej stronie może być
// cokolwiek (jasny świat gry). Przerwy do 2 px w ciągu są dozwolone (narożniki, ikonki na ramce).
const EDGE_T = 25, EDGE_DARK = 70, EDGE_MIN_H = 60, EDGE_MIN_V = 40, EDGE_TOL = 4;

/** Krawędzie: {top, bottom: [{x0, x1, y}], left, right: [{y0, y1, x}]}; wnętrze odpowiednio pod, nad, na prawo, na lewo. */
function frameEdges(img) {
  const { width: w, height: h, data: d } = img, L = new Float32Array(w * h), G = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const r = d[i * 4], g = d[i * 4 + 1], b = d[i * 4 + 2];
    L[i] = 0.299 * r + 0.587 * g + 0.114 * b; G[i] = Math.max(r, g, b) - Math.min(r, g, b) < 45 && L[i] >= 60 ? 1 : 0;
  }
  const out = { top: [], bottom: [], left: [], right: [] };
  const edge = (i, j) => G[i] && L[i] - L[j] >= EDGE_T && L[j] < EDGE_DARK;
  const scan = (n, at, inside, min, push) => {
    let s0 = -1, gap = 0;
    for (let k = 0; k <= n; k++) {
      const i = k < n ? at(k) : -1;
      if (k < n && edge(i, i + inside)) { if (s0 < 0) s0 = k; gap = 0; continue; }
      if (s0 < 0) continue;
      if (++gap > 2 || k === n) { const s1 = k - gap; if (s1 - s0 + 1 >= min) push(s0, s1); s0 = -1; gap = 0; }
    }
  };
  for (let y = 1; y < h - 1; y++) {
    scan(w, x => y * w + x, w, EDGE_MIN_H, (x0, x1) => out.top.push({ x0, x1, y }));
    scan(w, x => y * w + x, -w, EDGE_MIN_H, (x0, x1) => out.bottom.push({ x0, x1, y }));
  }
  for (let x = 1; x < w - 1; x++) {
    scan(h, y => y * w + x, 1, EDGE_MIN_V, (y0, y1) => out.left.push({ y0, y1, x }));
    scan(h, y => y * w + x, -1, EDGE_MIN_V, (y0, y1) => out.right.push({ y0, y1, x }));
  }
  return out;
}

const ov1 = (a0, a1, b0, b1) => Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));
const inter = (a, b) => ov1(a.x, a.x + a.w, b.x, b.x + b.w) * ov1(a.y, a.y + a.h, b.y, b.y + b.h);

/**
 * Prostokąty okien z krawędzi: lewa i prawa krawędź pionowa o wspólnym zakresie wierszy, potwierdzone poziomą
 * krawędzią górną albo dolną na całej szerokości, albo (okno celu ma po bokach tylko pionowe "nawiasy") z końcami
 * obu pionowych w tych samych wierszach. Zostają okna zewnętrzne: prostokąt leżący w większości w większym (zakładki,
 * siatka ekwipunku) odpada, a z dwóch mocno nachodzących zostaje lepiej obramowany. Zwraca [{x, y, w, h, support}].
 */
function frameRects(e) {
  const cands = [];
  for (const L of e.left) {
    const Rs = e.right.filter(R => R.x > L.x + 50 && ov1(L.y0, L.y1, R.y0, R.y1) >= 0.6 * Math.min(L.y1 - L.y0, R.y1 - R.y0)).sort((a, b) => a.x - b.x);
    for (const R of Rs) {
      const y0 = Math.min(L.y0, R.y0), y1 = Math.max(L.y1, R.y1), span = R.x - L.x;
      // pokrycie szerokości odcinkami krawędzi w tym wierszu (ikony na ramce przerywają linię), ale z oboma narożnikami:
      // bez tego dwie pionowe krawędzie różnych okien łączyła długa pozioma linia trzeciego
      const cover = (list, y) => {
        const gs = list.filter(g => Math.abs(g.y - y) <= EDGE_TOL && ov1(g.x0, g.x1 + 1, L.x, R.x + 1) > 0);
        if (!gs.some(g => Math.abs(g.x0 - L.x) <= 12 || (g.x0 < L.x && g.x1 > L.x)) || !gs.some(g => Math.abs(g.x1 - R.x) <= 12 || (g.x0 < R.x && g.x1 > R.x))) return 0;
        const cov = new Uint8Array(span + 1);
        for (const g of gs) for (let x = Math.max(g.x0, L.x); x <= Math.min(g.x1, R.x); x++) cov[x - L.x] = 1;
        return cov.reduce((t, v) => t + v, 0) / (span + 1);
      };
      const top = cover(e.top, y0 - 1), bottom = cover(e.bottom, y1 + 1);
      const paired = Math.abs(L.y0 - R.y0) <= 6 && Math.abs(L.y1 - R.y1) <= 6;
      if (top < 0.6 && bottom < 0.6 && !paired) continue;
      const vert = (ov1(L.y0, L.y1, y0, y1) + ov1(R.y0, R.y1, y0, y1)) / (2 * Math.max(1, y1 - y0));
      if (vert < 0.75) continue;
      cands.push({ x: L.x, y: y0 - 1, w: span + 1, h: y1 - y0 + 3, support: top + bottom + 2 * vert });
      break;
    }
  }
  const outer = cands.filter(a => !cands.some(b => b !== a && b.w * b.h > a.w * a.h && inter(a, b) >= 0.85 * a.w * a.h));
  outer.sort((a, b) => b.support - a.support);
  const keep = [];
  for (const r of outer) if (!keep.some(k => inter(r, k) >= 0.5 * Math.min(r.w * r.h, k.w * k.h))) keep.push(r);
  return keep;
}

/**
 * Wszystkie rozpoznane okna na pełnej klatce: [{rect, kind, label}], kind: 'log' (okno komunikatów systemowych, źródło
 * statystyk), 'chat' (inne okna czatu), 'status', 'target' (okno celu), 'window' (pozostałe okna z ramką).
 * chats: wynik findChat (żeby nie liczyć drugi raz), status: geometria z L2GL.screen.findStatus.
 */
function findWindows(img, chats, status, frames) {
  const rects = frames || frameRects(frameEdges(img));
  const out = [];
  if (status) out.push({ rect: { x: status.x0 - 4, y: status.hp[0] - 4, w: status.x1 - status.x0 + 9, h: status.xp[1] - status.hp[0] + 8 }, kind: 'status', label: 'status' });
  for (const c of chatsOutside(chats || [], rects)) out.push({ rect: c.rect, kind: c.tabs ? 'chat' : 'log', label: c.tabs ? 'czat' : 'komunikaty', n: c.n });
  for (const r of rects) {
    if (out.some(o => inter(r, o.rect) >= 0.5 * Math.min(r.w * r.h, o.rect.w * o.rect.h))) {
      // ramka okna statusu jest pełniejsza niż prostokąt z pasków: bierzemy ją
      const s = out.find(o => o.kind === 'status' && inter(r, o.rect) >= 0.8 * o.rect.w * o.rect.h && r.w * r.h <= 4 * o.rect.w * o.rect.h);
      if (s) s.rect = { x: r.x, y: r.y, w: r.w, h: r.h };
      continue;
    }
    // okno celu: u góry ekranu, z czerwonym paskiem HP i bez paska MP pod nim
    const kind = r.y < img.height * 0.15 && redBar(img, r) ? 'target' : 'window';
    out.push({ rect: { x: r.x, y: r.y, w: r.w, h: r.h }, kind, label: kind === 'target' ? 'cel' : 'okno' });
  }
  return out;
}

/** Kandydaci na czat poza oknami z ramką: okna czatu nie mają ramki, a kolumny tekstu w ramkach to listy innych okien. */
function chatsOutside(chats, rects) {
  return chats.filter(c => !rects.some(r => inter(c.rect, r) >= 0.7 * c.rect.w * c.rect.h));
}

/**
 * Pełna analiza klatki: {chats (kandydaci na okno komunikatów, od najlepszego, bez list w oknach z ramką), windows}.
 * status: geometria okna statusu albo null.
 */
function analyze(img, status) {
  const chats = findChat(img), rects = frameRects(frameEdges(img));
  return { chats: chatsOutside(chats, rects), windows: findWindows(img, chats, status, rects) };
}

/** Czy w prostokącie jest poziomy czerwony pasek (HP) na co najmniej połowę szerokości. */
function redBar(img, r) {
  const { width: w, data: d } = img;
  for (let y = r.y + 2; y < Math.min(img.height, r.y + r.h - 2); y++) {
    let run = 0, best = 0;
    for (let x = r.x + 2; x < r.x + r.w - 2; x++) {
      const p = (y * w + x) * 4;
      if (d[p] >= 90 && d[p] > 1.8 * d[p + 1] && d[p] > 1.8 * d[p + 2]) { if (++run > best) best = run; } else run = 0;
    }
    if (best >= 0.5 * r.w) return true;
  }
  return false;
}

L2GL.layout = { analyze, findChat, findWindows, frameEdges, frameRects, textLines, columns };
})();
