import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { DatabaseManager } from '../src/electron/main/database/database-manager';
import { createToolRuntime, type ToolRuntime } from '../src/electron/main/tools/runtime';
import { executionRequestHash } from '../src/electron/main/tools/execution-journal';

const hash = 'a'.repeat(64);
let directory: string;
let manager: DatabaseManager;
let runtime: ToolRuntime;
let run: ReturnType<typeof vi.fn>;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'aether-runtime-reconcile-'));
  manager = new DatabaseManager(directory);
  await manager.initialize();
  runtime = createToolRuntime(manager);
  run = vi.fn((input: { value: string }) => ({ echoed: input.value }));
  runtime.registry.register({
    id: 'echo', name: 'Echo', description: 'Safe echo',
    inputSchema: z.strictObject({ value: z.string().min(1) }),
    outputSchema: z.strictObject({ echoed: z.string() }),
    projectOutput: (value: unknown) => value,
    riskLevel: 'low', requiredPermissions: [], requiresApproval: false, enabled: true,
    lifecycleReview: {
      tasks: 'None', owner: 'Reconciliation test', rejection: 'Reject invalid',
      cancellation: 'Not applicable', cleanup: 'None', evidence: 'Fixture',
    },
    kind: 'sync', run,
  } as never);
});
afterEach(async () => {
  runtime.cancelAll();
  manager.close();
  await rm(directory, { recursive: true, force: true });
});

function evidence(requestId: string) {
  return {
    requestId, outcome: 'effect_present', source: 'manual_os' as const,
    reference: 'TICKET-7', observedAt: new Date().toISOString(), operator: 'operator-1',
  };
}

describe('ToolRuntime reconciliation boundary', () => {
  it('accepts a Main-only context, closes the intent, and never invokes the tool', async () => {
    const requestId = randomUUID();
    const identity = runtime.authority.verify(runtime.issueRendererContext());
    if (!identity) throw new Error('expected renderer identity');
    runtime.journal.begin(requestId, 'echo',
      executionRequestHash('echo', { value: 'ok' }, identity));

    expect(runtime.reconcileOpenIntent(evidence(requestId),
      runtime.issueReconciliationContext())).toMatchObject({
      status: 'reconciled', requestId, outcome: 'effect_present',
      journalState: 'failed', reason: 'RECONCILED_EFFECT_PRESENT',
    });
    expect(run).not.toHaveBeenCalled();
    expect(runtime.invocations.activeCount).toBe(0);
    expect(runtime.recover()).toEqual({ status: 'NO_OPEN_INTENTS' });
    expect(runtime.journal.find(requestId)).toMatchObject({
      state: 'failed', reason: 'RECONCILED_EFFECT_PRESENT',
    });

    // A retry with the same requestId must fail closed, not replay a success.
    expect(await runtime.execute({ toolId: 'echo', input: { value: 'ok' }, requestId }, {}))
      .toMatchObject({ status: 'failed', reason: 'RECONCILED_EFFECT_PRESENT',
        executionCompleted: false, journalStatus: 'failed' });
    expect(run).not.toHaveBeenCalled();
    expect(runtime.audit.findByRequestId(requestId).map((event) => event.reason))
      .not.toContain('EXECUTED');
  });

  it('rejects the zero-permission renderer context without touching the intent', () => {
    const requestId = randomUUID();
    runtime.journal.begin(requestId, 'echo', hash);

    expect(runtime.reconcileOpenIntent(evidence(requestId),
      runtime.issueRendererContext())).toMatchObject({
      status: 'unauthorized', reason: 'RECONCILIATION_UNAUTHORIZED',
    });
    expect(run).not.toHaveBeenCalled();
    expect(runtime.journal.find(requestId)?.state).toBe('intent');
  });
});