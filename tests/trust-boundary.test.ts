import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { boundedJson, JSON_LIMITS } from '../src/electron/main/tools/bounded-json';
import { ContextAuthority, type InternalGrant } from '../src/electron/main/tools/trusted-context';
import { ToolRegistry } from '../src/electron/main/tools/tool-registry';
import { PolicyEngine } from '../src/electron/main/tools/policy-engine';
import { ApprovalService } from '../src/electron/main/tools/approval-service';
import { ToolExecutor } from '../src/electron/main/tools/tool-executor';
import { MemoryAuditSink } from '../src/electron/main/tools/audit';
import { AuditRepository } from '../src/electron/main/tools/audit-repository';
import { DatabaseManager } from '../src/electron/main/database/database-manager';
import { authority, context, approver } from './helpers/tool-authority';
import type { CompletionPort } from '../src/electron/main/tools/tool-lifecycle';

function fixture(overrides: Record<string, unknown> = {}, source = authority) {
  const registry = new ToolRegistry();
  const execute = vi.fn((input: unknown) => input);
  const definition = {
    id: 'echo', name: 'Echo', description: 'Bounded test only',
    inputSchema: z.unknown(), outputSchema: z.unknown(),
    projectOutput: () => ({ accepted: true }), requiredPermissions: ['read'],
    riskLevel: 'low', requiresApproval: false, enabled: true, kind: 'sync', run: execute,
    lifecycleReview: { tasks: 'None unless explicitly controlled in this test', owner: 'Boundary test',
      rejection: 'Promise fixtures handled by their test owner', cancellation: 'Not supported',
      cleanup: 'None', evidence: 'Synchronous fixtures; async notification fixture has no tasks' },
    ...overrides,
  };
  if (definition.kind === 'async') Reflect.deleteProperty(definition, 'run');
  registry.register(definition as never);
  const policy = new PolicyEngine(registry, source);
  const audit = new MemoryAuditSink();
  return { registry, policy, audit, execute, executor: new ToolExecutor(registry, policy, audit) };
}

describe('bounded JSON preflight', () => {
  it('rejects long keys before sorting or reading descriptors', () => {
    const descriptor = vi.fn(() => { throw new Error('must not inspect'); });
    const value = new Proxy({ ['x'.repeat(JSON_LIMITS.string + 1)]: 1 }, {
      getOwnPropertyDescriptor: descriptor,
    });
    const sort = vi.spyOn(Array.prototype, 'sort');
    let rejected = false;
    try { boundedJson(value); } catch { rejected = true; }
    const sorts = sort.mock.calls.length;
    sort.mockRestore();
    expect(rejected).toBe(true);
    expect(sorts).toBe(0);
    expect(descriptor).not.toHaveBeenCalled();
  });

  it('counts hidden properties before descriptor traversal and rejects symbols', () => {
    const hidden = {};
    for (let i = 0; i <= JSON_LIMITS.properties; i++) {
      Object.defineProperty(hidden, `k${i}`, { value: i });
    }
    const descriptor = vi.fn();
    expect(() => boundedJson(new Proxy(hidden, { getOwnPropertyDescriptor: descriptor }))).toThrow();
    expect(descriptor).not.toHaveBeenCalled();
    expect(() => boundedJson({ [Symbol('hidden')]: 1 })).toThrow('INVALID_JSON');
    expect(() => boundedJson(Object.defineProperty({}, 'hidden', { value: 1 }))).toThrow();
    expect(() => boundedJson(new Proxy({}, { ownKeys() { throw new Error('sentinel'); } }))).toThrow();
    expect(boundedJson({ b: [1, null], a: 'ok' })).toEqual({ a: 'ok', b: [1, null] });
  });

  it.each([
    new Array(10), new Array(JSON_LIMITS.array + 1),
    'x'.repeat(JSON_LIMITS.string + 1), NaN, Infinity, -Infinity, undefined,
    1n, () => null, new Error('secret'), new Date(),
    Object.fromEntries(Array.from({ length: JSON_LIMITS.properties + 1 }, (_, i) => [`k${i}`, i])),
  ])('rejects unsupported or over-budget values', (value) => {
    expect(() => boundedJson(value)).toThrow('INVALID_JSON');
  });

  it('rejects cycles, depth, total nodes, total bytes and accessor properties', () => {
    const cycle: unknown[] = []; cycle.push(cycle);
    let deep: unknown = null;
    for (let i = 0; i <= JSON_LIMITS.depth; i++) deep = { child: deep };
    const nodes = Array.from({ length: 5 }, () => Array.from({ length: 900 }, () => null));
    const bytes = Array.from({ length: 10 }, () => 'x'.repeat(8000));
    const getter = vi.fn(() => 'secret');
    const accessor = Object.defineProperty({}, 'key', { enumerable: true, get: getter });
    for (const value of [cycle, deep, nodes, bytes, accessor]) expect(() => boundedJson(value)).toThrow();
    expect(getter).not.toHaveBeenCalled();
  });

  it('rejects a huge sparse array before reading its members', () => {
    const value = new Array(JSON_LIMITS.array + 1);
    const getter = vi.fn();
    Object.defineProperty(value, '0', { get: getter, enumerable: true });
    expect(() => boundedJson(value)).toThrow();
    expect(getter).not.toHaveBeenCalled();
  });

  it('uses an immutable detached snapshot and permits optional object undefined only for inputs', () => {
    const original = { child: { value: 'ok' }, optional: undefined };
    const result = boundedJson(original, true);
    original.child.value = 'changed';
    expect(result).toEqual({ child: { value: 'ok' } });
    expect(Object.isFrozen(result)).toBe(true);
    expect(() => boundedJson(original)).toThrow();
    expect(() => boundedJson([undefined], true)).toThrow();
  });
});

describe('trusted capability contexts', () => {
  it('rejects self-reported system, permissions, identity flags and copied tokens', () => {
    const test = fixture();
    for (const forged of [
      undefined, {}, { actor: 'system', permissions: ['read'] },
      { ...context, permissions: ['read', 'write'] }, { ...context, agentId: 'a', runId: 'r' },
      { ...context }, { approved: true },
    ]) expect(test.policy.evaluate('echo', {}, forged).decision).toBe('invalid');
    expect(test.policy.evaluate('echo', {}, context).decision).toBe('allow');
    expect(fixture({ requiredPermissions: ['write'] }).policy.evaluate('echo', {}, context).reason)
      .toBe('MISSING_PERMISSION');
  });

  it('defaults to no issuer, rejects foreign capabilities, expiry and revocation', () => {
    const empty = new ContextAuthority();
    expect(() => empty.issue({ actor: 'system' })).toThrow();
    expect(fixture({}, empty).policy.evaluate('echo', {}, context).decision).toBe('invalid');
    let now = 100;
    const source = new ContextAuthority(() => ({
      subjectId: 'internal', permissions: ['read'], approvalTools: [], approvalRisks: [],
    }), () => now);
    const token = source.issue(null, 10);
    const test = fixture({}, source);
    expect(test.policy.evaluate('echo', {}, token).decision).toBe('allow');
    now = 110;
    expect(test.policy.evaluate('echo', {}, token).decision).toBe('invalid');
    const other = source.issue(null);
    source.revoke(other);
    expect(test.policy.evaluate('echo', {}, other).decision).toBe('invalid');
  });

  it('rechecks context after pre-execution audit and never invokes an expired capability', async () => {
    const source = new ContextAuthority(() => ({
      subjectId: 'internal', permissions: ['read'], approvalTools: [], approvalRisks: [],
    }));
    const token = source.issue(null);
    const test = fixture({}, source);
    vi.spyOn(test.audit, 'record').mockImplementation(() => { source.revoke(token); return undefined; });
    expect(await test.executor.execute({ toolId: 'echo', input: {}, context: token }))
      .toMatchObject({ status: 'invalid', reason: 'INVALID_REQUEST' });
    expect(test.execute).not.toHaveBeenCalled();
  });
});

describe('output contracts', () => {
  it('never invokes synchronous then getters or custom thenables, including never-settling ones', async () => {
    const getter = vi.fn(() => { throw new Error('sentinel'); });
    const replace = vi.fn((resolve: (value: unknown) => void) => resolve({ accepted: true }));
    const never = vi.fn(() => {});
    for (const raw of [
      Object.defineProperty({}, 'then', { enumerable: true, get: getter }),
      { then: replace }, { then: never },
    ]) {
      const test = fixture({ run: () => raw });
      const result = await test.executor.execute({ toolId: 'echo', input: {}, context });
      expect(result).toMatchObject({ status: 'failed', reason: 'OUTPUT_INVALID', executionCompleted: true });
      expect(result).not.toHaveProperty('data');
      expect(JSON.stringify(result)).not.toContain('sentinel');
      expect(test.audit.list().at(-1)).toMatchObject({ reason: 'OUTPUT_INVALID', executionStatus: 'succeeded' });
    }
    expect(getter).not.toHaveBeenCalled();
    expect(replace).not.toHaveBeenCalled();
    expect(never).not.toHaveBeenCalled();
  });

  it.each([false, true])('preserves ordinary JSON sync/async output (async=%s)', async (async) => {
    const test = fixture({ ...(async ? {
      kind: 'async', run: undefined,
      start: (_input: unknown, port: CompletionPort): undefined => {
        port.complete({ ok: true }); port.quiescent(); return undefined;
      },
    } : { run: () => ({ ok: true }) }),
      projectOutput: (value: unknown) => value });
    expect(await test.executor.execute({ toolId: 'echo', input: {}, context }))
      .toMatchObject({ status: 'succeeded', data: { ok: true } });
    expect(test.audit.list().at(-1)).toMatchObject({ reason: 'EXECUTED' });
  });

  it('rejects decorated and subclass Promises without reading their then property', async () => {
    const getter = vi.fn(() => { throw new Error('PRIVATE_SENTINEL'); });
    const decorated = Object.defineProperty(Promise.resolve({ ok: true }), 'then', { get: getter });
    class Derived extends Promise<unknown> {}
    for (const raw of [decorated, Derived.resolve({ ok: true })]) {
      const test = fixture({ run: () => raw });
      expect(await test.executor.execute({ toolId: 'echo', input: {}, context }))
        .toMatchObject({ reason: 'OUTPUT_INVALID', executionCompleted: true });
    }
    expect(getter).not.toHaveBeenCalled();
  });

  it('requires the fixture owner to handle unsupported Promise rejections', async () => {
    class Derived extends Promise<unknown> {}
    const rejectedDecorated = Object.defineProperty(Promise.reject(new Error('private decorated error')), 'tag', {
      value: 'unsupported',
    });
    const rejectedSubclass = Derived.reject(new Error('private subclass error'));
    // Ownership is established by the test producer, NOT by Executor.
    const owned = [rejectedDecorated.catch(() => undefined), rejectedSubclass.catch(() => undefined)];
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
    process.on('unhandledRejection', onUnhandled);
    try {
      for (const raw of [Promise.resolve({ ok: true }), rejectedDecorated, rejectedSubclass]) {
        const execute = vi.fn(() => raw);
        const test = fixture({ run: execute });
        const result = await test.executor.execute({ toolId: 'echo', input: {}, context });
        if (raw === rejectedDecorated || raw === rejectedSubclass) {
          expect(result).toMatchObject({
            status: 'failed', reason: 'OUTPUT_INVALID', executionCompleted: true,
          });
          expect(result).not.toHaveProperty('data');
          expect(JSON.stringify(result)).not.toContain('private');
          expect(test.audit.list().at(-1)).toMatchObject({
            reason: 'OUTPUT_INVALID', executionStatus: 'succeeded',
          });
        }
        expect(execute).toHaveBeenCalledOnce();
      }
      await Promise.all(owned);
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('does not invoke custom then getters or methods while rejecting unsupported outputs', async () => {
    const getter = vi.fn(() => { throw new Error('getter invoked'); });
    const method = vi.fn(() => { throw new Error('method invoked'); });
    const decorated = Object.defineProperty(Promise.resolve({ ok: true }), 'then', { get: getter });
    const customMethod = Object.assign(Promise.resolve({ ok: true }), { then: method });
    for (const raw of [decorated, customMethod]) {
      const test = fixture({ run: () => raw });
      const result = await test.executor.execute({ toolId: 'echo', input: {}, context });
      expect(result).toMatchObject({ status: 'failed', reason: 'OUTPUT_INVALID' });
    }
    expect(getter).not.toHaveBeenCalled();
    expect(method).not.toHaveBeenCalled();
  });

  it('projects an allowlisted result without carrying nested secrets or internal references', async () => {
    const raw = { public: { count: 1 }, nested: { opaque: 'unlabelled credential' } };
    const test = fixture({
      run: () => raw,
      outputSchema: z.strictObject({
        public: z.strictObject({ count: z.number() }), nested: z.strictObject({ opaque: z.string() }),
      }),
      projectOutput: (value: typeof raw) => value.public,
    });
    const result = await test.executor.execute({ toolId: 'echo', input: {}, context });
    expect(result).toMatchObject({ status: 'succeeded', data: { count: 1 } });
    expect(JSON.stringify(result)).not.toContain('credential');
    raw.public.count = 99;
    expect(result).toMatchObject({ data: { count: 1 } });
  });

  it.each([
    new Error('secret stack'), { value: 1n }, new Array(JSON_LIMITS.array + 1),
    { value: 'x'.repeat(JSON_LIMITS.string + 1) },
  ])('never falls back to unsafe output', async (raw) => {
    const test = fixture({ run: () => raw });
    const result = await test.executor.execute({ toolId: 'echo', input: {}, context });
    expect(result).toMatchObject({ status: 'failed', reason: 'OUTPUT_INVALID', executionCompleted: true });
    expect(result).not.toHaveProperty('data');
    expect(test.audit.list().at(-1)).toMatchObject({ reason: 'OUTPUT_INVALID', executionStatus: 'succeeded' });
  });

  it('rejects Schema mismatches, cycles, unsafe transforms and projection exceptions', async () => {
    const cycle: unknown[] = []; cycle.push(cycle);
    let deep: unknown = null;
    for (let i = 0; i <= JSON_LIMITS.depth; i++) deep = { child: deep };
    for (const overrides of [
      { outputSchema: z.string() },
      { run: () => cycle },
      { run: () => deep },
      { run: () => Array.from({ length: 5 }, () => Array.from({ length: 900 }, () => null)) },
      { outputSchema: z.unknown().transform(() => new Error('secret')) },
      { projectOutput: () => { throw new Error('private stack'); } },
    ]) {
      const test = fixture(overrides);
      const result = await test.executor.execute({ toolId: 'echo', input: {}, context });
      expect(result).toMatchObject({ reason: 'OUTPUT_INVALID' });
      expect(JSON.stringify(result)).not.toContain('stack');
    }
  });

  it('preserves post-execution audit failure even when output is invalid', async () => {
    const test = fixture({ run: () => new Error('secret') });
    const record = test.audit.record.bind(test.audit);
    vi.spyOn(test.audit, 'record').mockImplementation((event) => {
      if (event.reason === 'OUTPUT_INVALID') throw new Error('audit');
      record(event);
    });
    expect(await test.executor.execute({ toolId: 'echo', input: {}, context }))
      .toMatchObject({ reason: 'AUDIT_FAILED_AFTER_EXECUTION', executionCompleted: true });
  });

  it('preflights before Zod and checks transformed/defaulted inputs again', () => {
    const transform = vi.fn((value) => value);
    const test = fixture({ inputSchema: z.unknown().transform(transform) });
    expect(test.policy.evaluate('echo', new Array(JSON_LIMITS.array + 1), context).decision).toBe('invalid');
    expect(transform).not.toHaveBeenCalled();
    const defaults = fixture({ inputSchema: z.object({ value: z.string().default('ok') }) });
    expect(defaults.policy.evaluate('echo', { value: undefined }, context).input).toEqual({ value: 'ok' });
    const amplified = fixture({ inputSchema: z.unknown().transform(() => 'x'.repeat(JSON_LIMITS.string + 1)) });
    expect(amplified.policy.evaluate('echo', {}, context).decision).toBe('invalid');
  });
});

describe('request envelope boundary', () => {
  it.each(['input', 'toolId', 'context', 'requestId', 'approvalId'])('rejects %s accessors without invoking them', async (key) => {
    const test = fixture();
    const getter = vi.fn(() => { throw new Error('PRIVATE_SENTINEL'); });
    const request = Object.defineProperty({ toolId: 'echo', input: {}, context }, key,
      { enumerable: true, get: getter });
    const result = await test.executor.execute(request);
    expect(result).toMatchObject({ status: 'invalid', reason: 'INVALID_REQUEST' });
    expect(getter).not.toHaveBeenCalled();
    expect(test.execute).not.toHaveBeenCalled();
    expect(test.audit.list()).toMatchObject([{ reason: 'INVALID_REQUEST', executionStatus: 'not_started' }]);
    expect(JSON.stringify([result, test.audit.list()])).not.toContain('PRIVATE_SENTINEL');
  });

  it('wraps reflection failures, illegal envelopes and Schema failures even if auditing fails', async () => {
    const poison = Object.defineProperty({}, 'message', { get() { throw new Error('do not read'); } });
    const revoked = Proxy.revocable({}, {}); revoked.revoke();
    for (const request of [
      null, [], Object.create(null), Object.create({ input: {} }),
      revoked.proxy,
      new Proxy({}, { ownKeys() { throw poison; } }),
      new Proxy({}, { getOwnPropertyDescriptor() { throw poison; }, ownKeys: () => ['input'] }),
      { toolId: 'echo', input: {}, context, requestId: 'invalid-uuid' },
      { toolId: 'echo', input: {}, context, extra: true },
    ]) {
      const test = fixture();
      vi.spyOn(test.audit, 'record').mockImplementation(() => { throw poison; });
      const result = await test.executor.execute(request);
      expect(result).toMatchObject({ status: 'invalid', reason: 'INVALID_REQUEST', auditStatus: 'unavailable' });
      expect(test.execute).not.toHaveBeenCalled();
      expect(test.audit.record).toHaveBeenCalledOnce();
      expect(result).not.toHaveProperty('data');
    }
  });
});

describe('approval lifecycle atomicity', () => {
  let directory: string;
  let manager: DatabaseManager;
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'aether-trust-'));
    manager = new DatabaseManager(directory);
    await manager.initialize();
  });
  afterEach(async () => { manager.close(); await rm(directory, { recursive: true, force: true }); });
  const request = () => ({ requestId: randomUUID(), toolId: 'echo', input: {}, context });
  const events = (manager: DatabaseManager) => manager.getConnection()
    .prepare('SELECT * FROM approval_audit_events ORDER BY rowid').all();

  it('separates requester and scoped approver and audits denial plus all successful transitions', () => {
    const test = fixture({ requiresApproval: true });
    const service = new ApprovalService(manager, test.policy);
    const binding = request();
    const record = service.create(binding);
    for (const token of [undefined, context, { approved: true }, { ...approver }]) {
      expect(service.resolve(record.id, 'approved', token)).toBe(false);
      expect(service.resolve(record.id, 'denied', token)).toBe(false);
    }
    expect(service.get(record.id)?.status).toBe('pending');
    expect(service.consume(record.id, binding)).toBe(false);
    expect(service.resolve(record.id, 'approved', approver)).toBe(true);
    expect(service.consume(record.id, binding)).toBe(true);
    expect(service.resolve(record.id, 'denied', approver)).toBe(false);
    expect(events(manager)).toEqual(expect.arrayContaining([
      expect.objectContaining({ approval_id: record.id, request_id: binding.requestId,
        subject_id: 'test-internal', from_status: null, to_status: 'pending', reason: 'APPROVAL_CREATED' }),
      expect.objectContaining({ subject_id: 'test-approver', reason: 'APPROVAL_APPROVED' }),
      expect.objectContaining({ reason: 'APPROVAL_CONSUMED' }),
      expect.objectContaining({ subject_id: null, reason: 'APPROVAL_PERMISSION_DENIED' }),
      expect.objectContaining({ reason: 'APPROVAL_STATE_DENIED' }),
    ]));
    expect(new AuditRepository(manager).findApprovalEvents(binding.requestId)).toMatchObject({
      hasMore: false, events: expect.arrayContaining([
        expect.objectContaining({ approvalId: record.id, subjectId: 'test-approver', reason: 'APPROVAL_APPROVED' }),
      ]),
    });
  });

  it('rejects approvers outside tool/risk scope', () => {
    for (const grant of [
      { approvalTools: ['other'], approvalRisks: ['medium'] as const },
      { approvalTools: ['echo'], approvalRisks: [] },
    ]) {
      const source = new ContextAuthority(() => ({
        subjectId: 'scoped', permissions: ['read'], ...grant, approvalRisks: [...grant.approvalRisks],
      }));
      const token = source.issue(null);
      const test = fixture({ requiresApproval: true, riskLevel: 'medium' }, source);
      const service = new ApprovalService(manager, test.policy);
      const record = service.create({ ...request(), context: token });
      expect(service.resolve(record.id, 'approved', token)).toBe(false);
      expect(service.resolve(record.id, 'denied', token)).toBe(false);
    }
  });

  it('audits rejection and expiry without inventing an expiry subject', () => {
    let now = Date.now();
    const test = fixture({ requiresApproval: true });
    const service = new ApprovalService(manager, test.policy, () => now);
    const denied = service.create(request());
    expect(service.resolve(denied.id, 'denied', approver)).toBe(true);
    const expired = service.create(request(), 100);
    now += 100;
    expect(service.get(expired.id)?.status).toBe('expired');
    expect(events(manager)).toEqual(expect.arrayContaining([
      expect.objectContaining({ reason: 'APPROVAL_DENIED', subject_id: 'test-approver' }),
      expect.objectContaining({ reason: 'APPROVAL_EXPIRED', subject_id: null }),
    ]));
  });

  it('binds normalized input and the stable actor, not the ephemeral capability token', async () => {
    // Same stable actor, different capabilities: a fresh token issued by the same
    // authority (as a restarted Main/renderer would) may consume the approval.
    const source = new ContextAuthority((session): InternalGrant | undefined => {
      switch (session) {
        case 'requester':
          return { subjectId: 'same-internal-subject', permissions: ['read'],
            approvalTools: [], approvalRisks: [] };
        case 'requester-wide':
          return { subjectId: 'same-internal-subject', permissions: ['read', 'write'],
            approvalTools: [], approvalRisks: [] };
        case 'other-actor':
          return { subjectId: 'other-internal-subject', permissions: ['read'],
            approvalTools: [], approvalRisks: [] };
        case 'decider':
          return { subjectId: 'test-approver', permissions: [],
            approvalTools: ['echo'], approvalRisks: ['low'] };
        default: return undefined;
      }
    });
    const requester = source.issue('requester');
    const wide = source.issue('requester-wide');
    const otherActor = source.issue('other-actor');
    const decide = source.issue('decider');
    const seen: unknown[] = [];
    const test = fixture({
      requiresApproval: true,
      inputSchema: z.object({ value: z.string().trim().transform((value) => value.toUpperCase()),
        count: z.number().default(2) }),
      run: (input: unknown) => { seen.push(input); return input; },
    }, source);
    const approvals = new ApprovalService(manager, test.policy);
    const executor = new ToolExecutor(test.registry, test.policy, test.audit, approvals);
    const input = { value: ' ok ', count: undefined };
    const first = await executor.execute({ toolId: 'echo', input, context: requester });
    if (first.status !== 'awaiting_approval') throw new Error('expected approval');
    expect(approvals.resolve(first.approvalId, 'approved', decide)).toBe(true);
    const retry = { toolId: 'echo', input, requestId: first.requestId,
      approvalId: first.approvalId };
    // A different permission set or a different actor is still denied.
    expect(await executor.execute({ ...retry, context: wide })).toMatchObject({ status: 'denied' });
    expect(await executor.execute({ ...retry, context: otherActor })).toMatchObject({ status: 'denied' });
    // An equivalent capability of the same stable actor may consume it.
    expect(await executor.execute({ ...retry, context: source.issue('requester') }))
      .toMatchObject({ status: 'succeeded' });
    expect(seen).toEqual([{ value: 'OK', count: 2 }]);
    expect(Object.isFrozen(seen[0])).toBe(true);
    input.value = 'changed';
    expect(seen).toEqual([{ value: 'OK', count: 2 }]);
  });

  it('consumes an approved request from an equivalent capability after a database reopen', async () => {
    const grant = (session: unknown): InternalGrant | undefined => session === 'requester'
      ? { subjectId: 'restart-subject', permissions: ['read'],
        approvalTools: [], approvalRisks: [] }
      : session === 'decider' ? { subjectId: 'restart-approver', permissions: [],
          approvalTools: ['echo'], approvalRisks: ['low'] }
        : session === 'other' ? { subjectId: 'other-subject', permissions: ['read'],
            approvalTools: [], approvalRisks: [] }
          : undefined;
    const source = new ContextAuthority(grant);
    const requester = source.issue('requester');
    const decide = source.issue('decider');
    const firstFixture = fixture({ requiresApproval: true }, source);
    const approvals = new ApprovalService(manager, firstFixture.policy);
    const executor = new ToolExecutor(firstFixture.registry, firstFixture.policy,
      firstFixture.audit, approvals);
    const requestId = randomUUID();
    const first = await executor.execute({ toolId: 'echo', input: {},
      context: requester, requestId });
    if (first.status !== 'awaiting_approval') throw new Error('expected approval');
    expect(approvals.resolve(first.approvalId, 'approved', decide)).toBe(true);

    // A new Main process: new DB connection, authority, policy and executor.
    manager.close();
    manager = new DatabaseManager(directory);
    await manager.initialize();
    const restartedSource = new ContextAuthority(grant);
    const restarted = fixture({ requiresApproval: true }, restartedSource);
    const restartedApprovals = new ApprovalService(manager, restarted.policy);
    const restartedExecutor = new ToolExecutor(restarted.registry, restarted.policy,
      restarted.audit, restartedApprovals);
    const retry = { toolId: 'echo', input: {}, requestId, approvalId: first.approvalId };
    expect(await restartedExecutor.execute({ ...retry,
      context: restartedSource.issue('other') })).toMatchObject({ status: 'denied' });
    expect(await restartedExecutor.execute({ ...retry,
      context: restartedSource.issue('requester') })).toMatchObject({ status: 'succeeded' });
  });

  it('rolls back creation, approval, consumption and expiry when their audit insert fails', () => {
    let now = Date.now();
    const test = fixture({ requiresApproval: true });
    const service = new ApprovalService(manager, test.policy, () => now);
    const fail = () => manager.getConnection().exec(`CREATE TRIGGER fail_lifecycle
      BEFORE INSERT ON approval_audit_events BEGIN SELECT RAISE(ABORT, 'private'); END`);
    const restore = () => manager.getConnection().exec('DROP TRIGGER fail_lifecycle');
    fail();
    expect(() => service.create(request())).toThrow('APPROVAL_UNAVAILABLE');
    expect(manager.getConnection().prepare('SELECT count(*) AS n FROM tool_approvals').get()).toEqual({ n: 0 });
    restore();
    const binding = request();
    const record = service.create(binding, 1000);
    fail();
    expect(() => service.resolve(record.id, 'denied', context)).toThrow('APPROVAL_UNAVAILABLE');
    expect(() => service.resolve(record.id, 'denied', approver)).toThrow('APPROVAL_UNAVAILABLE');
    expect(() => service.resolve(record.id, 'approved', approver)).toThrow('APPROVAL_UNAVAILABLE');
    expect(service.get(record.id)?.status).toBe('pending');
    restore();
    service.resolve(record.id, 'approved', approver);
    fail();
    expect(() => service.consume(record.id, binding)).toThrow('APPROVAL_UNAVAILABLE');
    expect(service.get(record.id)?.status).toBe('approved');
    now += 1000;
    expect(() => service.get(record.id)).toThrow('APPROVAL_UNAVAILABLE');
    expect(manager.getConnection().prepare('SELECT status FROM tool_approvals WHERE id = ?').get(record.id))
      .toEqual({ status: 'approved' });
    restore();
    expect(service.get(record.id)?.status).toBe('expired');
  });

  it('reports truncation explicitly and refuses a misleading legacy complete-history result', () => {
    const repository = new AuditRepository(manager);
    const requestId = randomUUID();
    for (let i = 0; i < 1001; i++) repository.record({
      requestId, toolId: 'echo', createdAt: new Date().toISOString(), decision: 'allow',
      reason: 'EXECUTED', executionStatus: 'succeeded',
    });
    expect(repository.findPageByRequestId(requestId)).toMatchObject({ hasMore: true, events: expect.any(Array) });
    expect(repository.findPageByRequestId(requestId).events).toHaveLength(1000);
    expect(() => repository.findByRequestId(requestId)).toThrow('AUDIT_UNAVAILABLE');
  }, 15_000);
});
