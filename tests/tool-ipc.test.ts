import { describe, expect, it, vi } from 'vitest';
import { createToolCancelHandler, createToolExecuteHandler } from '../src/electron/main/ipc/tool-ipc';
import type { IpcSource } from '../src/electron/main/ipc/trusted-source';
import { failure } from '../src/shared/result';
import type { ToolExecutionResult, ToolCancelStatus } from '../src/shared/ipc';

const requestId = '00000000-0000-4000-8000-000000000020';

function source(): IpcSource {
  return { sender: { marker: 'owner' }, senderFrame: null } as unknown as IpcSource;
}

function result(): ToolExecutionResult {
  return {
    status: 'failed', requestId, reason: 'EXECUTION_CANCELLED', externalOutcome: 'unknown',
    executionCompleted: false, journalStatus: 'failed',
  };
}

function fixture(status: ToolCancelStatus = 'cancelled') {
  const execute = vi.fn(async () => result());
  const cancel = vi.fn((...args: unknown[]): ToolCancelStatus => {
    void args;
    return status;
  });
  const runtime = { execute, cancel };
  const diagnose = vi.fn();
  return {
    execute, cancel, diagnose, runtime,
    executeHandler: createToolExecuteHandler({
      isAllowed: () => true, runtime: () => runtime, diagnose,
    }),
    cancelHandler: createToolCancelHandler({
      isAllowed: () => true, runtime: () => runtime, diagnose,
    }),
  };
}

describe('tool execute and cancel IPC handlers', () => {
  it('passes the timeout and authenticated sender to the runtime', async () => {
    const test = fixture();
    const event = source();
    const request = { toolId: 'echo', input: { value: 'ok' }, requestId, timeoutMs: 250 };

    expect(await test.executeHandler(event, request)).toEqual({ ok: true, data: result() });
    expect(test.execute).toHaveBeenCalledExactlyOnceWith(request, event.sender);
    expect(test.diagnose).not.toHaveBeenCalled();
  });

  it('cancels through the same sender and returns a fixed status', async () => {
    for (const status of ['cancelled', 'already_cancelled', 'not_found'] as const) {
      const test = fixture(status);
      const event = source();
      expect(await test.cancelHandler(event, { requestId }))
        .toEqual({ ok: true, data: { status } });
      expect(test.cancel).toHaveBeenCalledExactlyOnceWith(requestId, event.sender);
    }
  });

  it('fails closed when the runtime is unavailable', async () => {
    const executeHandler = createToolExecuteHandler({
      isAllowed: () => true, runtime: () => undefined, diagnose: vi.fn(),
    });
    const cancelHandler = createToolCancelHandler({
      isAllowed: () => true, runtime: () => undefined, diagnose: vi.fn(),
    });
    expect(await executeHandler(source(), { toolId: 'echo', input: {} }))
      .toEqual(failure('DATABASE_ERROR'));
    expect(await cancelHandler(source(), { requestId })).toEqual(failure('DATABASE_ERROR'));
  });

  it('rejects a forbidden source before invoking the runtime', async () => {
    const execute = vi.fn(async () => result());
    const cancel = vi.fn((): ToolCancelStatus => 'cancelled');
    const executeHandler = createToolExecuteHandler({
      isAllowed: () => false, runtime: () => ({ execute, cancel }), diagnose: vi.fn(),
    });
    const cancelHandler = createToolCancelHandler({
      isAllowed: () => false, runtime: () => ({ execute, cancel }), diagnose: vi.fn(),
    });

    expect(await executeHandler(source(), { toolId: 'echo', input: {} }))
      .toEqual(failure('FORBIDDEN'));
    expect(await cancelHandler(source(), { requestId })).toEqual(failure('FORBIDDEN'));
    expect(execute).not.toHaveBeenCalled();
    expect(cancel).not.toHaveBeenCalled();
  });

  it('rejects renderer context and non-uuid cancellation ids', async () => {
    const test = fixture();
    expect(await test.executeHandler(source(), {
      toolId: 'echo', input: {}, context: {},
    })).toEqual(failure('VALIDATION_ERROR'));
    expect(await test.executeHandler(source(), {
      toolId: 'echo', input: {}, approvalId: requestId,
    })).toEqual(failure('VALIDATION_ERROR'));
    expect(await test.cancelHandler(source(), { requestId: 'bad' }))
      .toEqual(failure('VALIDATION_ERROR'));
    expect(await test.cancelHandler(source(), { requestId, toolId: 'echo' }))
      .toEqual(failure('VALIDATION_ERROR'));
    expect(test.execute).not.toHaveBeenCalled();
    expect(test.cancel).not.toHaveBeenCalled();
  });

  it('rejects a malformed execution result without exposing the runtime payload', async () => {
    const execute = vi.fn(async (): Promise<ToolExecutionResult> =>
      ({ status: 'success', requestId } as unknown as ToolExecutionResult));
    const handler = createToolExecuteHandler({
      isAllowed: () => true, runtime: () => ({ execute, cancel: vi.fn() }), diagnose: vi.fn(),
    });
    expect(await handler(source(), { toolId: 'echo', input: {} }))
      .toEqual(failure('INTERNAL_ERROR'));
  });
});