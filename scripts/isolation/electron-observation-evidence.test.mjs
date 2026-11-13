import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { Buffer } from 'node:buffer';
import path from 'node:path';
import process from 'node:process';
import { canonical } from './infrastructure.mjs';
import { bindElectronOutputs } from './electron-launch-preparation.mjs';
import { bindElectronExecutable, prepareElectronProcess } from './electron-process-preparation.mjs';
import { observeBoundElectronProcess } from './electron-observation-evidence.mjs';
import { validateElectronObservationEvidence } from './electron-evidence-validation.mjs';

// All files and child events are simulated. No disk fixture or process is created.
function fixture() {
  const root = path.join(path.parse(process.cwd()).root, 'aas-evidence-fixture');
  const file = path.join(path.parse(root).root, 'electron-fixture.exe');
  const directories = Object.fromEntries(['renderer', 'main', 'preload', 'profile',
    'userData', 'sessionData', 'database', 'logs', 'rawEvidence', 'reports', 'buildCache']
    .map((role) => [role, path.join(root, role)]));
  const prepared = {
    layout: { root, repository: path.join(path.parse(root).root, 'aas-repository'), directories },
    manifest: { payload: { runId: 'evidence-run' }, integrity: { digest: 'a'.repeat(64) } },
    configurations: { expectedOutputs: { mainFiles: [path.join(root, 'main/electron/main/main.js')] } },
  };
  let changed = false, offset = 0, tick = 0;
  const bytes = Buffer.from('simulated executable');
  const stat = (target = file) => ({
    dev: 1n, ino: 2n, size: BigInt(bytes.length), mtimeNs: 3n, ctimeNs: 4n, birthtimeNs: 5n,
    isFile: () => target === file, isDirectory: () => target !== file,
    isSymbolicLink: () => false,
  });
  const io = {
    inspect: (target) => target, stat, fstat: () => stat(file),
    open() { offset = 0; return 1; }, close() {},
    read(_fd, buffer) { const count = bytes.copy(buffer, 0, offset); offset += count; return count; },
  };
  const launchDependencies = {
    ownership() {}, recheck() {},
    inventory(dir) {
      return [{ path: { main: 'electron/main/main.js', renderer: 'index.html',
        preload: 'preload.cjs' }[path.basename(dir)], type: 'file', size: 1,
      sha256: (changed ? 'c' : 'b').repeat(64) }];
    },
  };
  const outputBinding = bindElectronOutputs(prepared, launchDependencies);
  const executableBinding = bindElectronExecutable(file, io);
  const options = {
    cwd: root, platform: process.platform,
    environment: process.platform === 'win32'
      ? { SystemRoot: 'C:\\Windows', WINDIR: 'C:\\Windows', TOKEN: 'parent-secret' }
      : { TOKEN: 'parent-secret' },
  };
  const child = new EventEmitter();
  child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.pid = 100;
  child.kill = () => { throw new Error('no kill allowed'); };
  const dependencies = {
    processDependencies: { io, launchDependencies },
    clock: () => ({ wallTime: new Date(1700000000000 + tick).toISOString(), monotonicMs: tick++ }),
  };
  return {
    child, prepared, outputBinding, executableBinding, dependencies, options,
    changeOutputs() { changed = true; },
    attach(overrides = {}) {
      return observeBoundElectronProcess(prepared, outputBinding, executableBinding,
        options, child, { ...dependencies, ...overrides });
    },
  };
}
const end = (child, code = 0, signal = null) => {
  child.stdout.emit('end'); child.stderr.emit('end');
  child.emit('exit', code, signal); child.emit('close', code, signal);
};
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const clone = (value) => JSON.parse(canonical(value));
const expectedBinding = (f) => {
  const description = prepareElectronProcess(f.prepared, f.outputBinding,
    f.executableBinding, f.options, f.dependencies.processDependencies);
  return {
    runId: f.prepared.manifest.payload.runId,
    outputBindingDigest: f.outputBinding.integrity.digest,
    executableBindingDigest: f.executableBinding.integrity.digest,
    launchDescriptionDigest: sha(canonical(description)),
  };
};

test('binding, timestamp journal and detached evidence seal join existing preparation and observer', () => {
  const f = fixture(), session = f.attach();
  assert.equal(session.snapshot().payload.evidenceStatus, 'EVIDENCE_INSUFFICIENT');
  f.child.emit('spawn');
  f.child.stdout.emit('data', 'DRAINED\n');
  end(f.child);
  const evidence = session.snapshot(), p = evidence.payload;
  assert.equal(p.binding.runId, 'evidence-run');
  assert.equal(p.binding.outputBindingDigest, f.outputBinding.integrity.digest);
  assert.equal(p.binding.executableBindingDigest, f.executableBinding.integrity.digest);
  assert.match(p.binding.launchDescriptionDigest, /^[a-f0-9]{64}$/u);
  assert.equal(p.binding.launchDescriptionDigest, expectedBinding(f).launchDescriptionDigest);
  assert.equal(evidence.integrity.digest, sha(canonical(p)));
  assert.equal(p.observation.classification, 'NATURAL_EXIT');
  assert.equal(p.evidenceStatus, 'CAPTURED_ADAPTER_EVIDENCE');
  assert.deepEqual(p.journal.map((item) => item.type),
    ['attached', 'spawn', 'stdout-end', 'stderr-end', 'exit', 'close']);
  assert.deepEqual(p.journal.map((item) => item.timestamp.monotonicMs), [0, 1, 2, 3, 4, 5]);
  assert.equal(p.streams.stdout.sha256, sha('DRAINED\n'));
  assert.equal(p.streams.stderr.sha256, sha(''));
  assert.equal(p.streams.stdout.captureComplete, true);
  assert.equal(p.processTree, 'UNKNOWN');
  assert.equal(p.externalStop, 'EVIDENCE_INSUFFICIENT');
  assert.equal(p.runtimeVerification, 'NOT_VERIFIED');
  assert.equal(p.rawArchive, 'NOT_WRITTEN');
  assert.equal(p.cleanupAuthorized, false);
  assert.equal(p.executionAuthorized, false);
  p.journal[0].type = 'tampered';
  p.binding.runId = 'tampered';
  assert.equal(session.snapshot().payload.binding.runId, 'evidence-run');
  assert.equal(session.snapshot().payload.journal[0].type, 'attached');
});

test('output and executable changes refuse attachment without installing listeners', () => {
  for (const mutate of [
    (f) => f.changeOutputs(),
    (f) => { f.executableBinding.payload.sha256 = 'd'.repeat(64); },
    (f) => { f.outputBinding.payload.runId = 'other'; },
    (f) => { f.options.args = ['--inspect']; },
  ]) {
    const f = fixture(); mutate(f);
    assert.throws(() => f.attach());
    assert.equal(f.child.listenerCount('spawn'), 0);
    assert.equal(f.child.stdout.listenerCount('data'), 0);
  }
});

test('stream hashes are chunk-invariant, preserve byte distinctions and never expose raw text', () => {
  const raw = Buffer.from('child-secret\n\u4e2d\nDRAINED\n');
  const a = fixture(), b = fixture(), sa = a.attach(), sb = b.attach();
  a.child.emit('spawn'); b.child.emit('spawn');
  a.child.stdout.emit('data', raw);
  for (let i = 0; i < raw.length; i++) b.child.stdout.emit('data', raw.subarray(i, i + 1));
  a.child.stderr.emit('data', 'stderr-secret');
  end(a.child); end(b.child);
  assert.equal(sa.snapshot().payload.streams.stdout.sha256, sb.snapshot().payload.streams.stdout.sha256);
  assert.equal(sa.snapshot().payload.streams.stdout.sha256, sha(raw));
  const serialized = canonical(sa.snapshot());
  for (const secret of ['child-secret', 'stderr-secret', 'parent-secret'])
    assert.equal(serialized.includes(secret), false);
  const before = sa.snapshot().integrity.digest;
  a.child.emit('close', 0, null);
  assert.notEqual(sa.snapshot().integrity.digest, before);
  assert.equal(sa.snapshot().payload.evidenceStatus, 'EVIDENCE_INSUFFICIENT');
});

test('spawn errors, abnormal exits, watchdog and parent requests remain separate observations', () => {
  for (const [action, expected] of [
    [(f) => { f.child.emit('error', new Error('private')); f.child.stdout.emit('end');
      f.child.stderr.emit('end'); f.child.emit('close', -2, null); }, 'SPAWN_FAILURE'],
    [(f) => { f.child.emit('spawn'); end(f.child, 2); }, 'ABNORMAL_EXIT'],
    [(f) => { f.child.emit('spawn'); end(f.child, null, 'SIGTERM'); }, 'ABNORMAL_EXIT'],
    [(f) => { f.child.emit('spawn'); end(f.child, 1e30); }, 'EVIDENCE_INSUFFICIENT'],
    [(f, s) => { s.watchdog(); f.child.emit('spawn'); end(f.child); }, 'TIMEOUT'],
    [(f, s) => { s.parentTerminationRequested(); f.child.emit('spawn'); end(f.child); },
      'PARENT_TERMINATION'],
  ]) {
    const f = fixture(), session = f.attach(); action(f, session);
    const p = session.snapshot().payload;
    assert.equal(p.observation.classification, expected);
    assert.equal(p.processTree, 'UNKNOWN');
    assert.equal(p.cleanupAuthorized, false);
  }
});

test('clock failures, regressions and invalid timestamps fail closed without leaking errors', () => {
  for (const bad of [
    () => { throw new Error('clock-secret'); },
    () => ({ wallTime: 'bad', monotonicMs: 1 }),
    () => ({ wallTime: '2026-11-12T00:00:00.000Z', monotonicMs: -1 }),
    () => ({ wallTime: '2026-11-12T00:00:00.000Z', monotonicMs: NaN }),
  ]) {
    const f = fixture(), session = f.attach({ clock: bad });
    f.child.emit('spawn'); end(f.child);
    assert.equal(session.snapshot().payload.evidenceStatus, 'EVIDENCE_INSUFFICIENT');
    assert.equal(canonical(session.snapshot()).includes('clock-secret'), false);
  }
  for (const field of ['monotonicMs', 'wallTime']) {
    let tick = 0;
    const f = fixture(), session = f.attach({
      clock() {
        const initial = tick++ === 0;
        return { wallTime: field === 'wallTime' && !initial
          ? '2026-11-11T00:00:00.000Z' : '2026-11-12T00:00:00.000Z',
        monotonicMs: field === 'monotonicMs' && !initial ? 0 : 1 };
      },
    });
    f.child.emit('spawn'); end(f.child);
    assert.equal(session.snapshot().payload.evidenceStatus, 'EVIDENCE_INSUFFICIENT');
  }
});

test('overflow, missing ends, post-close data and stream errors cannot yield complete evidence', () => {
  for (const action of [
    (c) => c.stdout.emit('data', Buffer.alloc(65537)),
    (c) => { c.stdout.emit('data', Buffer.alloc(65536)); c.stdout.emit('data', 'x'); },
    (c) => c.stdout.emit('data', { untrusted: true }),
    (c) => c.stderr.emit('error', new Error('private')),
    (c) => { c.stdout.emit('end'); c.stdout.emit('end'); },
  ]) {
    const f = fixture(), session = f.attach();
    f.child.emit('spawn'); action(f.child); end(f.child);
    const p = session.snapshot().payload;
    assert.equal(p.evidenceStatus, 'EVIDENCE_INSUFFICIENT');
    assert.ok(p.streams.stdout.bytes <= 65536);
    assert.equal(p.streams.stdout.captureComplete && p.streams.stderr.captureComplete, false);
  }
  const f = fixture(), s = f.attach();
  f.child.emit('spawn'); f.child.emit('exit', 0, null); f.child.emit('close', 0, null);
  assert.equal(s.snapshot().payload.evidenceStatus, 'EVIDENCE_INSUFFICIENT');
  f.child.stdout.emit('data', 'late'); f.child.stdout.emit('end'); f.child.stderr.emit('end');
  assert.equal(s.snapshot().payload.streams.stdout.captureComplete, false);
});

test('duplicate events, journal flood, identity mismatch and disposal stay conservative', () => {
  const f = fixture(), s = f.attach({
    identity: { pid: 101, parentPid: 99, creationIdentity: 'created:123' },
  });
  f.child.emit('spawn'); end(f.child);
  assert.equal(s.snapshot().payload.evidenceStatus, 'EVIDENCE_INSUFFICIENT');
  for (let i = 0; i < 150; i++) f.child.emit('close', 0, null);
  assert.ok(s.snapshot().payload.journal.length <= 128);
  s.dispose(); s.dispose();
  assert.equal(s.snapshot().payload.disposed, true);
  assert.equal(s.snapshot().payload.evidenceStatus, 'EVIDENCE_INSUFFICIENT');
  assert.equal(f.child.listenerCount('spawn'), 0);
  assert.equal(f.child.stdout.listenerCount('data'), 0);
  assert.throws(() => s.watchdog(), /DISPOSED/u);
});

test('invalid, already terminal and failed registration adapters are refused', () => {
  const f = fixture();
  f.child.exitCode = 0;
  assert.throws(() => f.attach(), /TOO_LATE/u);
  const g = fixture();
  g.child.stderr = null;
  assert.throws(() => g.attach(), /ADAPTER/u);
  const h = fixture();
  const on = h.child.stdout.on.bind(h.child.stdout);
  h.child.stdout.on = (event, fn) => {
    if (event === 'data' && h.child.stdout.listenerCount('data') === 1)
      throw new Error('adapter-secret');
    return on(event, fn);
  };
  assert.throws(() => h.attach(), /ATTACHMENT_FAILED/u);
  assert.equal(h.child.stdout.listenerCount('data'), 0);
  assert.equal(h.child.listenerCount('spawn'), 0);
  const j = fixture();
  const register = j.child.stderr.on.bind(j.child.stderr);
  j.child.stderr.on = (event, fn) => {
    register(event, fn);
    throw new Error('partially-registered-private');
  };
  assert.throws(() => j.attach(), /ATTACHMENT_FAILED/u);
  assert.equal(j.child.stdout.listenerCount('data'), 0);
  assert.equal(j.child.stderr.listenerCount('data'), 0);
});

const reseal = (evidence) => {
  evidence.integrity.digest = sha(canonical(evidence.payload));
  return evidence;
};
const completed = () => {
  const f = fixture(), session = f.attach(), expected = expectedBinding(f);
  f.child.emit('spawn'); f.child.stdout.emit('data', 'DRAINED\n'); end(f.child);
  return { f, session, expected, evidence: session.snapshot() };
};

test('stream ends after spawn remain a complete capture', () => {
  const { evidence, expected } = completed();
  assert.equal(evidence.payload.evidenceStatus, 'CAPTURED_ADAPTER_EVIDENCE');
  assert.equal(evidence.payload.journal.at(-1).type, 'close');
  assert.equal(validateElectronObservationEvidence(evidence, expected).status,
    'VALIDATED_SUPPLIED_EVIDENCE');
});

test('stream ends before spawn are insufficient and cannot be resealed as captured', () => {
  for (const early of [['stdout'], ['stderr'], ['stdout', 'stderr']]) {
    const f = fixture(), session = f.attach(), expected = expectedBinding(f);
    for (const name of early) f.child[name].emit('end');
    f.child.emit('spawn');
    for (const name of ['stdout', 'stderr']) {
      if (!early.includes(name)) f.child[name].emit('end');
    }
    f.child.emit('exit', 0, null);
    f.child.emit('close', 0, null);
    const evidence = session.snapshot();
    assert.equal(evidence.payload.evidenceStatus, 'EVIDENCE_INSUFFICIENT');
    const forged = clone(evidence);
    forged.payload.evidenceStatus = 'CAPTURED_ADAPTER_EVIDENCE';
    reseal(forged);
    assert.throws(() => validateElectronObservationEvidence(forged, expected),
      /INVALID_ELECTRON/u);
  }
});

test('consumer validates actual producer evidence against independently retained binding', () => {
  const { evidence, expected, session } = completed();
  const result = validateElectronObservationEvidence(evidence, expected);
  assert.equal(result.status, 'VALIDATED_SUPPLIED_EVIDENCE');
  assert.deepEqual(result.evidence, evidence);
  assert.equal(result.runtimeVerification, 'NOT_VERIFIED');
  assert.equal(result.processTree, 'UNKNOWN');
  assert.equal(result.executionAuthorized, false);
  assert.equal(result.cleanupAuthorized, false);
  result.evidence.payload.binding.runId = 'modified';
  assert.equal(evidence.payload.binding.runId, expected.runId);
  assert.equal(session.snapshot().payload.binding.runId, expected.runId);
});

test('consumer rejects different expected run, outputs, executable and launch description', () => {
  const { evidence, expected } = completed();
  for (const key of Object.keys(expected)) {
    const wrong = { ...expected, [key]: key === 'runId' ? 'other-run' : 'f'.repeat(64) };
    assert.throws(() => validateElectronObservationEvidence(evidence, wrong), /INVALID_ELECTRON/u);
    const replaced = clone(evidence);
    replaced.payload.binding[key] = wrong[key];
    if (key === 'runId') replaced.payload.observation.runId = wrong[key];
    assert.throws(() => validateElectronObservationEvidence(reseal(replaced), expected),
      /INVALID_ELECTRON/u);
  }
});

test('consumer rejects unsealed mutation and resealed schema, boundary and identity changes', () => {
  const { evidence, expected } = completed();
  const modified = clone(evidence);
  modified.payload.journal[0].timestamp.monotonicMs++;
  assert.throws(() => validateElectronObservationEvidence(modified, expected), /INVALID_ELECTRON/u);
  for (const change of [
    (p) => { p.extra = 'unexpected-secret'; },
    (p) => { p.observation.extra = 'unexpected-secret'; },
    (p) => { p.schema = 'unknown'; },
    (p) => { p.executionAuthorized = true; },
    (p) => { p.cleanupAuthorized = true; },
    (p) => { p.processTree = 'STOPPED'; },
    (p) => { p.observation.processTree = 'STOPPED'; },
    (p) => { p.runtimeVerification = 'PASS'; },
    (p) => { p.observation.runId = 'other'; },
    (p) => { p.observation.identity = { pid: 101, parentPid: 99, creationIdentity: 'created:1' }; },
    (p) => { p.rawArchive = 'WRITTEN'; },
  ]) {
    const forged = clone(evidence); change(forged.payload);
    assert.throws(() => validateElectronObservationEvidence(reseal(forged), expected),
      { message: 'INVALID_ELECTRON_OBSERVATION_EVIDENCE' });
  }
});

test('consumer refuses inflated capture claims and contradictory journal or stream metadata', () => {
  const { evidence, expected } = completed();
  for (const change of [
    (p) => { p.journal[1].sequence = 9; },
    (p) => { p.journal[1].timestamp.monotonicMs = 0; p.journal[0].timestamp.monotonicMs = 2; },
    (p) => { p.journal[1].timestamp = null; },
    (p) => { p.journal[2].type = 'stderr-end'; },
    (p) => { p.observation.events[0].type = 'error'; },
    (p) => { p.observation.classification = 'TIMEOUT'; },
    (p) => { p.streams.stdout.bytes = 65537; },
    (p) => { p.streams.stdout.truncated = true; p.streams.stdout.captureComplete = false; },
    (p) => { p.streams.stdout.bytes++; },
    (p) => { p.streams.stderr.sha256 = 'c'.repeat(64); },
    (p) => { p.observation.streamSummary.stdout.protocolClaims.DRAINED = 999; },
    (p) => { p.observation.exit.code = -2147483649; },
    (p) => { p.observation.exit.code = null; p.observation.close.code = null;
      p.observation.classification = 'ABNORMAL_EXIT'; },
    (p) => { p.observation.exit.signal = 'SIGTERM'; p.observation.close.signal = 'SIGTERM'; },
    (p) => { p.disposed = true; },
  ]) {
    const forged = clone(evidence); change(forged.payload);
    assert.throws(() => validateElectronObservationEvidence(reseal(forged), expected),
      /INVALID_ELECTRON/u);
  }
});

test('consumer preserves producer-generated partial, error, overflow and disposed evidence as degraded', () => {
  for (const action of [
    () => {},
    (f) => { f.child.emit('spawn'); f.child.emit('exit', 0, null); },
    (f) => { f.child.emit('spawn'); f.child.stdout.emit('data', 'x'.repeat(4097)); end(f.child); },
    (f) => { f.child.emit('spawn'); f.child.stdout.emit('data', Buffer.alloc(65537)); end(f.child); },
    (f) => { f.child.emit('spawn'); f.child.stderr.emit('error', new Error('private')); end(f.child); },
    (f) => { f.child.emit('spawn'); end(f.child, 1e30); },
    (f, s) => { s.watchdog(); },
    (f, s) => { f.child.emit('spawn'); end(f.child); s.dispose(); },
    (f) => { f.child.emit('spawn'); for (let i = 0; i < 150; i++) f.child.emit('close', 0, null); },
  ]) {
    const f = fixture(), s = f.attach(), expected = expectedBinding(f);
    action(f, s);
    const evidence = s.snapshot();
    assert.equal(evidence.payload.evidenceStatus, 'EVIDENCE_INSUFFICIENT');
    const result = validateElectronObservationEvidence(evidence, expected);
    assert.equal(result.evidence.payload.evidenceStatus, 'EVIDENCE_INSUFFICIENT');
    assert.equal(result.processTree, 'UNKNOWN');
    assert.equal(result.cleanupAuthorized, false);
  }
});

test('consumer handles producer-generated completed error, signal, watchdog and parent-request captures', () => {
  for (const action of [
    (f) => { f.child.emit('error', new Error()); f.child.stdout.emit('end');
      f.child.stderr.emit('end'); f.child.emit('close', -2, null); },
    (f) => { f.child.emit('spawn'); end(f.child, null, 'SIGTERM'); },
    (f, s) => { f.child.emit('spawn'); s.watchdog(); end(f.child); },
    (f, s) => { s.parentTerminationRequested(); f.child.emit('spawn'); end(f.child); },
  ]) {
    const f = fixture(), s = f.attach(), expected = expectedBinding(f);
    action(f, s);
    assert.equal(s.snapshot().payload.evidenceStatus, 'CAPTURED_ADAPTER_EVIDENCE');
    assert.equal(validateElectronObservationEvidence(s.snapshot(), expected).executionAuthorized, false);
  }
});

test('consumer rejects accessor, sparse, oversized and non-data inputs without invoking getters', () => {
  const { evidence, expected } = completed();
  let reads = 0;
  const accessor = { ...evidence };
  Object.defineProperty(accessor, 'payload', {
    enumerable: true, get() { reads++; throw new Error('getter-secret'); },
  });
  for (const input of [null, 'secret', accessor, [], { ...evidence, extra: true }])
    assert.throws(() => validateElectronObservationEvidence(input, expected),
      { message: 'INVALID_ELECTRON_OBSERVATION_EVIDENCE' });
  assert.equal(reads, 0);
  const sparse = clone(evidence);
  delete sparse.payload.journal[1];
  assert.throws(() => validateElectronObservationEvidence(sparse, expected), /INVALID_ELECTRON/u);
  const oversized = clone(evidence);
  oversized.payload.journal = Array.from({ length: 129 }, () => evidence.payload.journal[0]);
  assert.throws(() => validateElectronObservationEvidence(oversized, expected), /INVALID_ELECTRON/u);
  assert.throws(() => validateElectronObservationEvidence(evidence, {}),
    /INVALID_ELECTRON/u);
  const huge = clone(evidence);
  huge.payload.observation.exit.code = 1e30;
  assert.throws(() => validateElectronObservationEvidence(huge, expected),
    { message: 'INVALID_ELECTRON_OBSERVATION_EVIDENCE' });
});
