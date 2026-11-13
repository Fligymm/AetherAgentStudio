import { z } from 'zod';
import {
  modelInvocationCancelIpcRequestSchema, modelInvokeIpcRequestSchema,
} from '../../../shared/ipc.js';
import {
  modelInvocationResultSchema,
  type ModelInvocationRequest, type ModelInvocationResult,
} from '../../../shared/model-invocation.js';
import { failure, type ErrorCode, type Result } from '../../../shared/result.js';
import {
  createRequestHandler, IpcFailure, type IpcDiagnostic,
} from './handle-request.js';
import type { IpcSource } from './trusted-source.js';

export interface ModelInvoker {
  invoke(
    input: unknown,
    signal?: AbortSignal,
  ): Promise<Result<ModelInvocationResult>>;
}

export interface ModelInvocationCoordinatorLike {
  invoke(request: ModelInvocationRequest): Promise<Result<ModelInvocationResult>>;
  cancel(modelConfigId: string): void;
}

/**
 * Main-only active-invocation registry. A model may have at most one in-flight
 * request; cancellation aborts the same signal the HTTP transport watches.
 */
export class ModelInvocationCoordinator implements ModelInvocationCoordinatorLike {
  readonly #active = new Map<string, AbortController>();

  constructor(private readonly invoker: ModelInvoker) {}

  async invoke(
    request: ModelInvocationRequest,
  ): Promise<Result<ModelInvocationResult>> {
    if (this.#active.has(request.modelConfigId)) return failure('CONFLICT');
    const controller = new AbortController();
    this.#active.set(request.modelConfigId, controller);
    try {
      const result = await this.invoker.invoke(request, controller.signal);
      return controller.signal.aborted ? failure('PROVIDER_CANCELLED') : result;
    } finally {
      if (this.#active.get(request.modelConfigId) === controller) {
        this.#active.delete(request.modelConfigId);
      }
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

export interface ModelInvocationHandlerOptions {
  isAllowed: (event: IpcSource) => boolean;
  coordinator: () => ModelInvocationCoordinatorLike | undefined;
  diagnose: (diagnostic: IpcDiagnostic) => void;
}

export function createModelInvokeHandler({
  isAllowed, coordinator, diagnose,
}: ModelInvocationHandlerOptions) {
  return createRequestHandler({
    isAllowed,
    requestSchema: modelInvokeIpcRequestSchema,
    responseSchema: modelInvocationResultSchema,
    execute: async ([request]) => {
      const active = coordinator();
      if (!active) throw new IpcFailure('DATABASE_ERROR');
      const result = await active.invoke(request);
      if (!result.ok) throw toIpcFailure(result.error.code);
      return result.data;
    },
    diagnose,
  });
}

export function createModelInvocationCancelHandler({
  isAllowed, coordinator, diagnose,
}: ModelInvocationHandlerOptions) {
  return createRequestHandler({
    isAllowed,
    requestSchema: modelInvocationCancelIpcRequestSchema,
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