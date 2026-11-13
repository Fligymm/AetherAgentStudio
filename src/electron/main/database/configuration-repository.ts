import {
  modelConfigSchema, modelConfigListRequestSchema, type ModelConfig,
  type ModelConfigListRequest, credentialRefSchema,
  modelConfigDeleteRequestSchema, type ModelConfigDeleteRequest,
} from '../../../shared/model-config.js';
import { appSettingsSchema, type AppSettings } from '../../../shared/app-settings.js';
import {
  configurationIdSchema, configurationExpectedVersionSchema,
  configurationTimestampSchema,
} from '../../../shared/configuration-fields.js';
import type { ErrorCode } from '../../../shared/result.js';
import type { DatabaseManager } from './database-manager.js';
import { DatabaseRepository, type DatabaseRow } from './repository.js';

export class ConfigurationError extends Error {
  constructor(readonly code: Extract<ErrorCode,
    'VALIDATION_ERROR' | 'CONFLICT' | 'NOT_FOUND' | 'DATABASE_ERROR'>) {
    super(code);
    this.name = 'ConfigurationError';
  }
}

function readModel(row: DatabaseRow): ModelConfig {
  if (![0, 1].includes(row.streaming as number) || ![0, 1].includes(row.tool_calling as number))
    throw new ConfigurationError('DATABASE_ERROR');
  return modelConfigSchema.parse({
    id: row.id, version: row.version, name: row.name, providerType: row.provider_type,
    baseUrl: row.base_url, modelName: row.model_name,
    capabilities: { streaming: row.streaming === 1, toolCalling: row.tool_calling === 1 },
    ...(row.credential_ref === null ? {} : { credentialRef: row.credential_ref }),
    createdAt: row.created_at, updatedAt: row.updated_at,
  });
}

function readSettings(row: DatabaseRow): AppSettings {
  if (![0, 1].includes(row.reduce_motion as number))
    throw new ConfigurationError('DATABASE_ERROR');
  return appSettingsSchema.parse({
    version: row.version, navigationDensity: row.navigation_density,
    reduceMotion: row.reduce_motion === 1, appearance: row.appearance, updatedAt: row.updated_at,
  });
}

/** Internal Main-only persistence; never expose SQL, rows or exceptions over IPC. */
export class ConfigurationRepository extends DatabaseRepository {
  constructor(manager: DatabaseManager) { super(manager); }

  private access<T>(operation: () => T): T {
    try { return operation(); }
    catch (error) {
      if (error instanceof ConfigurationError) throw error;
      throw new ConfigurationError('DATABASE_ERROR');
    }
  }

  findModel(id: string): ModelConfig | undefined {
    const key = configurationIdSchema.safeParse(id);
    if (!key.success) throw new ConfigurationError('VALIDATION_ERROR');
    return this.access(() => {
      const row = this.queryOne<DatabaseRow>('SELECT * FROM model_configurations WHERE id = ?',
        [key.data]);
      return row ? readModel(row) : undefined;
    });
  }

  listModels(input: ModelConfigListRequest): { items: ModelConfig[]; nextAfterId?: string } {
    const parsed = modelConfigListRequestSchema.safeParse(input);
    if (!parsed.success) throw new ConfigurationError('VALIDATION_ERROR');
    const { limit, afterId } = parsed.data;
    return this.access(() => {
      const rows = afterId === undefined
        ? this.query<DatabaseRow>(
          'SELECT * FROM model_configurations ORDER BY id ASC LIMIT ?', [limit + 1])
        : this.query<DatabaseRow>(
          'SELECT * FROM model_configurations WHERE id > ? ORDER BY id ASC LIMIT ?',
          [afterId, limit + 1]);
      const items = rows.slice(0, limit).map(readModel);
      return {
        items,
        ...(rows.length > limit ? { nextAfterId: items[items.length - 1].id } : {}),
      };
    });
  }

  createModel(value: ModelConfig): ModelConfig {
    const parsed = modelConfigSchema.safeParse(value);
    if (!parsed.success || parsed.data.version !== 1
      || parsed.data.createdAt !== parsed.data.updatedAt)
      throw new ConfigurationError('VALIDATION_ERROR');
    const model = parsed.data;
    return this.access(() => this.transaction(() => {
      if (this.findModel(model.id)) throw new ConfigurationError('CONFLICT');
      this.execute(`INSERT INTO model_configurations
        (id, version, name, provider_type, base_url, model_name, streaming, tool_calling,
          credential_ref, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
        model.id, model.version, model.name, model.providerType, model.baseUrl, model.modelName,
        Number(model.capabilities.streaming), Number(model.capabilities.toolCalling),
        model.credentialRef ?? null, model.createdAt, model.updatedAt,
      ]);
      return model;
    }));
  }

  updateModel(value: ModelConfig, expectedVersion: number): ModelConfig {
    const parsed = modelConfigSchema.safeParse(value);
    if (!parsed.success || !configurationExpectedVersionSchema.safeParse(expectedVersion).success
      || parsed.data.version !== expectedVersion + 1)
      throw new ConfigurationError('VALIDATION_ERROR');
    const model = parsed.data;
    return this.access(() => this.transaction(() => {
      const previous = this.findModel(model.id);
      if (!previous) throw new ConfigurationError('NOT_FOUND');
      if (previous.version !== expectedVersion) throw new ConfigurationError('CONFLICT');
      if (previous.createdAt !== model.createdAt || previous.updatedAt > model.updatedAt)
        throw new ConfigurationError('VALIDATION_ERROR');
      // Generic edits may preserve a reference or remove it, but never attach one.
      const sameTarget = previous.providerType === model.providerType
        && previous.baseUrl === model.baseUrl && previous.modelName === model.modelName;
      if (model.credentialRef !== undefined
        && (!sameTarget || model.credentialRef !== previous.credentialRef))
        throw new ConfigurationError('VALIDATION_ERROR');
      const result = this.execute(`UPDATE model_configurations SET version = ?, name = ?,
        provider_type = ?, base_url = ?, model_name = ?, streaming = ?, tool_calling = ?,
        credential_ref = ?, updated_at = ? WHERE id = ? AND version = ?`, [
        model.version, model.name, model.providerType, model.baseUrl, model.modelName,
        Number(model.capabilities.streaming), Number(model.capabilities.toolCalling),
        model.credentialRef ?? null, model.updatedAt, model.id, expectedVersion,
      ]);
      if (result.changes !== 1) throw new ConfigurationError('CONFLICT');
      return model;
    }));
  }

  /**
   * Internal credential binding primitive. It only changes the reference and
   * version; arbitrary model fields cannot be smuggled through this path.
   */
  setModelCredentialReference(input: {
    id: string; expectedVersion: number; credentialRef?: string; updatedAt: string;
  }): ModelConfig {
    const key = configurationIdSchema.safeParse(input.id);
    const version = configurationExpectedVersionSchema.safeParse(input.expectedVersion);
    const timestamp = configurationTimestampSchema.safeParse(input.updatedAt);
    const ref = input.credentialRef === undefined
      ? undefined : credentialRefSchema.safeParse(input.credentialRef);
    if (!key.success || !version.success || !timestamp.success
      || (ref !== undefined && !ref.success))
      throw new ConfigurationError('VALIDATION_ERROR');
    const reference = ref?.success ? ref.data : undefined;
    return this.access(() => this.transaction(() => {
      const previous = this.findModel(key.data);
      if (!previous) throw new ConfigurationError('NOT_FOUND');
      if (previous.version !== version.data) throw new ConfigurationError('CONFLICT');
      if (previous.updatedAt > timestamp.data) throw new ConfigurationError('VALIDATION_ERROR');
      const result = this.execute(`UPDATE model_configurations SET version = ?,
        credential_ref = ?, updated_at = ? WHERE id = ? AND version = ?`, [
        version.data + 1, reference ?? null, timestamp.data, key.data, version.data,
      ]);
      if (result.changes !== 1) throw new ConfigurationError('CONFLICT');
      const next: ModelConfig = {
        ...previous, version: version.data + 1, updatedAt: timestamp.data,
      };
      if (reference !== undefined) next.credentialRef = reference;
      else delete next.credentialRef;
      return next;
    }));
  }

  findSettings(): AppSettings | undefined {
    return this.access(() => {
      const row = this.queryOne<DatabaseRow>('SELECT * FROM app_settings WHERE id = 1');
      return row ? readSettings(row) : undefined;
    });
  }

  deleteModel(input: ModelConfigDeleteRequest): { id: string } {
    const request = modelConfigDeleteRequestSchema.safeParse(input);
    if (!request.success) throw new ConfigurationError('VALIDATION_ERROR');
    const { id, expectedVersion } = request.data;
    return this.access(() => this.transaction(() => {
      const previous = this.findModel(id);
      if (!previous) throw new ConfigurationError('NOT_FOUND');
      if (previous.version !== expectedVersion) throw new ConfigurationError('CONFLICT');
      // Credential cleanup needs a separate secure-store lifecycle and authorization.
      if (previous.credentialRef !== undefined) throw new ConfigurationError('CONFLICT');
      const referenced = this.queryOne<DatabaseRow>(`SELECT
        EXISTS(SELECT 1 FROM agent_definitions WHERE model_config_id = ?) OR
        EXISTS(SELECT 1 FROM agent_versions WHERE model_config_id = ?) AS present`, [id, id]);
      if (referenced?.present !== 0) throw new ConfigurationError('CONFLICT');
      const result = this.execute(
        'DELETE FROM model_configurations WHERE id = ? AND version = ?', [id, expectedVersion]);
      if (result.changes !== 1) throw new ConfigurationError('CONFLICT');
      return { id };
    }));
  }

  initializeSettings(value: AppSettings): AppSettings {
    const parsed = appSettingsSchema.safeParse(value);
    if (!parsed.success || parsed.data.version !== 1)
      throw new ConfigurationError('VALIDATION_ERROR');
    const settings = parsed.data;
    return this.access(() => this.transaction(() => {
      const previous = this.findSettings();
      if (previous) return previous;
      this.execute(`INSERT INTO app_settings
        (id, version, navigation_density, reduce_motion, appearance, updated_at)
        VALUES (1, ?, ?, ?, ?, ?)`, [settings.version, settings.navigationDensity,
        Number(settings.reduceMotion), settings.appearance, settings.updatedAt]);
      return settings;
    }));
  }

  updateSettings(value: AppSettings, expectedVersion: number): AppSettings {
    const parsed = appSettingsSchema.safeParse(value);
    if (!parsed.success || !configurationExpectedVersionSchema.safeParse(expectedVersion).success
      || parsed.data.version !== expectedVersion + 1)
      throw new ConfigurationError('VALIDATION_ERROR');
    const settings = parsed.data;
    return this.access(() => this.transaction(() => {
      const previous = this.findSettings();
      if (!previous) throw new ConfigurationError('NOT_FOUND');
      if (previous.version !== expectedVersion) throw new ConfigurationError('CONFLICT');
      if (previous.updatedAt > settings.updatedAt)
        throw new ConfigurationError('VALIDATION_ERROR');
      const result = this.execute(`UPDATE app_settings SET version = ?, navigation_density = ?,
        reduce_motion = ?, appearance = ?, updated_at = ? WHERE id = 1 AND version = ?`, [
        settings.version, settings.navigationDensity, Number(settings.reduceMotion),
        settings.appearance, settings.updatedAt, expectedVersion,
      ]);
      if (result.changes !== 1) throw new ConfigurationError('CONFLICT');
      return settings;
    }));
  }
}
