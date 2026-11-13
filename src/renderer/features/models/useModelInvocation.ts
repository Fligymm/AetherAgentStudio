import { useCallback, useState } from 'react';
import {
  modelInvocationCancelIpcResultSchema, modelInvokeIpcResultSchema,
} from '../../../shared/ipc';
import type { ModelInvocationResult } from '../../../shared/model-invocation';
import type { ErrorCode } from '../../../shared/result';

export type ModelInvocationState =
  | { status: 'running'; cancelling?: boolean }
  | { status: 'success'; result: ModelInvocationResult }
  | { status: 'error'; code: ErrorCode }
  | { status: 'cancelled' };

export const idleModelInvocation: { status: 'idle' } = { status: 'idle' };

/**
 * Renderer-only orchestration for one bounded prompt. The model id and prompt
 * are sent through the trusted preload bridge; endpoint and credential stay in
 * Main and only the fixed public result/error envelope is projected back.
 */
export function useModelInvocation() {
  const [states, setStates] = useState<Record<string, ModelInvocationState>>({});

  const update = useCallback((modelConfigId: string, state: ModelInvocationState) => {
    setStates((current) => ({ ...current, [modelConfigId]: state }));
  }, []);

  const invoke = useCallback(async (modelConfigId: string, prompt: string) => {
    if (!window.aether) {
      update(modelConfigId, { status: 'error', code: 'IPC_UNAVAILABLE' });
      return;
    }
    update(modelConfigId, { status: 'running' });
    try {
      const result = modelInvokeIpcResultSchema.parse(
        await window.aether.invokeModel({ modelConfigId, prompt }),
      );
      if (result.ok) {
        update(modelConfigId, { status: 'success', result: result.data });
      } else if (result.error.code === 'PROVIDER_CANCELLED') {
        update(modelConfigId, { status: 'cancelled' });
      } else {
        update(modelConfigId, { status: 'error', code: result.error.code });
      }
    } catch {
      update(modelConfigId, { status: 'error', code: 'INVALID_RESPONSE' });
    }
  }, [update]);

  const reset = useCallback((modelConfigId: string) => {
    setStates((current) => {
      if (!(modelConfigId in current)) return current;
      const next = { ...current };
      delete next[modelConfigId];
      return next;
    });
  }, []);

  const cancel = useCallback(async (modelConfigId: string) => {
    if (!window.aether) return;
    setStates((current) => current[modelConfigId]?.status === 'running'
      ? { ...current, [modelConfigId]: { status: 'running', cancelling: true } }
      : current);
    try {
      modelInvocationCancelIpcResultSchema.parse(
        await window.aether.cancelModelInvocation({ modelConfigId }),
      );
    } catch {
      // The pending invocation still settles through its own fixed result path.
    }
  }, []);

  return { states, invoke, cancel, reset };
}