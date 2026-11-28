// Podgląd OCR, panel "Import zestawu szablonów" (tylko przy stronie otwartej z dysku, file://): zapisuje zrzuty
// zaznaczonego obszaru okna System Msg w grze, po jednym na stronę listy, do folderu danych import/<nazwa>-<data>/.
// Bez OCR: zrzuty są materiałem do analizy poza aplikacją. Nowa strona = obraz wyraźnie inny od ostatnio
// zapisanego i już stabilny (przewijanie stroną, nie płynnie; ok. jednej strony na sekundę).
(() => {
const { $, settings, fmt, status } = L2GL;
const EVERY_MS = 125;     // częstotliwość sprawdzania obrazu
const PIX_DIFF = 24;      // piksel zmieniony, gdy jasność różni się o więcej (0-255)
const CHANGE = 0.006;     // nowa strona: co najmniej tyle pikseli innych niż w ostatnio zapisanej (inna treść listy zmienia kilka procent pikseli; nadmiarowe zrzuty przy dryfie tła są nieszkodliwe)
const STABLE = 0.01;      // obraz stabilny: najwyżej tyle pikseli zmienionych od poprzedniego sprawdzenia...
const STABLE_TICKS = 2;   // ...przez tyle kolejnych sprawdzeń (strona dorysowana do końca)
const STEP = 2;           // co który piksel w obu osiach do porównań
const FOLDER_WAIT_MS = 60000;  // tyle czekamy na dostęp do folderu danych (wybór folderu w oknie przeglądarki), potem zapis do Pobranych

const st = { running: false, timer: null, dir: null, name: '', count: 0, prev: null, saved: null, stableN: 0, busy: false, last: { change: 0, motion: 0 } };
const grab = document.createElement('canvas');

/** Jasność co STEP-tego piksela (do porównań klatek). */
function sample(img) {
  const { width: w, height: h, data: d } = img, out = new Uint8Array(Math.ceil(w / STEP) * Math.ceil(h / STEP));
  let k = 0;
  for (let y = 0; y < h; y += STEP) for (let x = 0; x < w; x += STEP) { const p = (y * w + x) * 4; out[k++] = (d[p] * 77 + d[p + 1] * 150 + d[p + 2] * 29) >> 8; }
  return out;
}
const diff = (a, b) => { if (!a || !b || a.length !== b.length) return 1; let n = 0; for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > PIX_DIFF) n++; return n / a.length; };

async function save(reason) {
  const cap = L2GL.capture.state;
  if (!cap.source || !cap.region || !st.dir) return;
  const img = L2GL.image.grabRegion(cap.source, cap.region, grab);
  st.saved = sample(img);
  st.count++;
  const name = `page-${String(st.count).padStart(4, '0')}.png`;
  // miniatura przed zapisem: po await na płótnie może być już nowsza klatka
  const v = $('impLast'), k = Math.min(1, 320 / grab.width);
  v.width = Math.round(grab.width * k); v.height = Math.round(grab.height * k);
  v.getContext('2d').drawImage(grab, 0, 0, v.width, v.height);
  const blob = await new Promise(r => grab.toBlob(r, 'image/png'));
  if (st.dir === 'download') {
    // bez folderu danych: każdy zrzut jako pobranie (przeglądarka raz zapyta o zgodę na wiele pobrań)
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `${st.tag}-${name}`; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  } else await L2GL.files.writeTo(st.dir, name, blob);
  info(`${reason}: ${name}`);
}

function info(extra) {
  $('impInfo').textContent = `zapisane strony: ${st.count} · różnica od ostatniej zapisanej ${Math.round(st.last.change * 100)}% · ruch ${Math.round(st.last.motion * 100)}%${extra ? ' · ' + extra : ''}`;
}

async function tick() {
  if (st.busy) return;
  const cap = L2GL.capture.state;
  if (!cap.source || !cap.region) return;
  st.busy = true;
  try {
    const cur = sample(L2GL.image.grabRegion(cap.source, cap.region, grab));
    st.last.motion = diff(cur, st.prev); st.prev = cur;
    st.last.change = diff(cur, st.saved);
    st.stableN = st.last.motion <= STABLE ? st.stableN + 1 : 0;
    if (!st.saved || (st.last.change >= CHANGE && st.stableN >= STABLE_TICKS)) await save(st.saved ? 'nowa strona' : 'pierwsza strona');
    else info();
  } catch (e) { stop(); report('Import przerwany: ' + e.message, true); }
  finally { st.busy = false; }
}

async function start() {
  if (L2GL.ocr.state.running) throw new Error('najpierw zatrzymaj nasłuch czatu');
  const cap = L2GL.capture.state;
  if (!cap.source || !cap.region) throw new Error('najpierw wybierz okno gry i zaznacz obszar listy w oknie System Msg');
  st.name = ($('impName').value.trim() || 'zestaw').replace(/[^\w\-]+/g, '_');
  const tag = `${st.name}-${fmt.stamp(new Date()).slice(0, 19)}`;
  // folder danych; bez niego (brak zgody, przeglądarka bez dostępu do folderów, prośba o zgodę bez odpowiedzi:
  // przy stronie z dysku Chrome potrafi nie pokazać okienka i nie rozstrzygnąć prośby) zrzuty idą do Pobranych
  let dir = null, why = '';
  if ($('impDownload').checked) why = 'wybrano zapis do Pobranych';
  else {
    const folder = L2GL.files.folderName();
    report(`Czekam na dostęp do folderu danych${folder ? ` „${folder}”` : ''}: jeśli przeglądarka pyta o zgodę lub folder, odpowiedz w jej okienku (najdłużej ${FOLDER_WAIT_MS / 1000} s).`);
    try {
      dir = await Promise.race([L2GL.files.ensureDir(['import', tag], true), new Promise(r => setTimeout(() => r('timeout'), FOLDER_WAIT_MS))]);
      if (dir === 'timeout') { dir = null; why = `przeglądarka nie dała dostępu do folderu danych w ${FOLDER_WAIT_MS / 1000} s`; }
      else if (!dir) why = 'brak zgody na folder danych';
    } catch (e) { console.warn('import: folder danych', e); why = `folder danych niedostępny (${e.message})`; }
  }
  Object.assign(st, { running: true, count: 0, prev: null, saved: null, stableN: 0, tag, dir: dir || 'download' });
  st.timer = setInterval(tick, EVERY_MS);
  ui();
  return dir ? `Import włączony: zrzuty do folderu danych, import/${tag}. Przewijaj listę stroną.`
    : `Import włączony, ${why}: zrzuty trafią do Pobranych jako ${tag}-page-*.png. Przewijaj listę stroną.`;
}
function stop() {
  if (!st.running) return 'Import nie działa.';
  clearInterval(st.timer); st.timer = null; st.running = false;
  ui();
  return `Import zatrzymany: ${st.count} stron ${st.dir === 'download' ? 'w Pobranych' : `w import/${st.tag}`}.`;
}
function ui() {
  $('impStart').textContent = st.running ? 'Zatrzymaj import' : 'Start importu';
  $('impStart').classList.toggle('primary', !st.running);
  $('impShot').disabled = !st.running;
  $('impState').textContent = st.running ? 'import trwa' : 'zatrzymany';
  $('impState').className = st.running ? 'pill on' : 'pill';
  info();
}

function init(goto) {
  const panel = $('importPanel');
  if (!panel) return;
  panel.hidden = location.protocol !== 'file:';
  if (panel.hidden) return;
  $('impStart').addEventListener('click', async () => {
    try { report(st.running ? stop() : await start()); } catch (e) { console.error(e); report('Import: ' + e.message, true); }
  });
  $('impShot').addEventListener('click', () => save('ręcznie').catch(e => report('Import: ' + e.message, true)));
  // obszar listy zamiast obszaru czatu: obszar czatu zostaje odłożony i można go przywrócić
  $('impRegion').addEventListener('click', () => {
    const r = settings.get('region', null);
    if (r && !settings.get('chatRegionBackup', null)) settings.set('chatRegionBackup', r);
    refreshRestore(); goto(1);
    status('Zaznacz myszą listę w oknie System Msg (z numerami komunikatów). Obszar czatu jest zapamiętany.', 'ok');
  });
  $('impRestore').addEventListener('click', () => {
    const r = settings.get('chatRegionBackup', null);
    if (!r) return;
    L2GL.capture.setRegion(r, true); settings.set('chatRegionBackup', null); refreshRestore();
    status('Przywrócono obszar czatu.', 'ok');
  });
  refreshRestore(); ui();
}
/** Komunikat w panelu importu (widoczny przy przycisku) i w pasku statusu. */
function report(msg, bad) {
  const el = $('impMsg'); el.textContent = msg; el.className = bad ? 'hint bad' : 'hint';
  status(msg, bad ? 'bad' : 'ok');
}
function refreshRestore() { $('impRestore').disabled = !settings.get('chatRegionBackup', null); }

L2GL.importShots = { init, start, stop, state: st };
})();
