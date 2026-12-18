// Źródło obrazu (okno gry, zrzut, próbka), podgląd i zaznaczanie obszaru czatu.
(() => {
const { $, settings } = L2GL;
const state = { source: null, kind: null, stream: null, region: null, marks: [] };   // marks: znalezione okna gry {x, y, w, h, label, color}
const video = document.createElement('video'); video.muted = true; video.playsInline = true;
let preview, pctx, drag = null, previewTimer = null;
const listeners = [];

function onChange(fn) { listeners.push(fn); }
function emit() { for (const fn of listeners) fn(state); }

function srcSize() {
  const s = state.source;
  if (!s) return [0, 0];
  if (s === video) return [video.videoWidth, video.videoHeight];
  if (s instanceof HTMLImageElement) return [s.naturalWidth, s.naturalHeight];
  return [s.width, s.height];
}

function drawPreview() {
  const [sw, sh] = srcSize();
  if (!sw || !sh || !preview || preview.closest('[hidden]')) return;
  const pw = Math.max(200, preview.clientWidth || 640), ph = Math.round(pw * sh / sw);
  if (preview.width !== pw || preview.height !== ph) { preview.width = pw; preview.height = ph; }
  pctx.drawImage(state.source, 0, 0, pw, ph);
  const k = pw / sw;
  // znalezione okna gry (js/layout.js): ramka w kolorze rodzaju okna, podpis na ciemnym tle w lewym górnym rogu
  pctx.save(); pctx.font = 'bold 11px sans-serif'; pctx.lineWidth = 2;
  for (const m of state.marks || []) {
    const x = m.x * k, y = m.y * k, color = m.color || L2GL.cssVar('--s2');
    pctx.strokeStyle = color; pctx.strokeRect(x, y, m.w * k, m.h * k);
    const tw = pctx.measureText(m.label).width + 6, ty = Math.max(0, y);
    pctx.fillStyle = 'rgba(0, 0, 0, .7)'; pctx.fillRect(x, ty, tw, 14);
    pctx.fillStyle = color; pctx.fillText(m.label, x + 3, ty + 11);
  }
  pctx.restore();
  const r = drag || state.region;
  if (r) {
    pctx.fillStyle = L2GL.cssVar('--sel'); pctx.fillRect(r.x * k, r.y * k, r.w * k, r.h * k);
    pctx.strokeStyle = L2GL.cssVar('--accent'); pctx.lineWidth = 2; pctx.strokeRect(r.x * k, r.y * k, r.w * k, r.h * k);
  }
}

function toSrc(e) {
  // w granicach obrazu: obszar wyciągnięty za krawędź zapisywał się, ale nie dawał się potem przywrócić
  const b = preview.getBoundingClientRect(), [sw, sh] = srcSize(), k = sw / b.width;
  return { x: Math.min(sw, Math.max(0, (e.clientX - b.left) * k)), y: Math.min(sh, Math.max(0, (e.clientY - b.top) * k)) };
}

function setRegion(r, remember) {
  state.region = r;
  $('regionInfo').textContent = r ? `${r.w}×${r.h} przy (${r.x}, ${r.y})` : 'nie zaznaczony';
  if (remember && r && state.kind === 'video') settings.set('region', r);   // zapamiętywany tylko obszar okna gry, nie obrazu testowego
  drawPreview(); emit();
}

/** Przywraca zapamiętany obszar, jeśli mieści się w bieżącym źródle. */
function restoreRegion() {
  const saved = settings.get('region', null), [sw, sh] = srcSize();
  if (saved && saved.x + saved.w <= sw && saved.y + saved.h <= sh) { setRegion(saved, false); return true; }
  return false;
}

function setSource(src, kind, label) {
  state.source = src; state.kind = kind;
  const el = $('capState'); el.textContent = label; el.className = 'pill on';
  clearInterval(previewTimer); previewTimer = setInterval(drawPreview, kind === 'video' ? 100 : 500);
  drawPreview(); emit();
}

async function shareWindow() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) throw new Error('Ta przeglądarka nie udostępnia przechwytywania ekranu. Użyj Chrome lub Edge.');
  // displaySurface: okno wyboru otwiera się od razu na zakładce okien (gra), ekrany i karty nadal są do wyboru
  const stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 10 }, displaySurface: 'window' }, audio: false });
  if (state.stream) state.stream.getTracks().forEach(t => t.stop());
  state.stream = stream; video.srcObject = stream; await video.play();
  // koniec udostępniania: przycisk przeglądarki "Zatrzymaj udostępnianie" albo zamknięcie okna gry; zdarzenie 'ended'
  // bywa spóźnione, więc dodatkowo co 2 s sprawdzany stan ścieżki
  const track = stream.getVideoTracks()[0];
  const ended = () => {
    if (state.stream !== stream) return;
    clearInterval(endPoll);
    state.source = null; state.stream = null;
    const el = $('capState'); el.textContent = 'udostępnianie zakończone'; el.className = 'pill';
    emit();
  };
  track.addEventListener('ended', ended);
  const endPoll = setInterval(() => { if (state.stream !== stream) clearInterval(endPoll); else if (track.readyState === 'ended') ended(); }, 2000);
  setSource(video, 'video', `okno ${video.videoWidth}×${video.videoHeight}`);
  return restoreRegion();
}

function loadImage(file) {
  return new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => { setSource(img, 'image', `zrzut ${img.naturalWidth}×${img.naturalHeight}`); res(restoreRegion()); };
    img.onerror = () => rej(new Error('nie udało się wczytać obrazu'));
    img.src = typeof file === 'string' ? file : URL.createObjectURL(file);
  });
}

function bind(canvas) {
  preview = canvas; pctx = canvas.getContext('2d');
  canvas.addEventListener('pointerdown', e => { if (!state.source) return; canvas.setPointerCapture(e.pointerId); const p = toSrc(e); drag = { x0: p.x, y0: p.y, x: p.x, y: p.y, w: 0, h: 0 }; });
  canvas.addEventListener('pointermove', e => { if (!drag) return; const p = toSrc(e); drag.x = Math.min(drag.x0, p.x); drag.y = Math.min(drag.y0, p.y); drag.w = Math.abs(p.x - drag.x0); drag.h = Math.abs(p.y - drag.y0); drawPreview(); });
  canvas.addEventListener('pointerup', () => { if (!drag) return; const d = drag; drag = null; if (d.w > 10 && d.h > 6) { setRegion({ x: Math.round(d.x), y: Math.round(d.y), w: Math.round(d.w), h: Math.round(d.h) }, true); L2GL.track('gl_region', { method: 'manual' }); } else drawPreview(); });
}

L2GL.capture = { state, srcSize, bind, drawPreview, setSource, setRegion, restoreRegion, shareWindow, loadImage, onChange };
})();
