import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseManager } from '../src/electron/main/database/database-manager';
import { createToolExecuteHandler } from '../src/electron/main/ipc/tool-ipc';
import type { IpcSource } from '../src/electron/main/ipc/trusted-source';
import { TEXT_NORMALIZE_TOOL } from '../src/electron/main/tools/builtin/text-normalize';
import { createToolRuntime, type ToolRuntime } from '../src/electron/main/tools/runtime';

let directory: string;
let manager: DatabaseManager;
let runtime: ToolRuntime;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'aether-text-normalize-'));
  manager = new DatabaseManager(directory);
  await manager.initialize();
  runtime = createToolRuntime(manager, { builtins: true });
});
afterEach(async () => {
  manager.close();
  await rm(directory, { recursive: true, force: true });
});

function source(): IpcSource {
  return { sender: { marker: 'renderer' }, senderFrame: null } as unknown as IpcSource;
}

describe('P2-1 text.normalize production tool', () => {
  it('is the only catalog entry, has no permission or approval requirement, and stays low risk', () => {
    expect(runtime.catalog()).toMatchObject([{
      id: 'text.normalize', name: 'Normalize text', riskLevel: 'low',
      requiredPermissions: [], requiresApproval: false, enabled: true,
    }]);
    expect(runtime.registry.list()).toHaveLength(1);
  });

  it('executes through the real IPC handler with audit and committed journal', async () => {
    const diagnose = vi.fn();
    const handler = createToolExecuteHandler({
      isAllowed: () => true, runtime: () => runtime, diagnose,
    });
    const requestId = randomUUID();
    const response = await handler(source(), {
      toolId: 'text.normalize',
      input: { text: '  A \n\t B  ', lowercase: true },
      requestId,
    });

    expect(response).toMatchObject({ ok: true, data: {
      status: 'succeeded', requestId, data: { text: 'a b' },
      externalOutcome: 'unknown', executionCompleted: true, journalStatus: 'committed',
    } });
    expect(diagnose).not.toHaveBeenCalled();
    expect(runtime.audit.findByRequestId(requestId).map((event) => event.reason))
      .toEqual(['ALLOWED', 'EXECUTED']);
    expect(runtime.journal.find(requestId)).toMatchObject({
      state: 'committed', result: { text: 'a b' },
    });
  });

  it('replays the committed result and rejects a changed input for the same requestId', async () => {
    const requestId = randomUUID();
    const first = await runtime.execute({
      toolId: 'text.normalize', input: { text: '  one  ' }, requestId,
    });
    expect(first).toMatchObject({ status: 'succeeded', data: { text: 'one' } });

    const conflict = await runtime.execute({
      toolId: 'text.normalize', input: { text: '  two  ' }, requestId,
    });
    expect(conflict).toMatchObject({ status: 'invalid', reason: 'REQUEST_CONFLICT',
      externalOutcome: 'not_started' });
    expect(runtime.journal.find(requestId)).toMatchObject({ state: 'committed',
      result: { text: 'one' } });

    const replay = await runtime.execute({
      toolId: 'text.normalize', input: { text: '  one  ' }, requestId,
    });
    expect(replay).toMatchObject({ status: 'succeeded', data: { text: 'one' }, replayed: true });
  });

  it('fails closed for unknown tools and invalid input without creating a journal', async () => {
    const unknownId = randomUUID();
    expect(await runtime.execute({ toolId: 'text.unknown', input: {}, requestId: unknownId }))
      .toMatchObject({ status: 'invalid', reason: 'POLICY_ERROR' });
    expect(runtime.journal.find(unknownId)).toBeUndefined();

    const blankId = randomUUID();
    expect(await runtime.execute({
      toolId: 'text.normalize', input: { text: '   ' }, requestId: blankId,
    })).toMatchObject({ status: 'invalid', reason: 'INVALID_PARAMETERS' });
    expect(runtime.journal.find(blankId)).toBeUndefined();

    const controlId = randomUUID();
    expect(await runtime.execute({
      toolId: 'text.normalize', input: { text: `a${String.fromCharCode(0)}b` }, requestId: controlId,
    })).toMatchObject({ status: 'invalid', reason: 'INVALID_PARAMETERS' });
    expect(runtime.journal.find(controlId)).toBeUndefined();
  });

  it('denies a tool that requires a permission the zero-permission renderer lacks', async () => {
    runtime.registry.register({ ...TEXT_NORMALIZE_TOOL, id: 'text.permission-probe',
      requiredPermissions: ['filesystem.read'] });
    const requestId = randomUUID();
    expect(await runtime.execute({
      toolId: 'text.permission-probe', input: { text: 'x' }, requestId,
    })).toMatchObject({ status: 'denied', reason: 'MISSING_PERMISSION',
      externalOutcome: 'not_started' });
    expect(runtime.journal.find(requestId)).toBeUndefined();
  });

  it('accepts the bounded timeout option; sync invocation is not preemptible', async () => {
    const requestId = randomUUID();
    expect(await runtime.execute({
      toolId: 'text.normalize', input: { text: '  ok  ' }, requestId, timeoutMs: 250,
    })).toMatchObject({ status: 'succeeded', data: { text: 'ok' } });
    expect(runtime.cancel(requestId)).toBe('not_found');
  });
});