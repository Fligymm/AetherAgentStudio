import { test } from 'node:test';
import assert from 'node:assert/strict';
import process from 'node:process';
import {
  captureWindowsProcessSnapshot, descendantsOf, evaluateStopEvidence, identityOf,
  parseWindowsProcessSnapshot,
} from './electron-windows-process-observer.mjs';

const p = (pid, parentPid, creationTime = '2026-11-14T01:00:00.0000000Z', name = 'electron.exe') =>
  ({ pid, parentPid, creationTime, name });

test('parses array and single-object WMI output with stable identity text', () => {
  const array = parseWindowsProcessSnapshot(JSON.stringify([p(4, 0), p(10, 4)]));
  assert.deepEqual(array.map((item) => item.pid), [4, 10]);
  const single = parseWindowsProcessSnapshot(JSON.stringify(p(7, 1)));
  assert.equal(single.length, 1);
  assert.equal(identityOf(single[0]), '7:2026-11-14T01:00:00.0000000Z');
});

test('rejects malformed snapshots and duplicate PIDs', () => {
  for (const input of ['', '[]x', '{}', JSON.stringify([{ pid: 1, parentPid: 0 }]),
    JSON.stringify([p(1, 0), p(1, 0)]), JSON.stringify([p(1, 0, 'not-a-date')]),
    JSON.stringify([p(1, 0, undefined, '\u0000bad')])])
    assert.throws(() => parseWindowsProcessSnapshot(input));
  assert.throws(() => parseWindowsProcessSnapshot(JSON.stringify([{ pid: 1, parentPid: 0, creationTime: null, name: 'a.exe', extra: 1 }])));
});

test('enumerates grandchildren and refuses missing roots and cycles', () => {
  const processes = [p(10, 4), p(20, 10), p(30, 10), p(40, 20)];
  const tree = descendantsOf(processes, 10);
  assert.equal(tree.root.pid, 10);
  assert.deepEqual(tree.descendants.map((item) => item.pid).sort((a, b) => a - b), [20, 30, 40]);
  assert.throws(() => descendantsOf(processes, 99), /ROOT_PROCESS_NOT_OBSERVED/u);
  const cycle = [p(10, 20), p(20, 30), p(30, 10)];
  assert.throws(() => descendantsOf(cycle, 10), /PROCESS_TREE_CYCLE_OR_DUPLICATE/u);
});

test('does not treat a pre-existing process under a reused PID as a descendant', () => {
  const processes = [
    p(10, 4, '2026-11-14T01:00:00.0000000Z'),
    p(99, 10, '2026-11-14T00:30:00.0000000Z', 'stale.exe'),
    p(100, 99, '2026-11-14T00:31:00.0000000Z', 'stale-child.exe'),
    p(20, 10, '2026-11-14T01:01:00.0000000Z'),
  ];
  const tree = descendantsOf(processes, 10);
  assert.deepEqual(tree.descendants.map((item) => item.pid), [20]);
  const stopped = evaluateStopEvidence({
    before: processes, after: [p(99, 10, '2026-11-14T00:30:00.0000000Z', 'stale.exe')],
    rootPid: 10, rootExitObserved: true,
  });
  assert.equal(stopped.classification, 'STOPPED');
  assert.deepEqual(stopped.remaining, []);
});

test('proves stop only when root and every descendant identity are absent', () => {
  const before = [p(10, 4), p(20, 10), p(30, 20)];
  const stopped = evaluateStopEvidence({
    before, after: [p(4, 0), p(99, 4, '2026-11-14T02:00:00.0000000Z')],
    rootPid: 10, rootExitObserved: true,
  });
  assert.equal(stopped.classification, 'STOPPED');
  assert.equal(stopped.remaining.length, 0);
  assert.equal(stopped.root.identity, '10:2026-11-14T01:00:00.0000000Z');
  assert.deepEqual(stopped.descendants.map((item) => item.identity),
    ['20:2026-11-14T01:00:00.0000000Z', '30:2026-11-14T01:00:00.0000000Z']);

  const childLeft = evaluateStopEvidence({
    before, after: [p(30, 20)], rootPid: 10, rootExitObserved: true,
  });
  assert.equal(childLeft.classification, 'DESCENDANTS_REMAIN');
  assert.deepEqual(childLeft.remaining, [identityOf(before[2])]);

  const rootLeft = evaluateStopEvidence({
    before, after: [p(10, 4)], rootPid: 10, rootExitObserved: true,
  });
  assert.equal(rootLeft.classification, 'ROOT_REMAINS');
});

test('does not confuse a reused PID with the original process', () => {
  const before = [p(10, 4, '2026-11-14T01:00:00.0000000Z')];
  const after = [p(10, 4, '2026-11-14T03:00:00.0000000Z')];
  const result = evaluateStopEvidence({ before, after, rootPid: 10, rootExitObserved: true });
  assert.equal(result.classification, 'STOPPED');
  assert.equal(result.remaining.length, 0);
});

test('termination and unobserved exit never become natural stop proof', () => {
  const before = [p(10, 4), p(20, 10)];
  const terminated = evaluateStopEvidence({
    before, after: [], rootPid: 10, terminationRequested: true,
  });
  assert.equal(terminated.classification, 'TERMINATED_ABSENT');
  const unobserved = evaluateStopEvidence({ before, after: [], rootPid: 10 });
  assert.equal(unobserved.classification, 'ABSENT_EXIT_UNOBSERVED');
});

test('unknown creation time and malformed flags stay UNKNOWN or refuse', () => {
  const before = [p(10, 4, null)];
  assert.equal(evaluateStopEvidence({ before, after: [], rootPid: 10, rootExitObserved: true })
    .classification, 'UNKNOWN');
  assert.throws(() => evaluateStopEvidence({ before, after: [], rootPid: 10, terminationRequested: 'yes' }));
  assert.throws(() => evaluateStopEvidence({ before, after: null, rootPid: 10 }));
});

test('real Windows query adapter is injectable and never terminates', () => {
  const snapshot = captureWindowsProcessSnapshot({ run: (script) => {
    assert.match(script, /Win32_Process/u);
    return JSON.stringify([{ pid: process.pid, parentPid: 0, name: 'node.exe',
      creationTime: '2026-11-14T01:00:00.0000000Z' }]);
  } });
  assert.equal(snapshot.schema, 'aas-windows-processes/1');
  assert.equal(snapshot.processes[0].pid, process.pid);
  assert.equal(typeof snapshot.capturedAt, 'string');
  assert.throws(() => captureWindowsProcessSnapshot({ run: () => '' }));
});