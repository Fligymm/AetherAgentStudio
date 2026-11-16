import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { DatabaseManager } from '../src/electron/main/database/database-manager';
import { ExecutionJournalRepository, executionRequestHash } from '../src/electron/main/tools/execution-journal';
import { MemoryAuditSink, type AuditEvent, type AuditSink } from '../src/electron/main/tools/audit';
import { ApprovalService } from '../src/electron/main/tools/approval-service';
import { PolicyEngine } from '../src/electron/main/tools/policy-engine';
import { ToolExecutor } from '../src/electron/main/tools/tool-executor';
import { ToolRegistry } from '../src/electron/main/tools/tool-registry';
import { authority, approver, context } from './helpers/tool-authority';

const schema = z.strictObject({ value: z.string().min(1) });
const requestId = '00000000-0000-4000-8000-000000000001';
let directory: string;
let manager: DatabaseManager;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'aether-durable-executor-'));
  manager = new DatabaseManager(directory);
  await manager.initialize();
});
afterEach(async () => {
  manager.close();
  await rm(directory, { recursive: true, force: true });
});

function metadata(overrides: Record<string, unknown> = {}) {
  return {
    id: 'echo', name: 'Echo', description: 'Safe echo', inputSchema: schema,
    outputSchema: z.strictObject({ echoed: z.string() }),
    projectOutput: (output: unknown) => ({ echoed: (output as { echoed: string }).echoed }),
    riskLevel: 'low', requiredPermissions: [], requiresApproval: false, enabled: true,
    lifecycleReview: { tasks: 'None', owner: 'Durable executor test', rejection: 'No promises',
      cancellation: 'Cooperative signal', cleanup: 'None', evidence: 'Fixture' },
    ...overrides,
  };
}

function syncFixture(run = vi.fn((input: { value: string }) => ({ echoed: input.value }))) {
  const registry = new ToolRegistry();
  registry.register({ ...metadata(), kind: 'sync', run } as never);
  const audit = new MemoryAuditSink();
  const journal = new ExecutionJournalRepository(manager);
  const executor = new ToolExecutor(registry, new PolicyEngine(registry, authority), audit,
    undefined, journal);
  return { registry, audit, journal, executor, run };
}

function asyncFixture(start: (port: { complete: (value: never) => undefined; fail: () => undefined;
  quiescent: () => undefined }, signal: AbortSignal) => undefined,
  audit: AuditSink = new MemoryAuditSink()) {
  const registry = new ToolRegistry();
  registry.register({ ...metadata(), kind: 'async',
    start: (input: { value: string }, port: never, signal: AbortSignal) =>
      start(port, signal) } as never);
  const journal = new ExecutionJournalRepository(manager);
  const executor = new ToolExecutor(registry, new PolicyEngine(registry, authority), audit,
    undefined, journal);
  return { registry, audit, journal, executor };
}

const request = (input: { value: string } = { value: 'ok' }) => ({
  toolId: 'echo', input, context, requestId,
});

describe('durable ToolExecutor journal', () => {
  it('keeps the idempotency hash stable across context renewal', () => {
    const identity = authority.verify(context)!;
    const renewed = { ...identity, id: '00000000-0000-4000-8000-000000000099',
      expiresAt: identity.expiresAt + 60_000 };
    expect(executionRequestHash('echo', { value: 'ok' }, renewed))
      .toBe(executionRequestHash('echo', { value: 'ok' }, identity));
  });

  it('replays a committed approved effect without consuming the approval twice', async () => {
    const registry = new ToolRegistry();
    const run = vi.fn((input: { value: string }) => ({ echoed: input.value }));
    registry.register({ ...metadata({ requiresApproval: true }), kind: 'sync', run } as never);
    const policy = new PolicyEngine(registry, authority);
    const approvals = new ApprovalService(manager, policy);
    const journal = new ExecutionJournalRepository(manager);
    const executor = new ToolExecutor(registry, policy, new MemoryAuditSink(), approvals, journal);

    const first = await executor.execute(request());
    if (first.status !== 'awaiting_approval') throw new Error('expected approval');
    expect(approvals.resolve(first.approvalId, 'approved', approver)).toBe(true);
    const second = await executor.execute({ ...request(), approvalId: first.approvalId });
    expect(second).toMatchObject({ status: 'succeeded', data: { echoed: 'ok' },
      journalStatus: 'committed' });
    expect(run).toHaveBeenCalledOnce();
    expect(approvals.get(first.approvalId)).toMatchObject({ status: 'consumed' });

    const third = await executor.execute({ ...request(), approvalId: first.approvalId });
    expect(third).toMatchObject({ status: 'succeeded', data: { echoed: 'ok' }, replayed: true,
      journalStatus: 'committed' });
    expect(run).toHaveBeenCalledOnce();
    expect(approvals.get(first.approvalId)).toMatchObject({ status: 'consumed' });
  });

  it('commits the result and replays it without executing the tool twice', async () => {
    const test = syncFixture();
    const first = await test.executor.execute(request());
    expect(first).toMatchObject({ status: 'succeeded', data: { echoed: 'ok' },
      externalOutcome: 'unknown', executionCompleted: true, journalStatus: 'committed' });
    expect(test.run).toHaveBeenCalledOnce();
    expect(test.journal.find(requestId)).toMatchObject({ state: 'committed', result: { echoed: 'ok' } });

    const second = await test.executor.execute(request());
    expect(second).toMatchObject({ status: 'succeeded', data: { echoed: 'ok' },
      replayed: true, journalStatus: 'committed' });
    expect(test.run).toHaveBeenCalledOnce();
  });

  it('rejects a reused request id with different input without executing', async () => {
    const test = syncFixture();
    await test.executor.execute(request());
    const conflict = await test.executor.execute(request({ value: 'changed' }));
    expect(conflict).toMatchObject({ status: 'invalid', reason: 'REQUEST_CONFLICT',
      externalOutcome: 'not_started' });
    expect(test.run).toHaveBeenCalledOnce();
  });

  it('treats an open intent as unknown and never retries it automatically', async () => {
    const test = syncFixture();
    const hash = executionRequestHash('echo', { value: 'ok' }, authority.verify(context)!);
    expect(test.journal.begin(requestId, 'echo', hash)).toEqual({ status: 'started' });
    const result = await test.executor.execute(request());
    expect(result).toMatchObject({ status: 'failed', reason: 'EXECUTION_OUTCOME_UNKNOWN',
      externalOutcome: 'unknown', executionCompleted: false, journalStatus: 'unknown' });
    expect(test.run).not.toHaveBeenCalled();
    expect(test.journal.find(requestId)?.state).toBe('intent');
    expect(test.journal.reconcileOpenIntent(requestId, 'effect_absent')).toBe(true);
    const afterReconcile = await test.executor.execute(request());
    expect(afterReconcile.status).toBe('failed');
    if (afterReconcile.status === 'failed') expect(afterReconcile.reason).toBe('RECONCILED_EFFECT_ABSENT');
    expect(test.run).not.toHaveBeenCalled();
  });

  it('fails closed before execution when the durable journal is unavailable', async () => {
    const test = syncFixture();
    manager.close();
    const result = await test.executor.execute(request());
    expect(result).toMatchObject({ status: 'failed', reason: 'JOURNAL_UNAVAILABLE',
      externalOutcome: 'not_started', executionCompleted: false, journalStatus: 'unknown' });
    expect(test.run).not.toHaveBeenCalled();
  });

  it('keeps a committed result when completion audit fails and allows a later replay', async () => {
    let failAudit = true;
    const audit = new MemoryAuditSink();
    const sink: AuditSink = {
      record(event: AuditEvent) {
        if (failAudit && event.reason === 'EXECUTED') throw new Error('private audit failure');
        audit.record(event);
      },
    };
    const test = asyncFixture((port) => {
      port.complete({ echoed: 'ok' } as never);
      port.quiescent();
    }, sink);
    const first = await test.executor.execute(request());
    expect(first).toMatchObject({ status: 'failed', reason: 'AUDIT_FAILED_AFTER_EXECUTION',
      externalOutcome: 'unknown', executionCompleted: true });
    expect(test.journal.find(requestId)?.state).toBe('committed');
    failAudit = false;
    const second = await test.executor.execute(request());
    expect(second).toMatchObject({ status: 'succeeded', data: { echoed: 'ok' }, replayed: true });
  });

  it('times out an uncooperative async tool and records a terminal failure', async () => {
    const test = asyncFixture(() => undefined);
    const result = await test.executor.execute(request(), { timeoutMs: 10 });
    expect(result).toMatchObject({ status: 'failed', reason: 'EXECUTION_TIMED_OUT',
      externalOutcome: 'unknown', executionCompleted: false, journalStatus: 'failed' });
    expect(test.journal.find(requestId)).toMatchObject({ state: 'failed', reason: 'EXECUTION_TIMED_OUT' });
  });

  it('propagates caller cancellation to a cooperative async tool', async () => {
    const test = asyncFixture((port, signal) => {
      signal.addEventListener('abort', () => { port.fail(); port.quiescent(); }, { once: true });
    });
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 10);
    const result = await test.executor.execute(request(), { signal: controller.signal });
    expect(result).toMatchObject({ status: 'failed', reason: 'EXECUTION_CANCELLED',
      externalOutcome: 'unknown', executionCompleted: false, journalStatus: 'failed' });
    expect(test.journal.find(requestId)).toMatchObject({ state: 'failed',
      reason: 'EXECUTION_CANCELLED' });
  });

  it('does not execute when the caller signal is already aborted', async () => {
    const test = syncFixture();
    const controller = new AbortController();
    controller.abort();
    const result = await test.executor.execute(request(), { signal: controller.signal });
    expect(result).toMatchObject({ status: 'failed', reason: 'EXECUTION_CANCELLED',
      externalOutcome: 'not_started', journalStatus: 'failed' });
    expect(test.run).not.toHaveBeenCalled();
  });

  it('rejects malformed execution options before touching the tool', async () => {
    const test = syncFixture();
    const result = await test.executor.execute(request(),
      { timeoutMs: 0 } as never);
    expect(result).toMatchObject({ status: 'invalid', reason: 'INVALID_OPTIONS',
      externalOutcome: 'not_started' });
    expect(test.run).not.toHaveBeenCalled();
  });
});