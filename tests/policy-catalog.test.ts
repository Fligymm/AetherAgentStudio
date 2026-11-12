import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  BUILTIN_POLICY_ID, listPolicyReferences, policyReferenceExists, resolvePolicyReference,
} from '../src/electron/main/tools/policy-catalog';
import { POLICY_VERSION } from '../src/electron/main/tools/trusted-context';

describe('code-owned policy reference catalog', () => {
  it('recognizes the explicitly versioned built-in reference', () => {
    expect(resolvePolicyReference(BUILTIN_POLICY_ID)).toEqual({
      id: BUILTIN_POLICY_ID, name: 'Trusted tools v2', engineVersion: POLICY_VERSION,
    });
    expect(resolvePolicyReference(BUILTIN_POLICY_ID.toUpperCase())?.id).toBe(BUILTIN_POLICY_ID);
    expect(policyReferenceExists(BUILTIN_POLICY_ID)).toBe(true);
  });

  it('rejects unknown IDs, malformed strings and attempted grants', () => {
    for (const value of [randomUUID(), '', 'bad', ` ${BUILTIN_POLICY_ID}`,
      'x'.repeat(100000), null, undefined, 1, [],
      { id: BUILTIN_POLICY_ID, permissions: ['all'] }]) {
      expect(resolvePolicyReference(value)).toBeUndefined();
      expect(policyReferenceExists(value)).toBe(false);
    }
  });

  it('does not inspect live-object properties or serialization hooks', () => {
    const read = vi.fn(() => { throw new Error('PRIVATE'); });
    const object = Object.defineProperty({ toJSON: read }, 'id', { get: read });
    expect(policyReferenceExists(object)).toBe(false);
    expect(read).not.toHaveBeenCalled();
  });

  it('returns frozen bounded metadata without permissions or registration capability', () => {
    const listed = listPolicyReferences();
    expect(listed).toHaveLength(1);
    expect(Object.isFrozen(listed)).toBe(true);
    expect(Object.isFrozen(listed[0])).toBe(true);
    expect(Object.keys(listed[0]).sort()).toEqual(['engineVersion', 'id', 'name']);
    expect(Reflect.set(listed[0], 'engineVersion', 'other')).toBe(false);
    expect(Reflect.set(listed[0], 'id', randomUUID())).toBe(false);
    expect(Reflect.set(listed, '1', { id: randomUUID() })).toBe(false);
    expect(policyReferenceExists(BUILTIN_POLICY_ID)).toBe(true);
  });

  it('fails closed when a future engine version no longer supports the fixed reference', async () => {
    vi.resetModules();
    vi.doMock('../src/electron/main/tools/trusted-context', () => ({
      POLICY_VERSION: 'trusted-tools-future',
    }));
    try {
      const future = await import('../src/electron/main/tools/policy-catalog');
      expect(future.resolvePolicyReference(BUILTIN_POLICY_ID)).toBeUndefined();
      expect(future.policyReferenceExists(BUILTIN_POLICY_ID)).toBe(false);
      expect(future.listPolicyReferences()).toEqual([]);
    } finally {
      vi.doUnmock('../src/electron/main/tools/trusted-context');
      vi.resetModules();
    }
  });
});
