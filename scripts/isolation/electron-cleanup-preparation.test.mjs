import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareElectronCleanupDecision } from './electron-cleanup-preparation.mjs';

const input = (overrides = {}) => ({
  runId: 'cleanup-run', ownership: 'OWNED', scene: 'TERMINAL',
  processTree: 'UNKNOWN', externalStop: 'EVIDENCE_INSUFFICIENT',
  evidence: 'VALIDATED', ...overrides,
});

test('unknown process state retains the scene and never authorizes cleanup', () => {
  const result = prepareElectronCleanupDecision(input());
  assert.equal(result.decision, 'NOT_AUTHORIZED');
  assert.equal(result.reason, 'RETAIN_SCENE');
  assert.equal(result.cleanupAuthorized, false);
  assert.equal(result.deletePerformed, false);
});

test('even complete-looking evidence requires separate authorization', () => {
  const result = prepareElectronCleanupDecision(input({
    processTree: 'STOPPED', externalStop: 'OBSERVED_INDEPENDENTLY',
  }));
  assert.equal(result.reason, 'REQUIRES_SEPARATE_HUMAN_AUTHORIZATION');
  assert.equal(result.cleanupAuthorized, false);
});

test('unowned, nonterminal, degraded, and malformed inputs are conservative', () => {
  for (const overrides of [
    { ownership: 'UNOWNED' }, { scene: 'NONTERMINAL' }, { evidence: 'DEGRADED' },
    { runId: 'other' }, { processTree: 'CLAIMED' },
  ]) {
    if (overrides.processTree === 'CLAIMED') {
      assert.throws(() => prepareElectronCleanupDecision(input(overrides)),
        /INVALID_CLEANUP_DECISION_INPUT/);
    } else {
      assert.equal(prepareElectronCleanupDecision(input(overrides)).decision, 'NOT_AUTHORIZED');
    }
  }
});
