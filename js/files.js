// Folder danych (File System Access API), zapis próbek, eksport JSONL/CSV i bazy SQLite (sql.js).
(() => {
let dirHandle = null, SQL = null, granted = false;   // granted: jest zgoda na zapis do dirHandle (bez pytania)

async function restoreFolder() {
  try { dirHandle = (await L2GL.db.kvGet('dirHandle')) || null; } catch (e) { dirHandle = null; }
  granted = !!dirHandle && await dirHandle.queryPermission({ mode: 'readwrite' }).then(p => p === 'granted', () => false);
}

/** Zwraca true, gdy mamy zapisywalny folder. `interactive` pozwala poprosić o uprawnienie lub otworzyć wybór folderu. */
async function ensureFolder(interactive) {
  if (dirHandle) {
    if (await dirHandle.queryPermission({ mode: 'readwrite' }) === 'granted') return (granted = true);
    if (!interactive) return false;
    // Przy stronie otwartej z dysku (file://) Chrome nie pokazuje prośby o zgodę i requestPermission nigdy się nie
    // kończy (przycisk debug i importu "nic nie robił"). Tam zgodę daje ponowny wybór folderu: okno wyboru otwiera
    // się w zapamiętanym folderze, wystarczy go zatwierdzić.
    if (location.protocol !== 'file:') return (granted = await dirHandle.requestPermission({ mode: 'readwrite' }) === 'granted');
  }
  if (!interactive || !window.showDirectoryPicker) return false;
  // bez startIn: zapamiętany uchwyt bez zgody potrafił zawiesić także okno wyboru (strona z dysku); id i tak otwiera ostatni folder
  try { dirHandle = await window.showDirectoryPicker({ mode: 'readwrite', id: 'l2grindlens-data' }); }
  catch (e) { if (e.name === 'AbortError') return false; throw e; }
  await L2GL.db.kvSet('dirHandle', dirHandle).catch(() => {});
  return (granted = true);
}

/** Podfolder w folderze danych (tworzony w razie potrzeby), np. ['debug', 'sesja']. Wymaga wybranego folderu. */
async function ensureDir(parts, interactive) {
  if (!await ensureFolder(interactive)) return null;
  let dir = dirHandle;
  for (const p of parts) dir = await dir.getDirectoryHandle(p, { create: true });
  return dir;
}

/** Zapis pliku do wskazanego uchwytu folderu. */
async function writeTo(dir, name, blob) {
  const fh = await dir.getFileHandle(name, { create: true });
  const w = await fh.createWritable(); await w.write(blob); await w.close();
}

/** Dopisanie tekstu na końcu pliku w folderze (np. dziennik JSONL). */
async function appendTo(dir, name, text) {
  const fh = await dir.getFileHandle(name, { create: true });
  const size = (await fh.getFile()).size;
  const w = await fh.createWritable({ keepExistingData: true });
  await w.seek(size); await w.write(text); await w.close();
}

/** Zapisuje do folderu danych albo (gdy interaktywnie i bez folderu) pobiera plik. Zwraca 'folder' lub 'download'. */
async function writeFile(name, blob, interactive) {
  if (await ensureFolder(interactive)) {
    const fh = await dirHandle.getFileHandle(name, { create: true });
    const w = await fh.createWritable(); await w.write(blob); await w.close();
    return 'folder';
  }
  if (!interactive) throw new Error('brak dostępu do folderu');
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  return 'download';
}

async function ensureSql() {
  if (SQL) return SQL;
  const base = 'https://cdnjs.cloudflare.com/ajax/libs/sql.js/1.10.3/';
  if (typeof initSqlJs === 'undefined') await new Promise((res, rej) => { const s = document.createElement('script'); s.src = base + 'sql-wasm.js'; s.onload = res; s.onerror = () => rej(new Error('nie udało się wczytać sql.js')); document.head.append(s); });
  SQL = await initSqlJs({ locateFile: f => base + f });
  return SQL;
}

/** Buduje plik SQLite ze wszystkich sesji i zdarzeń w magazynie. */
async function saveSqlite(quiet) {
  const sql = await ensureSql();
  const sessions = await L2GL.db.sessions(), events = await L2GL.db.allEvents();
  const d = new sql.Database();
  d.run(`CREATE TABLE sessions (id TEXT PRIMARY KEY, start TEXT, end TEXT, events INTEGER, name TEXT);
         CREATE TABLE events (id INTEGER PRIMARY KEY, session TEXT, time TEXT, ts INTEGER, type TEXT, msg_id INTEGER,
           dmg INTEGER, exp INTEGER, sp INTEGER, qty INTEGER, item TEXT, src TEXT, target TEXT, skill TEXT, text TEXT, fields TEXT);
         CREATE INDEX ix_events_session ON events(session); CREATE INDEX ix_events_ts ON events(ts);`);
  const ps = d.prepare('INSERT INTO sessions VALUES (?,?,?,?,?)');
  const iso = t => Number.isFinite(t) ? new Date(t).toISOString() : null;   // rekord z uszkodzoną datą nie wywraca eksportu
  for (const s of sessions) ps.run([s.id, iso(s.start), iso(s.end), s.count, s.name || null]);
  ps.free();
  const pe = d.prepare('INSERT INTO events VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
  for (const e of events) {
    const f = e.fields || {};
    pe.run([e.id, e.session, e.time, e.ts, e.type, f.id ?? null, f.dmg ?? null, f.exp ?? null, f.sp ?? null, f.qty ?? null, f.item ?? null, f.src ?? null, f.target ?? null, f.skill ?? null, e.text, JSON.stringify(f)]);
  }
  pe.free();
  const bytes = d.export(); d.close();
  const where = await writeFile('l2grindlens.sqlite', new Blob([bytes], { type: 'application/x-sqlite3' }), !quiet);
  return where === 'folder' ? `Zapisano l2grindlens.sqlite w folderze ${dirHandle.name} (${events.length} zdarzeń, ${sessions.length} sesji).` : `Pobrano l2grindlens.sqlite (${events.length} zdarzeń, ${sessions.length} sesji).`;
}

/** Cichy zapis bazy do folderu danych, jeśli jest wybrany (co minutę w trakcie sesji i przy zatrzymaniu). */
// tylko z zgodą na zapis: bez niej cała baza budowała się w pamięci co minutę, żeby i tak się nie zapisać
function autosave() { if (dirHandle && granted) saveSqlite(true).catch(() => {}); }

function sessionTag(view) { return view.session ? view.session.replace(/[:.]/g, '-').slice(0, 19) : 'sesja'; }
function jsonl(view) { return view.events.map(e => JSON.stringify(e)).join('\n') + '\n'; }
function csv(view) {
  const q = v => '"' + String(v ?? '').replace(/"/g, '""') + '"';
  // nowe kolumny na końcu, żeby dotychczasowe zostały na swoich miejscach
  return 'time,type,msg_id,dmg,exp,sp,qty,item,src,target,text,who,skill,reason,fields\n' + view.events.map(e => { const f = e.fields || {}; return [e.time, e.type, f.id, f.dmg, f.exp, f.sp, f.qty, f.item, f.src, f.target, e.text, f.who, f.skill, f.reason, JSON.stringify(f)].map(q).join(','); }).join('\n') + '\n';
}
/** Eksport zdarzeń widoku (sesji) dashboardu. */
async function exportJsonl(view) { const w = await writeFile(`events-${sessionTag(view)}.jsonl`, new Blob([jsonl(view)], { type: 'text/plain' }), true); return w === 'folder' ? 'Zapisano JSONL w folderze danych.' : 'Pobrano JSONL.'; }
async function exportCsv(view) { const w = await writeFile(`events-${sessionTag(view)}.csv`, new Blob([csv(view)], { type: 'text/csv' }), true); return w === 'folder' ? 'Zapisano CSV w folderze danych.' : 'Pobrano CSV.'; }

/**
 * Nierozpoznane linie sesji jako jeden plik JSON do analizy: tekst z OCR, powód, pewność, barwa, pola
 * szablonu i miniatura linii (PNG jako data URL, obraz, jaki dostał silnik OCR). Plik jest samowystarczalny,
 * można go wysłać bez zrzutów ekranu.
 */
async function exportUnknown(view) {
  const list = view.events.filter(L2GL.isUnknown);
  const labels = L2GL.ocr.REASON_LABEL, skip = ['reason', 'wouldBe', 'ocr', 'color'];
  const data = {
    app: 'Grind Lens', kind: 'unknown-lines', exported: new Date().toISOString(), session: view.session,
    ocr: { threshold: L2GL.ocr.THRESHOLD, scale: L2GL.ocr.SCALE, fps: L2GL.ocr.FPS },
    count: list.length,
    lines: list.map(e => {
      const f = e.fields || {};
      return { time: e.time, text: e.text, type: e.type, reason: f.reason, reasonLabel: labels[f.reason] || f.reason || null, wouldBe: f.wouldBe || null,
        ocr: f.ocr, color: f.color || null, fields: Object.fromEntries(Object.entries(f).filter(([k]) => !skip.includes(k))), thumb: e.thumb || null };
    }),
  };
  // zwykłe pobranie przez przeglądarkę (do Pobranych), bez folderu danych i bez pytania o uprawnienia
  const name = `nierozpoznane-${sessionTag(view)}.json`, blob = new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  return `Pobrano ${list.length} nierozpoznanych linii (${name}).`;
}

/** Nowy wybór folderu danych od razu po kliknięciu (bez pytania o zgodę dla zapamiętanego): świeży wybór daje zgodę. */
async function repickFolder() {
  if (!window.showDirectoryPicker) throw new Error('ta przeglądarka nie pozwala stronom zapisywać do folderu');
  try { dirHandle = await window.showDirectoryPicker({ mode: 'readwrite', id: 'l2grindlens-data' }); }
  catch (e) { if (e.name === 'AbortError') return 'Nie wybrano folderu.'; throw e; }
  await L2GL.db.kvSet('dirHandle', dirHandle).catch(() => {});
  granted = true;
  return `Folder danych: ${dirHandle.name}.`;
}
async function pickFolder() { if (await ensureFolder(true)) return `Folder danych: ${dirHandle.name}.`; return 'Nie wybrano folderu.'; }

L2GL.files = { restoreFolder, pickFolder, repickFolder, ensureDir, writeTo, appendTo, saveSqlite, autosave, exportJsonl, exportCsv, exportUnknown, folderName: () => dirHandle && dirHandle.name, folderGranted: () => granted };
})();
