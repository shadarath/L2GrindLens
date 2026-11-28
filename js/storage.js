// Magazyn zdarzeń i sesji w IndexedDB przeglądarki (+ drobne klucz-wartość, np. uchwyt folderu danych).
(() => {
const db = {
  h: null, ok: false,

  async open() {
    if (!window.indexedDB) throw new Error('brak IndexedDB');
    this.h = await new Promise((res, rej) => {
      const r = indexedDB.open('l2grindlens', 1);
      r.onupgradeneeded = () => {
        const d = r.result;
        const ev = d.createObjectStore('events', { keyPath: 'id', autoIncrement: true });
        ev.createIndex('session', 'session');
        d.createObjectStore('sessions', { keyPath: 'id' });
        d.createObjectStore('kv', { keyPath: 'key' });
      };
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error || new Error('open failed'));
      r.onblocked = () => rej(new Error('zablokowana przez inną kartę'));
    });
    this.ok = true;
  },

  req(r) { return new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); },
  st(name, mode) { return this.h.transaction(name, mode || 'readonly').objectStore(name); },

  add(ev) { return this.ok ? this.req(this.st('events', 'readwrite').add(ev)) : Promise.resolve(); },
  put(ev) { return this.ok && ev.id !== undefined ? this.req(this.st('events', 'readwrite').put(ev)) : Promise.resolve(); },
  eventsOf(session) { return this.ok ? this.req(this.st('events').index('session').getAll(session)) : Promise.resolve([]); },
  deleteEvent(id) { return this.ok ? this.req(this.st('events', 'readwrite').delete(id)) : Promise.resolve(); },
  countEvents() { return this.ok ? this.req(this.st('events').count()) : Promise.resolve(0); },
  allEvents() { return this.ok ? this.req(this.st('events').getAll()) : Promise.resolve([]); },
  sessions() { return this.ok ? this.req(this.st('sessions').getAll()) : Promise.resolve([]); },
  putSession(s) { return this.ok ? this.req(this.st('sessions', 'readwrite').put(s)) : Promise.resolve(); },
  /** Dopisuje pola do rekordu sesji (nazwa, podsumowanie, koniec, liczba zdarzeń), zachowując pozostałe. */
  patchSession(patch) {
    if (!this.ok) return Promise.resolve();
    return new Promise((res, rej) => {
      const st = this.st('sessions', 'readwrite'), g = st.get(patch.id);
      g.onsuccess = () => { const p = st.put({ ...(g.result || {}), ...patch }); p.onsuccess = () => res(); p.onerror = () => rej(p.error); };
      g.onerror = () => rej(g.error);
    });
  },

  async clearSession(id) {
    if (!this.ok) return;
    const tx = this.h.transaction(['events', 'sessions'], 'readwrite');
    // gotowe dopiero po zatwierdzeniu transakcji (wcześniej "usunięta" mimo przerwanego usuwania)
    const done = new Promise((res, rej) => { tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error || new Error('przerwane')); });
    tx.objectStore('sessions').delete(id);
    const c = tx.objectStore('events').index('session').openKeyCursor(IDBKeyRange.only(id));
    c.onsuccess = () => { const cur = c.result; if (!cur) return; tx.objectStore('events').delete(cur.primaryKey); cur.continue(); };
    await done;
  },
  async clearAll() {
    if (!this.ok) return;
    // jedna transakcja: błąd w połowie nie zostawia sesji bez zdarzeń
    const tx = this.h.transaction(['events', 'sessions'], 'readwrite');
    const done = new Promise((res, rej) => { tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error || new Error('przerwane')); });
    tx.objectStore('events').clear(); tx.objectStore('sessions').clear();
    await done;
  },

  kvGet(key) { return this.ok ? this.req(this.st('kv').get(key)).then(r => r && r.value) : Promise.resolve(undefined); },
  kvSet(key, value) {
    if (!this.ok) return Promise.resolve();
    try { return this.req(this.st('kv', 'readwrite').put({ key, value })); }
    catch (e) { return Promise.reject(e); }   // np. wartość nieklonowalna: błąd jako odrzucona obietnica, nie wyjątek
  },
};

L2GL.db = db;
})();
