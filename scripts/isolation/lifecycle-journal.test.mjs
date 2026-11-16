import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { createHash } from 'node:crypto';
import { setImmediate, setTimeout } from 'node:timers';
import { after, test } from 'node:test';
import { canonical } from './infrastructure.mjs';
import {
  AsyncWorkRegistry, appendJournalEvent, createJournal, readJournal, recoverJournal,
  reconcileOpenEffect, runEffectOnce, settleThenable, withDeadline,
} from './lifecycle-journal.mjs';

const roots = [];
const tempRoot = () => {
  const root = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'aas-c1-journal-'));
  roots.push(root);
  return root;
};
const journalAt = (name = 'journal') => {
  const root = tempRoot();
  const directory = path.join(root, name);
  return { root, journal: createJournal(directory, { runId: 'run-c1-1' }), directory };
};
after(() => {
  for (const root of roots) fs.rmSync(root, { recursive: true, force: true });
});

test('journal publishes chained pairs and rejects incomplete or mismatched records', () => {
  const { journal, directory } = journalAt();
  appendJournalEvent(directory, { phase: 'effect-intent', key: 'spawn', data: { pid: null } });
  appendJournalEvent(directory, { phase: 'effect-committed', key: 'spawn', data: { pid: 42 } });
  const state = readJournal(directory);
  assert.equal(state.events.length, 3);
  assert.equal(state.events[1].previous,
    createHash('sha256').update(canonical(state.events[0])).digest('hex'));
  assert.equal(recoverJournal(directory).status, 'OPEN');

  fs.rmSync(path.join(directory, '0002.json'));
  assert.throws(() => readJournal(directory), /JOURNAL_PUBLICATION_INCOMPLETE/u);

  const second = journalAt('second');
  appendJournalEvent(second.directory, { phase: 'effect-intent', key: 'stop' });
  fs.writeFileSync(path.join(second.directory, '0001.pending'), '{"tampered":true}\n');
  assert.throws(() => readJournal(second.directory),
    /JOURNAL_EVENT_SHAPE|JOURNAL_RECORD_NONCANONICAL|JOURNAL_PENDING_MISMATCH/u);
  assert.equal(journal.runId, 'run-c1-1');
});

test('idempotent effect runs once and replays the committed value', async () => {
  const { journal, directory } = journalAt();
  let calls = 0;
  const first = await runEffectOnce(journal, 'spawn', async () => {
    const beforeEffect = recoverJournal(directory);
    assert.equal(beforeEffect.status, 'RECONCILE_REQUIRED');
    assert.equal(beforeEffect.open.key, 'spawn');
    calls++;
    return { pid: 7, identity: 'abc' };
  }, { timeoutMs: 100 });
  const second = await runEffectOnce(journal, 'spawn', async () => {
    calls++;
    return { pid: 8 };
  }, { timeoutMs: 100 });
  assert.deepEqual(first, { status: 'executed', value: { pid: 7, identity: 'abc' } });
  assert.deepEqual(second, { status: 'replayed', value: { pid: 7, identity: 'abc' } });
  assert.equal(calls, 1);
  assert.equal(recoverJournal(directory).committed.get('spawn').pid, 7);
});

test('a crash between intent and commit is reported unknown and never retried', async () => {
  const { journal, directory } = journalAt();
  appendJournalEvent(directory, { phase: 'effect-intent', key: 'stop', data: { target: 'tree' } });
  const recovered = recoverJournal(directory);
  assert.equal(recovered.status, 'RECONCILE_REQUIRED');
  assert.equal(recovered.open.key, 'stop');

  let calls = 0;
  const unknown = await runEffectOnce(journal, 'stop', async () => { calls++; }, { timeoutMs: 100 });
  assert.deepEqual(unknown, { status: 'outcome-unknown', reason: 'OPEN_INTENT_RECONCILE_REQUIRED' });
  assert.equal(calls, 0);

  const reconciled = reconcileOpenEffect(journal, 'stop', 'absent');
  assert.deepEqual(reconciled, { status: 'reconciled', outcome: 'absent' });
  assert.equal(recoverJournal(directory).status, 'OPEN');
  const replay = await runEffectOnce(journal, 'stop', async () => { calls++; }, { timeoutMs: 100 });
  assert.deepEqual(replay, { status: 'reconciled', value: { outcome: 'absent' } });
  assert.equal(calls, 0);
});

test('timeout and rejection are recorded as fixed reasons without raw errors', async () => {
  const { journal, directory } = journalAt();
  const timeout = await runEffectOnce(journal, 'never', () => new Promise(() => {}), { timeoutMs: 20 });
  assert.deepEqual(timeout, { status: 'timed-out', reason: 'DEADLINE_EXCEEDED' });
  const failed = await runEffectOnce(journal, 'throws', () => {
    throw new Error('private sentinel');
  }, { timeoutMs: 100 });
  assert.deepEqual(failed, { status: 'failed', reason: 'OPERATION_REJECTED' });
  const state = recoverJournal(directory);
  assert.deepEqual(state.failed.get('never'), { reason: 'DEADLINE_EXCEEDED' });
  assert.deepEqual(state.failed.get('throws'), { reason: 'OPERATION_REJECTED' });
  assert.equal(JSON.stringify(state.failed).includes('sentinel'), false);
  const noRetry = await runEffectOnce(journal, 'never', () => new Promise(() => {}), { timeoutMs: 100 });
  assert.deepEqual(noRetry, { status: 'failed-before', value: { reason: 'DEADLINE_EXCEEDED' } });
});

test('cancellation wins a race and late rejection is observed by the caller', async () => {
  const { journal, directory } = journalAt();
  const controller = new globalThis.AbortController();
  const unhandled = [];
  const onUnhandled = (reason) => unhandled.push(reason);
  process.on('unhandledRejection', onUnhandled);
  try {
    setTimeout(() => controller.abort(), 10);
    const result = await runEffectOnce(journal, 'close', () => new Promise((_resolve, reject) => {
      setTimeout(() => reject(new Error('private late failure')), 30);
    }), { timeoutMs: 200, signal: controller.signal });
    assert.deepEqual(result, { status: 'cancelled', reason: 'ABORTED' });
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.deepEqual(unhandled, []);
    assert.deepEqual(recoverJournal(directory).failed.get('close'), { reason: 'ABORTED' });
  } finally { process.off('unhandledRejection', onUnhandled); }
});

test('thenable faults are classified without leaking a raw error or hanging', async () => {
  const getter = await withDeadline(() => Object.defineProperty({}, 'then', {
    get() { throw new Error('private getter'); },
  }), { timeoutMs: 50 });
  assert.deepEqual(getter, { status: 'rejected', reason: 'OPERATION_REJECTED' });

  const call = await withDeadline(() => ({
    then() { throw new Error('private call'); },
  }), { timeoutMs: 50 });
  assert.deepEqual(call, { status: 'rejected', reason: 'OPERATION_REJECTED' });

  const asyncReject = await withDeadline(() => ({
    then(_resolve, reject) { setTimeout(() => reject(new Error('private async')), 1); },
  }), { timeoutMs: 50 });
  assert.deepEqual(asyncReject, { status: 'rejected', reason: 'OPERATION_REJECTED' });

  const never = await withDeadline(() => ({ then() {} }), { timeoutMs: 20 });
  assert.deepEqual(never, { status: 'timed-out', reason: 'DEADLINE_EXCEEDED' });

  assert.deepEqual(await settleThenable(Object.defineProperty({}, 'then', {
    get() { throw new Error('private'); },
  }), { timeoutMs: 20 }), { status: 'getter-threw' });
  assert.deepEqual(await settleThenable({ then() { throw new Error('private'); } },
    { timeoutMs: 20 }), { status: 'call-threw' });
  const unhandled = [];
  const onUnhandled = (reason) => unhandled.push(reason);
  process.on('unhandledRejection', onUnhandled);
  try {
    const scheduledThenThrew = await settleThenable({
      then(_resolve, reject) {
        setImmediate(() => reject(new Error('private delayed')));
        throw new Error('private synchronous');
      },
    }, { timeoutMs: 50 });
    assert.deepEqual(scheduledThenThrew, { status: 'call-threw' });
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(unhandled, []);
  } finally { process.off('unhandledRejection', onUnhandled); }
  assert.deepEqual(await settleThenable({ then(_resolve, reject) {
    setTimeout(() => reject(new Error('private')), 1);
  } }, { timeoutMs: 50 }), { status: 'rejected', reason: 'THENABLE_REJECTED' });
  assert.deepEqual(await settleThenable({ then() {} }, { timeoutMs: 20 }),
    { status: 'never-settled' });
  assert.deepEqual(await settleThenable({ then(resolve) { resolve(3); } }, { timeoutMs: 50 }),
    { status: 'fulfilled', value: 3 });
});

test('registry seals before drain, refuses late work, and classifies task timeout', async () => {
  const registry = new AsyncWorkRegistry();
  const timed = await registry.register('never', () => new Promise(() => {}), { timeoutMs: 15 });
  assert.equal(timed.status, 'timed-out');
  registry.seal();
  assert.throws(() => registry.register('late', async () => undefined), /UNREGISTERED_ASYNC_WORK/u);
  assert.deepEqual(await registry.drain({ timeoutMs: 50 }),
    { status: 'timed-out', pending: 0, timedOut: 1 });
});

test('registry drains registered work and aborts cooperative work', async () => {
  const registry = new AsyncWorkRegistry();
  let release;
  const task = registry.register('work', async () => {
    await new Promise((resolve) => { release = resolve; });
    return 7;
  });
  await new Promise((resolve) => setImmediate(resolve));
  release();
  assert.equal((await task).status, 'fulfilled');
  assert.equal((await task).value, 7);
  assert.deepEqual(await registry.drain({ timeoutMs: 50 }),
    { status: 'drained', pending: 0, timedOut: 0 });

  const second = new AsyncWorkRegistry();
  const waiting = second.register('wait', (signal) => new Promise((resolve) => {
    signal.addEventListener('abort', () => resolve('cancelled'), { once: true });
  }));
  await new Promise((resolve) => setTimeout(resolve, 5));
  second.abort();
  const outcome = await waiting;
  assert.ok(outcome.status === 'cancelled'
    || (outcome.status === 'fulfilled' && outcome.value === 'cancelled'), JSON.stringify(outcome));
  assert.deepEqual(await second.drain({ timeoutMs: 50 }),
    { status: 'drained', pending: 0, timedOut: 0 });
});

test('createJournal refuses an existing directory and invalid run id', () => {
  const root = tempRoot();
  const directory = path.join(root, 'journal');
  createJournal(directory, { runId: 'ok' });
  assert.throws(() => createJournal(directory, { runId: 'ok' }), /JOURNAL_ALREADY_EXISTS/u);
  assert.throws(() => createJournal(path.join(root, 'bad'), { runId: '../escape' }),
    /JOURNAL_RUN_ID_INVALID/u);
});