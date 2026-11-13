import { z } from 'zod';
import {
  providerConnectionCancelIpcRequestSchema, providerConnectionTestIpcRequestSchema,
} from '../../../shared/ipc.js';
import {
  providerConnectionTestResultSchema, type ProviderConnectionTestResult,
} from '../../../shared/model-provider.js';
import { failure, type ErrorCode, type Result } from '../../../shared/result.js';
import {
  createRequestHandler, IpcFailure, type IpcDiagnostic,
} from './handle-request.js';
import type { IpcSource } from './trusted-source.js';

export interface ProviderConnectionTester {
  testConnection(
    input: unknown,
    signal?: AbortSignal,
  ): Promise<Result<ProviderConnectionTestResult>>;
}

export interface ProviderConnectionCoordinatorLike {
  test(modelConfigId: string): Promise<Result<ProviderConnectionTestResult>>;
  cancel(modelConfigId: string): void;
}

/**
 * Main-only active-test registry. A model may have at most one in-flight test;
 * cancellation aborts the same signal that the provider transport watches.
 */
export class ProviderConnectionCoordinator implements ProviderConnectionCoordinatorLike {
  readonly #active = new Map<string, AbortController>();

  constructor(private readonly tester: ProviderConnectionTester) {}

  async test(modelConfigId: string): Promise<Result<ProviderConnectionTestResult>> {
    if (this.#active.has(modelConfigId)) return failure('CONFLICT');
    const controller = new AbortController();
    this.#active.set(modelConfigId, controller);
    try {
      const result = await this.tester.testConnection({ modelConfigId }, controller.signal);
      return controller.signal.aborted && result.ok ? failure('PROVIDER_CANCELLED') : result;
    } finally {
      if (this.#active.get(modelConfigId) === controller) this.#active.delete(modelConfigId);
    }
  }

  cancel(modelConfigId: string): void {
    this.#active.get(modelConfigId)?.abort();
  }
}

function toIpcFailure(code: ErrorCode): IpcFailure {
  switch (code) {
    case 'IPC_UNAVAILABLE':
    case 'INVALID_RESPONSE':
      return new IpcFailure('INTERNAL_ERROR');
    default:
      return new IpcFailure(code);
  }
}

export interface ProviderConnectionHandlerOptions {
  isAllowed: (event: IpcSource) => boolean;
  coordinator: () => ProviderConnectionCoordinatorLike | undefined;
  diagnose: (diagnostic: IpcDiagnostic) => void;
}

export function createProviderConnectionTestHandler({
  isAllowed, coordinator, diagnose,
}: ProviderConnectionHandlerOptions) {
  return createRequestHandler({
    isAllowed,
    requestSchema: providerConnectionTestIpcRequestSchema,
    responseSchema: providerConnectionTestResultSchema,
    execute: async ([request]) => {
      const active = coordinator();
      if (!active) throw new IpcFailure('DATABASE_ERROR');
      const result = await active.test(request.modelConfigId);
      if (!result.ok) throw toIpcFailure(result.error.code);
      return result.data;
    },
    diagnose,
  });
}

export function createProviderConnectionCancelHandler({
  isAllowed, coordinator, diagnose,
}: ProviderConnectionHandlerOptions) {
  return createRequestHandler({
    isAllowed,
    requestSchema: providerConnectionCancelIpcRequestSchema,
    responseSchema: z.null(),
    execute: ([request]) => {
      const active = coordinator();
      if (!active) throw new IpcFailure('DATABASE_ERROR');
      active.cancel(request.modelConfigId);
      return null;
    },
    diagnose,
  });
}
