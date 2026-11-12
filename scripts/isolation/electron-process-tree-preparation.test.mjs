import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeProcessTreeEvidence } from './electron-process-tree-preparation.mjs';

const report = (overrides = {}) => ({
  runId: 'tree-run', rootPid: 10,
  rootIdentity: { pid: 10, parentPid: 9, creationIdentity: 'creation:1' },
  descendants: [], identitySource: 'SUPPLIED_ADAPTER',
  descendantSource: 'SUPPLIED_ADAPTER', stopObservation: 'STOPPED', ...overrides,
});

function assertUnverified(result) {
  assert.equal(result.identityStatus, 'UNKNOWN');
  assert.equal(result.descendantStatus, 'UNKNOWN');
  assert.equal(result.processTree, 'UNKNOWN');
  assert.equal(result.externalStop, 'EVIDENCE_INSUFFICIENT');
  assert.equal(result.executionAuthorized, false);
  assert.equal(result.terminationAuthorized, false);
  assert.equal(result.cleanupAuthorized, false);
}

test('supplied identity and stop claims remain unknown', () => {
  const result = normalizeProcessTreeEvidence(report(), 'tree-run');
  assert.equal(result.processTree, 'UNKNOWN');
  assert.equal(result.externalStop, 'EVIDENCE_INSUFFICIENT');
  assert.equal(result.terminationAuthorized, false);
});

test('independent status is not synthesized without both independent sources', () => {
  const result = normalizeProcessTreeEvidence(report({
    identitySource: 'INDEPENDENT_OS_QUERY', descendantSource: 'SUPPLIED_ADAPTER',
  }), 'tree-run');
  assert.equal(result.identityStatus, 'UNKNOWN');
  assert.equal(result.descendantStatus, 'UNKNOWN');
  assert.equal(result.processTree, 'UNKNOWN');
});

test('missing root identity cannot establish independent stop evidence', () => {
  assertUnverified(normalizeProcessTreeEvidence(report({
    rootIdentity: null, identitySource: 'INDEPENDENT_OS_QUERY',
    descendantSource: 'INDEPENDENT_OS_QUERY',
  }), 'tree-run'));
});

for (const identitySource of ['NONE', 'SUPPLIED_ADAPTER', 'INDEPENDENT_OS_QUERY']) {
  for (const descendantSource of ['NONE', 'SUPPLIED_ADAPTER', 'INDEPENDENT_OS_QUERY']) {
    test(`source labels are not authentication: ${identitySource}/${descendantSource}`, () => {
      assertUnverified(normalizeProcessTreeEvidence(report({
        identitySource, descendantSource,
      }), 'tree-run'));
    });
  }
}

test('mismatched or self-parented root identity is refused', () => {
  for (const rootIdentity of [
    { pid: 999, parentPid: 9, creationIdentity: 'creation:1' },
    { pid: 10, parentPid: 10, creationIdentity: 'creation:1' },
  ]) {
    assert.throws(() => normalizeProcessTreeEvidence(report({
      rootIdentity, identitySource: 'INDEPENDENT_OS_QUERY',
      descendantSource: 'INDEPENDENT_OS_QUERY',
    }), 'tree-run'), /INVALID_PROCESS_TREE_EVIDENCE/);
  }
});

const child = (pid, parentPid) => ({ pid, parentPid, creationIdentity: `creation:${pid}` });

test('duplicate, root-reusing, disconnected and cyclic descendants are refused', () => {
  for (const descendants of [
    [child(11, 10), child(11, 10)],
    [child(10, 9)],
    [child(11, 11)],
    [child(11, 999)],
    [child(11, 12), child(12, 11)],
    [child(9, 10)],
  ]) {
    assert.throws(() => normalizeProcessTreeEvidence(report({ descendants }), 'tree-run'),
      /INVALID_PROCESS_TREE_EVIDENCE/);
  }
  assert.throws(() => normalizeProcessTreeEvidence(report({
    rootIdentity: null, descendants: [child(11, 10)],
  }), 'tree-run'), /INVALID_PROCESS_TREE_EVIDENCE/);
});

test('valid unordered descendants still cannot establish independently observed stop', () => {
  assertUnverified(normalizeProcessTreeEvidence(report({
    descendants: [child(12, 11), child(11, 10)],
    identitySource: 'INDEPENDENT_OS_QUERY', descendantSource: 'INDEPENDENT_OS_QUERY',
  }), 'tree-run'));
});

for (const stopObservation of ['NOT_OBSERVED', 'STOPPED', 'REMAINS', 'UNKNOWN']) {
  test(`stop claim ${stopObservation} cannot grant authority`, () => {
    assertUnverified(normalizeProcessTreeEvidence(report({ stopObservation }), 'tree-run'));
  });
}

test('oversized descendant reports and forged authorization fields are refused', () => {
  for (const overrides of [
    { descendants: Array.from({ length: 4097 }, (_, i) => child(11 + i, 10)) },
    { cleanupAuthorized: true },
    { identitySource: 'TRUST_ME' },
  ]) {
    assert.throws(() => normalizeProcessTreeEvidence(report(overrides), 'tree-run'),
      /INVALID_PROCESS_TREE_EVIDENCE/);
  }
});

test('invalid run, identity, descendant, and stop data are refused', () => {
  for (const overrides of [
    { runId: 'other' }, { rootPid: 0 }, { rootIdentity: { pid: 1 } },
    { descendants: [{ pid: 1, parentPid: 2, creationIdentity: '' }] },
    { stopObservation: 'CLAIMED' },
  ]) {
    assert.throws(() => normalizeProcessTreeEvidence(report(overrides), 'tree-run'),
      /INVALID_PROCESS_TREE_EVIDENCE/);
  }
});
