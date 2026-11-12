import { performance } from 'node:perf_hooks';
import { configurationTimestampSchema } from '../../../shared/configuration-fields.js';
import type { ModelConfig } from '../../../shared/model-config.js';
import {
  credentialSecretSchema,
  providerConnectionTestRequestSchema, providerConnectionTestResultSchema,
  providerFailureToErrorCode, type ProviderConnectionTestResult,
} from '../../../shared/model-provider.js';
import { failure, type Result } from '../../../shared/result.js';
import { ConfigurationError } from '../database/configuration-repository.js';
import {
  CredentialStoreError, type CredentialStore,
} from '../providers/credential-store.js';
import {
  EndpointPolicyError, resolveEndpoint, type ResolvedEndpoint,
} from '../providers/endpoint-policy.js';
import {
  PROVIDER_TEST_TIMEOUT_MS, ProviderFailure,
  type ProviderMap,
} from '../providers/provider.js';

export interface ModelConfigLookup {
  findModel(id: string): ModelConfig | undefined;
}

export interface ProviderConnectionDependencies {
  now?: () => string;
  resolveEndpoint?: (input: {
    baseUrl: string;
    providerType: 'openai-compatible' | 'ollama';
  }) => Promise<ResolvedEndpoint>;
  timeoutMs?: number;
}

/**
 * Trusted Main-only connection test orchestration. It owns config lookup,
 * endpoint admission, credential retrieval, provider selection, timeout and
 * public error projection. No URL, secret or raw provider error is returned.
 */
export class ProviderConnectionService {
  private readonly now: () => string;
  private readonly resolve: NonNullable<ProviderConnectionDependencies['resolveEndpoint']>;
  private readonly timeoutMs: number;

  constructor(
    private readonly models: ModelConfigLookup,
    private readonly credentials: Pick<CredentialStore, 'get'>,
    private readonly providers: ProviderMap,
    dependencies: ProviderConnectionDependencies = {},
  ) {
    this.now = dependencies.now ?? (() => new Date().toISOString());
    this.resolve = dependencies.resolveEndpoint ?? resolveEndpoint;
    this.timeoutMs = dependencies.timeoutMs !== undefined
      && Number.isInteger(dependencies.timeoutMs)
      && dependencies.timeoutMs >= 1
      && dependencies.timeoutMs <= 60000
      ? dependencies.timeoutMs
      : PROVIDER_TEST_TIMEOUT_MS;
  }

  private fail(error: unknown): Result<ProviderConnectionTestResult> {
    if (error instanceof ConfigurationError) return failure(error.code);
    if (error instanceof EndpointPolicyError) return failure(error.code);
    if (error instanceof CredentialStoreError) return failure(error.code);
    if (error instanceof ProviderFailure) return failure(providerFailureToErrorCode[error.code]);
    return failure('INTERNAL_ERROR');
  }

  async testConnection(
    input: unknown,
    signal?: AbortSignal,
  ): Promise<Result<ProviderConnectionTestResult>> {
    try {
      const request = providerConnectionTestRequestSchema.safeParse(input);
      if (!request.success) throw new ConfigurationError('VALIDATION_ERROR');
      const model = this.models.findModel(request.data.modelConfigId);
      if (!model) throw new ConfigurationError('NOT_FOUND');
      if (signal?.aborted) throw new ProviderFailure('CANCELLED');

      const endpoint = await this.resolve({
        baseUrl: model.baseUrl,
        providerType: model.providerType,
      });
      if (signal?.aborted) throw new ProviderFailure('CANCELLED');

      let credential: string | undefined;
      if (model.credentialRef !== undefined) {
        const stored = await this.credentials.get(model.credentialRef);
        if (stored === undefined || !credentialSecretSchema.safeParse(stored).success) {
          throw new CredentialStoreError('CREDENTIAL_UNAVAILABLE');
        }
        credential = stored;
      }

      const provider = this.providers[model.providerType];
      if (!provider) throw new ProviderFailure('PROVIDER_UNAVAILABLE');

      const started = performance.now();
      await provider.testConnection({
        providerType: model.providerType,
        modelName: model.modelName,
        endpoint,
        ...(credential === undefined ? {} : { credential }),
        timeoutMs: this.timeoutMs,
        ...(signal === undefined ? {} : { signal }),
      });
      const elapsed = Math.max(0, Math.min(600000, Math.round(performance.now() - started)));
      const checkedAt = configurationTimestampSchema.safeParse(this.now());
      if (!checkedAt.success) throw new Error('Invalid clock.');
      return {
        ok: true,
        data: providerConnectionTestResultSchema.parse({
          providerType: model.providerType,
          modelName: model.modelName,
          latencyMs: elapsed,
          checkedAt: checkedAt.data,
        }),
      };
    } catch (error) {
      return this.fail(error);
    }
  }
}