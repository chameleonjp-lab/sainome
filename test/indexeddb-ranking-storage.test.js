import test from 'node:test';
import assert from 'node:assert/strict';

import { indexedDB, IDBKeyRange } from 'fake-indexeddb';
import { randomUUID } from 'node:crypto';
import { createReceiptOutbox } from '../js/start-receipt-outbox-v2.js';
import { createSainomeStartAccountingV2 } from '../js/start-accounting-v2.js';

import { IndexedDbRankingStorage } from '../js/pending-ranking-submissions.js';

function trackReadwriteCompletions(database) {
  const originalTransaction = database.transaction.bind(database);
  let completed = 0;
  database.transaction = (...args) => {
    const transaction = originalTransaction(...args);
    if (args[1] === 'readwrite') {
      transaction.addEventListener('complete', () => { completed += 1; }, { once: true });
    }
    return transaction;
  };
  return () => completed;
}

function deleteDatabase(databaseName) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(databaseName);
    request.addEventListener('success', () => resolve(), { once: true });
    request.addEventListener('error', () => reject(request.error), { once: true });
    request.addEventListener(
      'blocked',
      () => reject(new Error('test database deletion was blocked')),
      { once: true }
    );
  });
}

test('実IndexedDBアダプタは同じ番号の確保と完全一致削除を原子的に行う', async () => {
  const databaseName = `sainome-ranking-test-${process.pid}-${Date.now()}-${Math.random()}`;
  const first = new IndexedDbRankingStorage({ indexedDB, databaseName });
  const second = new IndexedDbRankingStorage({ indexedDB, databaseName });
  const reopened = new IndexedDbRankingStorage({ indexedDB, databaseName });
  const adapters = [first, second, reopened];
  const submissionId = '11111111-1111-1111-1111-111111111111';
  const serializedA = JSON.stringify({ source: 'first' });
  const serializedB = JSON.stringify({ source: 'second' });

  try {
    const [firstDatabase, secondDatabase] = await Promise.all([
      first.open(),
      second.open()
    ]);
    const firstCompletions = trackReadwriteCompletions(firstDatabase);
    const secondCompletions = trackReadwriteCompletions(secondDatabase);

    const [firstAdd, secondAdd] = await Promise.all([
      first.addIfAbsent({ submissionId, serialized: serializedA, maxItems: 50 })
        .then((result) => ({ result, completions: firstCompletions() })),
      second.addIfAbsent({ submissionId, serialized: serializedB, maxItems: 50 })
        .then((result) => ({ result, completions: secondCompletions() }))
    ]);

    assert.deepEqual(
      [firstAdd.result.status, secondAdd.result.status].sort(),
      ['added', 'existing']
    );
    assert.equal(firstAdd.completions, 1);
    assert.equal(secondAdd.completions, 1);

    const winner = firstAdd.result.status === 'added'
      ? firstAdd.result.record
      : secondAdd.result.record;
    const observed = firstAdd.result.status === 'existing'
      ? firstAdd.result.record
      : secondAdd.result.record;
    assert.deepEqual(observed, winner);

    const reopenedDatabase = await reopened.open();
    const reopenedCompletions = trackReadwriteCompletions(reopenedDatabase);
    assert.deepEqual(await reopened.list(), [winner]);

    const losingSerialized = winner.serialized === serializedA ? serializedB : serializedA;
    const mismatch = await reopened.deleteIfMatch({
      submissionId,
      serialized: losingSerialized
    });
    assert.equal(mismatch.status, 'conflict');
    assert.equal(reopenedCompletions(), 1);
    assert.deepEqual(await reopened.list(), [winner]);

    const removed = await reopened.deleteIfMatch({
      submissionId,
      serialized: winner.serialized
    });
    assert.equal(removed.status, 'removed');
    assert.equal(reopenedCompletions(), 2);
    assert.deepEqual(await reopened.list(), []);

    const alreadyRemoved = await reopened.deleteIfMatch({
      submissionId,
      serialized: winner.serialized
    });
    assert.equal(alreadyRemoved.status, 'not-found');
    assert.equal(reopenedCompletions(), 3);

    const quarantineSubmissionId = '22222222-2222-4222-8222-222222222222';
    const quarantineSerialized = JSON.stringify({ source: 'quarantine' });
    const addedForQuarantine = await reopened.addIfAbsent({
      submissionId: quarantineSubmissionId,
      serialized: quarantineSerialized,
      maxItems: 50
    });
    assert.equal(addedForQuarantine.status, 'added');
    assert.equal(reopenedCompletions(), 4);

    const quarantined = await reopened.quarantineIfMatch({
      submissionId: quarantineSubmissionId,
      serialized: quarantineSerialized,
      reason: 'permanent-rejection',
      code: 'request-failed',
      quarantinedAt: 1_785_000_000_000
    });
    assert.equal(quarantined.status, 'quarantined');
    assert.equal(reopenedCompletions(), 5);
    assert.deepEqual(await reopened.list(), []);
    assert.deepEqual(await reopened.listQuarantined(), [quarantined.record]);

    const quarantineMismatch = await reopened.deleteQuarantinedIfMatch({
      quarantineId: quarantined.record.quarantineId,
      serialized: `${quarantineSerialized}-mismatch`
    });
    assert.equal(quarantineMismatch.status, 'conflict');
    assert.equal(reopenedCompletions(), 6);

    const quarantineRemoved = await reopened.deleteQuarantinedIfMatch({
      quarantineId: quarantined.record.quarantineId,
      serialized: quarantineSerialized
    });
    assert.equal(quarantineRemoved.status, 'removed');
    assert.equal(reopenedCompletions(), 7);
    assert.deepEqual(await reopened.listQuarantined(), []);
  } finally {
    for (const adapter of adapters) {
      if (!adapter.databasePromise) continue;
      try {
        const database = await adapter.databasePromise;
        database.close();
      } catch {
        // Opening may have failed before cleanup.
      }
    }
    await deleteDatabase(databaseName);
  }
});

test('開始ジャーナルは別タブ終了の60秒早送りを防ぎ、次の日の元IDを保つ', async () => {
  const dbName = 'sainome-start-window-' + randomUUID();
  const open = () => createReceiptOutbox({ indexedDB, keyRange: IDBKeyRange, uuid: randomUUID, dbName });
  const a = open();
  const b = open();
  const t = Date.parse('2026-12-07T14:59:59Z');
  const ids = Array.from({ length: 31 }, () => randomUUID());
  for (let i = 0; i < ids.length; i++) await a.append(ids[i], t + i * 100);
  const first = await a.claim(t + 4000, true, 'a');
  assert.deepEqual(first.rows.map(row => row.id), ids.slice(0, 30));
  assert.equal(await b.claim(t + 4001, true, 'b'), null);
  assert.equal(await a.settle(first, { status: 'accepted', accepted_through: 30 }, t + 4002, () => .5), true);
  const reopened = open();
  assert.equal(await reopened.claim(t + 4003, true, 'b'), null);
  assert.equal(await reopened.claim(t + 64001, true, 'b'), null);
  const last = await reopened.claim(t + 64002, true, 'b');
  assert.deepEqual(last.rows.map(row => [row.seq, row.id, row.day]), [[31, ids[30], '2026-12-08']]);
  assert.equal(last.producer, first.producer);
});

test('名前付き結果だけは待ち時間中でも開始照合を先に済ませる', async () => {
  const entries = new Map();
  const storage = {
    get length() { return entries.size; },
    key: i => [...entries.keys()][i],
    getItem: k => entries.get(k) ?? null,
    setItem: (k, value) => entries.set(k, value),
    removeItem: k => entries.delete(k),
  };
  let now = Date.parse('2026-12-07T14:59:59Z');
  const calls = [];
  const account = createSainomeStartAccountingV2({
    indexedDB, keyRange: IDBKeyRange, uuid: randomUUID, storage, now: () => now,
    rpc: async (name, args) => {
      calls.push({ name, args });
      return name === 'sainome_start_batch_v2'
        ? { status: 'accepted', accepted_through: args.p_from + args.p_ids.length - 1 }
        : { status: 'accepted' };
    },
  });
  const anonymous = randomUUID();
  const named = randomUUID();
  await account.journal({ id: anonymous });
  await account.drain(true);
  now += 2000;
  await account.journal({ id: named, displayName: 'サイ' });
  await account.drain(true);
  assert.equal(calls.length, 1);
  const submissionId = randomUUID();
  assert.equal((await account.finish({ id: named, submissionId, score: 3200 })).status, 'accepted');
  assert.deepEqual(calls.map(x => x.name), ['sainome_start_batch_v2', 'sainome_start_batch_v2', 'sainome_finish_receipt_v2']);
  assert.deepEqual(calls[1].args.p_days, ['2026-12-08']);
  assert.deepEqual(calls[1].args.p_ids, [named]);
  assert.deepEqual(calls[1].args.p_names, ['サイ']);
  assert.deepEqual(calls[2].args, { p_producer_id: calls[0].args.p_producer_id, p_play_id: named, p_submission_id: submissionId, p_score: 3200 });
});

test('混雑後の待機は終了時送信でも結果照合でも短縮しない', async () => {
  const dbName = 'sainome-start-backoff-' + randomUUID();
  const open = () => createReceiptOutbox({ indexedDB, keyRange: IDBKeyRange, uuid: randomUUID, dbName });
  const a = open();
  const t = Date.parse('2026-12-07T15:00:00Z');
  const id = randomUUID();
  await a.append(id, t);
  const first = await a.claim(t, true, 'a');
  assert.equal(await a.settle(first, { status: 'retry', retry_after_seconds: 75 }, t, () => .5), false);
  const b = open();
  assert.equal(await b.claim(t + 74999, true, 'b'), null);
  assert.equal(await b.claim(t + 74999, 'named-result', 'b'), null);
  const next = await b.claim(t + 75000, 'named-result', 'b');
  assert.deepEqual(next.rows, first.rows);
  assert.equal(next.producer, first.producer);
});
