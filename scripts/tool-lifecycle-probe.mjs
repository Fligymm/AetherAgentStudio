/* global process, setImmediate, setInterval, queueMicrotask */
import assert from 'node:assert/strict';
import { writeSync } from 'node:fs';
import { createRequire } from 'node:module';
import { z } from 'zod';
import { ToolRegistry } from '../dist-electron/electron/main/tools/tool-registry.js';
import { ToolExecutor } from '../dist-electron/electron/main/tools/tool-executor.js';
import { PolicyEngine } from '../dist-electron/electron/main/tools/policy-engine.js';
import { ContextAuthority } from '../dist-electron/electron/main/tools/trusted-context.js';
import { MemoryAuditSink } from '../dist-electron/electron/main/tools/audit.js';
import { inspectCompletionPort } from '../dist-electron/electron/main/tools/tool-lifecycle.js';

const mode = process.argv.find((arg) => arg.startsWith('--case='))?.slice(7) ?? 'async-success';
const strictSource = new Map([['strict-raw', 'raw'], ['strict-derived', 'derived']]).get(mode);
const strictRequested = process.argv.includes('--strict');
const strict = strictRequested || strictSource !== undefined;
let rejectionPolicy = null;
function readRejectionPolicy() {
  try {
    // Diagnostic-only internal API; unavailable readers fail closed.
    return createRequire(import.meta.url)('internal/options')
      .getOptionValue('--unhandled-rejections');
  } catch { return null; }
}
if (strict) rejectionPolicy = readRejectionPolicy();
let app;
if (process.versions.electron) {
  ({ app } = await import('electron'));
  assert.ok(process.env.AETHER_LIFECYCLE_PROFILE);
  app.setPath('userData', process.env.AETHER_LIFECYCLE_PROFILE);
  app.setPath('sessionData', process.env.AETHER_LIFECYCLE_PROFILE);
}
const report = (type, extra = {}) => writeSync(1, `${JSON.stringify({ type, mode, ...extra })}\n`);
let strictKeepalive;
function strictStopped(type, extra = {}) {
  if (!strictKeepalive) strictKeepalive = setInterval(() => {}, 1000);
  report(type, extra);
}
const observations = { raw: 0, derived: 0, unknown: 0, handledLate: 0 };
const task = { active: 0, cleanup: 0, derived: 0, callbacks: 0 };
const known = new Map();
const owned = [];
const syncLeakCases = new Set([
  'sync-background-promise-return', 'sync-background-promise-throw',
  'sync-timer-return', 'sync-listener-return', 'sync-microtask-return',
  'sync-post-return-side-effect', 'sync-raw-rejection', 'sync-derived-rejection',
]);
const syncRejectionOrigins = new Map([
  ['sync-raw-rejection', 'raw'],
  ['sync-derived-rejection', 'derived'],
]);
let executorReturned = false;
let backgroundResolve;
const backgroundObserved = new Promise((resolve) => { backgroundResolve = resolve; });
let rejectionResolve;
const rejectionObserved = new Promise((resolve) => { rejectionResolve = resolve; });
if (!strict) {
  process.on('unhandledRejection', (_reason, promise) => {
    const origin = known.get(promise) ?? 'unknown';
    observations[origin]++;
    report('REJECTION_DETECTED', {
      origin, executorReturned,
    });
    if (syncRejectionOrigins.get(mode) === origin) rejectionResolve();
  });
}
process.on('rejectionHandled', () => { observations.handledLate++; });
if (strict) {
  process.on('uncaughtExceptionMonitor', (_reason, origin) => {
    report('UNCAUGHT_MONITOR', { origin });
  });
}

function exit(code) {
  if (strict) {
    strictStopped('STRICT_CONTRACT_VIOLATION', { requestedCode: code });
    return;
  }
  if (process.connected) process.disconnect();
  report('EXIT', { code });
  if (app) process.stdout.write('', () => app.exit(code));
  else setImmediate(() => process.exit(code));
}

function reportBackground(type, source) {
  report(type, { source, executorReturned });
  backgroundResolve();
}

const review = {
  tasks: 'Negative sync cases schedule controlled tasks; async positive case owns one original and derived promise plus cleanup',
  owner: 'This probe only; negative scenarios are deliberately NOT compliant',
  rejection: 'Both original outcomes handled; derived handlers return undefined without throwing',
  cancellation: 'Not supported; signal received but never used to infer stopping',
  cleanup: 'Cleanup immediate runs after original and derived microtasks; counters zero before quiescent',
  evidence: 'Source review plus explicit counters, owned allSettled, API assertions and process barriers',
};
const source = new ContextAuthority(() => ({
  subjectId: 'lifecycle-probe', permissions: [], approvalTools: [], approvalRisks: [],
}));
const context = source.issue(null);
const registry = new ToolRegistry();
const audit = new MemoryAuditSink();
let port;
let starts = 0;
let outputs = 0;
let touches = 0;
let api;
let returns = 0;
let releaseWork;
let releaseCleanup;
let cleanupStarted;
let pendingTask;
const touch = () => { touches++; throw new Error('FORBIDDEN_ACCESS'); };
function cleanup(p) {
  setImmediate(() => {
    task.cleanup--;
    task.callbacks--;
    p.quiescent();
    // Terminal tail: only return; no work or new branches after this notification.
  });
}
function asyncStart(_input, p, _signal, tasks) {
  starts++;
  port = p;
  if (mode === 'quarantine-pending' || mode === 'quarantine-drain') {
    const work = new Promise((resolve) => { releaseWork = resolve; });
    const cleanupGate = new Promise((resolve) => { releaseCleanup = resolve; });
    let notifyCleanup;
    cleanupStarted = new Promise((resolve) => { notifyCleanup = resolve; });
    task.active++;
    pendingTask = tasks.spawn(async () => { await work; task.active--; }, async () => {
      task.cleanup++;
      notifyCleanup();
      await cleanupGate;
      task.cleanup--;
    });
    p.quiescent();
    return undefined;
  }
  if (mode === 'async-success' || mode === 'async-fail' || mode === 'delayed-cleanup') {
    task.active++; task.derived++; task.cleanup++; task.callbacks++;
    const original = new Promise((resolve, reject) => setImmediate(() => {
      task.active--;
      if (mode === 'async-fail') reject(undefined); else resolve(undefined);
    }));
    const derived = original.then(() => {
      task.derived--;
      p.complete({ ok: true });
      assert.equal(task.cleanup, 1);
      assert.equal(outputs, 0);
      cleanup(p);
    }, () => {
      task.derived--;
      p.fail();
      cleanup(p);
    });
    // These are test-owned references, never the unknown start return.
    owned.push(original, derived);
    return undefined;
  }
  if (mode === 'sync-notify') { p.complete({ ok: true }); p.quiescent(); return undefined; }
  if (mode === 'missing-quiescent') { p.complete(null); return undefined; }
  if (mode === 'early-quiescent') { p.quiescent(); p.complete(null); return undefined; }
  if (mode === 'double-complete') { p.complete(null); p.complete(new Proxy({}, { get: touch })); }
  else if (mode === 'double-fail') { p.fail(); p.fail(); }
  else if (mode === 'complete-fail') { p.complete(null); p.fail(); }
  else if (mode === 'fail-complete') { p.fail(); p.complete(new Proxy({}, { get: touch })); }
  else if (mode === 'double-quiescent') { p.complete(null); p.quiescent(); p.quiescent(); }
  else if (mode === 'complete-throw') { p.complete(null); throw new Error('PRIVATE'); }
  else if (mode === 'complete-invalid') { p.complete(null); return new Proxy({}, { get: touch }); }
  else if (mode === 'late') { p.complete({ ok: true }); p.quiescent(); return undefined; }
  else if (mode === 'leak-raw' || mode === 'strict-raw' || mode === 'constructor-rejection'
    || mode === 'species-rejection') {
    const raw = Promise.reject(undefined);
    known.set(raw, 'raw');
    if (mode === 'strict-raw') report('STRICT_REJECTION_ARMED', { source: 'raw' });
    if (mode === 'constructor-rejection') Object.defineProperty(raw, 'constructor', { get: touch });
    if (mode === 'species-rejection') Object.defineProperty(raw, 'constructor', {
      value: Object.defineProperty({}, Symbol.species, { get: touch }),
    });
    return raw;
  } else if (mode === 'leak-derived' || mode === 'strict-derived') {
    const original = Promise.reject(undefined);
    const derived = original.then(undefined, () => { throw undefined; });
    known.set(original, 'raw'); known.set(derived, 'derived');
    if (mode === 'strict-derived') report('STRICT_REJECTION_ARMED', { source: 'derived' });
    return derived;
  } else if (mode === 'invalid-async') {
    return (async () => undefined)();
  } else if (mode === 'invalid-promise') return new Promise((resolve) => resolve(undefined));
  else if (mode === 'invalid-thenable' || mode === 'invalid-method') return { then: touch };
  else if (mode === 'invalid-getter') return Object.defineProperty({}, 'then', { get: touch });
  else if (mode === 'invalid-constructor') return Object.defineProperty({}, 'constructor', { get: touch });
  else if (mode === 'invalid-species') return Object.defineProperty({}, Symbol.species, { get: touch });
  else if (mode === 'invalid-frozen') return Object.freeze({});
  else if (mode === 'invalid-function') return touch;
  else if (mode === 'invalid-proxy') return new Proxy({}, {
    get: touch, ownKeys: touch, getPrototypeOf: touch, getOwnPropertyDescriptor: touch,
  });
  else if (mode === 'invalid-revoked') {
    const revoked = Proxy.revocable({}, {}); revoked.revoke(); return revoked.proxy;
  } else if (mode === 'crash') throw new Error('PRIVATE');
  else throw new Error('UNKNOWN_CASE');
  return undefined;
}

const sync = mode.startsWith('sync-') && mode !== 'sync-notify';
registry.register({
  id: 'echo', name: 'Echo', description: 'Isolated lifecycle test only',
  lifecycleReview: review, inputSchema: z.unknown(), outputSchema: z.unknown(),
  projectOutput: (value) => { outputs++; return value; },
  riskLevel: 'low', requiredPermissions: [], requiresApproval: false, enabled: true,
  ...(sync ? { kind: 'sync', run: () => {
    starts++;
    if (mode === 'sync-fail') throw new Error('PRIVATE');
    if (mode === 'sync-background-promise-return' || mode === 'sync-background-promise-throw') {
      const promise = new Promise((resolve) => setImmediate(resolve)).then(() =>
        reportBackground('BACKGROUND_SIDE_EFFECT_DETECTED', 'background-promise'));
      owned.push(promise);
      if (mode.endsWith('throw')) throw new Error('PRIVATE');
    } else if (syncRejectionOrigins.has(mode)) {
      const original = new Promise((resolve, reject) =>
        setImmediate(() => reject(undefined)));
      if (mode === 'sync-raw-rejection') known.set(original, 'raw');
      else {
        const derived = original.then(undefined, () => { throw undefined; });
        known.set(original, 'raw');
        known.set(derived, 'derived');
      }
    } else if (mode === 'sync-timer-return') {
      setImmediate(() => reportBackground('BACKGROUND_SIDE_EFFECT_DETECTED', 'timer'));
    } else if (mode === 'sync-listener-return') {
      process.once('aether-lifecycle-background', () =>
        reportBackground('BACKGROUND_SIDE_EFFECT_DETECTED', 'event-listener'));
      setImmediate(() => process.emit('aether-lifecycle-background'));
    } else if (mode === 'sync-microtask-return') {
      queueMicrotask(() => queueMicrotask(() =>
        reportBackground('BACKGROUND_SIDE_EFFECT_DETECTED', 'nested-microtask')));
    } else if (mode === 'sync-post-return-side-effect') {
      setImmediate(() => reportBackground('POST_RETURN_SIDE_EFFECT_DETECTED', 'timer'));
    }
    return { ok: true };
  } } : { kind: 'async', start: asyncStart }),
});
const executor = new ToolExecutor(registry, new PolicyEngine(registry, source), audit);

async function run() {
  report('RUN');
  if (strict) rejectionPolicy = readRejectionPolicy();
  if (strict && (!strictRequested || !strictSource || rejectionPolicy !== 'strict')) {
    strictStopped('STRICT_NOT_RUN', { rejectionPolicy, reason: 'STRICT_POLICY_NOT_VERIFIED' });
    return;
  }
  if (strict) report('STRICT_POLICY_VERIFIED', { rejectionPolicy });
  if (mode === 'crash') { exit(31); return; }
  const execution = executor.execute({ toolId: 'echo', input: {}, context });
  const observed = execution.then((result) => { returns++; api = result; });
  if (strict) {
    // Only the runtime may terminate this control. Survival is never DRAINED.
    if (!strictKeepalive) strictKeepalive = setInterval(() => {}, 1000);
    setImmediate(() => strictStopped('STRICT_SURVIVED', { rejectionPolicy }));
    return;
  }
  const normal = ['sync-success', 'sync-fail', 'async-success', 'async-fail',
    'sync-notify', 'delayed-cleanup', 'late'].includes(mode);
  if (mode === 'quarantine-pending' || mode === 'quarantine-drain') {
    const assertPending = (status) => {
      assert.equal(returns, 0);
      assert.equal(api, undefined);
      assert.equal(outputs, 0);
      const diagnostic = inspectCompletionPort(port);
      assert.equal(diagnostic.state, 'QUARANTINED_UNSETTLED');
      assert.equal(diagnostic.taskScope.state, 'QUARANTINED');
      assert.equal(diagnostic.taskScope.pending, 1);
      assert.equal(diagnostic.taskScope.tasks[0].status, status);
      assert.deepEqual(audit.list().map((event) => event.reason), ['ALLOWED']);
    };
    assertPending('RUNNING');
    if (mode === 'quarantine-pending') {
      await new Promise((resolve) => setImmediate(resolve));
      assertPending('RUNNING');
      assert.deepEqual(task, { active: 1, cleanup: 0, derived: 0, callbacks: 0 });
      setInterval(() => {}, 1000);
      report('QUARANTINED_OBSERVED', { state: inspectCompletionPort(port).state,
        pending: 1, apiSettled: false, tasks: task });
      return;
    }
    releaseWork();
    await cleanupStarted;
    assertPending('CLEANING');
    assert.deepEqual(task, { active: 0, cleanup: 1, derived: 0, callbacks: 0 });
    releaseCleanup();
    assert.equal((await pendingTask.settled).status, 'FULFILLED');
  }
  if (mode !== 'missing-quiescent') await observed;
  if (syncLeakCases.has(mode)) {
    await observed;
    executorReturned = true;
    if (syncRejectionOrigins.has(mode)) await rejectionObserved;
    else {
      await backgroundObserved;
      await Promise.allSettled(owned);
    }
    assert.equal(executorReturned, true);
    report('NEGATIVE_OBSERVED', { observations, tasks: task, executorReturned });
    exit(23);
    return;
  }
  await Promise.allSettled(owned);
  // All fixture tasks/branches are accounted for before the process barriers.
  assert.deepEqual(task, { active: 0, cleanup: 0, derived: 0, callbacks: 0 });
  for (let turn = 0; turn < 3; turn++) {
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => queueMicrotask(resolve));
    assert.deepEqual(task, { active: 0, cleanup: 0, derived: 0, callbacks: 0 });
  }
  assert.equal(starts, 1);
  assert.equal(touches, 0);
  if (normal) {
    assert.equal(returns, 1);
    const failed = mode === 'sync-fail' || mode === 'async-fail';
    assert.equal(api.status, failed ? 'failed' : 'succeeded');
    if (failed) { assert.equal(api.reason, 'EXECUTION_FAILED'); assert.equal(outputs, 0); }
    else { assert.deepEqual(api.data, { ok: true }); assert.equal(outputs, 1); }
    assert.equal(audit.list().length, 2);
    if (mode === 'late') {
      port.complete(new Proxy({}, { get: touch, ownKeys: touch }));
      port.fail(); port.quiescent();
      assert.equal(touches, 0);
      assert.deepEqual(inspectCompletionPort(port).violations, ['LATE_NOTIFICATION']);
      assert.equal(audit.list().length, 2);
    }
  } else if (mode === 'missing-quiescent') {
    assert.equal(returns, 0);
    assert.equal(api, undefined);
    assert.equal(outputs, 0);
    assert.deepEqual(audit.list().map((event) => event.reason), ['ALLOWED']);
    assert.equal(inspectCompletionPort(port).state, 'RESULT_NOTIFIED');
  } else {
    assert.equal(returns, 1);
    assert.equal(api.status, 'failed');
    assert.equal(api.reason, 'LIFECYCLE_INVALIDATED');
    assert.equal(api.externalOutcome, 'unknown');
    assert.equal(api.executionCompleted, false);
    assert.equal(Object.hasOwn(api, 'data'), false);
    assert.equal(Object.hasOwn(api, 'auditStatus'), false);
    assert.equal(outputs, 0);
    assert.deepEqual(audit.list().map((event) => [event.reason, event.executionStatus]),
      [['ALLOWED', 'not_started'], ['LIFECYCLE_INVALIDATED', 'failed']]);
    const diagnostic = inspectCompletionPort(port);
    assert.equal(diagnostic.state, 'QUARANTINED_DRAINED');
    assert.equal(diagnostic.taskScope.state, 'QUARANTINED');
    assert.equal(diagnostic.taskScope.pending, 0);
    port.complete(new Proxy({}, { get: touch, ownKeys: touch }));
    port.fail(); port.quiescent();
    assert.equal(inspectCompletionPort(port).state, 'QUARANTINED_DRAINED');
    assert.equal(touches, 0);
    assert.equal(audit.list().length, 2);
  }
  const leak = mode.includes('leak-') || mode.endsWith('-rejection');
  if (leak) {
    assert.equal(observations[mode === 'leak-derived' ? 'derived' : 'raw'], 1);
    assert.equal(observations[mode === 'leak-derived' ? 'raw' : 'derived'], 0);
    assert.equal(observations.unknown, 0);
    report('NEGATIVE_OBSERVED', { observations, apiSettled: true, api, tasks: task,
      diagnostic: inspectCompletionPort(port), auditEvents: audit.list().map((event) => event.reason) });
    exit(23);
    return;
  }
  assert.deepEqual(observations, { raw: 0, derived: 0, unknown: 0, handledLate: 0 });
  if (mode === 'missing-quiescent') {
    setInterval(() => {}, 1000);
    report('UNSETTLED_OBSERVED', { state: inspectCompletionPort(port).state, apiSettled: false });
    // Keep the test channel open. Only the parent's watchdog may end this case.
    return;
  }
  if (normal) assert.equal(api.externalOutcome, 'unknown');
  report('DRAINED', { tasks: task, observations, apiSettled: true, api, starts, outputs,
    auditEvents: audit.list().length, diagnostic: port ? inspectCompletionPort(port) : null,
    auditReasons: audit.list().map((event) => event.reason),
    proofScope: normal ? 'reviewed-fixture' : 'registered-set-drained-protocol-failed' });
  exit(0);
}

process.once('message', (line) => {
  if (line !== 'RUN') {
    if (strict) strictStopped('PROBE_FAILED', { reason: 'INVALID_RUN_MESSAGE' });
    else { report('PROBE_FAILED'); exit(1); }
    return;
  }
  void run().catch(() => {
    if (strict) strictStopped('PROBE_FAILED');
    else { report('PROBE_FAILED'); exit(1); }
  });
});
if (!strict) process.on('uncaughtException', () => { report('UNCAUGHT'); exit(1); });
report('READY', {
  node: process.versions.node, electron: process.versions.electron ?? null,
  strict, rejectionPolicy,
});
