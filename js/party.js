// Skład drużyny w czasie, odtworzony z czatu. Komunikaty o drużynie (zdarzenia "party", pole act): join ("$c1 has
// joined the party."), leave (odejście lub wyrzucenie), joined ("You have joined $s1's party.": nowa drużyna, jej
// lider jest członkiem), end (wyjście, wyrzucenie gracza, rozwiązanie drużyny), leader (nowy lider). Po dołączeniu
// do istniejącej drużyny gra nie podaje jej składu, więc członkiem jest też każdy, kto daje znak życia w drużynie
// (łup innego gracza, zmiana lidera, odejście): wtedy od początku bieżącej drużyny (dołączenia gracza, początku sesji
// albo swojego ostatniego odejścia), bo był w niej, zanim się odezwał.
(() => {

/**
 * Okresy członkostwa: Map nick -> [[od, do], ...] (do = Infinity, gdy wciąż w drużynie). `evs` posortowane po czasie,
 * `nameOf` sprowadza nick z OCR do jednej pisowni, `me` to postać gracza (nie jest członkiem "innych").
 */
function intervals(evs, nameOf, me) {
  const open = new Map(), lastLeave = new Map(), out = new Map();
  let epoch = evs.length ? evs[0].ts : 0;   // początek bieżącej drużyny
  const push = (n, from, to) => { if (!out.has(n)) out.set(n, []); out.get(n).push([from, to]); };
  const since = n => Math.max(epoch, lastLeave.has(n) ? lastLeave.get(n) : -Infinity);
  const enter = (n, from) => { if (!open.has(n)) open.set(n, from); };
  const leave = (n, ts) => { push(n, open.has(n) ? open.get(n) : since(n), ts); open.delete(n); lastLeave.set(n, ts); };
  const disband = ts => { for (const n of [...open.keys()]) leave(n, ts); epoch = ts; };
  for (const ev of evs) {
    const f = ev.fields || {};
    const who = f.who ? nameOf(f.who) : '', self = !who || who === me || /^you$/i.test(who);   // "You" to zawsze gracz
    if (ev.type === 'party') {
      if (f.act === 'end' || (f.act === 'leave' && self)) disband(ev.ts);
      else if (f.act === 'joined') { disband(ev.ts); if (!self) enter(who, ev.ts); }
      else if (self) continue;
      else if (f.act === 'join') enter(who, ev.ts);
      else if (f.act === 'leave') leave(who, ev.ts);
      else if (f.act === 'leader') enter(who, since(who));
    } else if (ev.type === 'item_party' && !self) enter(who, since(who));
  }
  for (const [n, from] of open) push(n, from, Infinity);
  return out;
}

/** Członkowie drużyny w chwili `ts` według okresów z intervals(). */
function membersAt(iv, ts) {
  const out = [];
  for (const [n, list] of iv) if (list.some(([a, b]) => ts >= a && ts < b)) out.push(n);
  return out;
}

L2GL.party = { intervals, membersAt };
})();
