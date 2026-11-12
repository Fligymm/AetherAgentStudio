import { canonical } from './infrastructure.mjs';

const fail = () => { throw new Error('INVALID_CLEANUP_DECISION_INPUT'); };
const keys = (value, names) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).sort().join(',') !== names.slice().sort().join(',')) fail();
};
const runId = (value) => typeof value === 'string' && /^[a-zA-Z0-9-]{1,80}$/u.test(value);

// Decision preparation only. It never deletes, adopts, or writes a run scene.
export function prepareElectronCleanupDecision(input) {
  try {
    keys(input, ['runId', 'ownership', 'scene', 'processTree', 'externalStop', 'evidence']);
    if (!runId(input.runId)
      || !['OWNED', 'UNOWNED', 'UNKNOWN'].includes(input.ownership)
      || !['TERMINAL', 'NONTERMINAL', 'CORRUPT', 'UNKNOWN'].includes(input.scene)
      || !['STOPPED', 'UNKNOWN', 'REMAINS'].includes(input.processTree)
      || !['OBSERVED_INDEPENDENTLY', 'EVIDENCE_INSUFFICIENT'].includes(input.externalStop)
      || !['VALIDATED', 'DEGRADED', 'MISSING'].includes(input.evidence)) fail();
    const sufficient = input.ownership === 'OWNED' && input.scene === 'TERMINAL'
      && input.processTree === 'STOPPED'
      && input.externalStop === 'OBSERVED_INDEPENDENTLY' && input.evidence === 'VALIDATED';
    return {
      schema: 'aas-electron-cleanup-decision/1',
      runId: input.runId,
      decision: 'NOT_AUTHORIZED',
      reason: sufficient ? 'REQUIRES_SEPARATE_HUMAN_AUTHORIZATION' : 'RETAIN_SCENE',
      ownership: input.ownership,
      processTree: input.processTree,
      externalStop: input.externalStop,
      cleanupAuthorized: false,
      deletePerformed: false,
      limitations: ['decision-only', 'no-history-adoption', 'no-directory-scan',
        'no-filesystem-mutation'],
    };
  } catch { fail(); }
}

export function detachedCleanupDecision(value) {
  try { return JSON.parse(canonical(value)); } catch { fail(); }
}
