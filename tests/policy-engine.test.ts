import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { PolicyEngine, requestHash } from '../src/electron/main/tools/policy-engine';
import { ToolRegistry } from '../src/electron/main/tools/tool-registry';
import { authority, context } from './helpers/tool-authority';
import {
  BUILTIN_POLICY_ID, resolvePolicyReference,
} from '../src/electron/main/tools/policy-catalog';

const inputSchema = z.strictObject({ value: z.string().min(1).max(20) });
function setup(overrides: Record<string, unknown> = {}) {
  const registry = new ToolRegistry();
  const execute = vi.fn((input: { value: string }) => input.value);
  registry.register({
    id: 'echo', name: 'Echo', description: 'Safe echo', inputSchema,
    outputSchema: z.string(), projectOutput: (value: unknown) => value,
    riskLevel: 'low', requiredPermissions: [], requiresApproval: false, enabled: true,
    kind: 'sync', run: execute,
    lifecycleReview: { tasks: 'None', owner: 'Policy test', rejection: 'No promises',
      cancellation: 'Not supported', cleanup: 'None', evidence: 'Pure echo fixture; never runs during evaluate' },
    ...overrides,
  } as never);
  return { engine: new PolicyEngine(registry, authority), execute };
}

describe('PolicyEngine', () => {
  it('never treats catalog metadata or a known policy ID as an authorization context', () => {
    const { engine, execute } = setup();
    for (const attemptedContext of [
      BUILTIN_POLICY_ID, resolvePolicyReference(BUILTIN_POLICY_ID),
      { policyId: BUILTIN_POLICY_ID, permissions: ['all'], approved: true },
    ]) {
      expect(engine.evaluate('echo', { value: 'ok' }, attemptedContext))
        .toMatchObject({ decision: 'invalid', reason: 'INVALID_REQUEST' });
    }
    expect(execute).not.toHaveBeenCalled();
    expect(setup({ requiredPermissions: ['clipboard:write'] }).engine
      .evaluate('echo', { value: 'ok' }, context).reason).toBe('MISSING_PERMISSION');
    expect(setup({ riskLevel: 'high' }).engine
      .evaluate('echo', { value: 'ok' }, context).reason).toBe('HIGH_RISK_DENIED');
  });

  it('allows validated low-risk input and returns parsed data', () => {
    const { engine } = setup();
    expect(engine.evaluate('echo', { value: 'ok' }, context)).toMatchObject({
      decision: 'allow', input: { value: 'ok' },
    });
  });

  it('denies unknown tools, invalid context and invalid parameters', () => {
    const { engine } = setup();
    expect(engine.evaluate('missing', {}, context).decision).toBe('invalid');
    expect(engine.evaluate('echo', {}, context)).toMatchObject({ decision: 'invalid', reason: 'INVALID_PARAMETERS' });
    expect(engine.evaluate('echo', { value: 'ok' }, { actor: 'agent' })).toMatchObject({
      decision: 'invalid', reason: 'INVALID_REQUEST',
    });
  });

  it('requires permissions and fails closed for high or critical risk', () => {
    const permissioned = setup({ requiredPermissions: ['clipboard:write'] });
    expect(permissioned.engine.evaluate('echo', { value: 'ok' }, context).reason).toBe('MISSING_PERMISSION');
    const high = setup({ riskLevel: 'high' });
    expect(high.engine.evaluate('echo', { value: 'ok' }, context).reason).toBe('HIGH_RISK_DENIED');
    const critical = setup({ riskLevel: 'critical', requiresApproval: true });
    expect(critical.engine.evaluate('echo', { value: 'ok' }, context).reason)
      .toBe('HIGH_RISK_DENIED');
  });

  it('requires approval but never accepts caller-supplied grants', () => {
    const { engine } = setup({ requiresApproval: true });
    const input = { value: 'ok' };
    expect(engine.evaluate('echo', input, context)).toMatchObject({
      decision: 'require_approval', approvalStatus: 'pending',
    });
    const approval = {
      approvalId: 'approval-1', toolId: 'echo', requestHash: requestHash('echo', input),
      status: 'approved' as const,
    };
    expect(engine.evaluate('echo', input, { ...context, approvals: [approval] })).toMatchObject({
      decision: 'invalid', approvalStatus: 'invalid',
    });
    expect(engine.evaluate('echo', input, {
      ...context, approvals: [{ ...approval, requestHash: requestHash('echo', { value: 'other' }) }],
    }).decision).toBe('invalid');
  });

  it('rejects expired, pending and malformed approval states', () => {
    const { engine } = setup({ requiresApproval: true });
    const base = { approvalId: 'a', toolId: 'echo', requestHash: requestHash('echo', { value: 'ok' }) };
    for (const status of ['pending', 'denied', 'expired'] as const) {
      expect(engine.evaluate('echo', { value: 'ok' }, {
        ...context, approvals: [{ ...base, status }],
      }).decision).toBe('invalid');
    }
    expect(engine.evaluate('echo', { value: 'ok' }, {
      ...context, approvals: [{ ...base, status: 'approved', expiresAt: 'invalid' }],
    }).decision).toBe('invalid');
  });
});
