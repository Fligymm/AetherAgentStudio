import { describe, expect, it, vi } from 'vitest';
import {
  createProviderConnectionCancelHandler, createProviderConnectionTestHandler,
  ProviderConnectionCoordinator, type ProviderConnectionCoordinatorLike,
} from '../src/electron/main/ipc/provider-connection-ipc';
import type { IpcSource } from '../src/electron/main/ipc/trusted-source';
import type { ProviderConnectionTestResult } from '../src/shared/model-provider';
import { failure, type Result } from '../src/shared/result';

const id = '00000000-0000-4000-8000-000000000001';
const result: ProviderConnectionTestResult = {
  providerType: 'openai-compatible', modelName: 'test-model', latencyMs: 12,
  checkedAt: '2026-11-12T01:00:00.000Z',
};
const success: Result<ProviderConnectionTestResult> = { ok: true, data: result };
const event = {} as IpcSource;

function coordinatorFixture(value: Result<ProviderConnectionTestResult> = success) {
  const testConnection = vi.fn(async () => value);
  const coordinator = new ProviderConnectionCoordinator({ testConnection });
  return { coordinator, testConnection };
}

function handlerFixture(coordinator: ProviderConnectionCoordinatorLike | undefined,
  allowed = true) {
  const diagnose = vi.fn();
  return {
    diagnose,
    invoke: createProviderConnectionTestHandler({
      isAllowed: () => allowed, coordinator: () => coordinator, diagnose,
    }),
  };
}

describe('provider connection coordinator', () => {
  it('runs one test with a Main-owned abort signal and releases it', async () => {
    const fixture = coordinatorFixture();
    expect(await fixture.coordinator.test(id)).toEqual(success);
    expect(fixture.testConnection).toHaveBeenCalledWith(
      { modelConfigId: id }, expect.any(AbortSignal),
    );
    expect(await fixture.coordinator.test(id)).toEqual(success);
    expect(fixture.testConnection).toHaveBeenCalledTimes(2);
  });

  it('rejects a duplicate in-flight test for the same model', async () => {
    let release: ((value: Result<ProviderConnectionTestResult>) => void) | undefined;
    const testConnection = vi.fn(() => new Promise<Result<ProviderConnectionTestResult>>(
      (resolve) => { release = resolve; },
    ));
    const coordinator = new ProviderConnectionCoordinator({ testConnection });
    const first = coordinator.test(id);
    expect(await coordinator.test(id)).toEqual(failure('CONFLICT'));
    release?.(success);
    expect(await first).toEqual(success);
    expect(testConnection).toHaveBeenCalledTimes(1);
  });

  it('aborts the active signal and allows a later retry', async () => {
    let signal: AbortSignal | undefined;
    let calls = 0;
    const testConnection = vi.fn((_input: unknown, activeSignal?: AbortSignal) => {
      calls += 1;
      if (calls > 1) return Promise.resolve(success);
      signal = activeSignal;
      return new Promise<Result<ProviderConnectionTestResult>>((resolve) => {
        activeSignal?.addEventListener('abort', () => resolve(failure('PROVIDER_CANCELLED')),
          { once: true });
      });
    });
    const coordinator = new ProviderConnectionCoordinator({ testConnection });
    const pending = coordinator.test(id);
    expect(signal?.aborted).toBe(false);
    coordinator.cancel(id);
    expect(signal?.aborted).toBe(true);
    expect(await pending).toEqual(failure('PROVIDER_CANCELLED'));
    expect(await coordinator.test(id)).toEqual(success);
    expect(testConnection).toHaveBeenCalledTimes(2);
  });

  it('does not report success after cancellation even if the tester ignores the signal', async () => {
    let release: ((value: Result<ProviderConnectionTestResult>) => void) | undefined;
    const testConnection = vi.fn(() => new Promise<Result<ProviderConnectionTestResult>>(
      (resolve) => { release = resolve; },
    ));
    const coordinator = new ProviderConnectionCoordinator({ testConnection });
    const pending = coordinator.test(id);
    coordinator.cancel(id);
    release?.(success);
    expect(await pending).toEqual(failure('PROVIDER_CANCELLED'));
  });

  it('makes cancellation idempotent for an unknown model', () => {
    const fixture = coordinatorFixture();
    expect(() => fixture.coordinator.cancel('00000000-0000-4000-8000-000000000099'))
      .not.toThrow();
  });
});

describe('provider connection IPC handlers', () => {
  it('forwards a valid request and returns only the public result', async () => {
    const fixture = coordinatorFixture();
    const handler = handlerFixture(fixture.coordinator);
    expect(await handler.invoke(event, { modelConfigId: id })).toEqual(success);
    expect(handler.diagnose).not.toHaveBeenCalled();
  });

  it('rejects extra fields, missing ids and multiple arguments before the coordinator', async () => {
    const fixture = coordinatorFixture();
    const handler = handlerFixture(fixture.coordinator);
    for (const args of [
      [], [undefined], [{ modelConfigId: 'bad' }],
      [{ modelConfigId: id, baseUrl: 'https://api.example.test/v1' }],
      [{ modelConfigId: id }, { modelConfigId: id }],
    ]) {
      expect(await Reflect.apply(handler.invoke, undefined, [event, ...args]))
        .toEqual(failure('VALIDATION_ERROR'));
    }
    expect(fixture.testConnection).not.toHaveBeenCalled();
  });

  it('rejects an untrusted source before parsing arguments', async () => {
    const fixture = coordinatorFixture();
    const handler = handlerFixture(fixture.coordinator, false);
    expect(await handler.invoke(event, { modelConfigId: id })).toEqual(failure('FORBIDDEN'));
    expect(fixture.testConnection).not.toHaveBeenCalled();
    expect(handler.diagnose).toHaveBeenCalledWith({
      requestId: expect.any(String), code: 'FORBIDDEN', stage: 'source',
    });
  });

  it('fails closed when the provider service is unavailable', async () => {
    const handler = handlerFixture(undefined);
    expect(await handler.invoke(event, { modelConfigId: id })).toEqual(failure('DATABASE_ERROR'));
  });

  it.each([
    'PROVIDER_TIMEOUT', 'PROVIDER_CANCELLED', 'ENDPOINT_REJECTED',
    'CREDENTIAL_UNAVAILABLE', 'PROVIDER_AUTH_FAILED', 'PROVIDER_UNAVAILABLE',
    'PROVIDER_RESPONSE_INVALID',
  ] as const)('preserves the fixed provider failure %s', async (code) => {
    const fixture = coordinatorFixture(failure(code));
    const handler = handlerFixture(fixture.coordinator);
    expect(await handler.invoke(event, { modelConfigId: id })).toEqual(failure(code));
  });

  it('maps an impossible IPC-only failure to an internal error', async () => {
    const fixture = coordinatorFixture(failure('IPC_UNAVAILABLE'));
    const handler = handlerFixture(fixture.coordinator);
    expect(await handler.invoke(event, { modelConfigId: id })).toEqual(failure('INTERNAL_ERROR'));
  });

  it('does not trust malformed coordinator output', async () => {
    const coordinator: ProviderConnectionCoordinatorLike = {
      test: vi.fn().mockResolvedValue({ ok: true, data: { ...result, apiKey: 'secret' } }),
      cancel: vi.fn(),
    };
    const handler = handlerFixture(coordinator);
    expect(await handler.invoke(event, { modelConfigId: id })).toEqual(failure('INTERNAL_ERROR'));
    expect(JSON.stringify(handler.diagnose.mock.calls)).not.toContain('secret');
  });

  it('cancels through the same model id and returns only null', async () => {
    const coordinator: ProviderConnectionCoordinatorLike = {
      test: vi.fn(), cancel: vi.fn(),
    };
    const diagnose = vi.fn();
    const invoke = createProviderConnectionCancelHandler({
      isAllowed: () => true, coordinator: () => coordinator, diagnose,
    });
    expect(await invoke(event, { modelConfigId: id })).toEqual({ ok: true, data: null });
    expect(coordinator.cancel).toHaveBeenCalledExactlyOnceWith(id);
    for (const args of [[], [{ modelConfigId: 'bad' }], [{ modelConfigId: id, credential: 'x' }]]) {
      expect(await Reflect.apply(invoke, undefined, [event, ...args]))
        .toEqual(failure('VALIDATION_ERROR'));
    }
    expect(coordinator.cancel).toHaveBeenCalledTimes(1);
  });
});
