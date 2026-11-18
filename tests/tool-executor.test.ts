import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseManager } from '../src/electron/main/database/database-manager';
import { ApprovalService } from '../src/electron/main/tools/approval-service';
import { AuditRepository } from '../src/electron/main/tools/audit-repository';
import { MemoryAuditSink, type AuditEvent, type AuditSink } from '../src/electron/main/tools/audit';
import { PolicyEngine } from '../src/electron/main/tools/policy-engine';
import { ToolExecutor } from '../src/electron/main/tools/tool-executor';
import { ToolRegistry } from '../src/electron/main/tools/tool-registry';
import { requestHash } from '../src/electron/main/tools/policy-engine';
import { z } from 'zod';
import { authority, context, approver } from './helpers/tool-authority';
import { inspectCompletionPort, type CompletionPort } from '../src/electron/main/tools/tool-lifecycle';
import type { OwnedTask, TaskSpawner } from '../src/electron/main/tools/tool-task-scope';

const schema = z.strictObject({ value: z.string().min(1) });
let directory: string;
let manager: DatabaseManager;
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'aether-executor-'));
  manager = new DatabaseManager(directory);
  await manager.initialize();
});
afterEach(async () => {
  manager.close();
  await rm(directory, { recursive: true, force: true });
});

describe('synchronous audit acknowledgement', () => {
  function gate() {
    let resolve!: () => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<void>((done, fail) => { resolve = done; reject = fail; });
    return { promise, resolve, reject };
  }

  function fixture(override: (event: AuditEvent) => unknown, isolate = false) {
    const base = setup();
    const registered = base.registry.get('echo');
    const { run: _run, ...metadata } = registered as Extract<typeof registered, { kind: 'sync' }>;
    void _run;
    let port: CompletionPort | undefined;
    const effects: string[] = [];
    const attempts: string[] = [];
    const repository = new AuditRepository(manager);
    const registry = new ToolRegistry();
    registry.register({ ...metadata, kind: 'async', start: (_input, p) => {
      port = p;
      effects.push('tool');
      p.complete({ echoed: 'ok' }); p.quiescent();
      return undefined;
    } });
    const sink = {
      record(event: AuditEvent): unknown {
        attempts.push(event.reason);
        if (isolate && event.reason === 'EXECUTED') queueMicrotask(() => port!.fail());
        const returned = override(event);
        if (returned !== 'write') return returned;
        return repository.record(event);
      },
    };
    // Invalid adapters deliberately cross the runtime boundary, not the typed contract.
    const executor = new ToolExecutor(registry, new PolicyEngine(registry, authority),
      sink as unknown as AuditSink);
    return { executor, effects, attempts, repository, inspect: () => port && inspectCompletionPort(port) };
  }

  it('acknowledges synchronous SQLite writes before returning a successful invocation', async () => {
    const test = fixture(() => 'write');
    const result = await test.executor.execute({ toolId: 'echo', input: { value: 'ok' }, context });
    expect(result).toMatchObject({ status: 'succeeded', externalOutcome: 'unknown', data: { echoed: 'ok' } });
    expect(result).not.toHaveProperty('auditStatus');
    expect(test.inspect()).toMatchObject({ state: 'RETURNED', completionAudit: 'succeeded',
      taskScope: { state: 'COMMITTED', pending: 0 } });
    expect(test.effects).toEqual(['tool']);
    expect(test.attempts).toEqual(['ALLOWED', 'EXECUTED']);
    expect(test.repository.findByRequestId(result.requestId).map((event) => event.reason))
      .toEqual(['ALLOWED', 'EXECUTED']);
  });

  for (const phase of ['ALLOWED', 'EXECUTED', 'LIFECYCLE_INVALIDATED'] as const) {
    it.each(['throw', 'pending', 'reject', 'thenable-reject',
      'thenable-never', 'thenable-getter', 'thenable-call-throw', 'already-rejected'])(
      'rejects %s acknowledgement at ' + phase + ' without awaiting or confirming it', async (kind) => {
        const delayed = gate();
        let rejectionObserved = 0;
        // The returned value, not a test-owned catch, must acquire a rejection observer.
        const then = delayed.promise.then;
        Object.defineProperty(delayed.promise, 'then', { value:
          (fulfilled: (value: void) => unknown, rejected: (reason: unknown) => unknown) =>
            then.call(delayed.promise, fulfilled, (reason) => {
              rejectionObserved++;
              return rejected(reason);
            }),
        });
        const unhandled = vi.fn();
        process.on('unhandledRejection', unhandled);
        try {
          const test = fixture((event) => {
            if (event.reason !== phase) return 'write';
            if (kind === 'throw') throw new Error('private sync failure');
            if (kind === 'already-rejected') delayed.reject(new Error('private immediate failure'));
            if (kind === 'thenable-never') return { then: () => undefined };
            if (kind === 'thenable-getter') return Object.defineProperty({}, 'then', {
              get: () => { throw new Error('private getter failure'); },
            });
            if (kind === 'thenable-call-throw') return {
              then: () => { throw new Error('private then failure'); },
            };
            if (kind === 'thenable-reject') return {
              then: (_done: unknown, fail: (reason: unknown) => void) => delayed.promise.then(
                () => undefined, fail,
              ),
            };
            return delayed.promise;
          }, phase === 'LIFECYCLE_INVALIDATED');
          const result = await test.executor.execute({ toolId: 'echo', input: { value: 'ok' }, context });
          expect(result).toMatchObject({ status: 'failed', auditStatus: 'unavailable',
            externalOutcome: phase === 'ALLOWED' ? 'not_started' : 'unknown',
            executionCompleted: phase === 'EXECUTED',
            reason: phase === 'ALLOWED' ? 'AUDIT_UNAVAILABLE' : phase === 'EXECUTED'
              ? 'AUDIT_FAILED_AFTER_EXECUTION' : 'LIFECYCLE_INVALIDATED' });
          expect(result).not.toHaveProperty('data');
          expect(test.effects).toEqual(phase === 'ALLOWED' ? [] : ['tool']);
          if (phase === 'ALLOWED') expect(test.inspect()).toBeUndefined();
          else expect(test.inspect()).toMatchObject(phase === 'EXECUTED' ? { state: 'RETURNED', completionAudit: 'failed',
              taskScope: { state: 'COMMITTED', pending: 0 } }
              : { state: 'QUARANTINED_DRAINED', completionAudit: 'invalidated',
                taskScope: { state: 'QUARANTINED', pending: 0 } });
          expect(test.attempts).toEqual(phase === 'ALLOWED' ? ['ALLOWED']
            : phase === 'EXECUTED' ? ['ALLOWED', 'EXECUTED'] : ['ALLOWED', 'EXECUTED', phase]);
          const reasons = phase === 'ALLOWED' ? [] : phase === 'EXECUTED' ? ['ALLOWED'] : ['ALLOWED', 'EXECUTED'];
          expect(test.repository.findByRequestId(result.requestId).map((event) => event.reason)).toEqual(reasons);
          if (kind === 'reject' || kind === 'thenable-reject') delayed.reject(new Error('private delayed failure'));
          else if (kind !== 'already-rejected') delayed.resolve();
          await new Promise<void>((resolve) => setImmediate(resolve));
          expect(rejectionObserved).toBe(['reject', 'thenable-reject', 'already-rejected'].includes(kind) ? 1 : 0);
          expect(unhandled).not.toHaveBeenCalled();
          expect(result.auditStatus).toBe('unavailable');
          expect(test.repository.findByRequestId(result.requestId).map((event) => event.reason)).toEqual(reasons);
        } finally { process.off('unhandledRejection', unhandled); }
      });
  }

  it('preserves both audit failures when an invalid completion acknowledgement races isolation', async () => {
    const report = gate();
    const correction = gate();
    const test = fixture((event) => event.reason === 'EXECUTED' ? report.promise
      : event.reason === 'LIFECYCLE_INVALIDATED' ? correction.promise : 'write', true);
    const result = await test.executor.execute({ toolId: 'echo', input: { value: 'ok' }, context });
    expect(result).toMatchObject({ status: 'failed', reason: 'LIFECYCLE_INVALIDATED',
      executionCompleted: false, externalOutcome: 'unknown', auditStatus: 'unavailable' });
    expect(test.inspect()).toMatchObject({ state: 'QUARANTINED_DRAINED', completionAudit: 'invalidated',
      taskScope: { state: 'QUARANTINED', pending: 0 } });
    expect(test.effects).toEqual(['tool']);
    expect(test.attempts).toEqual(['ALLOWED', 'EXECUTED', 'LIFECYCLE_INVALIDATED']);
    expect(test.repository.findByRequestId(result.requestId).map((event) => event.reason)).toEqual(['ALLOWED']);
    report.reject(new Error('private report')); correction.reject(new Error('private correction'));
    await new Promise<void>((resolve) => setImmediate(resolve));
  });

  it('does not promote a rejected adapter when its late SQLite write eventually succeeds', async () => {
    const release = gate();
    let writeFinished!: () => void;
    const finished = new Promise<void>((resolve) => { writeFinished = resolve; });
    const lateWrites: Promise<void>[] = [];
    const repository = new AuditRepository(manager);
    const test = fixture((event) => {
      if (event.reason !== 'EXECUTED') return 'write';
      const writing = release.promise.then(() => {
        repository.record(event);
        writeFinished();
      });
      lateWrites.push(writing);
      return writing;
    });
    const result = await test.executor.execute({ toolId: 'echo', input: { value: 'ok' }, context });
    expect(result).toMatchObject({ status: 'failed', reason: 'AUDIT_FAILED_AFTER_EXECUTION',
      externalOutcome: 'unknown', executionCompleted: true, auditStatus: 'unavailable' });
    expect(test.inspect()).toMatchObject({ state: 'RETURNED', completionAudit: 'failed' });
    expect(test.effects).toEqual(['tool']);
    expect(test.repository.findByRequestId(result.requestId).map((event) => event.reason)).toEqual(['ALLOWED']);
    release.resolve();
    await finished;
    await Promise.all(lateWrites);
    expect(test.repository.findByRequestId(result.requestId).map((event) => event.reason))
      .toEqual(['ALLOWED', 'EXECUTED']);
    expect(test.attempts).toEqual(['ALLOWED', 'EXECUTED']);
    expect(result.status).toBe('failed');
    expect(result.auditStatus).toBe('unavailable');
    expect(result).not.toHaveProperty('data');
    expect(test.inspect()).toMatchObject({ state: 'RETURNED', completionAudit: 'failed' });
  });

  it.each([null, true, {}, { acknowledgement: 'later' }])('rejects non-undefined acknowledgement %j', async (raw) => {
    const test = fixture(() => raw);
    expect(await test.executor.execute({ toolId: 'echo', input: { value: 'ok' }, context }))
      .toMatchObject({ status: 'failed', reason: 'AUDIT_UNAVAILABLE', auditStatus: 'unavailable',
        externalOutcome: 'not_started', executionCompleted: false });
    expect(test.inspect()).toBeUndefined();
    expect(test.effects).toEqual([]);
    expect(test.attempts).toEqual(['ALLOWED']);
  });
});

// Compile-time guard: void, Promise and other return values are not acknowledgements.
type AssertAudit<T extends true> = T;
export type AuditRejectsAsync = AssertAudit<
  ((event: AuditEvent) => Promise<void>) extends AuditSink['record'] ? false : true
>;
export type AuditRejectsVoid = AssertAudit<
  ((event: AuditEvent) => void) extends AuditSink['record'] ? false : true
>;
function setup(overrides: Record<string, unknown> = {}) {
  const registry = new ToolRegistry();
  // Pure synchronous fixture: no handles, promises, cleanup or background work.
  const execute = vi.fn((input: { value: string }) => ({ echoed: input.value }));
  registry.register({
    id: 'echo', name: 'Echo', description: 'Safe echo', inputSchema: schema,
    outputSchema: z.strictObject({ echoed: z.string() }),
    projectOutput: (output: unknown) => ({ echoed: (output as { echoed: string }).echoed }),
    riskLevel: 'low', requiredPermissions: [], requiresApproval: false, enabled: true,
    lifecycleReview: { tasks: 'None', owner: 'Executor test', rejection: 'No promises',
      cancellation: 'Not supported', cleanup: 'None', evidence: 'Pure echo or synchronous fault fixture' },
    kind: 'sync', run: execute, ...overrides,
  } as never);
  const audit = new MemoryAuditSink();
  const policy = new PolicyEngine(registry, authority);
  const approvals = new ApprovalService(manager, policy);
  return {
    execute: (registry.get('echo') as Extract<ReturnType<typeof registry.get>, { kind: 'sync' }>).run,
    audit, approvals, registry, policy,
    executor: new ToolExecutor(registry, policy, audit, approvals),
  };
}

describe('ToolExecutor', () => {
  it('executes only validated, allowed registered tools', async () => {
    const test = setup();
    await expect(test.executor.execute({ toolId: 'echo', input: { value: 'ok' }, context }))
      .resolves.toMatchObject({ status: 'succeeded', data: { echoed: 'ok' }, externalOutcome: 'unknown' });
    expect(test.execute).toHaveBeenCalledOnce();
    expect(test.audit.list().at(-1)).toMatchObject({ decision: 'allow', executionStatus: 'succeeded' });
  });

  it('never calls execution for invalid, denied, unknown or pending approval requests', async () => {
    const denied = setup({ requiredPermissions: ['write'] });
    expect((await denied.executor.execute({ toolId: 'echo', input: { value: 'ok' }, context })).status).toBe('denied');
    expect(denied.execute).not.toHaveBeenCalled();
    const invalid = setup({ requiresApproval: true });
    expect((await invalid.executor.execute({ toolId: 'echo', input: {}, context })).status).toBe('invalid');
    expect((await invalid.executor.execute({ toolId: 'echo', input: { value: 'ok' }, context })).status)
      .toBe('awaiting_approval');
    expect(invalid.execute).not.toHaveBeenCalled();
    expect((await invalid.executor.execute({ toolId: 'missing', input: {}, context })).status).toBe('invalid');
  });

  it('requires an exact trusted approval binding and does not accept request approval flags', async () => {
    const test = setup({ requiresApproval: true });
    const input = { value: 'ok' };
    const approval = {
      approvalId: 'approval-1', toolId: 'echo', requestHash: requestHash('echo', input), status: 'approved' as const,
    };
    const result = await test.executor.execute({
      toolId: 'echo', input: { ...input, approved: true }, context: { ...context, approvals: [approval] },
    });
    expect(result.status).toBe('invalid');
    expect(test.execute).not.toHaveBeenCalled();
  });

  it('sanitizes execution failures and records them', async () => {
    const test = setup({ run: vi.fn(() => { throw new Error('C:\\secret\\token'); }) });
    const result = await test.executor.execute({ toolId: 'echo', input: { value: 'ok' }, context });
    expect(result).toMatchObject({ status: 'failed', reason: 'EXECUTION_FAILED', externalOutcome: 'unknown' });
    expect(JSON.stringify(test.audit.list())).not.toContain('C:\\secret\\token');
    expect(test.audit.list().at(-1)).toMatchObject({ executionStatus: 'failed' });
  });

  it('bounds audit summaries', async () => {
    const test = setup();
    await test.executor.execute({ toolId: 'echo', input: { value: 'x'.repeat(500) }, context });
    expect(JSON.stringify(test.audit.list())).not.toContain('x'.repeat(500));
  });

  async function pending(test: ReturnType<typeof setup>) {
    const request = { toolId: 'echo', input: { value: 'ok' }, context };
    const result = await test.executor.execute(request);
    if (result.status !== 'awaiting_approval') throw new Error('Expected approval');
    return { ...request, requestId: result.requestId, approvalId: result.approvalId };
  }

  it('does not execute pending, denied, forged, or unavailable approvals', async () => {
    const test = setup({ requiresApproval: true });
    const request = await pending(test);
    expect((await test.executor.execute(request)).status).toBe('denied');
    expect(test.approvals.resolve(request.approvalId, 'denied', approver)).toBe(true);
    expect((await test.executor.execute(request)).status).toBe('denied');
    expect((await test.executor.execute({
      ...request, context: { ...context, approved: true, permission: true },
    })).status).toBe('invalid');
    const unavailable = new ToolExecutor(test.registry, test.policy, test.audit);
    expect((await unavailable.execute(request)).status).toBe('denied');
    expect(test.execute).not.toHaveBeenCalled();
  });

  it('executes only once after durable consumption, including concurrent replays', async () => {
    const test = setup({ requiresApproval: true });
    const request = await pending(test);
    test.approvals.resolve(request.approvalId, 'approved', approver);
    const results = await Promise.all([test.executor.execute(request), test.executor.execute(request)]);
    expect(results.map((result) => result.status).sort()).toEqual(['denied', 'succeeded']);
    expect(test.execute).toHaveBeenCalledOnce();
    expect(test.approvals.get(request.approvalId)?.status).toBe('consumed');
  });

  it('rejects parameter, subject, permission and request changes', async () => {
    const test = setup({ requiresApproval: true });
    const request = await pending(test);
    test.approvals.resolve(request.approvalId, 'approved', approver);
    for (const changed of [
      { ...request, input: { value: 'other' } },
      { ...request, context: { ...context, agentId: 'agent-2' } },
      { ...request, context: { ...context, permissions: ['new'] } },
      { ...request, requestId: undefined },
    ]) expect(['denied', 'invalid']).toContain((await test.executor.execute(changed)).status);
    expect(test.execute).not.toHaveBeenCalled();
  });

  it('burns consumed approval when execution fails without leaking the exception', async () => {
    const test = setup({ requiresApproval: true, run: vi.fn(() => { throw new Error('secret-token'); }) });
    const request = await pending(test);
    test.approvals.resolve(request.approvalId, 'approved', approver);
    expect(await test.executor.execute(request)).toMatchObject({ status: 'failed', reason: 'EXECUTION_FAILED' });
    expect(test.approvals.get(request.approvalId)?.status).toBe('consumed');
    expect((await test.executor.execute(request)).status).toBe('denied');
    expect(test.execute).toHaveBeenCalledOnce();
    expect(JSON.stringify(test.audit.list())).not.toContain('secret-token');
  });

  it('fails closed when the trusted service throws', async () => {
    const test = setup({ requiresApproval: true });
    const request = await pending(test);
    vi.spyOn(test.approvals, 'consumeWith').mockImplementation(() => { throw new Error('internal-secret'); });
    expect(await test.executor.execute(request)).toMatchObject({ status: 'denied', reason: 'APPROVAL_UNAVAILABLE' });
    expect(test.execute).not.toHaveBeenCalled();
  });

  it('rejects a forged top-level approval flag and a nonexistent approval ID', async () => {
    const test = setup({ requiresApproval: true });
    const request = await pending(test);
    expect((await test.executor.execute({ ...request, approved: true } as typeof request)).status).toBe('invalid');
    expect((await test.executor.execute({
      ...request, approvalId: '00000000-0000-4000-8000-000000000000',
    })).status).toBe('denied');
    expect(test.execute).not.toHaveBeenCalled();
  });

  it('fails closed on an actual approval database write failure', async () => {
    const test = setup({ requiresApproval: true });
    const request = await pending(test);
    test.approvals.resolve(request.approvalId, 'approved', approver);
    manager.getConnection().exec('PRAGMA query_only = ON');
    expect(await test.executor.execute(request)).toMatchObject({ status: 'denied', reason: 'APPROVAL_UNAVAILABLE' });
    manager.getConnection().exec('PRAGMA query_only = OFF');
    expect(test.approvals.get(request.approvalId)?.status).toBe('approved');
    expect(test.execute).not.toHaveBeenCalled();
  });

  it('rejects inconsistent Schema transformations instead of executing differently normalized data', async () => {
    let counter = 0;
    const test = setup({
      requiresApproval: true,
      inputSchema: z.strictObject({ value: z.string().transform((value) => `${value}-${counter++}`) }),
    });
    expect(await test.executor.execute({ toolId: 'echo', input: { value: 'ok' }, context }))
      .toMatchObject({ status: 'denied', reason: 'APPROVAL_UNAVAILABLE' });
    expect(test.execute).not.toHaveBeenCalled();
  });

  it.each([false, true])('blocks execution on pre-audit failure (approval=%s)', async (requiresApproval) => {
    const test = setup({ requiresApproval });
    vi.spyOn(test.audit, 'record').mockImplementation(() => { throw new Error('audit-secret'); });
    expect(await test.executor.execute({ toolId: 'echo', input: { value: 'ok' }, context }))
      .toMatchObject({ status: 'failed', reason: 'AUDIT_UNAVAILABLE', executionCompleted: false,
        externalOutcome: 'not_started' });
    expect(test.execute).not.toHaveBeenCalled();
  });

  it('keeps permission denial even when audit fails', async () => {
    const test = setup({ requiredPermissions: ['write'] });
    vi.spyOn(test.audit, 'record').mockImplementation(() => { throw new Error('audit-secret'); });
    expect(await test.executor.execute({ toolId: 'echo', input: { value: 'ok' }, context }))
      .toMatchObject({ status: 'denied', reason: 'MISSING_PERMISSION', auditStatus: 'unavailable',
        externalOutcome: 'not_started' });
    expect(test.execute).not.toHaveBeenCalled();
  });

  it('burns a consumed grant if its pre-execution audit fails', async () => {
    const test = setup({ requiresApproval: true });
    const request = await pending(test);
    test.approvals.resolve(request.approvalId, 'approved', approver);
    const record = test.audit.record.bind(test.audit);
    vi.spyOn(test.audit, 'record').mockImplementation((event) => {
      if (event.approvalStatus === 'consumed') throw new Error('audit unavailable');
      record(event);
    });
    expect(await test.executor.execute(request)).toMatchObject({ status: 'failed', executionCompleted: false,
      externalOutcome: 'not_started' });
    expect(test.approvals.get(request.approvalId)?.status).toBe('consumed');
    expect(test.execute).not.toHaveBeenCalled();
  });

  it('reports post-execution audit failure without returning data or retrying', async () => {
    const test = setup();
    const record = test.audit.record.bind(test.audit);
    vi.spyOn(test.audit, 'record').mockImplementation((event) => {
      if (event.executionStatus === 'succeeded') throw new Error('audit unavailable');
      record(event);
    });
    expect(await test.executor.execute({ toolId: 'echo', input: { value: 'ok' }, context }))
      .toMatchObject({ status: 'failed', reason: 'AUDIT_FAILED_AFTER_EXECUTION', executionCompleted: true,
        externalOutcome: 'unknown' });
    expect(test.execute).toHaveBeenCalledOnce();
  });

  it('persists the integrated approval and execution event sequence', async () => {
    const test = setup({ requiresApproval: true });
    const audit = new AuditRepository(manager);
    const executor = new ToolExecutor(test.registry, test.policy, audit, test.approvals);
    const first = await executor.execute({ toolId: 'echo', input: { value: 'ok' }, context });
    if (first.status !== 'awaiting_approval') throw new Error('Expected approval');
    test.approvals.resolve(first.approvalId, 'approved', approver);
    expect((await executor.execute({
      toolId: 'echo', input: { value: 'ok' }, context, approvalId: first.approvalId, requestId: first.requestId,
    })).status).toBe('succeeded');
    expect(audit.findByRequestId(first.requestId).map((event) => event.executionStatus))
      .toEqual(['not_started', 'awaiting_approval', 'not_started', 'not_started', 'succeeded']);
  });

  it.each([
    ['schema', { outputSchema: z.string() }],
    ['raw-budget', { run: vi.fn(() => ({ echoed: 'x'.repeat(16385) })) }],
    ['transform-throw', { outputSchema: z.unknown().transform(() => { throw new Error('private'); }) }],
    ['transform-budget', { outputSchema: z.unknown().transform(() => 'x'.repeat(16385)) }],
    ['projection-throw', { projectOutput: () => { throw new Error('private'); } }],
    ['projection-budget', { projectOutput: () => 'x'.repeat(16385) }],
  ])('preserves consumed approval and audits output failure: %s', async (_name, overrides) => {
    const test = setup({ requiresApproval: true, ...overrides });
    const request = await pending(test);
    test.approvals.resolve(request.approvalId, 'approved', approver);
    const result = await test.executor.execute(request);
    expect(result).toMatchObject({ status: 'failed', reason: 'OUTPUT_INVALID', executionCompleted: true,
      externalOutcome: 'unknown' });
    expect(result).not.toHaveProperty('data');
    expect(test.execute).toHaveBeenCalledOnce();
    expect(test.approvals.get(request.approvalId)?.status).toBe('consumed');
    expect(test.audit.list().at(-1)).toMatchObject({ reason: 'OUTPUT_INVALID', executionStatus: 'succeeded' });
    expect(new AuditRepository(manager).findApprovalEvents(request.requestId).events.map((event) => event.reason))
      .toEqual(['APPROVAL_CREATED', 'APPROVAL_APPROVED', 'APPROVAL_CONSUMED']);
  });

  it.each(['success', 'failure', 'invalid-output'])('completion audit has priority over %s', async (outcome) => {
    const run = vi.fn(() => {
      if (outcome === 'failure') throw new Error('private');
      return outcome === 'invalid-output' ? { unexpected: true } : { echoed: 'ok' };
    });
    const test = setup({ requiresApproval: true, run });
    const request = await pending(test);
    test.approvals.resolve(request.approvalId, 'approved', approver);
    const record = test.audit.record.bind(test.audit);
    vi.spyOn(test.audit, 'record').mockImplementation((event) => {
      if (event.executionStatus === 'succeeded' || event.executionStatus === 'failed') throw new Error('private');
      record(event);
    });
    const result = await test.executor.execute(request);
    expect(result).toMatchObject({ status: 'failed', reason: 'AUDIT_FAILED_AFTER_EXECUTION',
      auditStatus: 'unavailable', executionCompleted: true, externalOutcome: 'unknown' });
    expect(result).not.toHaveProperty('data');
    expect(run).toHaveBeenCalledOnce();
    expect(test.approvals.get(request.approvalId)?.status).toBe('consumed');
    expect(test.audit.list().every((event) => event.executionStatus !== 'succeeded'
      && event.executionStatus !== 'failed')).toBe(true);
    expect(new AuditRepository(manager).findApprovalEvents(request.requestId).events.at(-1)?.reason)
      .toBe('APPROVAL_CONSUMED');
  });

  it('does not start after consumption if registration identity changes', async () => {
    const test = setup({ requiresApproval: true });
    const request = await pending(test);
    test.approvals.resolve(request.approvalId, 'approved', approver);
    const registered = test.registry.get('echo');
    const record = test.audit.record.bind(test.audit);
    vi.spyOn(test.audit, 'record').mockImplementation((event) => {
      record(event);
      if (event.reason === 'APPROVAL_CONSUMED') {
        vi.spyOn(test.registry, 'get').mockReturnValue({ ...registered });
      }
    });
    expect(await test.executor.execute(request)).toMatchObject({ status: 'invalid', reason: 'INVALID_REQUEST',
      externalOutcome: 'not_started' });
    expect(test.execute).not.toHaveBeenCalled();
    expect(test.approvals.get(request.approvalId)?.status).toBe('consumed');
    expect(test.audit.list().at(-1)).toMatchObject({ executionStatus: 'not_started' });
    expect(new AuditRepository(manager).findApprovalEvents(request.requestId).events.at(-1)?.reason)
      .toBe('APPROVAL_CONSUMED');
  });

  it('rolls back consumption and its lifecycle audit together before invocation', async () => {
    const test = setup({ requiresApproval: true });
    const request = await pending(test);
    test.approvals.resolve(request.approvalId, 'approved', approver);
    manager.getConnection().exec(`CREATE TRIGGER fail_consume_lifecycle
      BEFORE INSERT ON approval_audit_events WHEN NEW.reason = 'APPROVAL_CONSUMED'
      BEGIN SELECT RAISE(ABORT, 'private'); END`);
    expect(await test.executor.execute(request)).toMatchObject({ status: 'denied', reason: 'APPROVAL_UNAVAILABLE' });
    expect(test.execute).not.toHaveBeenCalled();
    expect(test.approvals.get(request.approvalId)?.status).toBe('approved');
    expect(new AuditRepository(manager).findApprovalEvents(request.requestId).events.map((event) => event.reason))
      .toEqual(['APPROVAL_CREATED', 'APPROVAL_APPROVED']);
    expect(test.audit.list().at(-1)).toMatchObject({ reason: 'APPROVAL_UNAVAILABLE', executionStatus: 'not_started' });
  });

  it.each([0, 1, 2])('never returns success when audit reentry invalidates commit (microtask depth=%s)', async (depth) => {
    let port!: CompletionPort;
    const registry = new ToolRegistry();
    registry.register({
      id: 'echo', name: 'Echo', description: 'Audit commit race', kind: 'async',
      lifecycleReview: { tasks: 'No tool tasks', owner: 'Executor test', rejection: 'No rejected promises',
        cancellation: 'Not supported', cleanup: 'None', evidence: 'Controlled audit microtask reentry' },
      start: (_input, p) => { port = p; p.complete({ echoed: 'ok' }); p.quiescent(); return undefined; },
      inputSchema: schema, outputSchema: z.strictObject({ echoed: z.string() }), projectOutput: (value) => value,
      riskLevel: 'low', requiredPermissions: [], requiresApproval: false, enabled: true,
    });
    const audit = new AuditRepository(manager);
    const record = audit.record.bind(audit);
    vi.spyOn(audit, 'record').mockImplementation((event) => {
      record(event);
      if (event.reason !== 'EXECUTED') return;
      const notify = (remaining: number) => {
        if (remaining === 0) port.fail(); else queueMicrotask(() => notify(remaining - 1));
      };
      notify(depth);
    });
    const executor = new ToolExecutor(registry, new PolicyEngine(registry, authority), audit);
    const result = await executor.execute({ toolId: 'echo', input: { value: 'ok' }, context });
    expect(result).toMatchObject({ status: 'failed', reason: 'LIFECYCLE_INVALIDATED', executionCompleted: false,
      externalOutcome: 'unknown' });
    expect(result).not.toHaveProperty('auditStatus');
    expect(result).not.toHaveProperty('data');
    expect(inspectCompletionPort(port)).toMatchObject({
      state: 'QUARANTINED_DRAINED', completionAudit: 'invalidated',
      taskScope: { state: 'QUARANTINED', pending: 0 },
    });
    expect(audit.findByRequestId(result.requestId).map((event) => [event.reason, event.executionStatus]))
      .toEqual([['ALLOWED', 'not_started'], ['EXECUTED', 'succeeded'], ['LIFECYCLE_INVALIDATED', 'failed']]);
  });

  it('does not hide a failed invalidation audit or return data', async () => {
    let port!: CompletionPort;
    const test = setup();
    const lifecycleStart = (_input: unknown, p: CompletionPort) => {
      port = p; p.complete({ echoed: 'ok' }); p.quiescent(); return undefined;
    };
    const registered = test.registry.get('echo');
    const registry = new ToolRegistry();
    const { run: _run, ...metadata } = registered as Extract<typeof registered, { kind: 'sync' }>;
    void _run;
    registry.register({ ...metadata, kind: 'async', start: lifecycleStart });
    const record = test.audit.record.bind(test.audit);
    vi.spyOn(test.audit, 'record').mockImplementation((event) => {
      if (event.reason === 'LIFECYCLE_INVALIDATED') throw new Error('private database failure');
      record(event);
      if (event.reason === 'EXECUTED') queueMicrotask(() => queueMicrotask(() => port.fail()));
    });
    const result = await new ToolExecutor(registry, new PolicyEngine(registry, authority), test.audit)
      .execute({ toolId: 'echo', input: { value: 'ok' }, context });
    expect(result).toMatchObject({ status: 'failed', reason: 'LIFECYCLE_INVALIDATED', auditStatus: 'unavailable',
      externalOutcome: 'unknown' });
    expect(result).not.toHaveProperty('data');
    expect(inspectCompletionPort(port)?.state).toBe('QUARANTINED_DRAINED');
    expect(test.audit.list().map((event) => [event.reason, event.executionStatus]))
      .toEqual([['ALLOWED', 'not_started'], ['EXECUTED', 'succeeded']]);
  });

  it('invalidates completion if an audit callback tries to register a task in the sealed scope', async () => {
    let tasks!: TaskSpawner;
    let port!: CompletionPort;
    const test = setup();
    const registered = test.registry.get('echo');
    const registry = new ToolRegistry();
    const { run: _run, ...metadata } = registered as Extract<typeof registered, { kind: 'sync' }>;
    void _run;
    registry.register({ ...metadata, kind: 'async', start: (_input, p, _signal, owner) => {
      tasks = owner; port = p; p.complete({ echoed: 'ok' }); p.quiescent(); return undefined;
    } });
    const factory = vi.fn();
    const record = test.audit.record.bind(test.audit);
    vi.spyOn(test.audit, 'record').mockImplementation((event) => {
      record(event);
      if (event.reason === 'EXECUTED') queueMicrotask(() => {
        expect(() => tasks.spawn(factory)).toThrow('REGISTRATION_CLOSED');
      });
    });
    const result = await new ToolExecutor(registry, new PolicyEngine(registry, authority), test.audit)
      .execute({ toolId: 'echo', input: { value: 'ok' }, context });
    expect(result).toMatchObject({ status: 'failed', reason: 'LIFECYCLE_INVALIDATED' });
    expect(factory).not.toHaveBeenCalled();
    expect(test.audit.list().at(-1)).toMatchObject({ reason: 'LIFECYCLE_INVALIDATED', executionStatus: 'failed' });
    expect(inspectCompletionPort(port)).toMatchObject({ state: 'QUARANTINED_DRAINED',
      taskScope: { pending: 0, issues: ['REGISTRATION_CLOSED'] } });
  });

  it('waits for owned tasks and cleanup even when a synchronous run throws', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const effects: string[] = [];
    let owned!: OwnedTask;
    const test = setup({ run: (_input: unknown, tasks: TaskSpawner) => {
      owned = tasks.spawn(async () => { await gate; effects.push('work'); },
        () => { effects.push('cleanup'); });
      throw new Error('private synchronous failure');
    } });
    let returned = false;
    const result = test.executor.execute({ toolId: 'echo', input: { value: 'ok' }, context })
      .then((value) => { returned = true; return value; });
    await Promise.resolve();
    expect(returned).toBe(false);
    expect(test.audit.list()).toHaveLength(1);
    release();
    expect(await owned.settled).toMatchObject({ status: 'FULFILLED' });
    expect(await result).toMatchObject({ status: 'failed', reason: 'EXECUTION_FAILED', externalOutcome: 'unknown' });
    expect(effects).toEqual(['work', 'cleanup']);
    expect(test.audit.list().at(-1)).toMatchObject({ executionStatus: 'failed' });
  });

  it.each(['invalid-envelope', 'unknown-tool', 'denied', 'pending-approval', 'invalid-approval',
    'approval-not-applicable', 'approval-unavailable', 'identity-revoked'])(
    'reports not_started for %s without invoking the tool', async (scenario) => {
      const test = setup({
        requiresApproval: ['pending-approval', 'invalid-approval', 'approval-unavailable'].includes(scenario),
        ...(scenario === 'denied' ? { requiredPermissions: ['write'] } : {}),
      });
      const request = { toolId: 'echo', input: { value: 'ok' }, context };
      if (scenario === 'identity-revoked') {
        const record = test.audit.record.bind(test.audit);
        vi.spyOn(test.audit, 'record').mockImplementation((event) => {
          record(event);
          vi.spyOn(test.policy, 'identity').mockReturnValue(undefined);
        });
      }
      const executor = scenario === 'approval-unavailable'
        ? new ToolExecutor(test.registry, test.policy, test.audit) : test.executor;
      const result = await executor.execute(scenario === 'invalid-envelope' ? null : {
        ...request,
        ...(scenario === 'unknown-tool' ? { toolId: 'missing' } : {}),
        ...(['invalid-approval', 'approval-not-applicable'].includes(scenario)
          ? { approvalId: '00000000-0000-4000-8000-000000000000' } : {}),
      });
      expect(result.externalOutcome).toBe('not_started');
      expect(result.status).not.toBe('succeeded');
      expect(test.execute).not.toHaveBeenCalled();
      expect(test.audit.list().every((event) =>
        ['not_started', 'awaiting_approval'].includes(event.executionStatus))).toBe(true);
    });

  it.each([[false, false], [false, true], [true, false], [true, true]])(
    'keeps execution history and reports independent audit failures (report=%s, correction=%s)',
    async (reportFails, correctionFails) => {
      const test = setup();
      const registered = test.registry.get('echo');
      const { run: _run, ...metadata } = registered as Extract<typeof registered, { kind: 'sync' }>;
      void _run;
      let port!: CompletionPort;
      const effects: string[] = [];
      const registry = new ToolRegistry();
      registry.register({ ...metadata, kind: 'async', start: (_input, p) => {
        port = p;
        effects.push('issued-without-confirmation');
        p.complete({ echoed: 'ok' }); p.quiescent();
        return undefined;
      } });
      const audit = new AuditRepository(manager);
      const record = audit.record.bind(audit);
      vi.spyOn(audit, 'record').mockImplementation((event) => {
        if (event.reason === 'EXECUTED') {
          queueMicrotask(() => port.fail());
          if (reportFails) throw new Error('private report failure');
        }
        if (event.reason === 'LIFECYCLE_INVALIDATED' && correctionFails) {
          throw new Error('private correction failure');
        }
        record(event);
      });
      const result = await new ToolExecutor(registry, new PolicyEngine(registry, authority), audit)
        .execute({ toolId: 'echo', input: { value: 'ok' }, context });
      expect(result).toMatchObject({ status: 'failed', reason: 'LIFECYCLE_INVALIDATED',
        executionCompleted: false, externalOutcome: 'unknown' });
      expect(result).not.toHaveProperty('data');
      if (reportFails || correctionFails) expect(result.auditStatus).toBe('unavailable');
      else expect(result).not.toHaveProperty('auditStatus');
      expect(effects).toEqual(['issued-without-confirmation']);
      expect(inspectCompletionPort(port)).toMatchObject({ state: 'QUARANTINED_DRAINED',
        completionAudit: 'invalidated', taskScope: { state: 'QUARANTINED', pending: 0 } });
      expect(audit.findByRequestId(result.requestId).map((event) => [event.reason, event.executionStatus]))
        .toEqual([['ALLOWED', 'not_started'],
          ...(!reportFails ? [['EXECUTED', 'succeeded']] : []),
          ...(!correctionFails ? [['LIFECYCLE_INVALIDATED', 'failed']] : [])]);
    });
});
