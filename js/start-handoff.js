// Staged only. Do not wire this to a published game until its current reader
// and ownership are confirmed. Holds new receipts across module failures.
const origins = ['https://chameleonjp-lab.github.io', 'https://chameleonjp.com'];
const validSlug = /^[a-z0-9][a-z0-9_-]{0,79}$/;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export function makeStartHandoff({slug, host, storage, newId, now, load, backup, enabled = false, batchMode}) {
  if (!validSlug.test(slug)) throw new TypeError('invalid game');
  if (batchMode !== undefined && (typeof batchMode !== 'string' || !validSlug.test(batchMode))) throw new TypeError('invalid batch mode');
  const prefix = 'chameleonjp-lab:pre-client-start:v1:' + slug + ':';
  const staged = 'chameleonjp-lab:pre-client-start:v2:' + slug + ':';
  const owned = key => typeof key === 'string' && (key.startsWith(prefix) || key.startsWith(staged));
  function parse(key, raw) {
    let row;
    try { row = JSON.parse(raw); } catch { return; }
    if (!row || typeof row.id !== 'string' || !uuid.test(row.id) || row.slug !== slug ||
        !Number.isSafeInteger(row.startedAt) || row.startedAt < 0) return;
    if (key === prefix + row.id) return {key, raw, row, batch:false};
    if (key === staged + row.id && typeof row.mode === 'string' && validSlug.test(row.mode))
      return {key, raw, row, batch:true};
  }
  let busy, cached, attempt = 0, dirty = false;
  let storageRetry, storageFailures = 0;
  let retryTimer, loadFailures = 0, scanFailures = 0, disposed = false;
  // Only known pending rows trigger a timer. Wait longer after each failed
  // load; visibility and frequent plays cannot bypass a scheduled retry.
  function deferLoad() {
    cached = undefined;
    attempt += 1;
    scheduleRetry(Math.min(5 * 60_000, 15_000 * 2 ** Math.min(loadFailures++, 5)));
  }
  function deferScan() {
    const delays = [15_000, 30_000, 60_000];
    scheduleRetry(delays[scanFailures]);
    scanFailures = Math.min(scanFailures + 1, delays.length - 1);
  }
  function scheduleRetry(delay) {
    if (disposed || retryTimer !== undefined || typeof host.setTimeout !== 'function') return;
    retryTimer = host.setTimeout(() => {
      retryTimer = undefined;
      void resume();
    }, delay);
  }
  function dispose() {
    disposed = true;
    if (retryTimer !== undefined) host.clearTimeout?.(retryTimer);
    retryTimer = undefined;
    if (storageRetry !== undefined) host.clearTimeout?.(storageRetry);
    storageRetry = undefined;
  }
  // A failed first write must not discard the UUID/time in the live tab.
  const awaitingStorage = new Map();
  const backupWrites = new Map();
  const storageConflicts = new Set();
  function armStorageRetry() {
    const recoverable = [...awaitingStorage.keys()].filter(key => !storageConflicts.has(key));
    if (!recoverable.length) {
      if (storageRetry !== undefined) host.clearTimeout?.(storageRetry);
      storageRetry = undefined;
      storageFailures = 0;
      return;
    }
    if (disposed || storageRetry !== undefined || typeof host.setTimeout !== 'function' ||
        !recoverable.some(key => !backupWrites.has(key))) return;
    storageRetry = host.setTimeout(() => {
      storageRetry = undefined;
      storageFailures = Math.min(storageFailures + 1, 6);
      // Saving locally is useful even offline; do not short-cut the network backoff.
      void resume();
    }, Math.min(60_000, 1000 * 2 ** storageFailures));
  }
  function persistWaiting() {
    for (const [key, raw] of awaitingStorage) {
      if (storageConflicts.has(key)) continue;
      try {
        const existing = storage.getItem(key);
        if (existing === null) storage.setItem(key, raw);
        // A readable same-key conflict is not a temporary denial. Preserve
        // that durable record as-is, rather than poll or route this copy.
        if (existing !== null && existing !== raw) {
          storageConflicts.add(key);
          continue;
        }
        if (storage.getItem(key) === raw) awaitingStorage.delete(key);
      } catch { /* Keep the exact row until storage is writable again. */ }
      if (backup && awaitingStorage.has(key) && !backupWrites.has(key)) {
        // Backup writes may complete after this call. Keep the memory copy
        // until a durable transaction completes, and never mint a new ID.
        const write = Promise.resolve().then(() => backup.put(key, raw)).then(() => {
          if (awaitingStorage.get(key) === raw) awaitingStorage.delete(key);
        }).catch(() => {}).finally(() => {
          backupWrites.delete(key);
          armStorageRetry();
        });
        backupWrites.set(key, write);
      }
    }
    armStorageRetry();
  }
  const permitted = enabled && origins.includes(host.location?.origin);
  function pending() {
    const rows = [], unreadable = new Set();
    try {
      for (const key of Array.from({length: storage.length}, (_, i) => storage.key(i)).filter(owned)) {
        let raw;
        try { raw = storage.getItem(key); }
        catch { unreadable.add(key); continue; }
        const row = parse(key, raw);
        if (row) rows.push(row);
      }
    } catch { /* Keep the established whole-store-denied backup route. */ }
    return {rows, unreadable};
  }
  function resume() {
    if (!permitted || disposed) return Promise.resolve();
    persistWaiting();
    if (retryTimer !== undefined || host.navigator?.onLine === false) return Promise.resolve();
    if (busy) { dirty = true; return busy; }

    busy = Promise.resolve().then(async () => {
      async function durablePending() {
        await Promise.all([...backupWrites.values()]);
        const {rows:local,unreadable} = pending();
        const isReadable = x => !unreadable.has(x.key) && !unreadable.has((x.batch ? prefix : staged) + x.row.id);
        if (!backup) {
          const keys = new Set(local.map(x => x.key));
          return {queued:local.filter(x => isReadable(x) && !keys.has((x.batch ? prefix : staged) + x.row.id)), incomplete:unreadable.size>0};
        }
        const stores = await Promise.allSettled([prefix, staged].map(key => Promise.resolve().then(() => backup.list(key))));
        // A partial read can hide the same ID in the other route. Retry without acknowledging either copy.
        if (stores.some(result => result.status !== 'fulfilled')) return null;
        const unique = new Map(local.map(x => [x.key, x]));
        const conflicts = new Set();
        for (const {key, raw} of stores.flatMap(result => result.status === 'fulfilled' ? result.value : [])) {
          const item = parse(key, raw);
          if (!item || conflicts.has(key)) continue;
          if (!unique.has(key)) unique.set(key, item);
          else if (unique.get(key).raw !== raw) { conflicts.add(key); unique.delete(key); }
        }
        const queued = [...unique.values()].filter(x => {
          const other = (x.batch ? prefix : staged) + x.row.id;
          return isReadable(x) && !unique.has(other) && !conflicts.has(other);
        });
        return {queued, incomplete:unreadable.size>0};
      }
      do {
        dirty = false;
        const state = await durablePending();
        if (state === null) { deferScan(); return; }
        const {queued} = state;
        let {incomplete} = state;
        if (!queued.length) {
          if (incomplete) { deferScan(); return; }
          scanFailures = 0;
          continue;
        }
        // After a transient failure use a different import URL; browsers
        // can cache the rejection for that module in this document.
        let mod;
        try { mod = cached || await load(attempt); }
        catch { deferLoad(); return; }
        if (disposed) return;
        if (mod?.recordPlayStart?.batchOnlyProtocol !== 1) {
          // Unknown or older receivers cannot acquire this record.
          deferLoad();
          return;
        }
        loadFailures = 0;
        cached = mod;
        for (const {key, raw, row, batch} of queued) {
          const other = (batch ? prefix : staged) + row.id;
          const handoff = async () => {
            if (disposed) return;
            // The first scan precedes the module import. Another tab can
            // acknowledge a receipt during that wait, or a different route
            // can become visible. Probe the two exact keys under one ID lock.
            let backed;
            try { backed = backup ? (await Promise.all([key, other].map(k => backup.list(k)))).flat() : []; }
            catch { incomplete = true; return; }
            if (backed.some(entry => entry.key === other ||
                (entry.key === key && entry.raw !== raw))) return;
            let local, otherLocal;
            try {
              local = storage.getItem(key);
              otherLocal = storage.getItem(other);
            } catch {
              // Preserve verified backup recovery if the whole store is disabled.
              // A readable store with a failed key lookup may still have a twin.
              let accessible = false;
              try { accessible = Number.isSafeInteger(storage.length); } catch {}
              if (accessible) { incomplete = true; return; }
            }
            if ((local != null && local !== raw) || otherLocal != null) return;
            const inBackup = backed.some(entry => entry.key === key && entry.raw === raw);
            if (local !== raw && !inBackup) return;
            // Remain legacy-owned until an approved cutover. Use the same ID and timestamp.
            const request = batch
              ? {id: row.id, startedAt: row.startedAt, mode:row.mode, requireBatch:true}
              : {id: row.id, startedAt: row.startedAt, legacyOwned:true};
            const receiver = mod.recordPlayStart;
            if (batch && typeof receiver.durable !== 'function') return;
            const acknowledged = typeof receiver.durable === "function"
              ? await receiver.durable(slug, request)
              : receiver(slug, request);
            if (acknowledged !== true) return;
            if (backup && inBackup) {
              try { await backup.removeIfEqual(key, raw); } catch { /* Retry the same ID. */ }
            }
            try { if (storage.getItem(key) === raw) storage.removeItem(key); } catch { /* Keep processing other IDs. */ }
          };
          try {
            if (typeof host.navigator?.locks?.request === 'function')
              await host.navigator.locks.request(prefix + row.id, {ifAvailable:true}, lock => lock ? handoff() : undefined);
            else await handoff();
          } catch { /* Keep this receipt and allow independent starts to proceed. */ }
        }
        if (incomplete) { deferScan(); return; }
        scanFailures = 0;
      } while (dirty);
    }).catch(() => { cached = undefined; attempt += 1; }).finally(() => { busy = undefined; });
    return busy;
  }
  function recordStart() {
    if (!permitted || disposed) return null;
    try {
      const id = newId(), startedAt = now();
      if (!uuid.test(id) || !Number.isSafeInteger(startedAt) || startedAt < 0) return null;
      const key = (batchMode === undefined ? prefix : staged) + id;
      const other = (batchMode === undefined ? staged : prefix) + id;
      if (awaitingStorage.has(key) || awaitingStorage.has(other) || backupWrites.has(key) || backupWrites.has(other)) return null;
      try {
        if (storage.getItem(key) !== null || storage.getItem(other) !== null) return null;
      } catch { /* Backup may still be writable; resume will check both routes before handoff. */ }
      const raw = JSON.stringify(batchMode === undefined ? {id, slug, startedAt} : {id, slug, startedAt, mode:batchMode});
      awaitingStorage.set(key, raw);
      void resume();
      return awaitingStorage.has(key) ? null : id;
    } catch { return null; }
  }
  return {recordStart, resume, dispose};
}
