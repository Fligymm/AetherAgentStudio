import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { DatabaseManager } from '../src/electron/main/database/database-manager';
import { executionRequestHash } from '../src/electron/main/tools/execution-journal';
import { createToolRuntime, type ToolRuntime } from '../src/electron/main/tools/runtime';

const schema = z.strictObject({ value: z.string().min(1) });
let directory: string;
let manager: DatabaseManager;
let runtime: ToolRuntime;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'aether-tool-runtime-'));
  manager = new DatabaseManager(directory);
  await manager.initialize();
  runtime = createToolRuntime(manager);
});
afterEach(async () => {
  manager.close();
  await rm(directory, { recursive: true, force: true });
});

function registerEcho(overrides: Record<string, unknown> = {}) {
  runtime.registry.register({
    id: 'echo', name: 'Echo', description: 'Safe echo', inputSchema: schema,
    outputSchema: z.strictObject({ echoed: z.string() }),
    projectOutput: (output: unknown) => ({ echoed: (output as { echoed: string }).echoed }),
    riskLevel: 'low', requiredPermissions: [], requiresApproval: false, enabled: true,
    lifecycleReview: { tasks: 'None', owner: 'Runtime test', rejection: 'No promises',
      cancellation: 'Cooperative signal', cleanup: 'None', evidence: 'Fixture' },
    kind: 'sync', run: (input: { value: string }) => ({ echoed: input.value }),
    ...overrides,
  } as never);
}

describe('Main tool runtime composition root', () => {
  it('starts with an empty catalog and fails closed for an unknown tool', async () => {
    expect(runtime.catalog()).toEqual([]);
    const requestId = randomUUID();
    const result = await runtime.execute({ toolId: 'unknown', input: {}, requestId });

    expect(result).toMatchObject({ status: 'invalid', reason: 'POLICY_ERROR',
      externalOutcome: 'not_started' });
    expect(runtime.audit.findByRequestId(requestId)).toMatchObject([
      { requestId, decision: 'invalid', reason: 'POLICY_ERROR', executionStatus: 'not_started' },
    ]);
  });

  it('executes a registered low-risk tool with a zero-permission renderer identity', async () => {
    registerEcho();
    expect(runtime.catalog()).toEqual([{
      id: 'echo', name: 'Echo', description: 'Safe echo', riskLevel: 'low',
      requiredPermissions: [], requiresApproval: false, enabled: true,
    }]);

    const requestId = randomUUID();
    const result = await runtime.execute({ toolId: 'echo', input: { value: 'ok' }, requestId });

    expect(result).toMatchObject({ status: 'succeeded', requestId,
      data: { echoed: 'ok' }, externalOutcome: 'unknown', executionCompleted: true,
      journalStatus: 'committed' });
    expect(runtime.journal.find(requestId)).toMatchObject({
      state: 'committed', result: { echoed: 'ok' },
    });
    expect(runtime.audit.findByRequestId(requestId).map((event) => event.reason))
      .toEqual(['ALLOWED', 'EXECUTED']);
  });

  it('applies an explicit agent grant only when Main supplies it', async () => {
    registerEcho({ requiredPermissions: ['workspace:read'] });
    const requestId = randomUUID();
    const denied = await runtime.executeAgent({ toolId: 'echo',
      input: { value: 'gated' }, requestId });
    expect(denied).toMatchObject({ status: 'denied', reason: 'MISSING_PERMISSION' });
    const allowedRequestId = randomUUID();
    const allowed = await runtime.executeAgent({ toolId: 'echo',
      input: { value: 'gated' }, requestId: allowedRequestId }, undefined,
    { agentId: randomUUID(), permissions: ['workspace:read'] });
    expect(allowed).toMatchObject({ status: 'succeeded', requestId: allowedRequestId,
      data: { echoed: 'gated' } });
  });

  it('lists and resolves a pending approval and consumes it from an equivalent capability', async () => {
    registerEcho({ requiresApproval: true });
    const owner = {};
    const requestId = randomUUID();
    const first = await runtime.execute({ toolId: 'echo', input: { value: 'approved' }, requestId }, owner);
    expect(first).toMatchObject({ status: 'awaiting_approval', requestId });
    if (first.status !== 'awaiting_approval') throw new Error('expected approval');
    const pending = runtime.listApprovals({ limit: 20, status: 'pending' });
    expect(pending).toEqual([expect.objectContaining({ requestId, toolId: 'echo', status: 'pending' })]);
    const resolved = runtime.resolveApproval(pending[0].id, 'approved');
    expect(resolved).toMatchObject({ requestId, status: 'approved' });
    // No owner: this issues a fresh renderer capability (as after a restart).
    // It has the same stable actor binding, so the approval remains consumable;
    // tool/input/request/approval binding is unchanged.
    const retry = await runtime.execute({ toolId: 'echo', input: { value: 'approved' },
      requestId, approvalId: first.approvalId });
    expect(retry).toMatchObject({ status: 'succeeded', requestId });
  });

  it('denies a tool that requires a permission the renderer identity does not hold', async () => {
    registerEcho({ requiredPermissions: ['filesystem.read'] });
    const requestId = randomUUID();
    const result = await runtime.execute({ toolId: 'echo', input: { value: 'ok' }, requestId });

    expect(result).toMatchObject({ status: 'denied', reason: 'MISSING_PERMISSION',
      externalOutcome: 'not_started' });
    expect(runtime.journal.find(requestId)).toBeUndefined();
  });

  it('reports open intents at startup without replaying them', () => {
    const context = runtime.issueRendererContext();
    const identity = runtime.policy.identity(context);
    if (!identity) throw new Error('expected identity');
    const requestId = randomUUID();
    const hash = executionRequestHash('echo', { value: 'ok' }, identity);
    expect(runtime.journal.begin(requestId, 'echo', hash)).toEqual({ status: 'started' });

    const recovery = runtime.recover();
    expect(recovery).toMatchObject({ status: 'RECONCILE_REQUIRED',
      intents: [{ requestId, state: 'intent' }] });
    if (recovery.status !== 'RECONCILE_REQUIRED') throw new Error('expected open intents');
    expect(journalUnchanged(runtime, requestId)).toBe(true);
  });
});

function journalUnchanged(target: ToolRuntime, requestId: string): boolean {
  const entry = target.journal.find(requestId);
  return entry?.state === 'intent' && entry.result === undefined;
}