import { randomUUID } from 'node:crypto';
import {
  agentDraftSchema, agentUpdateRequestSchema, agentDeleteRequestSchema, type AgentDefinition, type AgentVersion,
  agentListRequestSchema, agentHistoryRequestSchema, type AgentPage, type AgentHistoryPage,
  agentCopyRequestSchema,
} from '../../../shared/agent-definition.js';
import {
  configurationIdSchema, configurationTimestampSchema, configurationVersionSchema,
} from '../../../shared/configuration-fields.js';
import { failure, type Result } from '../../../shared/result.js';
import { AgentRepository } from '../database/agent-repository.js';
import { ConfigurationError } from '../database/configuration-repository.js';
import type { RunRepository } from '../database/run-repository.js';
import type { PermissionGrantRepository } from '../database/permission-grant-repository.js';
import type { PendingTurnStore } from '../database/pending-turn-repository.js';

export interface AgentLifecycleDependencies {
  readonly runs: RunRepository;
  readonly grants: PermissionGrantRepository;
  readonly pending: PendingTurnStore;
}

/** Trusted Main only; no Runtime, IPC, policy grants or tool execution. */
export class AgentService {
  constructor(private readonly repository: AgentRepository,
    private readonly dependencies: { id: () => string; now: () => string } = {
      id: randomUUID, now: () => new Date().toISOString(),
    },
    private readonly lifecycle?: AgentLifecycleDependencies) {}

  private perform<T>(operation: () => T): Result<T> {
    try { return { ok: true, data: operation() }; }
    catch (error) {
      return failure(error instanceof ConfigurationError ? error.code : 'INTERNAL_ERROR');
    }
  }

  create(input: unknown): Result<AgentDefinition> {
    return this.perform(() => {
      const draft = agentDraftSchema.safeParse(input);
      if (!draft.success) throw new ConfigurationError('VALIDATION_ERROR');
      const id = configurationIdSchema.parse(this.dependencies.id());
      const now = configurationTimestampSchema.parse(this.dependencies.now());
      return this.repository.create({
        ...draft.data, id, version: 1, createdAt: now, updatedAt: now,
      });
    });
  }

  get(id: unknown): Result<AgentDefinition> {
    return this.perform(() => {
      const key = configurationIdSchema.safeParse(id);
      if (!key.success) throw new ConfigurationError('VALIDATION_ERROR');
      const definition = this.repository.find(key.data);
      if (!definition) throw new ConfigurationError('NOT_FOUND');
      return definition;
    });
  }

  copy(input: unknown): Result<AgentDefinition> {
    return this.perform(() => {
      const request = agentCopyRequestSchema.safeParse(input);
      if (!request.success) throw new ConfigurationError('VALIDATION_ERROR');
      const id = configurationIdSchema.parse(this.dependencies.id());
      const now = configurationTimestampSchema.parse(this.dependencies.now());
      return this.repository.copy(request.data, id, now);
    });
  }

  getVersion(id: unknown, version: unknown): Result<AgentVersion> {
    return this.perform(() => {
      const key = configurationIdSchema.safeParse(id);
      const number = configurationVersionSchema.safeParse(version);
      if (!key.success || !number.success) throw new ConfigurationError('VALIDATION_ERROR');
      const snapshot = this.repository.findVersion(key.data, number.data);
      if (!snapshot) throw new ConfigurationError('NOT_FOUND');
      return snapshot;
    });
  }

  update(input: unknown): Result<AgentDefinition> {
    return this.perform(() => {
      const request = agentUpdateRequestSchema.safeParse(input);
      if (!request.success) throw new ConfigurationError('VALIDATION_ERROR');
      const { id, expectedVersion, draft } = request.data;
      const previous = this.repository.find(id);
      if (!previous) throw new ConfigurationError('NOT_FOUND');
      if (previous.version !== expectedVersion) throw new ConfigurationError('CONFLICT');
      const now = configurationTimestampSchema.parse(this.dependencies.now());
      if (now < previous.updatedAt) throw new ConfigurationError('CONFLICT');
      return this.repository.update({
        ...draft, id, version: expectedVersion + 1, createdAt: previous.createdAt, updatedAt: now,
      }, expectedVersion);
    });
  }

  delete(input: unknown): Result<null> {
    return this.perform(() => {
      const parsed = agentDeleteRequestSchema.safeParse(input);
      if (!parsed.success) throw new ConfigurationError('VALIDATION_ERROR');
      const current = this.repository.find(parsed.data.id);
      if (!current) throw new ConfigurationError('NOT_FOUND');
      if (current.version !== parsed.data.expectedVersion) {
        throw new ConfigurationError('CONFLICT');
      }
      // Fail closed before removing the definition: cancel live Runs, revoke
      // grants, and drop pending turns. If the final delete fails, the Agent
      // remains but has no authority or runnable work.
      const runIds = this.lifecycle?.runs.cancelActiveForAgent(parsed.data.id) ?? [];
      this.lifecycle?.grants.revokeAllForAgent(parsed.data.id, 'agent_deleted');
      for (const runId of runIds) {
        try { this.lifecycle?.pending.delete(runId); } catch { /* terminal cleanup is best effort */ }
      }
      this.repository.delete(parsed.data);
      return null;
    });
  }

  list(input: unknown): Result<AgentPage> {
    return this.perform(() => {
      const request = agentListRequestSchema.safeParse(input);
      if (!request.success) throw new ConfigurationError('VALIDATION_ERROR');
      return this.repository.list(request.data);
    });
  }

  listVersions(input: unknown): Result<AgentHistoryPage> {
    return this.perform(() => {
      const request = agentHistoryRequestSchema.safeParse(input);
      if (!request.success) throw new ConfigurationError('VALIDATION_ERROR');
      return this.repository.listVersions(request.data);
    });
  }
}
