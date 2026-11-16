import type { ToolInvocation } from '../tools/runtime.js';
import type { ToolExecutionResult, ToolCancelStatus } from '../../../shared/ipc.js';
import {
  toolCancelIpcRequestSchema, toolCancelPayloadSchema,
  toolExecuteIpcRequestSchema, toolExecutionResultSchema,
} from '../../../shared/ipc.js';
import { createRequestHandler, IpcFailure, type IpcDiagnostic } from './handle-request.js';
import type { IpcSource } from './trusted-source.js';

/** Minimal Main-side surface; the concrete ToolRuntime provides these methods. */
export interface ToolInvocationRuntime {
  execute(invocation: ToolInvocation, owner?: object): Promise<ToolExecutionResult>;
  cancel(requestId: string, owner?: object): ToolCancelStatus;
}

export interface ToolHandlerOptions {
  isAllowed: (event: IpcSource) => boolean;
  runtime: () => ToolInvocationRuntime | undefined;
  diagnose: (diagnostic: IpcDiagnostic) => void;
}

/**
 * Renderer supplies only toolId/input/requestId/timeoutMs. The owner is the
 * authenticated IPC sender, and Main still issues the execution context.
 */
export function createToolExecuteHandler({
  isAllowed, runtime, diagnose,
}: ToolHandlerOptions) {
  return createRequestHandler({
    isAllowed,
    requestSchema: toolExecuteIpcRequestSchema,
    responseSchema: toolExecutionResultSchema,
    execute: ([request], event) => {
      const active = runtime();
      if (!active) throw new IpcFailure('DATABASE_ERROR');
      // The renderer never supplies context; Main issues a zero-permission identity.
      return active.execute(request, event.sender);
    },
    diagnose,
  });
}

/** Cancel is scoped to the same authenticated sender that owns the invocation. */
export function createToolCancelHandler({
  isAllowed, runtime, diagnose,
}: ToolHandlerOptions) {
  return createRequestHandler({
    isAllowed,
    requestSchema: toolCancelIpcRequestSchema,
    responseSchema: toolCancelPayloadSchema,
    execute: ([request], event) => {
      const active = runtime();
      if (!active) throw new IpcFailure('DATABASE_ERROR');
      return { status: active.cancel(request.requestId, event.sender) };
    },
    diagnose,
  });
}