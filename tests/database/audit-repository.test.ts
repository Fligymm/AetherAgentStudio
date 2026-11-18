import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { beforeEach, afterEach, describe, expect, it } from 'vitest';
import { DatabaseManager } from '../../src/electron/main/database/database-manager';
import { runMigrations } from '../../src/electron/main/database/migration-runner';
import { initialMigration, trustedToolsMigration, migrations } from '../../src/electron/main/database/migrations';
import { AuditRepository } from '../../src/electron/main/tools/audit-repository';
import type { AuditEvent } from '../../src/electron/main/tools/audit';

describe('AuditRepository', () => {
  let directory: string;
  let manager: DatabaseManager;
  let repository: AuditRepository;
  const event = (): AuditEvent => ({
    requestId: randomUUID(), createdAt: new Date().toISOString(), toolId: 'echo',
    riskLevel: 'low', decision: 'allow', reason: 'EXECUTED', executionStatus: 'succeeded',
    approvalStatus: 'not_required', agentId: 'agent-1',
  });
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'aether-audit-'));
    manager = new DatabaseManager(directory);
    await manager.initialize();
    repository = new AuditRepository(manager);
  });
  afterEach(async () => {
    manager.close();
    await rm(directory, { recursive: true, force: true });
  });

  it('inserts unique events and queries only the requested correlation ID', () => {
    const first = event();
    repository.record(first);
    repository.record(first);
    repository.record(event());
    const events = repository.findByRequestId(first.requestId);
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject(first);
    expect(events[0].id).not.toBe(events[1].id);
    expect(repository.findByRequestId(randomUUID())).toEqual([]);
  });

  it('preserves audit data when the database is closed and reopened', async () => {
    const first = event();
    repository.record(first);
    manager.close();
    manager = new DatabaseManager(directory);
    await manager.initialize();
    repository = new AuditRepository(manager);
    expect(repository.findByRequestId(first.requestId)).toEqual([expect.objectContaining(first)]);
  });

  it.each([
    { reason: '' }, { decision: 'approved' }, { executionStatus: 'done' },
    { inputSummary: 'x'.repeat(241) }, { requestId: 'invalid' }, { toolId: '../secret' },
    { createdAt: 'yesterday' }, { reason: 'Error: secret-token' }, { riskLevel: 'unknown' },
    { secret: 'do-not-save' },
  ])('rejects illegal or incomplete fields %j', (changed) => {
    expect(() => repository.record({ ...event(), ...changed } as AuditEvent)).toThrow('AUDIT_UNAVAILABLE');
    expect(manager.getConnection().prepare('SELECT COUNT(*) AS count FROM tool_audit_events').get())
      .toEqual({ count: 0 });
  });

  it('rejects missing mandatory fields', () => {
    expect(() => repository.record({ requestId: randomUUID() } as AuditEvent)).toThrow('AUDIT_UNAVAILABLE');
  });

  it('never persists API keys, authorization, passwords, file contents, or raw exception summaries', () => {
    const first = event();
    repository.record({
      ...first, inputSummary: '{"apiKey":"sensitive-api-key","password":"secret-password"}',
      outputSummary: 'Bearer sensitive-token; file contents; Error stack at C:\\private',
    });
    const raw = manager.getConnection().prepare('SELECT * FROM tool_audit_events').all();
    expect(JSON.stringify(raw)).not.toMatch(/sensitive|password|Bearer|file contents|private|Error stack/);
    expect(repository.findByRequestId(first.requestId)[0]).toMatchObject({
      inputSummary: '[content omitted]', outputSummary: '[content omitted]',
    });
  });

  it('fails safely on closed and query-only connections without memory fallback', () => {
    manager.getConnection().exec('PRAGMA query_only = ON');
    expect(() => repository.record(event())).toThrow('AUDIT_UNAVAILABLE');
    manager.getConnection().exec('PRAGMA query_only = OFF');
    expect(manager.getConnection().prepare('SELECT COUNT(*) AS count FROM tool_audit_events').get())
      .toEqual({ count: 0 });
    manager.close();
    expect(() => repository.record(event())).toThrow('AUDIT_UNAVAILABLE');
    expect(() => repository.findByRequestId(randomUUID())).toThrow('AUDIT_UNAVAILABLE');
  });

  it('upgrades an actual v1 file using the existing manager without changing v1 checksums or data', async () => {
    manager.close();
    const legacyDirectory = join(directory, 'legacy');
    await mkdir(join(legacyDirectory, 'data'), { recursive: true });
    const legacy = new DatabaseSync(join(legacyDirectory, 'data', 'aether.sqlite'));
    runMigrations(legacy, [initialMigration]);
    legacy.exec("CREATE TABLE preserved (value TEXT); INSERT INTO preserved VALUES ('keep')");
    legacy.close();
    manager = new DatabaseManager(legacyDirectory);
    await manager.initialize();
    expect(manager.getConnection().prepare('PRAGMA user_version').get()).toEqual({ user_version: 13 });
    expect(manager.getConnection().prepare('SELECT value FROM preserved').all()).toEqual([{ value: 'keep' }]);
    expect(manager.getConnection().prepare('SELECT version, checksum FROM schema_migrations ORDER BY version').all())
      .toEqual(migrations.map(({ version, checksum }) => ({ version, checksum })));
    new AuditRepository(manager).record(event());
    runMigrations(manager.getConnection(), migrations);
  });

  it('rolls back the complete v2 migration and version marker on DDL conflict', () => {
    const database = new DatabaseSync(':memory:');
    try {
      runMigrations(database, [initialMigration]);
      database.exec('CREATE TABLE tool_audit_events (preserved TEXT)');
      expect(() => runMigrations(database, migrations)).toThrow();
      expect(database.prepare('PRAGMA user_version').get()).toEqual({ user_version: 1 });
      expect(database.prepare('SELECT version FROM schema_migrations').all()).toEqual([{ version: 1 }]);
      expect(database.prepare("SELECT name FROM sqlite_master WHERE name = 'tool_approvals'").all()).toEqual([]);
      expect(database.prepare('SELECT * FROM tool_audit_events').all()).toEqual([]);
    } finally { database.close(); }
  });

  it('upgrades v2 without losing history and rolls back all v3 DDL on conflict', () => {
    const database = new DatabaseSync(':memory:');
    try {
      runMigrations(database, [initialMigration, trustedToolsMigration]);
      database.exec('CREATE TABLE approval_audit_events (preserved TEXT)');
      expect(() => runMigrations(database, migrations)).toThrow();
      expect(database.prepare('PRAGMA user_version').get()).toEqual({ user_version: 2 });
      expect(database.prepare('PRAGMA table_info(tool_audit_events)').all().map((row) => row.name))
        .not.toContain('subject_id');
      database.exec('DROP TABLE approval_audit_events');
      const first = event();
      database.prepare(`INSERT INTO tool_audit_events
        (id, request_id, tool_id, decision, reason, execution_status, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)`)
        .run(randomUUID(), first.requestId, first.toolId, first.decision, first.reason, first.executionStatus, first.createdAt);
      runMigrations(database, migrations);
      expect(database.prepare('SELECT request_id, subject_id FROM tool_audit_events').all())
        .toEqual([{ request_id: first.requestId, subject_id: null }]);
      expect(database.prepare('PRAGMA user_version').get()).toEqual({ user_version: 13 });
    } finally { database.close(); }
  });
});
