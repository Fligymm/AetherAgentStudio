/* global process, console, setTimeout, clearTimeout, setInterval */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, URL } from 'node:url';

const require = createRequire(import.meta.url);
const runtime = process.argv.find((arg) => arg.startsWith('--runtime='))?.slice(10) ?? 'node';
assert.ok(['node', 'electron'].includes(runtime));
const executable = runtime === 'electron' ? require('electron') : process.execPath;
const probe = fileURLToPath(new URL('./tool-lifecycle-probe.mjs', import.meta.url));
const profile = await mkdtemp(join(tmpdir(), 'aether-lifecycle-'));
const policyProbe = join(profile, 'strict-policy.cjs');
const policyOnly = process.argv.includes('--strict-policy-only');
const quarantineCases = new Set([
  'missing-quiescent', 'quarantine-pending',
]);
const drainedQuarantineCases = new Set([
  'quarantine-drain', 'early-quiescent', 'double-complete', 'double-fail',
  'complete-fail', 'fail-complete', 'double-quiescent', 'complete-throw', 'complete-invalid',
  'invalid-async', 'invalid-promise', 'invalid-thenable', 'invalid-getter', 'invalid-method',
  'invalid-constructor', 'invalid-species', 'invalid-frozen', 'invalid-function',
  'invalid-proxy', 'invalid-revoked',
]);
const rejectionCases = new Set([
  'leak-raw', 'leak-derived', 'constructor-rejection', 'species-rejection',
  'sync-raw-rejection', 'sync-derived-rejection',
]);
const sideEffectCases = new Set([
  'sync-background-promise-return', 'sync-background-promise-throw',
  'sync-timer-return', 'sync-listener-return', 'sync-microtask-return',
  'sync-post-return-side-effect',
]);

// Serialized into the temporary profile: no project imports or ToolExecutor.
function strictPolicyDiagnostic() {
  const { writeSync } = require('node:fs');
  const mode = process.argv.find((arg) => arg.startsWith('--case='))?.slice(7);
  const source = mode === 'strict-raw' ? 'raw' : 'derived';
  const report = (type, extra = {}) =>
    writeSync(1, `${JSON.stringify({ type, mode, ...extra })}\n`);
  const listeners = () => Object.fromEntries(
    ['unhandledRejection', 'uncaughtExceptionMonitor', 'uncaughtException']
      .map((name) => [name, process.listenerCount(name)]));
  const readPolicy = () => {
    try {
      return require('internal/options').getOptionValue('--unhandled-rejections');
    } catch { return null; }
  };
  let app;
  if (process.versions.electron) {
    const electron = require('electron');
    app = electron.app;
    app.setPath('userData', process.env.AETHER_LIFECYCLE_PROFILE);
    app.setPath('sessionData', process.env.AETHER_LIFECYCLE_PROFILE);
    // Suppress blocking GUI only; leave existing exception handlers installed.
    electron.dialog.showErrorBox = () => report('POLICY_GUI_SUPPRESSED');
    const appExit = app.exit.bind(app);
    app.exit = (code) => {
      report('EXPLICIT_EXIT', { code, priorExitCode: process.exitCode });
      return appExit(code);
    };
  }
  const processExit = process.exit.bind(process);
  process.exit = (code) => { report('EXPLICIT_EXIT', { code }); return processExit(code); };
  const known = new Map();
  const emit = process.emit;
  process.emit = function (event, ...args) {
    if (event === 'unhandledRejection') {
      report('POLICY_UNHANDLED', { source: known.get(args[1]) ?? 'unknown' });
    }
    if (event === 'uncaughtException') report('POLICY_UNCAUGHT', { origin: args[1] });
    if (event === 'exit') report('PROCESS_EXIT', { code: args[0] });
    return Reflect.apply(emit, this, [event, ...args]);
  };
  process.on('uncaughtExceptionMonitor', (_reason, origin) =>
    report('UNCAUGHT_MONITOR', { origin }));
  process.once('message', (message) => {
    if (message !== 'RUN') { report('PROBE_FAILED'); return; }
    report('RUN');
    report('POLICY_BEFORE_REJECTION', { rejectionPolicy: readPolicy(), listeners: listeners() });
    setInterval(() => {}, 1000);
    const raw = Promise.reject(undefined);
    known.set(raw, 'raw');
    if (source === 'derived') {
      const derived = raw.then(undefined, () => { throw undefined; });
      known.set(derived, 'derived');
    }
    report('STRICT_REJECTION_ARMED', { source });
    setTimeout(() => report('POLICY_SURVIVED', { exitCode: process.exitCode ?? null }), 250);
  });
  report('READY', {
    node: process.versions.node, electron: process.versions.electron ?? null,
    argv: process.argv, execArgv: process.execArgv, nodeOptions: process.env.NODE_OPTIONS ?? null,
    chromiumSwitch: app?.commandLine.getSwitchValue('unhandled-rejections') ?? null,
    rejectionPolicy: readPolicy(), policyReader: 'internal/options (version-specific)',
    listeners: listeners(),
  });
}

function assertFatalControl(result, diagnostic = false) {
  assert.ok(['strict-raw', 'strict-derived'].includes(result.mode), JSON.stringify(result));
  assert.equal(result.messages.every((message) => message.mode === result.mode), true);
  const get = (type) => {
    const events = result.messages.filter((message) => message.type === type);
    assert.equal(events.length, 1, JSON.stringify(result));
    return events[0];
  };
  assert.equal(result.closed, true);
  assert.equal(get('READY').rejectionPolicy, 'strict', JSON.stringify(result));
  get('RUN');
  if (diagnostic) {
    assert.equal(get('POLICY_BEFORE_REJECTION').rejectionPolicy, 'strict', JSON.stringify(result));
  } else {
    assert.equal(get('READY').strict, true, JSON.stringify(result));
    assert.equal(get('STRICT_POLICY_VERIFIED').rejectionPolicy, 'strict', JSON.stringify(result));
  }
  assert.equal(get('STRICT_REJECTION_ARMED').source,
    result.mode === 'strict-raw' ? 'raw' : 'derived', JSON.stringify(result));
  assert.equal(get('UNCAUGHT_MONITOR').origin, 'unhandledRejection', JSON.stringify(result));
  const order = ['READY', 'RUN', diagnostic ? 'POLICY_BEFORE_REJECTION' : 'STRICT_POLICY_VERIFIED',
    'STRICT_REJECTION_ARMED', 'UNCAUGHT_MONITOR']
    .map((type) => result.messages.findIndex((message) => message.type === type));
  assert.equal(order.every((index, position) => position === 0 || index > order[position - 1]), true);
  assert.equal(result.kind, 'abnormal-exit', JSON.stringify(result));
  assert.equal(Number.isInteger(result.code) && result.code !== 0, true, JSON.stringify(result));
  assert.equal(result.signal, null, JSON.stringify(result));
  assert.equal(result.messages.some((message) => [
    'DRAINED', 'EXIT', 'EXPLICIT_EXIT', 'PROBE_FAILED', 'STRICT_NOT_RUN',
    'STRICT_SURVIVED', 'STRICT_CONTRACT_VIOLATION', 'POLICY_SURVIVED', 'POLICY_GUI_SUPPRESSED',
  ].includes(message.type)), false, JSON.stringify(result));
}

function run(mode, strict = false, diagnostic = false) {
  return new Promise((resolve) => {
    const env = { ...process.env, AETHER_LIFECYCLE_PROFILE: profile };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.NODE_OPTIONS;
    const args = runtime === 'electron' ? [`--user-data-dir=${profile}`] : [];
    if (strict) args.push('--expose-internals', '--unhandled-rejections=strict');
    args.push(diagnostic ? policyProbe : probe, `--case=${mode}`, ...(strict ? ['--strict'] : []));
    const child = spawn(executable, args, {
      cwd: fileURLToPath(new URL('../', import.meta.url)), env,
      windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    });
    let buffer = '';
    let stderr = '';
    let watchdogTriggered = false;
    let spawnFailed = false;
    let protocolFailed = false;
    let ready = false;
    let timer;
    const messages = [];
    const arm = (ms) => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        watchdogTriggered = true;
        child.kill();
        // No result is published here; wait for close, including stream closure.
      }, ms);
    };
    arm(15000);
    child.stdout.on('data', (chunk) => {
      buffer += chunk;
      if (buffer.length > 262144) { protocolFailed = true; child.kill(); return; }
      let end;
      while ((end = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, end).trim();
        buffer = buffer.slice(end + 1);
        if (!line) continue;
        try {
          const message = JSON.parse(line);
          messages.push(message);
          if (messages.length > 64 || message.mode !== mode) throw new Error('PROTOCOL');
          if (message.type === 'READY') {
            if (ready) throw new Error('DUPLICATE_READY');
            ready = true;
            arm(15000);
            child.send('RUN');
          }
          if (message.type === 'UNSETTLED_OBSERVED' || message.type === 'QUARANTINED_OBSERVED') arm(150);
          if (['POLICY_SURVIVED', 'STRICT_NOT_RUN', 'STRICT_SURVIVED',
            'STRICT_CONTRACT_VIOLATION', 'PROBE_FAILED'].includes(message.type)) arm(150);
        } catch { protocolFailed = true; child.kill(); }
      }
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
      if (stderr.length > 262144) { protocolFailed = true; child.kill(); }
    });
    child.on('error', () => { spawnFailed = true; });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      const observedKind = spawnFailed ? 'spawn-failed' : protocolFailed ? 'protocol-failed'
        : !ready ? (watchdogTriggered ? 'handshake-timeout' : 'handshake-failed')
          : watchdogTriggered ? 'watchdog-triggered' : code !== 0 ? 'abnormal-exit' : 'exit';
      const expected = strict ? 'strict-nonzero'
        : quarantineCases.has(mode) ? 'watchdog'
          : mode === 'crash' ? 'code-31'
            : rejectionCases.has(mode) || sideEffectCases.has(mode) ? 'code-23' : 'code-0';
      const matches = expected === 'strict-nonzero'
        ? observedKind === 'abnormal-exit' && Number.isInteger(code) && code !== 0 && signal === null
        : expected === 'watchdog' ? observedKind === 'watchdog-triggered'
          : expected === 'code-31' ? observedKind === 'abnormal-exit' && code === 31
            : expected === 'code-23' ? observedKind === 'abnormal-exit' && code === 23
              : observedKind === 'exit' && code === 0;
      const kind = ['spawn-failed', 'protocol-failed', 'handshake-timeout', 'handshake-failed']
        .includes(observedKind) || observedKind === 'watchdog-triggered' && expected === 'watchdog'
        ? observedKind : matches ? observedKind : 'exit-mismatch';
      resolve({ mode, strict, kind, observedKind, expected, code, signal, messages, stderr,
        closed: true, args, nodeOptions: env.NODE_OPTIONS ?? null });
    });
  });
}

const cases = [
  'sync-success', 'sync-fail', 'async-success', 'async-fail', 'sync-notify', 'delayed-cleanup', 'late',
  'invalid-async', 'invalid-promise', 'invalid-thenable', 'invalid-getter', 'invalid-method',
  'invalid-constructor', 'invalid-species', 'invalid-frozen', 'invalid-function', 'invalid-proxy',
  'invalid-revoked', 'early-quiescent', 'double-complete', 'double-fail', 'complete-fail',
  'fail-complete', 'double-quiescent', 'complete-throw', 'complete-invalid',
  'leak-raw', 'leak-derived', 'constructor-rejection', 'species-rejection',
  'missing-quiescent', 'crash', 'sync-background-promise-return',
  'sync-background-promise-throw', 'sync-timer-return', 'sync-listener-return',
  'sync-microtask-return', 'sync-post-return-side-effect', 'sync-raw-rejection',
  'sync-derived-rejection',
  'quarantine-pending', 'quarantine-drain',
];
const results = [];
try {
  await writeFile(policyProbe, `(${strictPolicyDiagnostic.toString()})();\n`);
  const policyResults = [];
  for (const mode of ['strict-raw', 'strict-derived']) {
    const result = await run(mode, true, true);
    let verified = false;
    try { assertFatalControl(result, true); verified = true; } catch { /* Preserve failed evidence. */ }
    policyResults.push(verified);
    console.log(JSON.stringify({ runtime, diagnostic: 'strict-policy', verified, ...result }));
  }
  const policyVerified = policyResults.every(Boolean);
  let strictFailed = false;
  for (const mode of policyOnly ? [] : cases) {
    const result = await run(mode);
    results.push(result);
    const get = (type) => result.messages.find((message) => message.type === type);
    assert.equal(result.closed, true);
    assert.ok(get('READY'), JSON.stringify(result));
    assert.ok(get('RUN'), JSON.stringify(result));
    const quarantine = quarantineCases.has(mode);
    if (quarantine) {
      assert.ok(mode === 'missing-quiescent' ? get('UNSETTLED_OBSERVED') : get('QUARANTINED_OBSERVED'));
      if (mode === 'quarantine-pending') {
        assert.equal(get('QUARANTINED_OBSERVED').state, 'QUARANTINED_UNSETTLED');
        assert.equal(get('QUARANTINED_OBSERVED').pending, 1);
        assert.equal(get('QUARANTINED_OBSERVED').apiSettled, false);
        assert.deepEqual(get('QUARANTINED_OBSERVED').tasks,
          { active: 1, cleanup: 0, derived: 0, callbacks: 0 });
      }
      assert.equal(result.kind, 'watchdog-triggered', JSON.stringify(result));
      assert.equal(get('DRAINED'), undefined);
      assert.equal(get('EXIT'), undefined);
    } else if (mode === 'crash') {
      assert.equal(result.kind, 'abnormal-exit');
      assert.equal(result.code, 31);
    } else if (rejectionCases.has(mode) || sideEffectCases.has(mode)) {
      assert.equal(result.kind, 'abnormal-exit', JSON.stringify(result));
      assert.equal(result.code, 23, JSON.stringify(result));
      if (mode.startsWith('sync-')) {
        const rejectionOrigin = mode === 'sync-raw-rejection' ? 'raw'
          : mode === 'sync-derived-rejection' ? 'derived' : undefined;
        if (rejectionOrigin) {
          const event = get('REJECTION_DETECTED');
          assert.equal(event?.origin, rejectionOrigin, JSON.stringify(result));
          assert.equal(event?.executorReturned, true, JSON.stringify(result));
        } else {
          const event = get(mode === 'sync-post-return-side-effect'
            ? 'POST_RETURN_SIDE_EFFECT_DETECTED' : 'BACKGROUND_SIDE_EFFECT_DETECTED');
          const expectedSource = mode === 'sync-background-promise-return'
            || mode === 'sync-background-promise-throw' ? 'background-promise'
            : mode === 'sync-timer-return' || mode === 'sync-post-return-side-effect' ? 'timer'
              : mode === 'sync-listener-return' ? 'event-listener' : 'nested-microtask';
          assert.equal(event?.source, expectedSource, JSON.stringify(result));
          assert.equal(event?.executorReturned, mode !== 'sync-microtask-return', JSON.stringify(result));
        }
      } else {
        assert.equal(get('REJECTION_DETECTED')?.origin,
          mode === 'leak-derived' ? 'derived' : 'raw', JSON.stringify(result));
        assert.equal(get('NEGATIVE_OBSERVED')?.apiSettled, true);
        assert.equal(get('NEGATIVE_OBSERVED')?.api?.reason, 'LIFECYCLE_INVALIDATED');
        assert.equal(get('NEGATIVE_OBSERVED')?.api?.externalOutcome, 'unknown');
        assert.equal(get('NEGATIVE_OBSERVED')?.diagnostic?.state, 'QUARANTINED_DRAINED');
        assert.deepEqual(get('NEGATIVE_OBSERVED')?.auditEvents, ['ALLOWED', 'LIFECYCLE_INVALIDATED']);
      }
      assert.ok(get('NEGATIVE_OBSERVED'), JSON.stringify(result));
      assert.equal(get('DRAINED'), undefined);
    } else {
      assert.equal(result.kind, 'exit', JSON.stringify(result));
      assert.equal(result.code, 0);
      assert.ok(get('DRAINED'), JSON.stringify(result));
      assert.ok(get('EXIT'));
      assert.deepEqual(get('DRAINED').tasks, { active: 0, cleanup: 0, derived: 0, callbacks: 0 });
      assert.deepEqual(get('DRAINED').observations, { raw: 0, derived: 0, unknown: 0, handledLate: 0 });
      assert.equal(get('DRAINED').apiSettled, true);
      assert.equal(get('DRAINED').api.externalOutcome, 'unknown');
      if (drainedQuarantineCases.has(mode)) {
        assert.equal(get('DRAINED').api.status, 'failed');
        assert.equal(get('DRAINED').api.reason, 'LIFECYCLE_INVALIDATED');
        assert.equal(get('DRAINED').api.executionCompleted, false);
        assert.equal(Object.hasOwn(get('DRAINED').api, 'data'), false);
        assert.equal(Object.hasOwn(get('DRAINED').api, 'auditStatus'), false);
        assert.equal(get('DRAINED').diagnostic.state, 'QUARANTINED_DRAINED');
        assert.equal(get('DRAINED').diagnostic.taskScope.state, 'QUARANTINED');
        assert.equal(get('DRAINED').diagnostic.taskScope.pending, 0);
        assert.equal(get('DRAINED').outputs, 0);
        assert.equal(get('DRAINED').auditEvents, 2);
        assert.deepEqual(get('DRAINED').auditReasons, ['ALLOWED', 'LIFECYCLE_INVALIDATED']);
      }
      assert.equal(result.messages.some((message) =>
        ['UNCAUGHT', 'PROBE_FAILED', 'REJECTION_DETECTED'].includes(message.type)), false);
    }
    console.log(JSON.stringify({ runtime, mode, kind: result.kind, code: result.code,
      node: get('READY').node, electron: get('READY').electron,
      drained: get('DRAINED') ?? null, negative: get('NEGATIVE_OBSERVED') ?? null }));
  }
  // Strict-mode controls are separate: observing unhandledRejection must not mask fatal behavior.
  for (const mode of policyOnly ? [] : ['strict-raw', 'strict-derived']) {
    if (!policyVerified) {
      console.log(JSON.stringify({ runtime, mode, status: 'NOT_RUN',
        reason: 'STRICT_POLICY_PREFLIGHT_FAILED' }));
      continue;
    }
    const result = await run(mode, true);
    results.push(result);
    const rejectionOrigin = mode === 'strict-raw' ? 'raw' : 'derived';
    const fatal = result.messages.find((message) => message.type === 'UNCAUGHT_MONITOR');
    try { assertFatalControl(result); } catch {
      strictFailed = true;
      console.log(JSON.stringify({ runtime, status: 'FAIL', ...result }));
      continue;
    }
    console.log(JSON.stringify({ runtime, mode, kind: result.kind, code: result.code,
      rejectionOrigin, fatalOrigin: fatal.origin }));
  }
  if (!policyVerified || strictFailed) process.exitCode = 1;
  console.log(JSON.stringify({ runtime, cases: results.length,
    policyVerified, policyOnly, harness: policyVerified && !strictFailed ? 'passed' : 'failed',
    negativeControlsAreNotSafeTools: true, watchdogIsNotExecutionCompletion: true }));
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  // Every child has closed before removal. This directory was created by this harness.
  await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
