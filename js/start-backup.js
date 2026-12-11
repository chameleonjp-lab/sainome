// This database contains only fixed start UUIDs/timestamps. No ranking data.
export function createStartBackup(host, slug) {
  if (!('indexedDB' in host)) return undefined;
  const databaseName = 'chameleonjp-lab:pre-client-start-backup:v1:' + slug;
  const storeName = 'receipts';
  const open = create => new Promise((resolve, reject) => {
    const factory = host.indexedDB;
    if (!factory) { reject(Error('start backup unavailable')); return; }
    const req = create ? factory.open(databaseName, 1) : factory.open(databaseName);
    let blocked = false, absent = false;
    req.onblocked = () => { blocked = true; reject(Error('start backup blocked')); };
    req.onerror = () => absent ? resolve(null) : reject(req.error);
    req.onupgradeneeded = event => {
      if (!create) {
        absent = event.oldVersion === 0;
        req.transaction.abort();
        return;
      }
      if (!req.result.objectStoreNames.contains(storeName)) req.result.createObjectStore(storeName);
    };
    req.onsuccess = () => { if (blocked) req.result.close(); else resolve(req.result); };
  });
  async function transact(mode, create, apply) {
    const db = await open(create);
    if (!db) return undefined;
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(storeName, mode);
        const store = tx.objectStore(storeName);
        let value;
        tx.onabort = () => reject(tx.error ?? Error('start backup aborted'));
        tx.oncomplete = () => resolve(value);
        apply(store, v => { value = v; });
      });
    } finally { db.close(); }
  }
  return {
    put(key, raw) {
      return transact('readwrite', true, store => {
        const req = store.get(key);
        // A duplicate or raced request never overwrites the original value.
        req.onsuccess = () => {
          if (req.result === undefined) store.add(raw, key);
          else if (req.result !== raw) store.transaction.abort();
        };
      });
    },
    list(prefix) {
      return transact('readonly', false, (store, result) => {
        const rows = [];
        const req = store.openCursor(host.IDBKeyRange.bound(prefix, prefix + '\uffff'));
        req.onsuccess = () => {
          const c = req.result;
          if (!c) { result(rows); return; }
          rows.push({key:c.key, raw:c.value});
          c.continue();
        };
      }).then(rows => rows ?? []);
    },
    removeIfEqual(key, raw) {
      return transact('readwrite', false, store => {
        const req = store.get(key);
        req.onsuccess = () => { if (req.result === raw) store.delete(key); };
      });
    },
  };
}
