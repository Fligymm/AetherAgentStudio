import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import {
  APPROVAL_BINDING_VERSION, approvalBindingV2Digest, approvalBindingV2ForIdentity,
} from '../src/electron/main/tools/approval-binding-v2';
import { POLICY_VERSION, type TrustedIdentity } from '../src/electron/main/tools/trusted-context';

function identity(overrides: Partial<TrustedIdentity> = {}): TrustedIdentity {
  return {
    subjectId: 'agent:test', actor: 'internal', permissions: ['workspace:read'],
    approvalTools: [], approvalRisks: [], id: randomUUID(), policyVersion: POLICY_VERSION,
    expiresAt: Date.now() + 60_000, ...overrides,
  };
}

function base() {
  return { agentId: randomUUID(), runId: randomUUID(), toolId: 'workspace.list',
    inputDigest: 'a'.repeat(64), scope: 'call' as const };
}

describe('approval binding v2 scaffolding', () => {
  it('is deterministic and stable across capability token id/expiry', () => {
    const input = base();
    const first = approvalBindingV2ForIdentity(identity(), input);
    const second = approvalBindingV2ForIdentity(identity({ id: randomUUID(),
      expiresAt: Date.now() + 1_000 }), input);
    expect(first).toBe(second);
    expect(first).toMatch(/^[a-f0-9]{64}$/u);
    expect(APPROVAL_BINDING_VERSION).toBe('approval-binding-v2');
  });

  it('binds agent, run, tool, input, scope and permissions', () => {
    const input = base();
    const digest = approvalBindingV2Digest({
      identity: { subjectId: 'agent:test', actor: 'internal',
        permissions: ['workspace:read'], policyVersion: POLICY_VERSION }, ...input,
    });
    expect(approvalBindingV2Digest({
      identity: { subjectId: 'agent:test', actor: 'internal',
        permissions: ['workspace:write'], policyVersion: POLICY_VERSION }, ...input,
    })).not.toBe(digest);
    expect(approvalBindingV2Digest({
      identity: { subjectId: 'agent:other', actor: 'internal',
        permissions: ['workspace:read'], policyVersion: POLICY_VERSION }, ...input,
    })).not.toBe(digest);
    expect(approvalBindingV2Digest({
      identity: { subjectId: 'agent:test', actor: 'internal',
        permissions: ['workspace:read'], policyVersion: POLICY_VERSION },
      ...input, runId: randomUUID(),
    })).not.toBe(digest);
    expect(approvalBindingV2Digest({
      identity: { subjectId: 'agent:test', actor: 'internal',
        permissions: ['workspace:read'], policyVersion: POLICY_VERSION },
      ...input, toolId: 'workspace.stat',
    })).not.toBe(digest);
    expect(approvalBindingV2Digest({
      identity: { subjectId: 'agent:test', actor: 'internal',
        permissions: ['workspace:read'], policyVersion: POLICY_VERSION },
      ...input, inputDigest: 'b'.repeat(64),
    })).not.toBe(digest);
    expect(approvalBindingV2Digest({
      identity: { subjectId: 'agent:test', actor: 'internal',
        permissions: ['workspace:read'], policyVersion: POLICY_VERSION },
      ...input, scope: 'run', maxCalls: 3,
    })).not.toBe(digest);
  });

  it('rejects malformed binding input', () => {
    expect(() => approvalBindingV2Digest({
      identity: { subjectId: 'agent:test', actor: 'internal',
        permissions: ['workspace:read'], policyVersion: POLICY_VERSION },
      ...base(), agentId: 'not-a-uuid',
    })).toThrow();
    expect(() => approvalBindingV2Digest({
      identity: { subjectId: 'agent:test', actor: 'internal',
        permissions: ['workspace:read'], policyVersion: POLICY_VERSION },
      ...base(), inputDigest: 'short',
    })).toThrow();
  });
});