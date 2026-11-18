import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ConfigurationRepository } from '../../src/electron/main/database/configuration-repository';
import { DatabaseManager } from '../../src/electron/main/database/database-manager';
import {
  migrations, initialMigration, trustedToolsMigration, trustBoundaryMigration,
  executionJournalMigration,
} from '../../src/electron/main/database/migrations';
import { configurationMigration } from '../../src/electron/main/database/configuration-migration';
import { agentMigration } from '../../src/electron/main/database/agent-migration';
import { runMigration } from '../../src/electron/main/database/run-migration';
import { runApprovalBindingMigration } from '../../src/electron/main/database/run-approval-migration';
import { pendingTurnMigration } from '../../src/electron/main/database/pending-turn-migration';
import { pendingTurnCipherMigration } from '../../src/electron/main/database/pending-turn-cipher-migration';
import { runMigrations } from '../../src/electron/main/database/migration-runner';
import {
  MAX_GRANT_VERSION, PermissionGrantError, PermissionGrantRepository,
  type GrantRevokeReason,
} from '../../src/electron/main/database/permission-grant-repository';

interface ColumnRow { name: string }
interface TableRow { name: string; sql: string }

function permissionColumns(database: DatabaseSync, table: string): string[] {
  return (database.prepare(`PRAGMA table_info(${table})`).all() as unknown as ColumnRow[])
    .map((row) => row.name);
}

function expectCode(operation: () => unknown, code: string): void {
  try {
    operation();
    throw new Error('expected PermissionGrantError');
  } catch (error) {
    expect(error).toBeInstanceOf(PermissionGrantError);
    expect((error as PermissionGrantError).code).toBe(code);
  }
}

describe('permission grants migration v11', () => {
  it('registers v11 after v10 and keeps the prior migration definitions unchanged', () => {
    expect(migrations.map((migration) => migration.version))
      .toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]);
    expect(migrations.slice(0, 10)).toEqual([
      initialMigration, trustedToolsMigration, trustBoundaryMigration, configurationMigration,
      agentMigration, executionJournalMigration, runMigration, runApprovalBindingMigration,
      pendingTurnMigration, pendingTurnCipherMigration,
    ]);
    expect(migrations[10]).toMatchObject({
      version: 11,
      name: 'b4-production-tool-permissions',
      checksum: 'aether-b4-production-tool-permissions-v1',
    });
  });

  it('creates three STRICT tables with the exact columns, index and no foreign keys', () => {
    const database = new DatabaseSync(':memory:');
    try {
      runMigrations(database, migrations);
      expect(database.prepare('PRAGMA user_version').get()).toEqual({ user_version: 13 });
      const tables = database.prepare(`SELECT name, sql FROM sqlite_master
        WHERE type = 'table' AND name IN
        ('agent_permission_grants','permission_grant_events','tool_policy_flags')
        ORDER BY name`).all() as unknown as TableRow[];
      expect(tables.map((table) => table.name)).toEqual([
        'agent_permission_grants', 'permission_grant_events', 'tool_policy_flags',
      ]);
      for (const table of tables) {
        expect(table.sql).toMatch(/STRICT/u);
        expect(database.prepare(`PRAGMA foreign_key_list(${table.name})`).all())
          .toEqual([]);
      }
      expect(permissionColumns(database, 'agent_permission_grants')).toEqual([
        'agent_id', 'permission', 'granted_at', 'granted_by', 'grant_version',
        'revoked_at', 'revoke_reason',
      ]);
      expect(permissionColumns(database, 'permission_grant_events')).toEqual([
        'id', 'agent_id', 'permission', 'action', 'actor', 'created_at',
      ]);
      expect(permissionColumns(database, 'tool_policy_flags')).toEqual([
        'key', 'value', 'updated_at', 'updated_by',
      ]);
      const indexes = database.prepare(`SELECT name FROM sqlite_master
        WHERE type = 'index' AND tbl_name = 'permission_grant_events'
        AND name NOT LIKE 'sqlite_autoindex_%' ORDER BY name`).all() as unknown as {
          name: string;
        }[];
      expect(indexes).toEqual([{ name: 'permission_grant_events_agent' }]);
    } finally { database.close(); }
  });

  it('upgrades v10 to v11 without touching prior data and is repeatable', () => {
    const database = new DatabaseSync(':memory:');
    try {
      runMigrations(database, migrations.slice(0, 10));
      database.exec(`INSERT INTO app_settings VALUES
        (1, 1, 'compact', 1, 'dark', '2026-11-12T00:00:00.000Z')`);
      const before = database.prepare(
        'SELECT * FROM schema_migrations WHERE version <= 10 ORDER BY version').all();
      runMigrations(database, migrations);
      runMigrations(database, migrations);
      expect(database.prepare('SELECT * FROM schema_migrations WHERE version <= 10 ORDER BY version')
        .all()).toEqual(before);
      expect(database.prepare('PRAGMA user_version').get()).toEqual({ user_version: 13 });
      expect(database.prepare(`SELECT version, name, checksum FROM schema_migrations
        WHERE version = 11`).get()).toEqual({
        version: 11,
        name: 'b4-production-tool-permissions',
        checksum: 'aether-b4-production-tool-permissions-v1',
      });
      expect(database.prepare('SELECT navigation_density, reduce_motion FROM app_settings').get())
        .toEqual({ navigation_density: 'compact', reduce_motion: 1 });
      expect(database.prepare('SELECT * FROM agent_permission_grants').all()).toEqual([]);
      expect(database.prepare('SELECT * FROM permission_grant_events').all()).toEqual([]);
      expect(database.prepare('SELECT * FROM tool_policy_flags').all()).toEqual([]);
    } finally { database.close(); }
  });

  it('rolls back all v11 DDL and the version marker on a conflict', () => {
    const database = new DatabaseSync(':memory:');
    try {
      runMigrations(database, migrations.slice(0, 10));
      database.exec(`CREATE TABLE permission_grant_events (preserved TEXT);
        INSERT INTO permission_grant_events VALUES ('keep')`);
      expect(() => runMigrations(database, migrations)).toThrow();
      expect(database.prepare('PRAGMA user_version').get()).toEqual({ user_version: 10 });
      expect(database.prepare('SELECT * FROM permission_grant_events').all())
        .toEqual([{ preserved: 'keep' }]);
      expect(database.prepare(`SELECT name FROM sqlite_master
        WHERE name = 'agent_permission_grants'`).all()).toEqual([]);
      expect(database.prepare(`SELECT name FROM sqlite_master
        WHERE name = 'tool_policy_flags'`).all()).toEqual([]);
      expect(database.prepare('SELECT version FROM schema_migrations WHERE version = 11').all())
        .toEqual([]);
    } finally { database.close(); }
  });

  it('enforces the grant, event and flag CHECK constraints', () => {
    const database = new DatabaseSync(':memory:');
    try {
      runMigrations(database, migrations);
      const time = '2026-11-17T00:00:00.000Z';
      const grant = database.prepare('INSERT INTO agent_permission_grants VALUES (?, ?, ?, ?, ?, ?, ?)');
      grant.run(randomUUID(), 'workspace:read', time, 'user_explicit', 1, null, null);
      expect(() => grant.run(
        randomUUID(), 'workspace:read', time, 'user_implied', 1, null, null)).toThrow();
      expect(() => grant.run(
        randomUUID(), 'workspace:read', time, 'user_explicit', 0, null, null)).toThrow();
      expect(() => grant.run(
        randomUUID(), 'workspace:read', time, 'user_explicit', -1, null, null)).toThrow();
      expect(() => grant.run(
        randomUUID(), 'workspace:read', time, 'user_explicit', 1, null, 'other')).toThrow();
      expect(() => grant.run(
        null, 'workspace:read', time, 'user_explicit', 1, null, null)).toThrow();
      // A revoked row is valid when both revocation fields are written together.
      const revokedAgent = randomUUID();
      grant.run(revokedAgent, 'workspace:read', time, 'user_explicit', 1, time, 'user_revoked');
      expect(() => grant.run(
        revokedAgent, 'workspace:read', time, 'user_explicit', 1, null, null)).toThrow();

      const event = database.prepare(
        'INSERT INTO permission_grant_events VALUES (?, ?, ?, ?, ?, ?)');
      event.run(randomUUID(), randomUUID(), 'workspace:read', 'granted', 'user', time);
      for (const action of ['claimed', 'revoke', '']) {
        expect(() => event.run(randomUUID(), randomUUID(), 'workspace:read', action, 'user', time))
          .toThrow();
      }
      for (const actor of ['model', 'renderer', 'system']) {
        expect(() => event.run(randomUUID(), randomUUID(), 'workspace:read', 'granted', actor, time))
          .toThrow();
      }

      const flag = database.prepare('INSERT INTO tool_policy_flags VALUES (?, ?, ?, ?)');
      flag.run('stage', '3', time, 'startup_default');
      for (const value of ['4', '-1', 'one']) {
        expect(() => flag.run('allow_high_risk', value, time, 'user')).toThrow();
      }
      for (const updatedBy of ['system', 'model', 'renderer']) {
        expect(() => flag.run('allow_network', '1', time, updatedBy)).toThrow();
      }
      expect(() => flag.run('stage', '0', time, 'user')).toThrow();
    } finally { database.close(); }
  });
});

describe('PermissionGrantRepository', () => {
  let directory: string;
  let manager: DatabaseManager;
  let repository: PermissionGrantRepository;
  let agentId: string;

  function insertAgent(): string {
    const id = randomUUID();
    const modelId = randomUUID();
    const time = new Date().toISOString();
    new ConfigurationRepository(manager).createModel({
      id: modelId, version: 1, name: 'Model', providerType: 'openai-compatible',
      baseUrl: 'https://api.example.com/v1', modelName: 'model',
      capabilities: { streaming: false, toolCalling: false },
      createdAt: time, updatedAt: time,
    });
    manager.getConnection().prepare(`INSERT INTO agent_definitions
      (id, version, model_config_id, definition_json) VALUES (?, 1, ?, '{}')`)
      .run(id, modelId);
    return id;
  }

  function count(table: 'agent_permission_grants' | 'permission_grant_events'
    | 'tool_policy_flags'): number {
    return (manager.getConnection().prepare(`SELECT COUNT(*) AS count FROM ${table}`)
      .get() as { count: number }).count;
  }

  function eventActions(): string[] {
    return (manager.getConnection().prepare(`SELECT action FROM permission_grant_events
      WHERE agent_id = ? ORDER BY rowid ASC`).all(agentId) as unknown as { action: string }[])
      .map((row) => row.action);
  }

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'aether-permission-grants-'));
    manager = new DatabaseManager(directory);
    await manager.initialize();
    repository = new PermissionGrantRepository(manager);
    agentId = insertAgent();
  });

  afterEach(async () => {
    manager.close();
    await rm(directory, { recursive: true, force: true });
  });

  it('grants a user-grantable permission and records a granted event', () => {
    const grant = repository.grant(agentId, 'workspace:read', 0);
    expect(grant).toMatchObject({
      agentId, permission: 'workspace:read', grantedBy: 'user_explicit',
      grantVersion: 1, revokedAt: null, revokeReason: null,
    });
    expect(new Date(grant.grantedAt).toISOString()).toBe(grant.grantedAt);
    expect(count('agent_permission_grants')).toBe(1);
    expect(count('permission_grant_events')).toBe(1);
    expect(eventActions()).toEqual(['granted']);
    expect(repository.effective(agentId)).toEqual({
      agentId, permissions: ['workspace:read'], grantVersion: 1,
    });
  });

  it('lists revoked grants with version and timestamps while effective filters them', () => {
    repository.grant(agentId, 'workspace:read', 0);
    repository.grant(agentId, 'workspace:write', 0);
    const revoked = repository.revoke(agentId, 'workspace:write', 'user_revoked', 1);
    expect(revoked.grantVersion).toBe(2);
    expect(new Date(revoked.revokedAt ?? '').toISOString()).toBe(revoked.revokedAt);

    expect(repository.list(agentId).map((grant) => ({
      permission: grant.permission,
      version: grant.grantVersion,
      revoked: grant.revokedAt !== null,
      reason: grant.revokeReason,
    }))).toEqual([
      { permission: 'workspace:read', version: 1, revoked: false, reason: null },
      { permission: 'workspace:write', version: 2, revoked: true, reason: 'user_revoked' },
    ]);
    expect(repository.effective(agentId)).toEqual({
      agentId, permissions: ['workspace:read'], grantVersion: 2,
    });

    const missing = randomUUID();
    expect(repository.list(missing)).toEqual([]);
    expect(repository.effective(missing)).toEqual({
      agentId: missing, permissions: [], grantVersion: 0,
    });
  });

  it('regrants a revoked permission, clears revocation and increments the version', () => {
    repository.grant(agentId, 'workspace:read', 0);
    repository.revoke(agentId, 'workspace:read', 'user_revoked', 1);
    const regranted = repository.grant(agentId, 'workspace:read', 2);
    expect(regranted).toMatchObject({
      permission: 'workspace:read', grantVersion: 3, revokedAt: null, revokeReason: null,
    });
    expect(eventActions()).toEqual(['granted', 'revoked', 'regranted']);
    expect(repository.effective(agentId)).toEqual({
      agentId, permissions: ['workspace:read'], grantVersion: 3,
    });
  });

  it('rejects stale or inapplicable expected versions with CONFLICT', () => {
    expectCode(() => repository.grant(agentId, 'workspace:read', 1), 'CONFLICT');
    repository.grant(agentId, 'workspace:read', 0);
    expectCode(() => repository.grant(agentId, 'workspace:read', 0), 'CONFLICT');
    expectCode(() => repository.grant(agentId, 'workspace:read', 1), 'CONFLICT');
    expectCode(() => repository.revoke(agentId, 'workspace:read', 'user_revoked', 0), 'CONFLICT');
    repository.revoke(agentId, 'workspace:read', 'user_revoked', 1);
    expectCode(() => repository.revoke(agentId, 'workspace:read', 'user_revoked', 2), 'CONFLICT');
    expectCode(() => repository.grant(agentId, 'workspace:read', 1), 'CONFLICT');
    expect(eventActions()).toEqual(['granted', 'revoked']);
  });

  it('rejects malformed, unknown, internal-only and non-grantable permissions', () => {
    for (const permission of [
      'Workspace:read', 'workspace read', 'workspace:', ':read', 'workspace:read/extra',
      'workspace:read ', '', 'a'.repeat(101),
    ]) {
      expectCode(() => repository.grant(agentId, permission, 0), 'VALIDATION_ERROR');
    }
    expectCode(() => repository.grant(agentId, 'workspace:delete', 0), 'VALIDATION_ERROR');
    expectCode(() => repository.grant(agentId, 'c1:effect', 0), 'FORBIDDEN');
    expectCode(() => repository.grant(agentId, 'tool:reconcile', 0), 'FORBIDDEN');
    // Revocation accepts catalogued ids even when they are internal-only or no
    // longer user-grantable; a missing row is simply NOT_FOUND.
    expectCode(() => repository.revoke(agentId, 'c1:effect', 'user_revoked', 1), 'NOT_FOUND');
    expectCode(() => repository.revoke(agentId, 'workspace:delete', 'user_revoked', 1),
      'VALIDATION_ERROR');
    expectCode(() => repository.revoke(agentId, 'Not:valid', 'user_revoked', 1),
      'VALIDATION_ERROR');
    expectCode(
      () => repository.grant(agentId, 'workspace:read', -1), 'VALIDATION_ERROR',
    );
    expectCode(
      () => repository.grant(agentId, 'workspace:read', 1.5), 'VALIDATION_ERROR',
    );
    expectCode(
      () => repository.grant(agentId, 'workspace:read', MAX_GRANT_VERSION), 'VALIDATION_ERROR',
    );
    expect(count('agent_permission_grants')).toBe(0);
    expect(count('permission_grant_events')).toBe(0);
  });

  it('rejects grants for missing agents and invalid ids or agents', () => {
    expectCode(() => repository.grant(randomUUID(), 'workspace:read', 0), 'NOT_FOUND');
    expectCode(() => repository.grant('not-a-uuid', 'workspace:read', 0), 'VALIDATION_ERROR');
    expectCode(
      () => repository.grant(agentId, 'workspace:read', Number.NaN), 'VALIDATION_ERROR',
    );
    expectCode(() => repository.list('not-a-uuid'), 'VALIDATION_ERROR');
    expectCode(() => repository.effective('not-a-uuid'), 'VALIDATION_ERROR');
    expectCode(() => repository.revokeAllForAgent('not-a-uuid', 'user_revoked'),
      'VALIDATION_ERROR');
    expect(count('agent_permission_grants')).toBe(0);
  });

  it('rejects invalid revoke reasons and leaves the grant active', () => {
    repository.grant(agentId, 'workspace:read', 0);
    expectCode(
      () => repository.revoke(agentId, 'workspace:read', 'because' as GrantRevokeReason, 1),
      'VALIDATION_ERROR',
    );
    expectCode(() => repository.revokeAllForAgent(agentId, 'because' as GrantRevokeReason),
      'VALIDATION_ERROR');
    expect(repository.effective(agentId).permissions).toEqual(['workspace:read']);
    expect(eventActions()).toEqual(['granted']);
  });

  it('rolls back the grant row when the event insert fails', () => {
    manager.getConnection().exec('DROP TABLE permission_grant_events');
    expectCode(() => repository.grant(agentId, 'workspace:read', 0), 'DATABASE_ERROR');
    expect(count('agent_permission_grants')).toBe(0);
  });

  it('rolls back the revoke update when the event insert fails', () => {
    repository.grant(agentId, 'workspace:read', 0);
    manager.getConnection().exec('DROP TABLE permission_grant_events');
    expectCode(() => repository.revoke(agentId, 'workspace:read', 'user_revoked', 1),
      'DATABASE_ERROR');
    expect(repository.list(agentId)[0]).toMatchObject({
      permission: 'workspace:read', grantVersion: 1, revokedAt: null, revokeReason: null,
    });
  });

  it('revokeAllForAgent revokes only active grants and is idempotent', () => {
    const otherAgent = insertAgent();
    repository.grant(agentId, 'workspace:read', 0);
    repository.grant(agentId, 'workspace:write', 0);
    repository.revoke(agentId, 'workspace:write', 'user_revoked', 1);
    repository.grant(otherAgent, 'net:http', 0);

    expect(repository.revokeAllForAgent(agentId, 'agent_deleted')).toEqual({
      agentId, revokedCount: 1, grantVersion: 2,
    });
    expect(repository.list(agentId).map((grant) => ({
      permission: grant.permission,
      version: grant.grantVersion,
      reason: grant.revokeReason,
    }))).toEqual([
      { permission: 'workspace:read', version: 2, reason: 'agent_deleted' },
      { permission: 'workspace:write', version: 2, reason: 'user_revoked' },
    ]);
    expect(repository.effective(agentId).permissions).toEqual([]);
    expect(eventActions()).toEqual(['granted', 'granted', 'revoked', 'revoked']);
    expect(repository.revokeAllForAgent(agentId, 'agent_deleted')).toEqual({
      agentId, revokedCount: 0, grantVersion: 2,
    });
    expect(repository.effective(otherAgent).permissions).toEqual(['net:http']);
  });

  it('decodes unknown catalog ids in existing rows as DATABASE_ERROR', () => {
    manager.getConnection().prepare(`INSERT INTO agent_permission_grants
      (agent_id, permission, granted_at, granted_by, grant_version, revoked_at, revoke_reason)
      VALUES (?, 'workspace:bogus', ?, 'user_explicit', 1, NULL, NULL)`)
      .run(agentId, new Date().toISOString());
    expectCode(() => repository.list(agentId), 'DATABASE_ERROR');
    expectCode(() => repository.effective(agentId), 'DATABASE_ERROR');
  });

  it('keeps grants after raw Agent deletion until the documented deletion hook runs', () => {
    repository.grant(agentId, 'workspace:read', 0);
    manager.getConnection().prepare('DELETE FROM agent_definitions WHERE id = ?').run(agentId);
    // v11 deliberately has no FK/cascade; AgentRepository.delete must call the
    // hook below in the same transaction (Stage 1 remaining wiring).
    expect(repository.list(agentId)).toHaveLength(1);
    expect(repository.revokeAllForAgent(agentId, 'agent_deleted')).toEqual({
      agentId, revokedCount: 1, grantVersion: 2,
    });
    expect(repository.effective(agentId).permissions).toEqual([]);
    expect(eventActions()).toEqual(['granted', 'revoked']);
  });

  it('stores bounded flags with the allowed actors and a fail-closed default', () => {
    expect(repository.getFlag('stage')).toBeUndefined();
    expect(repository.getFlagValue('stage')).toBe(0);
    expect(repository.listFlags()).toEqual([]);

    expect(repository.setFlag('stage', 1, 'startup_default')).toMatchObject({
      key: 'stage', value: 1, updatedBy: 'startup_default',
    });
    expect(repository.setFlag('allow_high_risk', 3, 'user')).toMatchObject({
      key: 'allow_high_risk', value: 3, updatedBy: 'user',
    });
    expect(repository.setFlag('stage', 2, 'user')).toMatchObject({
      key: 'stage', value: 2, updatedBy: 'user',
    });
    expect(repository.getFlagValue('stage')).toBe(2);
    expect(repository.listFlags().map((flag) => [flag.key, flag.value])).toEqual([
      ['allow_high_risk', 3], ['stage', 2],
    ]);
    expect(count('tool_policy_flags')).toBe(2);

    for (const value of [-1, 4, 1.5, Number.NaN]) {
      expectCode(() => repository.setFlag('stage', value, 'user'), 'VALIDATION_ERROR');
    }
    for (const key of ['stage2', 'workspace:read', '']) {
      expectCode(() => repository.setFlag(key as 'stage', 0, 'user'), 'VALIDATION_ERROR');
      expectCode(() => repository.getFlag(key as 'stage'), 'VALIDATION_ERROR');
      expectCode(() => repository.getFlagValue(key as 'stage'), 'VALIDATION_ERROR');
    }
    for (const updatedBy of ['system', 'model', 'renderer']) {
      expectCode(() => repository.setFlag('stage', 0, updatedBy as 'user'), 'VALIDATION_ERROR');
    }
    expect(repository.getFlagValue('stage')).toBe(2);
  });
});