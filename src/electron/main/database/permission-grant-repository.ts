import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  configurationIdSchema, configurationTimestampSchema,
} from '../../../shared/configuration-fields.js';
import type { DatabaseManager } from './database-manager.js';
import { DatabaseRepository, type DatabaseRow } from './repository.js';
import {
  assertPermissionId, getPermissionDefinition, isUserGrantable, permissionIdSchema,
  PermissionCatalogError, type PermissionId,
} from '../tools/permission-catalog.js';

/** Reasons are a closed set so revocation intent stays queryable and auditable. */
export const GRANT_REVOKE_REASONS = [
  'user_revoked', 'agent_deleted', 'tool_unavailable', 'policy_change',
] as const;
export type GrantRevokeReason = (typeof GRANT_REVOKE_REASONS)[number];

export const GRANT_ACTIONS = ['granted', 'revoked', 'regranted'] as const;
export type PermissionGrantAction = (typeof GRANT_ACTIONS)[number];

/** v11 stores the flags whose consumption belongs to Stage 2/3 wiring. */
export const TOOL_POLICY_FLAG_KEYS = ['stage', 'allow_high_risk', 'allow_network'] as const;
export type ToolPolicyFlagKey = (typeof TOOL_POLICY_FLAG_KEYS)[number];

export const TOOL_POLICY_FLAG_UPDATED_BY = ['user', 'startup_default'] as const;
export type ToolPolicyFlagUpdatedBy = (typeof TOOL_POLICY_FLAG_UPDATED_BY)[number];

export const MAX_GRANT_VERSION = 2147483647;

const grantVersionSchema = z.number().int().min(1).max(MAX_GRANT_VERSION);
/** 0 means "no grants yet"; the next write creates version 1. */
const expectedGrantVersionSchema = z.number().int().min(0).max(MAX_GRANT_VERSION - 1);
const grantRevokeReasonSchema = z.enum(GRANT_REVOKE_REASONS);
const toolPolicyFlagKeySchema = z.enum(TOOL_POLICY_FLAG_KEYS);
const toolPolicyFlagValueSchema = z.number().int().min(0).max(3);
const toolPolicyFlagUpdatedBySchema = z.enum(TOOL_POLICY_FLAG_UPDATED_BY);

export const permissionGrantSchema = z.strictObject({
  agentId: configurationIdSchema,
  permission: permissionIdSchema,
  grantedAt: configurationTimestampSchema,
  grantedBy: z.literal('user_explicit'),
  grantVersion: grantVersionSchema,
  revokedAt: configurationTimestampSchema.nullable(),
  revokeReason: grantRevokeReasonSchema.nullable(),
});

export const permissionGrantEventSchema = z.strictObject({
  id: z.uuid(),
  agentId: configurationIdSchema,
  permission: permissionIdSchema,
  action: z.enum(GRANT_ACTIONS),
  actor: z.literal('user'),
  createdAt: configurationTimestampSchema,
});

export type PermissionGrantEvent = z.infer<typeof permissionGrantEventSchema>;

export const effectivePermissionsSchema = z.strictObject({
  agentId: configurationIdSchema,
  permissions: z.array(permissionIdSchema).max(32),
  grantVersion: z.number().int().min(0).max(MAX_GRANT_VERSION),
});

export const toolPolicyFlagSchema = z.strictObject({
  key: toolPolicyFlagKeySchema,
  value: toolPolicyFlagValueSchema,
  updatedAt: configurationTimestampSchema,
  updatedBy: toolPolicyFlagUpdatedBySchema,
});

export interface PermissionGrant {
  readonly agentId: string;
  readonly permission: PermissionId;
  readonly grantedAt: string;
  readonly grantedBy: 'user_explicit';
  readonly grantVersion: number;
  readonly revokedAt: string | null;
  readonly revokeReason: GrantRevokeReason | null;
}

export interface EffectivePermissions {
  readonly agentId: string;
  readonly permissions: readonly PermissionId[];
  readonly grantVersion: number;
}

export interface RevokeAllResult {
  readonly agentId: string;
  readonly revokedCount: number;
  readonly grantVersion: number;
}

export interface ToolPolicyFlag {
  readonly key: ToolPolicyFlagKey;
  readonly value: number;
  readonly updatedAt: string;
  readonly updatedBy: ToolPolicyFlagUpdatedBy;
}

export type PermissionGrantErrorCode =
  | 'VALIDATION_ERROR' | 'NOT_FOUND' | 'CONFLICT' | 'FORBIDDEN' | 'DATABASE_ERROR';

export class PermissionGrantError extends Error {
  constructor(readonly code: PermissionGrantErrorCode) {
    super(code);
    this.name = 'PermissionGrantError';
  }
}

function now(): string { return new Date().toISOString(); }

function readGrant(row: DatabaseRow): PermissionGrant {
  const definition = getPermissionDefinition(row.permission);
  if (!definition) throw new PermissionGrantError('DATABASE_ERROR');
  const parsed = permissionGrantSchema.safeParse({
    agentId: row.agent_id,
    permission: definition.id,
    grantedAt: row.granted_at,
    grantedBy: row.granted_by,
    grantVersion: row.grant_version,
    revokedAt: row.revoked_at ?? null,
    revokeReason: row.revoke_reason ?? null,
  });
  if (!parsed.success) throw new PermissionGrantError('DATABASE_ERROR');
  return { ...parsed.data, permission: definition.id };
}

function readFlag(row: DatabaseRow): ToolPolicyFlag {
  const parsed = toolPolicyFlagSchema.safeParse({
    key: row.key,
    value: Number(row.value),
    updatedAt: row.updated_at,
    updatedBy: row.updated_by,
  });
  if (!parsed.success) throw new PermissionGrantError('DATABASE_ERROR');
  return parsed.data;
}

/**
 * Main-only durable permission-grant store.
 *
 * It never receives a renderer context or actor: the caller is Main code, and
 * `granted_by`/`actor` are fixed to `user_explicit`/`user` because only an
 * explicit Main-side user action may call `grant`/`revoke`. Model output,
 * imported Agent configuration and provider responses have no path here.
 *
 * Writes are transactional (grant row + event, or revoke row + event). The
 * repository does not expire approvals or cancel Runs yet; that composition
 * belongs to the Stage 1 PermissionService wiring.
 */
export class PermissionGrantRepository extends DatabaseRepository {
  constructor(manager: DatabaseManager) { super(manager); }

  private access<T>(operation: () => T): T {
    try { return operation(); }
    catch (error) {
      if (error instanceof PermissionGrantError) throw error;
      throw new PermissionGrantError('DATABASE_ERROR');
    }
  }

  private catalogPermission(input: unknown): PermissionId {
    try { return assertPermissionId(input); }
    catch (error) {
      if (error instanceof PermissionCatalogError) throw new PermissionGrantError('VALIDATION_ERROR');
      throw error;
    }
  }

  private grantablePermission(input: unknown): PermissionId {
    const permission = this.catalogPermission(input);
    if (!isUserGrantable(permission)) throw new PermissionGrantError('FORBIDDEN');
    return permission;
  }

  private agentExists(agentId: string): boolean {
    return this.queryOne<DatabaseRow>(
      'SELECT id FROM agent_definitions WHERE id = ?', [agentId]) !== undefined;
  }

  private maxGrantVersion(agentId: string): number {
    const row = this.queryOne<DatabaseRow>(`SELECT COALESCE(MAX(grant_version), 0) AS version
      FROM agent_permission_grants WHERE agent_id = ?`, [agentId]);
    const version = Number(row?.version ?? 0);
    if (!Number.isSafeInteger(version) || version < 0 || version > MAX_GRANT_VERSION) {
      throw new PermissionGrantError('DATABASE_ERROR');
    }
    return version;
  }

  private insertEvent(
    agentId: string, permission: PermissionId, action: PermissionGrantAction, at: string,
  ): void {
    const event = permissionGrantEventSchema.parse({
      id: randomUUID(), agentId, permission, action, actor: 'user', createdAt: at,
    });
    this.execute(`INSERT INTO permission_grant_events
      (id, agent_id, permission, action, actor, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
    [event.id, event.agentId, event.permission, event.action, event.actor, event.createdAt]);
  }

  /** Includes revoked grants so callers can render history and concurrency state. */
  list(agentId: string): PermissionGrant[] {
    const key = configurationIdSchema.safeParse(agentId);
    if (!key.success) throw new PermissionGrantError('VALIDATION_ERROR');
    return this.access(() => {
      const rows = this.query<DatabaseRow>(`SELECT * FROM agent_permission_grants
        WHERE agent_id = ? ORDER BY permission ASC`, [key.data]);
      return rows.map(readGrant);
    });
  }

  /** Active grants only, plus the version floor across active and revoked rows. */
  effective(agentId: string): EffectivePermissions {
    const key = configurationIdSchema.safeParse(agentId);
    if (!key.success) throw new PermissionGrantError('VALIDATION_ERROR');
    return this.access(() => {
      const rows = this.query<DatabaseRow>(`SELECT * FROM agent_permission_grants
        WHERE agent_id = ? AND revoked_at IS NULL ORDER BY permission ASC`, [key.data]);
      const permissions = rows.map((row) => readGrant(row).permission);
      const parsed = effectivePermissionsSchema.safeParse({
        agentId: key.data, permissions, grantVersion: this.maxGrantVersion(key.data),
      });
      if (!parsed.success) throw new PermissionGrantError('DATABASE_ERROR');
      return {
        agentId: parsed.data.agentId,
        permissions: permissions as readonly PermissionId[],
        grantVersion: parsed.data.grantVersion,
      };
    });
  }

  /**
   * Explicit user grant. `expectedGrantVersion` must be 0 when no row exists and
   * the current version when regranting a revoked permission; an active grant or
   * any other version is a CONFLICT. Regrant clears revocation and increments.
   */
  grant(agentId: string, permission: string, expectedGrantVersion: number): PermissionGrant {
    const key = configurationIdSchema.safeParse(agentId);
    if (!key.success) throw new PermissionGrantError('VALIDATION_ERROR');
    const grantable = this.grantablePermission(permission);
    const expected = expectedGrantVersionSchema.safeParse(expectedGrantVersion);
    if (!expected.success) throw new PermissionGrantError('VALIDATION_ERROR');
    return this.access(() => this.transaction(() => {
      if (!this.agentExists(key.data)) throw new PermissionGrantError('NOT_FOUND');
      const existing = this.queryOne<DatabaseRow>(`SELECT * FROM agent_permission_grants
        WHERE agent_id = ? AND permission = ?`, [key.data, grantable]);
      const at = now();
      if (!existing) {
        if (expected.data !== 0) throw new PermissionGrantError('CONFLICT');
        this.execute(`INSERT INTO agent_permission_grants
          (agent_id, permission, granted_at, granted_by, grant_version, revoked_at, revoke_reason)
          VALUES (?, ?, ?, 'user_explicit', 1, NULL, NULL)`, [key.data, grantable, at]);
        this.insertEvent(key.data, grantable, 'granted', at);
      } else {
        const current = readGrant(existing);
        if (current.grantVersion !== expected.data) throw new PermissionGrantError('CONFLICT');
        if (current.revokedAt === null) throw new PermissionGrantError('CONFLICT');
        if (current.grantVersion >= MAX_GRANT_VERSION) throw new PermissionGrantError('CONFLICT');
        const changed = this.execute(`UPDATE agent_permission_grants
          SET granted_at = ?, granted_by = 'user_explicit', grant_version = ?,
              revoked_at = NULL, revoke_reason = NULL
          WHERE agent_id = ? AND permission = ? AND grant_version = ? AND revoked_at IS NOT NULL`, [
          at, current.grantVersion + 1, key.data, grantable, current.grantVersion,
        ]);
        if (changed.changes !== 1) throw new PermissionGrantError('CONFLICT');
        this.insertEvent(key.data, grantable, 'regranted', at);
      }
      const row = this.queryOne<DatabaseRow>(`SELECT * FROM agent_permission_grants
        WHERE agent_id = ? AND permission = ?`, [key.data, grantable]);
      if (!row) throw new PermissionGrantError('DATABASE_ERROR');
      return readGrant(row);
    }));
  }

  /** Revokes one active grant and appends a `revoked` event in one transaction. */
  revoke(
    agentId: string, permission: string, reason: GrantRevokeReason, expectedGrantVersion: number,
  ): PermissionGrant {
    const key = configurationIdSchema.safeParse(agentId);
    if (!key.success) throw new PermissionGrantError('VALIDATION_ERROR');
    // Revoking catalogued ids is always allowed: reducing authority must not be
    // blocked if the permission later becomes internal-only or non-grantable.
    const revocable = this.catalogPermission(permission);
    const parsedReason = grantRevokeReasonSchema.safeParse(reason);
    const expected = expectedGrantVersionSchema.safeParse(expectedGrantVersion);
    if (!parsedReason.success || !expected.success)
      throw new PermissionGrantError('VALIDATION_ERROR');
    return this.access(() => this.transaction(() => {
      const row = this.queryOne<DatabaseRow>(`SELECT * FROM agent_permission_grants
        WHERE agent_id = ? AND permission = ?`, [key.data, revocable]);
      if (!row) throw new PermissionGrantError('NOT_FOUND');
      const current = readGrant(row);
      if (current.grantVersion !== expected.data) throw new PermissionGrantError('CONFLICT');
      if (current.revokedAt !== null) throw new PermissionGrantError('CONFLICT');
      if (current.grantVersion >= MAX_GRANT_VERSION) throw new PermissionGrantError('CONFLICT');
      const at = now();
      const changed = this.execute(`UPDATE agent_permission_grants
        SET revoked_at = ?, revoke_reason = ?, grant_version = ?
        WHERE agent_id = ? AND permission = ? AND grant_version = ? AND revoked_at IS NULL`, [
        at, parsedReason.data, current.grantVersion + 1, key.data, revocable, current.grantVersion,
      ]);
      if (changed.changes !== 1) throw new PermissionGrantError('CONFLICT');
      this.insertEvent(key.data, revocable, 'revoked', at);
      const updated = this.queryOne<DatabaseRow>(`SELECT * FROM agent_permission_grants
        WHERE agent_id = ? AND permission = ?`, [key.data, revocable]);
      if (!updated) throw new PermissionGrantError('DATABASE_ERROR');
      return readGrant(updated);
    }));
  }

  /**
   * Revokes every active grant for one Agent in a single transaction. The
   * intended call site is the Agent-deletion hook (reason `agent_deleted`);
   * that hook is not wired into AgentRepository.delete in this slice.
   */
  revokeAllForAgent(agentId: string, reason: GrantRevokeReason): RevokeAllResult {
    const key = configurationIdSchema.safeParse(agentId);
    if (!key.success) throw new PermissionGrantError('VALIDATION_ERROR');
    const parsedReason = grantRevokeReasonSchema.safeParse(reason);
    if (!parsedReason.success) throw new PermissionGrantError('VALIDATION_ERROR');
    return this.access(() => this.transaction(() => {
      const rows = this.query<DatabaseRow>(`SELECT * FROM agent_permission_grants
        WHERE agent_id = ? AND revoked_at IS NULL ORDER BY permission ASC`, [key.data]);
      const at = now();
      for (const row of rows) {
        const current = readGrant(row);
        if (current.grantVersion >= MAX_GRANT_VERSION)
          throw new PermissionGrantError('CONFLICT');
        const changed = this.execute(`UPDATE agent_permission_grants
          SET revoked_at = ?, revoke_reason = ?, grant_version = ?
          WHERE agent_id = ? AND permission = ? AND grant_version = ? AND revoked_at IS NULL`, [
          at, parsedReason.data, current.grantVersion + 1,
          key.data, current.permission, current.grantVersion,
        ]);
        if (changed.changes !== 1) throw new PermissionGrantError('CONFLICT');
        this.insertEvent(key.data, current.permission, 'revoked', at);
      }
      return {
        agentId: key.data, revokedCount: rows.length, grantVersion: this.maxGrantVersion(key.data),
      };
    }));
  }

  listEvents(agentId: string, limit = 50): PermissionGrantEvent[] {
    const key = configurationIdSchema.safeParse(agentId);
    if (!key.success || !Number.isSafeInteger(limit) || limit < 1 || limit > 50) {
      throw new PermissionGrantError('VALIDATION_ERROR');
    }
    return this.access(() => {
      const rows = this.query<DatabaseRow>(`SELECT * FROM permission_grant_events
        WHERE agent_id = ? ORDER BY created_at DESC, id DESC LIMIT ?`, [key.data, limit]);
      return rows.map((row) => permissionGrantEventSchema.parse({
        id: row.id, agentId: row.agent_id, permission: row.permission,
        action: row.action, actor: row.actor, createdAt: row.created_at,
      }));
    });
  }

  listFlags(): ToolPolicyFlag[] {
    return this.access(() => {
      const rows = this.query<DatabaseRow>('SELECT * FROM tool_policy_flags ORDER BY key ASC');
      return rows.map(readFlag);
    });
  }

  getFlag(key: ToolPolicyFlagKey): ToolPolicyFlag | undefined {
    const parsedKey = toolPolicyFlagKeySchema.safeParse(key);
    if (!parsedKey.success) throw new PermissionGrantError('VALIDATION_ERROR');
    return this.access(() => {
      const row = this.queryOne<DatabaseRow>(
        'SELECT * FROM tool_policy_flags WHERE key = ?', [parsedKey.data]);
      return row ? readFlag(row) : undefined;
    });
  }

  /** Fail-closed default: a missing flag reads as 0. */
  getFlagValue(key: ToolPolicyFlagKey): number {
    return this.getFlag(key)?.value ?? 0;
  }

  setFlag(key: ToolPolicyFlagKey, value: number, updatedBy: ToolPolicyFlagUpdatedBy): ToolPolicyFlag {
    const parsedKey = toolPolicyFlagKeySchema.safeParse(key);
    const parsedValue = toolPolicyFlagValueSchema.safeParse(value);
    const parsedUpdatedBy = toolPolicyFlagUpdatedBySchema.safeParse(updatedBy);
    if (!parsedKey.success || !parsedValue.success || !parsedUpdatedBy.success) {
      throw new PermissionGrantError('VALIDATION_ERROR');
    }
    return this.access(() => this.transaction(() => {
      this.execute(`INSERT INTO tool_policy_flags (key, value, updated_at, updated_by)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(key) DO UPDATE SET
          value = excluded.value, updated_at = excluded.updated_at,
          updated_by = excluded.updated_by`, [
        parsedKey.data, String(parsedValue.data), now(), parsedUpdatedBy.data,
      ]);
      const row = this.queryOne<DatabaseRow>(
        'SELECT * FROM tool_policy_flags WHERE key = ?', [parsedKey.data]);
      if (!row) throw new PermissionGrantError('DATABASE_ERROR');
      return readFlag(row);
    }));
  }
}