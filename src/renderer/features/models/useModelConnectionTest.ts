import { useCallback, useState } from 'react';
import {
  providerConnectionCancelIpcResultSchema, providerConnectionTestIpcResultSchema,
} from '../../../shared/ipc';
import type { ProviderConnectionTestResult } from '../../../shared/model-provider';
import type { ErrorCode } from '../../../shared/result';

export type ModelConnectionTestState =
  | { status: 'testing'; cancelling?: boolean }
  | { status: 'success'; result: ProviderConnectionTestResult }
  | { status: 'error'; code: ErrorCode }
  | { status: 'cancelled' };

export const idleModelConnectionTest: { status: 'idle' } = { status: 'idle' };

/**
 * Renderer-only orchestration. It sends a model configuration ID, never a URL
 * or credential, and only projects the fixed public result/error envelope.
 */
export function useModelConnectionTest() {
  const [states, setStates] = useState<Record<string, ModelConnectionTestState>>({});

  const update = useCallback((modelConfigId: string, state: ModelConnectionTestState) => {
    setStates((current) => ({ ...current, [modelConfigId]: state }));
  }, []);

  const test = useCallback(async (modelConfigId: string) => {
    if (!window.aether) {
      update(modelConfigId, { status: 'error', code: 'IPC_UNAVAILABLE' });
      return;
    }
    update(modelConfigId, { status: 'testing' });
    try {
      const result = providerConnectionTestIpcResultSchema.parse(
        await window.aether.testProviderConnection({ modelConfigId }),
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
    setStates((current) => current[modelConfigId]?.status === 'testing'
      ? { ...current, [modelConfigId]: { status: 'testing', cancelling: true } }
      : current);
    try {
      providerConnectionCancelIpcResultSchema.parse(
        await window.aether.cancelProviderConnection({ modelConfigId }),
      );
    } catch {
      // The pending test still settles through its own fixed result path.
    }
  }, []);

  return { states, test, cancel, reset };
}
