import fs from 'node:fs';
import path from 'node:path';
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { clearTimeout, setTimeout } from 'node:timers';
import { canonical, inspectPath } from './infrastructure.mjs';

/**
 * C1 control-plane primitives for isolated lifecycle experiments.
 *
 * This module is deliberately independent of Electron and production IPC.
 * It supplies:
 *  - a write-ahead, chained journal with no-replace publication;
 *  - idempotent effects whose intent is durable before the effect starts;
 *  - recovery that reports an open intent instead of retrying it;
 *  - deadline/cancellation classification with fixed reasons;
 *  - a registry that seals before drain and refuses late registrations.
 *
 * It does not make an external effect atomic with its audit record, does not
 * inspect the OS by itself, and cannot detect timers or promises that bypass the
 * registry. A caller must reconcile an open intent from independent evidence.
 */

const PHASES = new Set(['created', 'effect-intent', 'effect-committed',
  'effect-failed', 'reconciled', 'completed']);
const MAX_EVENTS = 256;
const MAX_DATA_BYTES = 64 * 1024;
const digest = (value) => createHash('sha256').update(canonical(value)).digest('hex');
const fail = (message) => { throw new Error(message); };

function eventName(sequence) {
  return `${String(sequence).padStart(4, '0')}`;
}

function boundedData(value) {
  let text;
  try { text = canonical(value); } catch { fail('JOURNAL_DATA_NOT_CANONICAL'); }
  if (Buffer.byteLength(text, 'utf8') > MAX_DATA_BYTES) fail('JOURNAL_DATA_TOO_LARGE');
  return value;
}

function exactKeys(value, keys) {
  return value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).sort().join(',') === [...keys].sort().join(',');
}

function validateEvent(value, expectedRunId, expectedSequence, expectedPrevious) {
  if (!exactKeys(value, ['schema', 'runId', 'sequence', 'previous', 'phase', 'key', 'at', 'data']))
    fail('JOURNAL_EVENT_SHAPE');
  if (value.schema !== 'aas-lifecycle-event/1' || value.runId !== expectedRunId
    || value.sequence !== expectedSequence || value.previous !== expectedPrevious
    || !PHASES.has(value.phase) || (value.key !== null
      && (typeof value.key !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/u.test(value.key)))
    || typeof value.at !== 'string' || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}T/u.test(value.at))
    fail('JOURNAL_EVENT_INVALID');
  boundedData(value.data);
  return value;
}

function readJson(file) {
  if (!fs.lstatSync(file).isFile() || fs.statSync(file).size > MAX_DATA_BYTES + 4096)
    fail('JOURNAL_RECORD_SIZE_OR_TYPE');
  const text = fs.readFileSync(file, 'utf8');
  let value;
  try { value = JSON.parse(text); } catch { fail('JOURNAL_RECORD_JSON'); }
  if (text !== canonical(value) + '\n') fail('JOURNAL_RECORD_NONCANONICAL');
  return value;
}

function exclusiveJson(file, value) {
  const fd = fs.openSync(file, 'wx', 0o600);
  try {
    fs.writeFileSync(fd, canonical(value) + '\n');
    fs.fsyncSync(fd);
  } finally { fs.closeSync(fd); }
}

function publish(directory, value) {
  const stem = path.join(directory, eventName(value.sequence));
  // Retain the fsynced pending file and publish with a no-replace hard link.
  // A reader seeing only the pending file knows publication was interrupted.
  exclusiveJson(stem + '.pending', value);
  fs.linkSync(stem + '.pending', stem + '.json');
}

export function readJournal(directory) {
  const root = inspectPath(directory);
  if (!fs.lstatSync(root).isDirectory()) fail('JOURNAL_NOT_DIRECTORY');
  const files = fs.readdirSync(root).filter((name) => /^[0-9]{4}\.json$|^[0-9]{4}\.pending$/u.test(name));
  if (files.length === 0) fail('JOURNAL_EMPTY');
  if (files.length > MAX_EVENTS * 2) fail('JOURNAL_EVENT_LIMIT');
  const expected = files.length / 2;
  if (!Number.isInteger(expected)) fail('JOURNAL_PUBLICATION_INCOMPLETE');
  let previous = null;
  let runId;
  const events = [];
  for (let sequence = 0; sequence < expected; sequence++) {
    const stem = path.join(root, eventName(sequence));
    if (!fs.existsSync(stem + '.json') || !fs.existsSync(stem + '.pending'))
      fail('JOURNAL_PUBLICATION_INCOMPLETE');
    const value = readJson(stem + '.json');
    const pending = readJson(stem + '.pending');
    if (canonical(value) !== canonical(pending)) fail('JOURNAL_PENDING_MISMATCH');
    runId ??= value.runId;
    validateEvent(value, runId, sequence, previous);
    previous = digest(value);
    events.push(value);
  }
  const extra = fs.readdirSync(root).filter((name) => /^[0-9]{4}/u.test(name));
  if (extra.length !== files.length) fail('JOURNAL_UNEXPECTED_RECORD');
  if (events[0].phase !== 'created' || events[0].key !== null
    || events.filter((event) => event.phase === 'created').length !== 1)
    fail('JOURNAL_CREATED_RECORD_INVALID');
  return { events, runId, digest: previous };
}

function openIntent(events) {
  let open = null;
  for (const event of events) {
    if (event.phase === 'effect-intent') {
      if (open) fail('JOURNAL_MULTIPLE_OPEN_INTENTS');
      open = event;
    } else if (event.phase === 'effect-committed' || event.phase === 'effect-failed'
      || event.phase === 'reconciled') {
      if (!open || open.key !== event.key) fail('JOURNAL_EFFECT_WITHOUT_INTENT');
      open = null;
    } else if (event.phase === 'completed' && open) fail('JOURNAL_COMPLETED_WITH_OPEN_INTENT');
  }
  return open;
}

export function recoverJournal(directory) {
  const { events, runId } = readJournal(directory);
  const open = openIntent(events);
  const committed = new Map();
  const failed = new Map();
  const reconciled = new Map();
  for (const event of events) {
    if (event.phase === 'effect-committed') committed.set(event.key, event.data);
    if (event.phase === 'effect-failed') failed.set(event.key, event.data);
    if (event.phase === 'reconciled') reconciled.set(event.key, event.data);
  }
  const completed = events.some((event) => event.phase === 'completed');
  const status = completed ? 'COMPLETE'
    : open ? 'RECONCILE_REQUIRED' : 'OPEN';
  return { status, runId, events, open, committed, failed, reconciled };
}

export function appendJournalEvent(directory, { phase, key = null, data = null }) {
  if (!PHASES.has(phase) || phase === 'created') fail('JOURNAL_PHASE_INVALID');
  const state = readJournal(directory);
  const events = state.events;
  const open = openIntent(events);
  if (phase === 'effect-intent') {
    if (open) fail('JOURNAL_INTENT_ALREADY_OPEN');
    if (key === null) fail('JOURNAL_INTENT_KEY_REQUIRED');
    if ([...state.events].some((event) => event.key === key)) fail('JOURNAL_KEY_REUSED');
  } else if (phase === 'effect-committed' || phase === 'effect-failed' || phase === 'reconciled') {
    if (!open || open.key !== key) fail('JOURNAL_EFFECT_KEY_MISMATCH');
  } else if (phase === 'completed') {
    if (open) fail('JOURNAL_COMPLETED_WITH_OPEN_INTENT');
    if (key !== null) fail('JOURNAL_COMPLETED_KEY_INVALID');
  }
  if (events.some((event) => event.phase === 'completed')) fail('JOURNAL_ALREADY_COMPLETED');
  const event = {
    schema: 'aas-lifecycle-event/1', runId: state.runId,
    sequence: events.length, previous: state.digest,
    phase, key, at: new Date().toISOString(), data: boundedData(data),
  };
  validateEvent(event, state.runId, event.sequence, event.previous);
  publish(directory, event);
  return event;
}

export function createJournal(directory, { runId }) {
  if (typeof runId !== 'string' || !/^[A-Za-z0-9-]{1,80}$/u.test(runId))
    fail('JOURNAL_RUN_ID_INVALID');
  const normalized = inspectPath(directory);
  if (fs.existsSync(normalized)) fail('JOURNAL_ALREADY_EXISTS');
  fs.mkdirSync(normalized, { mode: 0o700 });
  const event = {
    schema: 'aas-lifecycle-event/1', runId, sequence: 0, previous: null,
    phase: 'created', key: null, at: new Date().toISOString(), data: null,
  };
  validateEvent(event, runId, 0, null);
  publish(normalized, event);
  return { directory: normalized, runId };
}

export async function withDeadline(operation, { timeoutMs = 1000, signal } = {}) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 300_000)
    fail('DEADLINE_INVALID');
  if (signal !== undefined && (typeof signal !== 'object' || typeof signal.aborted !== 'boolean'
    || typeof signal.addEventListener !== 'function')) fail('SIGNAL_INVALID');
  if (signal?.aborted) return { status: 'cancelled', reason: 'ABORTED_BEFORE_START' };
  let timer;
  let onAbort;
  const gate = new Promise((resolve) => {
    timer = setTimeout(() => resolve({ status: 'timed-out', reason: 'DEADLINE_EXCEEDED' }), timeoutMs);
    if (signal) {
      onAbort = () => resolve({ status: 'cancelled', reason: 'ABORTED' });
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
  const work = Promise.resolve().then(operation).then(
    (value) => ({ status: 'fulfilled', value }),
    () => ({ status: 'rejected', reason: 'OPERATION_REJECTED' }),
  );
  try {
    return await Promise.race([work, gate]);
  } finally {
    clearTimeout(timer);
    if (signal && onAbort) signal.removeEventListener('abort', onAbort);
  }
}

export async function runEffectOnce(journal, key, operation, options = {}) {
  if (typeof key !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/u.test(key))
    fail('EFFECT_KEY_INVALID');
  if (typeof operation !== 'function') fail('EFFECT_OPERATION_INVALID');
  const state = recoverJournal(journal.directory);
  if (state.committed.has(key))
    return { status: 'replayed', value: state.committed.get(key) };
  if (state.reconciled.has(key))
    return { status: 'reconciled', value: state.reconciled.get(key) };
  if (state.failed.has(key))
    return { status: 'failed-before', value: state.failed.get(key) };
  if (state.open) return { status: 'outcome-unknown', reason: 'OPEN_INTENT_RECONCILE_REQUIRED' };
  appendJournalEvent(journal.directory, { phase: 'effect-intent', key,
    data: { operation: 'external-effect' } });
  const outcome = await withDeadline(operation, options);
  if (outcome.status === 'fulfilled') {
    appendJournalEvent(journal.directory, { phase: 'effect-committed', key,
      data: outcome.value === undefined ? null : outcome.value });
    return { status: 'executed', value: outcome.value };
  }
  const reason = outcome.reason;
  appendJournalEvent(journal.directory, { phase: 'effect-failed', key,
    data: { reason } });
  return { status: outcome.status === 'rejected' ? 'failed' : outcome.status, reason };
}

export function reconcileOpenEffect(journal, key, outcome) {
  if (!['absent', 'present', 'unknown'].includes(outcome)) fail('RECONCILE_OUTCOME_INVALID');
  const state = recoverJournal(journal.directory);
  if (!state.open || state.open.key !== key) fail('RECONCILE_NO_OPEN_INTENT');
  appendJournalEvent(journal.directory, { phase: 'reconciled', key,
    data: { outcome } });
  return { status: 'reconciled', outcome };
}

export class AsyncWorkRegistry {
  #tasks = new Set();
  #records = new Set();
  #sealed = false;
  #controller = new globalThis.AbortController();

  get signal() { return this.#controller.signal; }

  register(label, work, { timeoutMs = 1000 } = {}) {
    if (this.#sealed) fail('UNREGISTERED_ASYNC_WORK');
    if (typeof label !== 'string' || !label || typeof work !== 'function')
      fail('WORK_REGISTRATION_INVALID');
    const record = { label, status: 'pending', value: undefined };
    this.#records.add(record);
    const outcome = withDeadline(() => work(this.#controller.signal), {
      timeoutMs, signal: this.#controller.signal,
    }).then((result) => {
      record.status = result.status;
      if (result.status === 'fulfilled') record.value = result.value;
      return record;
    });
    this.#tasks.add(outcome);
    return outcome;
  }

  seal() { this.#sealed = true; }

  abort(reason = 'ABORTED') {
    if (!this.#controller.signal.aborted) this.#controller.abort(reason);
  }

  async drain({ timeoutMs = 1000 } = {}) {
    this.seal();
    let timer;
    const gate = new Promise((resolve) => {
      timer = setTimeout(() => resolve({ status: 'timed-out' }), timeoutMs);
    });
    try {
      const result = await Promise.race([Promise.allSettled([...this.#tasks]), gate]);
      const records = [...this.#records];
      const pending = records.filter((record) => record.status === 'pending').length;
      const timedOut = records.filter((record) => record.status === 'timed-out').length;
      return result.status === 'timed-out' || timedOut > 0
        ? { status: 'timed-out', pending, timedOut }
        : { status: 'drained', pending: 0, timedOut: 0 };
    } finally { clearTimeout(timer); }
  }
}

export async function settleThenable(value, { timeoutMs = 1000 } = {}) {
  let then;
  try { then = value?.then; } catch { return { status: 'getter-threw' }; }
  if (typeof then !== 'function') return { status: 'fulfilled', value };
  let resolveOnce;
  let rejectOnce;
  const promise = new Promise((resolve, reject) => { resolveOnce = resolve; rejectOnce = reject; });
  try {
    then.call(value, resolveOnce, rejectOnce);
  } catch {
    // A malicious then can schedule a rejection and still throw synchronously.
    void promise.catch(() => undefined);
    return { status: 'call-threw' };
  }
  const result = await withDeadline(() => promise, { timeoutMs });
  return result.status === 'rejected'
    ? { status: 'rejected', reason: 'THENABLE_REJECTED' }
    : result.status === 'fulfilled' ? { status: 'fulfilled', value: result.value }
      : { status: result.status === 'timed-out' ? 'never-settled' : 'cancelled' };
}

export const C1_LIMITATIONS = Object.freeze([
  'journal-is-durable-evidence-not-an-atomic-commit-with-external-effect',
  'recovery-requires-independent-os-or-filesystem-reconciliation',
  'registry-cannot-see-timers-or-promises-that-bypass-register',
  'thenable-adoption-invokes-then-by-design-and-is-not-a-sandbox',
  'job-object-is-assigned-after-spawn-and-breakaway-is-not-excluded',
]);

export { PHASES as JOURNAL_PHASES };