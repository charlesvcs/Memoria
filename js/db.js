// Stockage local : IndexedDB + cache mémoire (tout est chargé au démarrage).
const DB_NAME = 'memoria';
const DB_VERSION = 1;
const STORES = ['decks', 'notes', 'cards', 'revlog', 'meta'];

let idb;
export const mem = { decks: new Map(), notes: new Map(), cards: new Map(), revlog: [], meta: new Map() };

function req(r) {
  return new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
}

export async function openDB() {
  idb = await new Promise((res, rej) => {
    const r = indexedDB.open(DB_NAME, DB_VERSION);
    r.onupgradeneeded = () => {
      const db = r.result;
      for (const s of STORES) {
        if (db.objectStoreNames.contains(s)) continue;
        if (s === 'revlog') {
          const os = db.createObjectStore(s, { keyPath: 'id', autoIncrement: true });
          os.createIndex('cardId', 'cardId');
          os.createIndex('time', 'time');
        } else if (s === 'meta') db.createObjectStore(s, { keyPath: 'key' });
        else db.createObjectStore(s, { keyPath: 'id' });
      }
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  const tx = idb.transaction(STORES, 'readonly');
  const [decks, notes, cards, revlog, meta] = await Promise.all(STORES.map((s) => req(tx.objectStore(s).getAll())));
  decks.forEach((d) => mem.decks.set(d.id, d));
  notes.forEach((n) => mem.notes.set(n.id, n));
  cards.forEach((c) => mem.cards.set(c.id, c));
  mem.revlog = revlog.sort((a, b) => a.time - b.time);
  meta.forEach((m) => mem.meta.set(m.key, m.value));
  try { navigator.storage?.persist?.(); } catch {}
}

/** Écrit plusieurs changements dans une seule transaction. ops: [{store, put|del}] */
export async function commit(ops) {
  const stores = [...new Set(ops.map((o) => o.store))];
  const tx = idb.transaction(stores, 'readwrite');
  const results = [];
  for (const o of ops) {
    const os = tx.objectStore(o.store);
    if (o.del !== undefined) {
      os.delete(o.del);
      if (o.store === 'revlog') mem.revlog = mem.revlog.filter((r) => r.id !== o.del);
      else if (o.store !== 'meta') mem[o.store].delete(o.del);
      else mem.meta.delete(o.del);
    } else if (o.put) {
      if (o.store === 'revlog') {
        const r = os.put(o.put);
        results.push(req(r).then((id) => { o.put.id = id; mem.revlog.push(o.put); }));
      } else if (o.store === 'meta') {
        os.put(o.put);
        mem.meta.set(o.put.key, o.put.value);
      } else {
        os.put(o.put);
        mem[o.store].set(o.put.id, o.put);
      }
    }
  }
  await new Promise((res, rej) => { tx.oncomplete = res; tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error); });
  await Promise.all(results);
}

export const put = (store, obj) => commit([{ store, put: obj }]);
export const del = (store, id) => commit([{ store, del: id }]);
export const getMeta = (k, dflt) => (mem.meta.has(k) ? mem.meta.get(k) : dflt);
export const setMeta = (key, value) => put('meta', { key, value });

export async function clearAll() {
  const tx = idb.transaction(STORES, 'readwrite');
  STORES.forEach((s) => tx.objectStore(s).clear());
  await new Promise((res) => (tx.oncomplete = res));
  mem.decks.clear(); mem.notes.clear(); mem.cards.clear(); mem.revlog = []; mem.meta.clear();
}

export function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}
