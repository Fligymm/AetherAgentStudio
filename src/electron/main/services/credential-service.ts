import { randomUUID } from 'node:crypto';
import {
  credentialRefSchema, projectModelConfig, type ModelConfig,
} from '../../../shared/model-config.js';
import {
  modelCredentialDeleteRequestSchema, modelCredentialSaveRequestSchema,
  type ModelCredentialResult,
} from '../../../shared/model-provider.js';
import {
  failure, type ErrorCode, type Result,
} from '../../../shared/result.js';
import { configurationTimestampSchema } from '../../../shared/configuration-fields.js';
import {
  ConfigurationError, ConfigurationRepository,
} from '../database/configuration-repository.js';
import {
  CredentialStoreError, type CredentialStore,
} from '../providers/credential-store.js';

function configErrorCode(error: unknown): ErrorCode {
  return error instanceof ConfigurationError ? error.code : 'INTERNAL_ERROR';
}

function storeErrorCode(error: unknown): ErrorCode {
  return error instanceof CredentialStoreError ? error.code : 'INTERNAL_ERROR';
}

/**
 * Main-only credential lifecycle. Secrets enter once, are encrypted by the
 * configured store, and only a reference is persisted with the model. The
 * service never returns a secret or a credential reference.
 */
export class CredentialService {
  constructor(
    private readonly repository: ConfigurationRepository,
    private readonly store: CredentialStore,
    private readonly dependencies: { id: () => string; now: () => string } = {
      id: randomUUID, now: () => new Date().toISOString(),
    },
  ) {}

  private async discard(ref: string): Promise<void> {
    try {
      await this.store.delete(ref);
    } catch {
      // The model no longer references a secret; a leftover encrypted entry is
      // safer than rolling back a successful unbind and cannot be used by id.
    }
  }

  async save(input: unknown): Promise<Result<ModelCredentialResult>> {
    const request = modelCredentialSaveRequestSchema.safeParse(input);
    if (!request.success) return failure('VALIDATION_ERROR');
    const { id, expectedVersion, secret } = request.data;

    let previous: ModelConfig | undefined;
    try {
      previous = this.repository.findModel(id);
    } catch (error) {
      return failure(configErrorCode(error));
    }
    if (!previous) return failure('NOT_FOUND');
    if (previous.version !== expectedVersion) return failure('CONFLICT');

    let ref: string;
    try {
      ref = credentialRefSchema.parse(`credential:${this.dependencies.id()}`);
      await this.store.put(ref, secret);
    } catch (error) {
      return failure(storeErrorCode(error));
    }

    let updated: ModelConfig;
    try {
      updated = this.repository.setModelCredentialReference({
        id, expectedVersion,
        credentialRef: ref,
        updatedAt: configurationTimestampSchema.parse(this.dependencies.now()),
      });
    } catch (error) {
      await this.discard(ref);
      return failure(configErrorCode(error));
    }

    if (previous.credentialRef !== undefined && previous.credentialRef !== ref) {
      await this.discard(previous.credentialRef);
    }
    try {
      return {
        ok: true,
        data: { model: projectModelConfig(updated), credentialBound: true },
      };
    } catch {
      return failure('INTERNAL_ERROR');
    }
  }

  async delete(input: unknown): Promise<Result<ModelCredentialResult>> {
    const request = modelCredentialDeleteRequestSchema.safeParse(input);
    if (!request.success) return failure('VALIDATION_ERROR');
    const { id, expectedVersion } = request.data;

    let previous: ModelConfig | undefined;
    try {
      previous = this.repository.findModel(id);
    } catch (error) {
      return failure(configErrorCode(error));
    }
    if (!previous) return failure('NOT_FOUND');
    if (previous.version !== expectedVersion) return failure('CONFLICT');

    if (previous.credentialRef === undefined) {
      try {
        return {
          ok: true,
          data: { model: projectModelConfig(previous), credentialBound: false },
        };
      } catch {
        return failure('INTERNAL_ERROR');
      }
    }

    let updated: ModelConfig;
    try {
      updated = this.repository.setModelCredentialReference({
        id, expectedVersion,
        updatedAt: configurationTimestampSchema.parse(this.dependencies.now()),
      });
    } catch (error) {
      return failure(configErrorCode(error));
    }

    await this.discard(previous.credentialRef);
    try {
      return {
        ok: true,
        data: { model: projectModelConfig(updated), credentialBound: false },
      };
    } catch {
      return failure('INTERNAL_ERROR');
    }
  }
}
