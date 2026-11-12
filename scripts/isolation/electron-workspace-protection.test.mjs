import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateWorkspaceProtection } from './electron-workspace-protection.mjs';

const input = (overrides = {}) => ({
  baselineDigest: 'a'.repeat(64), currentDigest: 'a'.repeat(64),
  protectedBaselineDigest: 'b'.repeat(64), protectedCurrentDigest: 'b'.repeat(64),
  projectChanged: false, protectedChanged: false, ...overrides,
});

test('unchanged workspace passes comparison without granting build or execution', () => {
  const result = evaluateWorkspaceProtection(input());
  assert.equal(result.status, 'MATCHED');
  assert.equal(result.buildAuthorized, false);
  assert.equal(result.executionAuthorized, false);
  assert.equal(result.restorePerformed, false);
});

test('project or protected changes refuse continuation without restoration', () => {
  for (const overrides of [
    { projectChanged: true },
    { protectedChanged: true },
    { currentDigest: 'c'.repeat(64) },
    { protectedCurrentDigest: 'c'.repeat(64) },
  ]) {
    const result = evaluateWorkspaceProtection(input(overrides));
    assert.equal(result.status, 'REFUSED');
    assert.equal(result.buildAuthorized, false);
    assert.equal(result.executionAuthorized, false);
    assert.equal(result.restorePerformed, false);
  }
});

test('caller cannot add an approval field to a digest comparison', () => {
  for (const extra of [{ buildAuthorized: true }, { approved: true }]) {
    assert.throws(() => evaluateWorkspaceProtection(input(extra)),
      /INVALID_WORKSPACE_PROTECTION_INPUT/);
  }
});

test('malformed digests and flags are rejected', () => {
  assert.throws(() => evaluateWorkspaceProtection(input({ baselineDigest: 'short' })),
    /INVALID_WORKSPACE_PROTECTION_INPUT/);
  assert.throws(() => evaluateWorkspaceProtection(input({ projectChanged: 'false' })),
    /INVALID_WORKSPACE_PROTECTION_INPUT/);
});
