'use strict';

// Bump the database version when the 32px sample, OKLab palette or edge algorithm changes.
// This cache contains no paths, source bytes, URLs, titles or notes. A board revision
// is a valid shortcut to a digest only for a packaged asset.
function createLibraryVisualIndex(storage = globalThis.indexedDB) {
  const version = 1, limit = 50000;
  const validKey = value => typeof value === 'string' && /^[\w-]{43}$/.test(value);
  const links = new Map(), images = new Map();
  const pending = new Map();
  const evicted = new Set();
  let opening, ready, timer, writes = Promise.resolve();

  function connect() {
    return opening ??= new Promise((resolve, reject) => {
      const request = storage.open('frame-library-visual', version);
      request.onupgradeneeded = () => {
        const db = request.result;
        for (const name of [...db.objectStoreNames]) db.deleteObjectStore(name);
        db.createObjectStore('links', { keyPath: 'key' }).createIndex('written','written');
        db.createObjectStore('images', { keyPath: 'digest' }).createIndex('written','written');
      };
      request.onerror = () => reject(request.error);
      request.onblocked = () => resolve(null);
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => db.close();
        resolve(db);
      };
    }).catch(() => null);
  }

  function transaction(db, mode, start) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(['links','images'], mode);
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
      start(tx.objectStore('links'), tx.objectStore('images'));
    });
  }

  function valid(info) {
    return validKey(info?.digest) && Number.isSafeInteger(info.bytes) && info.bytes > 0 &&
      info.bytes <= 24 * 1024 * 1024 && [info.width, info.height].every(n => Number.isInteger(n) && n > 0 && n <= 16384) &&
      Array.isArray(info.colors) && info.colors.length <= 6 && info.colors.every(c =>
        Array.isArray(c) && c.length === 3 && c.every(v => Number.isFinite(v) && Math.abs(v) <= 2)) &&
      (info.colors.length ? info.edges?.length === 112 && (Array.isArray(info.edges) || info.edges instanceof Int8Array) &&
        info.edges.every(n => n === -1 || n === 0 || n === 1) : !info.edges);
  }

  function load() {
    return ready ??= (async () => {
      const db = await connect();
      if (!db) return;
      let sources, payloads;
      await transaction(db, 'readonly', (a,b) => {
        sources = a.getAll(undefined, limit);
        payloads = b.getAll(undefined, limit);
      });
      for (const info of payloads.result) if (valid(info)) images.set(info.digest, info);
      for (const {key,digest} of sources.result) if (validKey(key) && images.has(digest)) links.set(key,digest);
    })().catch(() => {});
  }

  function trim(store) {
    const count = store.count();
    count.onsuccess = () => {
      if (count.result <= limit) return;
      // Other windows may also populate the cache. An evicted digest is a miss.
      const excess = store.index('written').getAllKeys(undefined, count.result - limit);
      excess.onsuccess = () => { for (const key of excess.result) store.delete(key); };
    };
  }

  function queue(operation) {
    // Storage is optional. A quota error must not prevent search or Favorites.
    return writes = writes.then(async () => {
      const db = await connect();
      if (db) await transaction(db, 'readwrite', operation);
    }).catch(() => {});
  }

  function flush() {
    clearTimeout(timer);
    timer = undefined;
    if (!pending.size) return writes;
    const batch = [...pending.values()];
    const removed = [...evicted];
    evicted.clear();
    pending.clear();
    return queue((a,b) => {
      const written = Date.now();
      for (const digest of removed) b.delete(digest);
      for (const {key, info} of batch) {
        if (key) a.put({key, digest: info.digest, written});
        b.put({...info, written});
      }
      trim(a);
      trim(b);
    });
  }

  async function prepare(rows) {
    await load();
    if (links.size + rows.length <= limit && images.size + rows.length <= limit) return;
    // At capacity a move generates new revision keys. Discard obsolete links
    // before inserting them, never an arbitrary live card from another board.
    const current = new Set(rows.filter(({entry}) => entry.packed).map(({entry}) => entry.key));
    const retired = [];
    for (const key of links.keys()) {
      if (current.has(key)) continue;
      links.delete(key);
      retired.push(key);
    }
    const live = new Set(links.values());
    for (const digest of live) {
      const info = images.get(digest);
      if (info) {
        images.delete(digest);
        images.set(digest,info);
      }
    }
    if (retired.length) await queue(a => {
      for (const key of retired) a.delete(key);
    });
  }

  function remember(entry, data) {
    if (!valid(data)) return;
    const { digest, bytes, width, height, colors, edges } = data;
    const info = { digest, bytes, width, height, colors, edges: edges && Int8Array.from(edges) };
    const key = entry.packed && validKey(entry.key) ? entry.key : undefined;
    if (key) {
      if (links.size >= limit && !links.has(key)) links.delete(links.keys().next().value);
      links.set(key,digest);
    }
    if (images.size >= limit && !images.has(digest)) {
      const oldest = images.keys().next().value;
      images.delete(oldest);
      evicted.add(oldest);
    }
    images.delete(digest);
    images.set(digest,info);
    pending.set(key || digest, {key,info});
    if (pending.size >= 128) return flush();
    timer ??= setTimeout(flush, 300);
  }

  async function clear() {
    clearTimeout(timer);
    timer = undefined;
    pending.clear();
    evicted.clear();
    await ready;
    links.clear();
    images.clear();
    await queue((a,b) => { a.clear(); b.clear(); });
  }

  return {
    load, prepare, remember, flush, clear,
    get size() { return images.size; },
    get: entry => entry.packed ? images.get(links.get(entry.key)) : undefined,
    byDigest: digest => images.get(digest),
  };
}
