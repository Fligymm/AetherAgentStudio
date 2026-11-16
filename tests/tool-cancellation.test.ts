import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { DatabaseManager } from '../src/electron/main/database/database-manager';
import { createToolRuntime, type ToolRuntime } from '../src/electron/main/tools/runtime';
import { ToolInvocationRegistry } from '../src/electron/main/tools/tool-invocations';
import type { CompletionPort } from '../src/electron/main/tools/tool-lifecycle';

const schema = z.strictObject({ value: z.string().min(1) });
const outputSchema = z.strictObject({ echoed: z.string() });
const review = {
  tasks: 'None', owner: 'Cancellation test', rejection: 'Reject invalid',
  cancellation: 'Cooperative signal', cleanup: 'None', evidence: 'Fixture',
};
let directory: string;
let manager: DatabaseManager;
let runtime: ToolRuntime;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'aether-tool-cancel-'));
  manager = new DatabaseManager(directory);
  await manager.initialize();
  runtime = createToolRuntime(manager);
});
afterEach(async () => {
  runtime.cancelAll();
  manager.close();
  await rm(directory, { recursive: true, force: true });
});

function registerAsync(
  start: (input: { value: string }, port: CompletionPort, signal: AbortSignal) => undefined,
) {
  runtime.registry.register({
    id: 'echo', name: 'Echo', description: 'Safe echo', inputSchema: schema,
    outputSchema, projectOutput: (value: unknown) => value,
    riskLevel: 'low', requiredPermissions: [], requiresApproval: false, enabled: true,
    lifecycleReview: review, kind: 'async', start,
  } as never);
}

function registerSync(run = (input: { value: string }) => ({ echoed: input.value })) {
  runtime.registry.register({
    id: 'echo', name: 'Echo', description: 'Safe echo', inputSchema: schema,
    outputSchema, projectOutput: (value: unknown) => value,
    riskLevel: 'low', requiredPermissions: [], requiresApproval: false, enabled: true,
    lifecycleReview: { ...review, cancellation: 'Not applicable' }, kind: 'sync', run,
  } as never);
}

function invocation(requestId: string, timeoutMs?: number) {
  return { toolId: 'echo', input: { value: 'ok' }, requestId,
    ...(timeoutMs === undefined ? {} : { timeoutMs }) };
}

describe('tool invocation cancellation', () => {
  it('aborts before the executor starts and is idempotent at the registry boundary', () => {
    const registry = new ToolInvocationRegistry();
    const owner = {};
    const requestId = randomUUID();
    const handle = registry.begin(requestId, owner);
    expect(handle).toBeDefined();
    expect(handle?.signal.aborted).toBe(false);

    expect(registry.cancel(requestId, owner)).toBe('cancelled');
    expect(handle?.signal.aborted).toBe(true);
    expect(registry.cancel(requestId, owner)).toBe('already_cancelled');
    handle?.finish();
    expect(registry.cancel(requestId, owner)).toBe('not_found');
    expect(registry.activeCount).toBe(0);
  });

  it('cancels an in-flight cooperative tool and records a terminal failure', async () => {
    registerAsync((input, port, signal) => {
      signal.addEventListener('abort', () => { port.fail(); port.quiescent(); }, { once: true });
    });
    const owner = {};
    const requestId = randomUUID();
    const pending = runtime.execute(invocation(requestId), owner);
    expect(runtime.invocations.activeCount).toBe(1);

    expect(runtime.cancel(requestId, owner)).toBe('cancelled');
    expect(await pending).toMatchObject({
      status: 'failed', reason: 'EXECUTION_CANCELLED', externalOutcome: 'unknown',
      executionCompleted: false, journalStatus: 'failed',
    });
    expect(runtime.invocations.activeCount).toBe(0);
    expect(runtime.journal.find(requestId)).toMatchObject({
      state: 'failed', reason: 'EXECUTION_CANCELLED',
    });
    expect(runtime.audit.findByRequestId(requestId).map((event) => event.reason))
      .toEqual(['ALLOWED', 'EXECUTION_CANCELLED']);
  });

  it('keeps the first cancellation idempotent while the invocation is still active', async () => {
    registerAsync(() => undefined);
    const owner = {};
    const requestId = randomUUID();
    const pending = runtime.execute(invocation(requestId), owner);

    expect(runtime.cancel(requestId, owner)).toBe('cancelled');
    expect(runtime.cancel(requestId, owner)).toBe('already_cancelled');
    expect(await pending).toMatchObject({
      status: 'failed', reason: 'EXECUTION_CANCELLED', journalStatus: 'failed',
    });
  });

  it('reports not_found for an unknown or completed requestId', async () => {
    const owner = {};
    expect(runtime.cancel(randomUUID(), owner)).toBe('not_found');

    registerSync();
    const requestId = randomUUID();
    expect(await runtime.execute(invocation(requestId), owner)).toMatchObject({
      status: 'succeeded', requestId,
    });
    expect(runtime.cancel(requestId, owner)).toBe('not_found');
  });

  it('times out an uncooperative tool and refuses a late cancel', async () => {
    registerAsync(() => undefined);
    const owner = {};
    const requestId = randomUUID();
    expect(await runtime.execute(invocation(requestId, 10), owner)).toMatchObject({
      status: 'failed', reason: 'EXECUTION_TIMED_OUT', externalOutcome: 'unknown',
      executionCompleted: false, journalStatus: 'failed',
    });
    expect(runtime.journal.find(requestId)).toMatchObject({
      state: 'failed', reason: 'EXECUTION_TIMED_OUT',
    });
    expect(runtime.cancel(requestId, owner)).toBe('not_found');
  });

  it('cancels only invocations owned by the destroyed window', async () => {
    registerAsync(() => undefined);
    const ownerA = {};
    const ownerB = {};
    const first = randomUUID();
    const second = randomUUID();
    const pendingA = runtime.execute(invocation(first), ownerA);
    const pendingB = runtime.execute(invocation(second), ownerB);

    expect(runtime.cancel(first, ownerB)).toBe('not_found');
    runtime.cancelOwner(ownerA);
    expect(await pendingA).toMatchObject({
      status: 'failed', reason: 'EXECUTION_CANCELLED',
    });
    expect(runtime.cancel(second, ownerA)).toBe('not_found');
    expect(runtime.cancel(second, ownerB)).toBe('cancelled');
    expect(await pendingB).toMatchObject({
      status: 'failed', reason: 'EXECUTION_CANCELLED',
    });
  });

  it('ignores a late result after cancellation without changing the failed journal', async () => {
    let latePort: CompletionPort | undefined;
    registerAsync((input, port) => { latePort = port; });
    const owner = {};
    const requestId = randomUUID();
    const pending = runtime.execute(invocation(requestId), owner);

    expect(runtime.cancel(requestId, owner)).toBe('cancelled');
    expect(await pending).toMatchObject({
      status: 'failed', reason: 'EXECUTION_CANCELLED', journalStatus: 'failed',
    });
    latePort?.complete({ echoed: 'late' });
    latePort?.quiescent();

    expect(runtime.journal.find(requestId)).toMatchObject({
      state: 'failed', reason: 'EXECUTION_CANCELLED',
    });
    expect(runtime.audit.findByRequestId(requestId).map((event) => event.reason))
      .not.toContain('EXECUTED');
  });

  it('rejects a concurrent execute with the same requestId before a second run starts', async () => {
    let starts = 0;
    registerAsync(() => { starts += 1; });
    const owner = {};
    const requestId = randomUUID();
    const first = runtime.execute(invocation(requestId), owner);
    const second = await runtime.execute(invocation(requestId), owner);

    expect(second).toMatchObject({
      status: 'invalid', reason: 'REQUEST_CONFLICT', externalOutcome: 'not_started',
    });
    expect(starts).toBe(1);
    expect(runtime.cancel(requestId, owner)).toBe('cancelled');
    await first;
    expect(runtime.audit.findByRequestId(requestId).map((event) => event.reason))
      .toContain('REQUEST_CONFLICT');
  });
});