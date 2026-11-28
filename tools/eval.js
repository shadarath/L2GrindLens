// Narzędzie do pomiarów maski i potoku w przeglądarce (nie jest ładowane przez aplikację; wyniki: docs/plan-ocr.md, sekcja 7).
// Użycie w konsoli strony z serwera lokalnego: await import('./tools/eval.js?' + Date.now()); potem
// await L2EVAL.crops() / L2EVAL.colors() / L2EVAL.replay() - każda zwraca podsumowanie liczbowe.
const E = {};
window.L2EVAL = E;

const loadImg = src => new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = src; });
const toData = img => { const c = document.createElement('canvas'); c.width = img.naturalWidth || img.width; c.height = img.naturalHeight || img.height; const x = c.getContext('2d'); x.drawImage(img, 0, 0); return x.getImageData(0, 0, c.width, c.height); };

/** Zestaw wycinków z sesji debug: [sesja, plik]. Z dużych sesji co n-ty, bez serii (b0-b7). */
E.CROPS = {
  '2026-11-14_15-32-36': 'ciemna trawa, podkładka', '2026-11-14_20-28-46': 'ruch kamery', '2026-11-15_20-46-33': 'niebo',
  '2026-11-15_20-50-06': 'niebo', '2026-11-15_21-15-15': 'piasek', 'debug/2026-11-15_18-48-41': 'przezroczysty czat',
  '2026-11-15_21-15-29': 'piasek', '2026-11-15_22-07-20': 'trawa i piasek',
};
E.listCrops = async () => {
  const out = [];
  for (const s of Object.keys(E.CROPS)) {
    const html = await (await fetch(`samples/debug/${s}/`)).text();
    let files = [...html.matchAll(/href="([^"]+-crop\.png)"/g)].map(m => decodeURIComponent(m[1])).filter(f => !/-b\d-crop/.test(f));
    const step = Math.max(1, Math.ceil(files.length / 20));
    files = files.filter((_, i) => i % step === 0);
    for (const f of files) out.push({ session: s, file: `samples/debug/${s}/${f}` });
  }
  return out;
};

const good = (r, c) => r.conf >= 85 && c.type !== 'other' && !(c.fields && c.fields.reason);
/** OCR każdej linii każdego wycinka; dobre = pewność >= 85 i szablon bez zastrzeżeń. */
E.crops = async (list) => {
  await L2GL.ocr.ensureWorker();
  list = list || E._crops || (E._crops = await E.listCrops());
  const per = {};
  for (const it of list) {
    const img = it.data || (it.data = toData(await loadImg(it.file)));
    const lines = L2GL.image.segmentLines(L2GL.image.textMask(img));
    const p = per[it.session] || (per[it.session] = { lines: 0, good: 0, conf: 0, texts: [] });
    for (const l of lines) {
      const r = await L2GL.ocr.readLine(l), c = L2GL.messages.classify(r.text);
      p.lines++; p.conf += r.conf; if (good(r, c)) p.good++;
      p.texts.push(r.text);
    }
  }
  let L = 0, G = 0, C = 0;
  const rows = Object.entries(per).map(([s, p]) => { L += p.lines; G += p.good; C += p.conf; return `${s} (${E.CROPS[s]}): ${p.good}/${p.lines} dobrych, pewność ${(p.conf / Math.max(p.lines, 1)).toFixed(1)}`; });
  E.lastCrops = per;
  return { total: `${G}/${L} dobrych, pewność ${(C / Math.max(L, 1)).toFixed(1)}`, rows };
};

/** Syntetyczny tekst z czarną obwódką w różnych kolorach na różnych tłach: ile zdań odczytanych dokładnie. */
E.COLORS = [[230, 215, 170], [255, 255, 255], [170, 170, 170], [140, 140, 140], [120, 120, 120], [255, 255, 0], [255, 150, 0], [255, 12, 12], [200, 0, 0], [160, 30, 30],
  [0, 200, 0], [0, 140, 0], [12, 197, 189], [100, 180, 255], [0, 0, 255], [60, 100, 255], [40, 60, 200], [180, 100, 255], [150, 60, 200], [255, 100, 200], [160, 110, 60]];
E.BGS = { ciemne: [15, 15, 20], szare: [70, 75, 80], niebieska_podkladka: [40, 70, 170], jasne: [150, 140, 110] };
E.SENTENCE = 'Riki has received 75 damage from Marsh Stakato Soldier.';
E.colors = async () => {
  await L2GL.ocr.ensureWorker();
  const W = 340, H = 22, c = document.createElement('canvas'); c.width = W; c.height = H; const x = c.getContext('2d', { willReadFrequently: true });
  const res = {}, byBg = {};
  for (const [bn, bg] of Object.entries(E.BGS)) {
    let ok = 0;
    for (const col of E.COLORS) {
      x.fillStyle = `rgb(${bg})`; x.fillRect(0, 0, W, H);
      // tekstura tła: delikatny szum, żeby tło nie było idealnie gładkie
      const id = x.getImageData(0, 0, W, H); let s = 7; for (let i = 0; i < id.data.length; i += 4) { s = (s * 16807) % 2147483647; const n = (s % 21) - 10; id.data[i] += n; id.data[i + 1] += n; id.data[i + 2] += n; } x.putImageData(id, 0, 0);
      x.font = '11px Arial'; x.textBaseline = 'middle'; x.fillStyle = '#000';
      for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1], [-1, -1], [1, 1], [-1, 1], [1, -1]]) x.fillText(E.SENTENCE, 4 + dx, 11 + dy);
      x.fillStyle = `rgb(${col})`; x.fillText(E.SENTENCE, 4, 11);
      const tm = L2GL.image.textMask(x.getImageData(0, 0, W, H)), ls = L2GL.image.segmentLines(tm);
      const l = ls.length ? ls.reduce((a, b) => b.ink > a.ink ? b : a) : null;
      const r = l ? await L2GL.ocr.readLine(l) : { text: '', conf: 0 };
      const sim = L2GL.lines.sim(r.text, E.SENTENCE);
      res[`${bn} ${col}`] = `${Math.round(sim * 100)}% [${Math.round(r.conf)}]`;
      if (sim >= 0.95) ok++;
    }
    byBg[bn] = `${ok}/${E.COLORS.length}`;
  }
  E.lastColors = res;
  return byBg;
};

/** Odtworzenie nagrania klatek (rec-*.bin) przez prawdziwy potok; zdarzenia zbierane przez podmienione zaczepy. */
E.replay = async ({ dir = 'samples/debug/2026-11-15_22-07-20/', maxFrames = Infinity } = {}) => {
  const html = await (await fetch(dir)).text();
  const files = [...html.matchAll(/href="(rec-[^"]+\.bin)"/g)].map(m => m[1]).sort();
  const c = document.createElement('canvas'), x = c.getContext('2d');
  const ocr = L2GL.ocr, st = ocr.state, events = [];
  const saved = { db: { ...L2GL.db }, hooks: { ...ocr.hooks } };
  L2GL.db.add = async e => e; L2GL.db.put = async e => e; L2GL.db.putSession = async () => {}; L2GL.db.patchSession = async () => {};
  const prevState = { session: st.session, sessionCount: st.sessionCount, running: st.running };
  ocr.hooks.onEvents = evs => { events.push(...evs); }; ocr.hooks.onEventsUpdated = () => {}; ocr.hooks.onFrame = () => {};
  await ocr.ensureWorker();
  Object.assign(st, { running: true, session: 'eval', sessionCount: 0, prevLines: null, unstable: null, scrolled: false, pending: [], held: [], recent: [], watch: [], batchSeq: 0, revLog: [], dropLog: [], openTail: null, last: null,
    stats: { frames: 0, ocr: 0, ocrMsTotal: 0, frameMsTotal: 0, aligned: 0, unaligned: 0, resyncs: 0, dropped: 0, retries: 0, rereads: 0, minReads: 0, revisions: 0, lost: 0 } });
  const src = { cap: L2GL.capture.state.source, region: L2GL.capture.state.region };
  L2GL.capture.state.source = c;
  let n = 0, accFrames = 0;
  try {
    for (const f of files) {
      const buf = new Uint8Array(await (await fetch(dir + f)).arrayBuffer()), dv = new DataView(buf.buffer);
      const w = dv.getUint32(4, true), h = dv.getUint32(8, true), fs = 16 + w * h * 3;
      if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
      L2GL.capture.state.region = { x: 0, y: 0, w, h };
      for (let o = 0; o + fs <= buf.length && n < maxFrames; o += fs, n++) {
        const id = x.createImageData(w, h);
        for (let i = 0, p = o + 16; i < w * h; i++, p += 3) { id.data[i * 4] = buf[p]; id.data[i * 4 + 1] = buf[p + 1]; id.data[i * 4 + 2] = buf[p + 2]; id.data[i * 4 + 3] = 255; }
        x.putImageData(id, 0, 0);
        st.busy = false;
        await ocr.processFrame(new Date(1763240000000 + n * 250));
        for (const wch of st.watch) accFrames = Math.max(accFrames, wch.accN || 0);
      }
    }
    await ocr.flush();
  } finally {
    Object.assign(L2GL.db, saved.db); Object.assign(ocr.hooks, saved.hooks); Object.assign(st, prevState);
    L2GL.capture.state.source = src.cap; L2GL.capture.state.region = src.region;
  }
  const unk = events.filter(L2GL.isUnknown), confs = events.map(e => e.fields && e.fields.ocr).filter(v => v !== undefined);
  E.lastReplay = { events, stats: { ...st.stats } };
  return { frames: n, events: events.length, unknown: unk.length, conf: +(confs.reduce((a, b) => a + b, 0) / Math.max(confs.length, 1)).toFixed(1),
    revisions: st.stats.revisions, rereads: st.stats.rereads, minReads: st.stats.minReads, lost: st.stats.lost, maxAccFrames: accFrames };
};
