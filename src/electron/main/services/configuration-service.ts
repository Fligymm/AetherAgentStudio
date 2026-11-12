import { randomUUID } from 'node:crypto';
import {
  modelConfigDraftSchema, modelConfigUpdateRequestSchema, projectModelConfig,
  modelConfigListRequestSchema, type PublicModelConfig, type PublicModelConfigPage,
  modelConfigDeleteRequestSchema,
} from '../../../shared/model-config.js';
import {
  appSettingsUpdateRequestSchema, defaultAppSettings, type AppSettings,
} from '../../../shared/app-settings.js';
import {
  configurationIdSchema, configurationTimestampSchema,
} from '../../../shared/configuration-fields.js';
import { failure, type Result } from '../../../shared/result.js';
import {
  ConfigurationError, ConfigurationRepository,
} from '../database/configuration-repository.js';

/** Trusted Main caller only; no IPC or credentials authority is installed here. */
export class ConfigurationService {
  constructor(
    private readonly repository: ConfigurationRepository,
    private readonly dependencies: { id: () => string; now: () => string } = {
      id: randomUUID, now: () => new Date().toISOString(),
    },
  ) {}

  private perform<T>(operation: () => T): Result<T> {
    try { return { ok: true, data: operation() }; }
    catch (error) {
      return failure(error instanceof ConfigurationError ? error.code : 'INTERNAL_ERROR');
    }
  }

  createModel(input: unknown): Result<PublicModelConfig> {
    return this.perform(() => {
      const draft = modelConfigDraftSchema.safeParse(input);
      if (!draft.success) throw new ConfigurationError('VALIDATION_ERROR');
      const id = configurationIdSchema.parse(this.dependencies.id());
      const now = configurationTimestampSchema.parse(this.dependencies.now());
      return projectModelConfig(this.repository.createModel({
        ...draft.data, id, version: 1, createdAt: now, updatedAt: now,
      }));
    });
  }

  getModel(id: unknown): Result<PublicModelConfig> {
    return this.perform(() => {
      const key = configurationIdSchema.safeParse(id);
      if (!key.success) throw new ConfigurationError('VALIDATION_ERROR');
      const model = this.repository.findModel(key.data);
      if (!model) throw new ConfigurationError('NOT_FOUND');
      return projectModelConfig(model);
    });
  }

  listModels(input: unknown): Result<PublicModelConfigPage> {
    return this.perform(() => {
      const request = modelConfigListRequestSchema.safeParse(input);
      if (!request.success) throw new ConfigurationError('VALIDATION_ERROR');
      const page = this.repository.listModels(request.data);
      return { ...page, items: page.items.map(projectModelConfig) };
    });
  }

  updateModel(input: unknown): Result<PublicModelConfig> {
    return this.perform(() => {
      const request = modelConfigUpdateRequestSchema.safeParse(input);
      if (!request.success) throw new ConfigurationError('VALIDATION_ERROR');
      const { id, expectedVersion, draft } = request.data;
      const previous = this.repository.findModel(id);
      if (!previous) throw new ConfigurationError('NOT_FOUND');
      if (previous.version !== expectedVersion) throw new ConfigurationError('CONFLICT');
      const now = configurationTimestampSchema.parse(this.dependencies.now());
      if (now < previous.updatedAt) throw new ConfigurationError('CONFLICT');
      const sameTarget = previous.providerType === draft.providerType
        && previous.baseUrl === draft.baseUrl && previous.modelName === draft.modelName;
      return projectModelConfig(this.repository.updateModel({
        ...draft, id, version: expectedVersion + 1, createdAt: previous.createdAt, updatedAt: now,
        ...(sameTarget && previous.credentialRef ? { credentialRef: previous.credentialRef } : {}),
      }, expectedVersion));
    });
  }

  initializeSettings(): Result<AppSettings> {
    return this.perform(() => this.repository.initializeSettings({
      ...defaultAppSettings(), version: 1,
      updatedAt: configurationTimestampSchema.parse(this.dependencies.now()),
    }));
  }

  /** Caller must obtain scoped human authorization before invoking on real data. */
  deleteModel(input: unknown): Result<{ id: string }> {
    return this.perform(() => {
      const request = modelConfigDeleteRequestSchema.safeParse(input);
      if (!request.success) throw new ConfigurationError('VALIDATION_ERROR');
      return this.repository.deleteModel(request.data);
    });
  }

  getSettings(): Result<AppSettings> {
    return this.perform(() => {
      const settings = this.repository.findSettings();
      if (!settings) throw new ConfigurationError('NOT_FOUND');
      return settings;
    });
  }

  updateSettings(input: unknown): Result<AppSettings> {
    return this.perform(() => {
      const request = appSettingsUpdateRequestSchema.safeParse(input);
      if (!request.success) throw new ConfigurationError('VALIDATION_ERROR');
      const previous = this.repository.findSettings();
      if (!previous) throw new ConfigurationError('NOT_FOUND');
      if (previous.version !== request.data.expectedVersion)
        throw new ConfigurationError('CONFLICT');
      const now = configurationTimestampSchema.parse(this.dependencies.now());
      if (now < previous.updatedAt) throw new ConfigurationError('CONFLICT');
      return this.repository.updateSettings({
        ...request.data.draft, version: request.data.expectedVersion + 1, updatedAt: now,
      }, request.data.expectedVersion);
    });
  }
}
