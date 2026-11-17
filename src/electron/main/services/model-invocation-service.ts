import { performance } from 'node:perf_hooks';
import { configurationTimestampSchema } from '../../../shared/configuration-fields.js';
import type { ModelConfig } from '../../../shared/model-config.js';
import {
  MODEL_INVOCATION_LIMITS,
  modelInvocationRequestSchema, modelInvocationResultSchema,
  type ModelInvocationResult,
} from '../../../shared/model-invocation.js';
import {
  credentialSecretSchema, providerFailureToErrorCode,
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
  MODEL_INVOCATION_TIMEOUT_MS, ProviderFailure,
  type ProviderMap,
} from '../providers/provider.js';

export interface InvocationModelLookup {
  findModel(id: string): ModelConfig | undefined;
}

export interface ModelInvocationDependencies {
  now?: () => string;
  resolveEndpoint?: (input: {
    baseUrl: string;
    providerType: 'openai-compatible' | 'ollama';
  }) => Promise<ResolvedEndpoint>;
  timeoutMs?: number;
}

/**
 * Trusted Main-only one-shot invocation. It accepts only a saved model id and a
 * bounded prompt, keeps endpoint/credential selection in Main, and returns a
 * bounded text projection without raw provider data.
 */
export class ModelInvocationService {
  private readonly now: () => string;
  private readonly resolve: NonNullable<ModelInvocationDependencies['resolveEndpoint']>;
  private readonly timeoutMs: number;

  constructor(
    private readonly models: InvocationModelLookup,
    private readonly credentials: Pick<CredentialStore, 'get'>,
    private readonly providers: ProviderMap,
    dependencies: ModelInvocationDependencies = {},
  ) {
    this.now = dependencies.now ?? (() => new Date().toISOString());
    this.resolve = dependencies.resolveEndpoint ?? resolveEndpoint;
    this.timeoutMs = dependencies.timeoutMs !== undefined
      && Number.isInteger(dependencies.timeoutMs)
      && dependencies.timeoutMs >= 1
      && dependencies.timeoutMs <= 600000
      ? dependencies.timeoutMs
      : MODEL_INVOCATION_TIMEOUT_MS;
  }

  private fail(error: unknown): Result<ModelInvocationResult> {
    if (error instanceof ConfigurationError) return failure(error.code);
    if (error instanceof EndpointPolicyError) return failure(error.code);
    if (error instanceof CredentialStoreError) return failure(error.code);
    if (error instanceof ProviderFailure) return failure(providerFailureToErrorCode[error.code]);
    return failure('INTERNAL_ERROR');
  }

  async invoke(
    input: unknown,
    signal?: AbortSignal,
  ): Promise<Result<ModelInvocationResult>> {
    try {
      const request = modelInvocationRequestSchema.safeParse(input);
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
      if (signal?.aborted) throw new ProviderFailure('CANCELLED');

      const tools = request.data.tools;
      const toolChoice = request.data.toolChoice;
      const started = performance.now();
      const output = await provider.invoke({
        providerType: model.providerType,
        modelName: model.modelName,
        endpoint,
        prompt: request.data.prompt,
        ...(tools === undefined || tools.length === 0 ? {} : { tools }),
        ...(toolChoice === undefined ? {} : { toolChoice }),
        ...(credential === undefined ? {} : { credential }),
        timeoutMs: this.timeoutMs,
        ...(signal === undefined ? {} : { signal }),
      });
      if (signal?.aborted) throw new ProviderFailure('CANCELLED');
      if (typeof output.text !== 'string') throw new ProviderFailure('RESPONSE_INVALID');
      const rawToolCalls = output.toolCalls ?? [];
      if (!Array.isArray(rawToolCalls)) throw new ProviderFailure('RESPONSE_INVALID');
      const toolCalls = rawToolCalls.map((call) => {
        if (call === null || typeof call !== 'object') {
          throw new ProviderFailure('RESPONSE_INVALID');
        }
        return { id: call.id, name: call.name, arguments: call.arguments };
      });
      if ((output.text.trim().length === 0 && toolCalls.length === 0)
        || output.text.length > MODEL_INVOCATION_LIMITS.responseChars) {
        throw new ProviderFailure('RESPONSE_INVALID');
      }

      const elapsed = Math.max(0, Math.min(600000, Math.round(performance.now() - started)));
      const completedAt = configurationTimestampSchema.safeParse(this.now());
      if (!completedAt.success) throw new Error('Invalid clock.');
      const projected = modelInvocationResultSchema.safeParse({
        providerType: model.providerType,
        modelName: model.modelName,
        text: output.text,
        truncated: output.truncated === true,
        latencyMs: elapsed,
        completedAt: completedAt.data,
        ...(toolCalls.length === 0 ? {} : { toolCalls }),
      });
      if (!projected.success) throw new ProviderFailure('RESPONSE_INVALID');
      return { ok: true, data: projected.data };
    } catch (error) {
      return this.fail(error);
    }
  }
}
