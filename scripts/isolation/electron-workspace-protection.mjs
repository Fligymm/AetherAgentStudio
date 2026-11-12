import { canonical } from './infrastructure.mjs';

const fail = () => { throw new Error('INVALID_WORKSPACE_PROTECTION_INPUT'); };
const keys = (value, names) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).sort().join(',') !== names.slice().sort().join(',')) fail();
};
const digest = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value);

// Read-only gate. It never restores, stages, writes, or cleans workspace files.
export function evaluateWorkspaceProtection(input) {
  try {
    keys(input, ['baselineDigest', 'currentDigest', 'protectedBaselineDigest',
      'protectedCurrentDigest', 'projectChanged', 'protectedChanged']);
    for (const name of ['baselineDigest', 'currentDigest', 'protectedBaselineDigest',
      'protectedCurrentDigest']) if (!digest(input[name])) fail();
    if (typeof input.projectChanged !== 'boolean' || typeof input.protectedChanged !== 'boolean')
      fail();
    const matched = input.baselineDigest === input.currentDigest
      && input.protectedBaselineDigest === input.protectedCurrentDigest
      && !input.projectChanged && !input.protectedChanged;
    return {
      schema: 'aas-electron-workspace-protection/1',
      status: matched ? 'MATCHED' : 'REFUSED',
      reason: matched ? 'BASELINE_UNCHANGED' : 'WORKSPACE_CHANGED',
      projectReadOnly: true,
      restorePerformed: false,
      cleanupPerformed: false,
      buildAuthorized: false,
      executionAuthorized: false,
      evidence: {
        baselineDigest: input.baselineDigest,
        currentDigest: input.currentDigest,
        protectedBaselineDigest: input.protectedBaselineDigest,
        protectedCurrentDigest: input.protectedCurrentDigest,
      },
      limitations: ['digest-comparison-only', 'no-restore', 'no-filesystem-mutation'],
    };
  } catch { fail(); }
}

export function detachedWorkspaceProtection(value) {
  try { return JSON.parse(canonical(value)); } catch { fail(); }
}
