import type { ModelProviderType } from '../../../shared/model-config.js';
import type { ProviderFailureCode } from '../../../shared/model-provider.js';
import type { ResolvedEndpoint } from './endpoint-policy.js';

export const PROVIDER_TEST_TIMEOUT_MS = 10_000;
export const MODEL_INVOCATION_TIMEOUT_MS = 120_000;
export const MAX_PROVIDER_RESPONSE_BYTES = 256 * 1024;

/** Fixed Main-only failure. Raw transport, provider and credential errors stay out. */
export class ProviderFailure extends Error {
  constructor(readonly code: ProviderFailureCode) {
    super(code);
    this.name = 'ProviderFailure';
  }
}

export interface ProviderTestRequest {
  readonly providerType: ModelProviderType;
  readonly modelName: string;
  readonly endpoint: ResolvedEndpoint;
  readonly credential?: string;
  readonly timeoutMs: number;
  readonly signal?: AbortSignal;
}

export interface ProviderInvocationRequest extends ProviderTestRequest {
  readonly prompt: string;
}

export interface ProviderInvocationResult {
  readonly text: string;
  readonly truncated: boolean;
}

export interface ModelProvider {
  readonly providerType: ModelProviderType;
  testConnection(request: ProviderTestRequest): Promise<void>;
  invoke(request: ProviderInvocationRequest): Promise<ProviderInvocationResult>;
}

export type ProviderMap = Record<ModelProviderType, ModelProvider>;