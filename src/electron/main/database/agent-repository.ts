import {
  agentDefinitionSchema, type AgentDefinition, type AgentVersion,
  agentListRequestSchema, agentHistoryRequestSchema,
  type AgentListRequest, type AgentHistoryRequest, type AgentPage, type AgentHistoryPage,
  agentCopyRequestSchema, type AgentCopyRequest,
  agentDeleteRequestSchema,
} from '../../../shared/agent-definition.js';
import {
  configurationIdSchema, configurationVersionSchema, configurationExpectedVersionSchema,
  configurationTimestampSchema,
} from '../../../shared/configuration-fields.js';
import type { DatabaseManager } from './database-manager.js';
import { DatabaseRepository, type DatabaseRow } from './repository.js';
import { ConfigurationError, ConfigurationRepository } from './configuration-repository.js';

function readDefinition(row: DatabaseRow, id: string): AgentDefinition {
  if (typeof row.definition_json !== 'string' || row.definition_json.length > 262144)
    throw new ConfigurationError('DATABASE_ERROR');
  const definition = agentDefinitionSchema.parse(JSON.parse(row.definition_json));
  if (definition.id !== id || definition.version !== row.version
    || definition.modelConfigId !== row.model_config_id)
    throw new ConfigurationError('DATABASE_ERROR');
  return definition;
}

/** Reference recognition is Main-owned metadata validation, never tool authorization. */
export type PolicyReferenceExists = (id: string) => boolean;

export class AgentRepository extends DatabaseRepository {
  private readonly configurations: ConfigurationRepository;

  constructor(manager: DatabaseManager,
    private readonly policyReferenceExists: PolicyReferenceExists = () => false) {
    super(manager);
    this.configurations = new ConfigurationRepository(manager);
  }

  private access<T>(operation: () => T): T {
    try { return operation(); }
    catch (error) {
      if (error instanceof ConfigurationError) throw error;
      throw new ConfigurationError('DATABASE_ERROR');
    }
  }

  private references(definition: AgentDefinition): void {
    if (!this.configurations.findModel(definition.modelConfigId))
      throw new ConfigurationError('VALIDATION_ERROR');
    let exists = false;
    try { exists = this.policyReferenceExists(definition.policyId) === true; }
    catch { /* Policy lookup failures must not admit a reference. */ }
    if (!exists) throw new ConfigurationError('VALIDATION_ERROR');
  }

  find(id: string): AgentDefinition | undefined {
    const key = configurationIdSchema.safeParse(id);
    if (!key.success) throw new ConfigurationError('VALIDATION_ERROR');
    return this.access(() => {
      const row = this.queryOne<DatabaseRow>('SELECT * FROM agent_definitions WHERE id = ?',
        [key.data]);
      return row ? readDefinition(row, key.data) : undefined;
    });
  }

  findVersion(id: string, version: number): AgentVersion | undefined {
    const key = configurationIdSchema.safeParse(id);
    if (!key.success || !configurationVersionSchema.safeParse(version).success)
      throw new ConfigurationError('VALIDATION_ERROR');
    return this.access(() => {
      const row = this.queryOne<DatabaseRow>(
        'SELECT * FROM agent_versions WHERE agent_id = ? AND version = ?', [key.data, version]);
      return row ? { agentId: key.data, version, definition: readDefinition(row, key.data) }
        : undefined;
    });
  }

  private snapshot(definition: AgentDefinition): void {
    this.execute(`INSERT INTO agent_versions
      (agent_id, version, model_config_id, definition_json) VALUES (?, ?, ?, ?)`,
    [definition.id, definition.version, definition.modelConfigId, JSON.stringify(definition)]);
  }

  list(input: AgentListRequest): AgentPage {
    const request = agentListRequestSchema.safeParse(input);
    if (!request.success) throw new ConfigurationError('VALIDATION_ERROR');
    const { limit, afterId, query } = request.data;
    return this.access(() => {
      const rows = query !== undefined
        ? this.query<DatabaseRow>(`SELECT * FROM agent_definitions WHERE id > ? AND
          (instr(lower(json_extract(definition_json, '$.name')), lower(?)) > 0 OR
           instr(lower(json_extract(definition_json, '$.description')), lower(?)) > 0)
          ORDER BY id ASC LIMIT ?`, [afterId ?? '', query, query, limit + 1])
        : afterId === undefined
        ? this.query<DatabaseRow>(
          'SELECT * FROM agent_definitions ORDER BY id ASC LIMIT ?', [limit + 1])
        : this.query<DatabaseRow>(
          'SELECT * FROM agent_definitions WHERE id > ? ORDER BY id ASC LIMIT ?',
          [afterId, limit + 1]);
      const items = rows.slice(0, limit).map((row) => {
        const id = configurationIdSchema.parse(row.id);
        if (id !== row.id) throw new ConfigurationError('DATABASE_ERROR');
        return readDefinition(row, id);
      });
      return { items, ...(rows.length > limit ? { nextAfterId: items[items.length - 1].id } : {}) };
    });
  }

  listVersions(input: AgentHistoryRequest): AgentHistoryPage {
    const request = agentHistoryRequestSchema.safeParse(input);
    if (!request.success) throw new ConfigurationError('VALIDATION_ERROR');
    const { agentId, limit, afterVersion } = request.data;
    return this.access(() => {
      if (!this.find(agentId)) throw new ConfigurationError('NOT_FOUND');
      const rows = this.query<DatabaseRow>(`SELECT * FROM agent_versions
        WHERE agent_id = ? AND version > ? ORDER BY version ASC LIMIT ?`,
      [agentId, afterVersion ?? 0, limit + 1]);
      const items = rows.slice(0, limit).map((row) => {
        const definition = readDefinition(row, agentId);
        return { agentId, version: definition.version, definition };
      });
      return { items, ...(rows.length > limit
        ? { nextAfterVersion: items[items.length - 1].version } : {}) };
    });
  }

  create(value: AgentDefinition): AgentDefinition {
    const parsed = agentDefinitionSchema.safeParse(value);
    if (!parsed.success || parsed.data.version !== 1
      || parsed.data.createdAt !== parsed.data.updatedAt)
      throw new ConfigurationError('VALIDATION_ERROR');
    const definition = parsed.data;
    return this.access(() => this.transaction(() => {
      if (this.find(definition.id)) throw new ConfigurationError('CONFLICT');
      this.references(definition);
      this.insertDefinition(definition);
      return definition;
    }));
  }

  private insertDefinition(definition: AgentDefinition): void {
    this.execute(`INSERT INTO agent_definitions
      (id, version, model_config_id, definition_json) VALUES (?, ?, ?, ?)`,
    [definition.id, definition.version, definition.modelConfigId, JSON.stringify(definition)]);
    this.snapshot(definition);
  }

  copy(input: AgentCopyRequest, newId: string, now: string): AgentDefinition {
    const request = agentCopyRequestSchema.safeParse(input);
    const key = configurationIdSchema.safeParse(newId);
    if (!request.success || !key.success || !configurationTimestampSchema.safeParse(now).success)
      throw new ConfigurationError('VALIDATION_ERROR');
    return this.access(() => this.transaction(() => {
      const source = this.find(request.data.sourceId);
      if (!source) throw new ConfigurationError('NOT_FOUND');
      if (source.version !== request.data.expectedVersion) throw new ConfigurationError('CONFLICT');
      const snapshot = this.findVersion(source.id, source.version);
      if (!snapshot || JSON.stringify(snapshot.definition) !== JSON.stringify(source))
        throw new ConfigurationError('DATABASE_ERROR');
      if (this.find(key.data)) throw new ConfigurationError('CONFLICT');
      if (now < source.updatedAt) throw new ConfigurationError('CONFLICT');
      const definition = agentDefinitionSchema.parse({
        ...source, id: key.data, name: request.data.name, version: 1,
        createdAt: now, updatedAt: now,
      });
      this.references(definition);
      this.insertDefinition(definition);
      return definition;
    }));
  }

  update(value: AgentDefinition, expectedVersion: number): AgentDefinition {
    const parsed = agentDefinitionSchema.safeParse(value);
    if (!parsed.success || !configurationExpectedVersionSchema.safeParse(expectedVersion).success
      || parsed.data.version !== expectedVersion + 1)
      throw new ConfigurationError('VALIDATION_ERROR');
    const definition = parsed.data;
    return this.access(() => this.transaction(() => {
      const previous = this.find(definition.id);
      if (!previous) throw new ConfigurationError('NOT_FOUND');
      if (previous.version !== expectedVersion) throw new ConfigurationError('CONFLICT');
      if (definition.createdAt !== previous.createdAt || definition.updatedAt < previous.updatedAt)
        throw new ConfigurationError('VALIDATION_ERROR');
      // Refuse to extend a history whose current snapshot no longer matches.
      const current = this.findVersion(definition.id, expectedVersion);
      if (!current || JSON.stringify(current.definition) !== JSON.stringify(previous))
        throw new ConfigurationError('DATABASE_ERROR');
      this.references(definition);
      const result = this.execute(`UPDATE agent_definitions SET version = ?, model_config_id = ?,
        definition_json = ? WHERE id = ? AND version = ?`,
      [definition.version, definition.modelConfigId, JSON.stringify(definition),
        definition.id, expectedVersion]);
      if (result.changes !== 1) throw new ConfigurationError('CONFLICT');
      this.snapshot(definition);
      return definition;
    }));
  }

  delete(input: { id: string; expectedVersion: number }): void {
    const request = agentDeleteRequestSchema.safeParse(input);
    if (!request.success) throw new ConfigurationError('VALIDATION_ERROR');
    const { id, expectedVersion } = request.data;
    this.access(() => this.transaction(() => {
      const current = this.find(id);
      if (!current) throw new ConfigurationError('NOT_FOUND');
      if (current.version !== expectedVersion) throw new ConfigurationError('CONFLICT');
      this.execute('DELETE FROM agent_versions WHERE agent_id = ?', [id]);
      const result = this.execute('DELETE FROM agent_definitions WHERE id = ? AND version = ?',
        [id, expectedVersion]);
      if (result.changes !== 1) throw new ConfigurationError('CONFLICT');
    }));
  }
}
