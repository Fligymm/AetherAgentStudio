import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Buffer } from 'node:buffer';
import { observeElectronProcess } from './electron-process-observer.mjs';

const fixture = (identity = null) => {
  const child = new EventEmitter();
  child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.pid = 10;
  child.kill = () => { throw new Error('must never terminate'); };
  const observer = observeElectronProcess(child, { runId: 'test', identity });
  return { child, observer };
};
const finish = (child, code = 0, signal = null) => {
  child.emit('spawn');
  child.emit('exit', code, signal);
  child.emit('close', code, signal);
};

test('natural, nonzero and signal exits remain separate from tree-stop proof', () => {
  for (const [code, signal, classification] of [
    [0, null, 'NATURAL_EXIT'], [1, null, 'ABNORMAL_EXIT'], [null, 'SIGTERM', 'ABNORMAL_EXIT'],
  ]) {
    const { child, observer } = fixture();
    finish(child, code, signal);
    const result = observer.snapshot();
    assert.equal(result.classification, classification);
    assert.equal(result.processTree, 'UNKNOWN');
    assert.equal(result.externalStop, 'EVIDENCE_INSUFFICIENT');
    assert.equal(result.cleanupAuthorized, false);
    assert.deepEqual(result.exit, { code, signal });
  }
});

test('spawn failure, watchdog and parent requests have distinct classifications', () => {
  const { child, observer } = fixture();
  child.emit('error', new Error('secret must not be retained'));
  child.emit('close', -2, null);
  assert.equal(observer.snapshot().classification, 'SPAWN_FAILURE');
  assert.equal(JSON.stringify(observer.snapshot()).includes('secret'), false);
  for (const [method, expected] of [['watchdog', 'TIMEOUT'],
    ['parentTerminationRequested', 'PARENT_TERMINATION']]) {
    const f = fixture();
    f.observer[method]();
    finish(f.child);
    assert.equal(f.observer.snapshot().classification, expected);
    assert.equal(f.observer.snapshot().externalStop, 'EVIDENCE_INSUFFICIENT');
  }
});

test('missing, reversed, mismatched, duplicate and invalid events are insufficient', () => {
  for (const emit of [
    () => {},
    (c) => { c.emit('spawn'); c.emit('exit', 0, null); },
    (c) => { c.emit('close', 0, null); c.emit('exit', 0, null); },
    (c) => { finish(c); c.emit('close', 0, null); },
    (c) => { c.emit('spawn'); c.emit('exit', 0, null); c.emit('close', 1, null); },
    (c) => { finish(c, {}, null); },
    (c) => { finish(c, 1e30, null); },
    (c) => { finish(c); c.emit('error', new Error()); },
    (c) => { c.emit('spawn'); c.emit('spawn'); c.emit('exit', 0, null); c.emit('close', 0, null); },
    (c) => { c.emit('spawn'); c.emit('exit', 0, null); c.emit('exit', 0, null); c.emit('close', 0, null); },
  ]) {
    const f = fixture(); emit(f.child);
    assert.equal(f.observer.snapshot().classification, 'EVIDENCE_INSUFFICIENT');
  }
});

test('chunked streams, partial lines and self-reported DRAINED never prove stop', () => {
  const f = fixture();
  f.child.stdout.emit('data', Buffer.from('DRA'));
  f.child.stdout.emit('data', Buffer.from('INED\r\nDRAINED\nSTOP'));
  f.child.stdout.emit('end');
  finish(f.child);
  const result = f.observer.snapshot();
  assert.equal(result.streamSummary.stdout.protocolClaims.DRAINED, 2);
  assert.equal(result.streamSummary.stdout.protocolClaims.STOPPED, 0);
  assert.equal(result.streamSummary.stdout.partialLine, true);
  assert.equal(result.externalStop, 'EVIDENCE_INSUFFICIENT');
});

test('split UTF-8, duplicate end and missing stream are handled conservatively', () => {
  const f = fixture(), data = Buffer.from('\u4e2d\nDRAINED\n');
  f.child.stdout.emit('data', data.subarray(0, 1));
  f.child.stdout.emit('data', data.subarray(1));
  f.child.stdout.emit('end');
  finish(f.child);
  assert.equal(f.observer.snapshot().streamSummary.stdout.lines, 2);
  assert.equal(f.observer.snapshot().streamSummary.stdout.protocolClaims.DRAINED, 1);
  f.child.stdout.emit('end');
  assert.equal(f.observer.snapshot().classification, 'EVIDENCE_INSUFFICIENT');
  const child = new EventEmitter();
  const observer = observeElectronProcess(child, { runId: 'missing-stream' });
  assert.equal(observer.snapshot().classification, 'EVIDENCE_INSUFFICIENT');
});

test('stream, event limits and stream errors are bounded and conservative', () => {
  for (const emit of [
    (c) => c.stdout.emit('data', 'x'.repeat(4097)),
    (c) => c.stderr.emit('data', Buffer.alloc(65537)),
    (c) => { for (let i = 0; i < 100; i++) c.stdout.emit('data', 'a\n'.repeat(1024)); },
    (c) => { for (let i = 0; i < 200; i++) c.emit('spawn'); },
    (c) => c.stderr.emit('error', new Error('private')),
    (c) => { c.stdout.emit('end'); c.stdout.emit('data', 'late'); },
  ]) {
    const f = fixture(); emit(f.child); finish(f.child);
    const result = f.observer.snapshot();
    assert.equal(result.classification, 'EVIDENCE_INSUFFICIENT');
    assert.ok(result.events.length <= 128);
    assert.ok(result.streamSummary.stdout.bytes <= 65536);
  }
});

test('PID must match supplied creation identity and still cannot establish tree stop', () => {
  const identity = { pid: 10, parentPid: 9, creationIdentity: 'creation:123' };
  const f = fixture(identity); finish(f.child);
  assert.equal(f.observer.snapshot().processTree, 'UNKNOWN');
  assert.deepEqual(f.observer.snapshot().identity, identity);
  const g = fixture({ ...identity, pid: 11 }); finish(g.child);
  assert.equal(g.observer.snapshot().classification, 'EVIDENCE_INSUFFICIENT');
  assert.throws(() => fixture({ pid: 10 }), /IDENTITY/u);
  f.observer.dispose();
  assert.equal(f.child.listenerCount('spawn'), 0);
});
