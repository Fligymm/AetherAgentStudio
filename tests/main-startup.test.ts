import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseManager } from '../src/electron/main/database/database-manager';
import { ExecutionJournalRepository } from '../src/electron/main/tools/execution-journal';
import { runStartup, type StartupHooks } from '../src/electron/main/startup';

const HASH = 'a'.repeat(64);

interface Calls {
  quit: number;
  warn: string[];
  error: string[];
  databaseReady: number;
}

function createHooks(): { hooks: StartupHooks; calls: Calls } {
  const calls: Calls = { quit: 0, warn: [], error: [], databaseReady: 0 };
  return {
    calls,
    hooks: {
      onDatabaseReady: () => { calls.databaseReady += 1; },
      quit: () => { calls.quit += 1; },
      warn: (message) => { calls.warn.push(message); },
      error: (message) => { calls.error.push(message); },
    },
  };
}

let directory: string;
let manager: DatabaseManager | undefined;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'aether-main-startup-'));
});

afterEach(async () => {
  manager?.close();
  manager = undefined;
  await rm(directory, { recursive: true, force: true });
});

describe('Main startup contract', () => {
  it('starts with the reviewed built-in catalog and one database-ready hook', async () => {
    manager = new DatabaseManager(directory);
    const { hooks, calls } = createHooks();

    const result = await runStartup(manager, hooks);

    expect(result.status).toBe('ready');
    if (result.status !== 'ready') throw new Error('expected ready startup');
    expect(result.toolRuntime.catalog()).toMatchObject([{
      id: 'text.normalize', riskLevel: 'low', requiredPermissions: [],
      requiresApproval: false, enabled: true,
    }]);
    expect(calls).toEqual({ quit: 0, warn: [], error: [], databaseReady: 1 });
  });

  it('reports open intents without replaying them or quitting', async () => {
    manager = new DatabaseManager(directory);
    await manager.initialize();
    const journal = new ExecutionJournalRepository(manager);
    const requestId = randomUUID();
    journal.begin(requestId, 'echo', HASH);

    const { hooks, calls } = createHooks();
    const result = await runStartup(manager, hooks);

    expect(result.status).toBe('ready');
    expect(calls.quit).toBe(0);
    expect(calls.warn).toEqual([
      'Tool journal has 1 open intent(s); manual reconciliation required',
    ]);
    expect(journal.find(requestId)).toMatchObject({ state: 'intent' });
    expect(journal.recover()).toMatchObject({
      status: 'RECONCILE_REQUIRED',
      intents: [{ requestId, state: 'intent' }],
    });
  });

  it('quits when the journal cannot be recovered', async () => {
    manager = new DatabaseManager(directory);
    await manager.initialize();
    const journal = new ExecutionJournalRepository(manager);
    const requestId = randomUUID();
    journal.begin(requestId, 'echo', HASH);
    manager.getConnection()
      .prepare('UPDATE tool_execution_journal SET result_json = ? WHERE request_id = ?')
      .run('{', requestId);

    const { hooks, calls } = createHooks();
    const result = await runStartup(manager, hooks);

    expect(result).toEqual({ status: 'quit', reason: 'JOURNAL_RECOVERY_FAILED' });
    expect(calls.quit).toBe(1);
    expect(calls.error).toEqual(['Tool journal recovery failed']);
    expect(calls.databaseReady).toBe(1);
    expect(calls.warn).toEqual([]);
    expect(manager.getConnection()
      .prepare('SELECT state FROM tool_execution_journal WHERE request_id = ?')
      .get(requestId)).toEqual({ state: 'intent' });
  });

  it('quits without database readiness when initialization fails', async () => {
    await writeFile(join(directory, 'data'), 'not a directory');
    manager = new DatabaseManager(directory);

    const { hooks, calls } = createHooks();
    const result = await runStartup(manager, hooks);

    expect(result).toEqual({ status: 'quit', reason: 'DATABASE_INIT_FAILED' });
    expect(calls.quit).toBe(1);
    expect(calls.error).toEqual(['Database initialization failed: OPEN_FAILED']);
    expect(calls.databaseReady).toBe(0);
    expect(calls.warn).toEqual([]);
  });

  it('quits when recovery would truncate more than 1000 open intents', async () => {
    manager = new DatabaseManager(directory);
    await manager.initialize();
    const database = manager.getConnection();
    const insert = database.prepare(`INSERT INTO tool_execution_journal
      (request_id, tool_id, request_hash, state, result_json, reason, created_at, updated_at)
      VALUES (?, 'echo', ?, 'intent', NULL, NULL, ?, ?)`);
    const now = new Date().toISOString();
    database.exec('BEGIN');
    try {
      for (let index = 0; index < 1001; index += 1) insert.run(randomUUID(), HASH, now, now);
      database.exec('COMMIT');
    } catch (error) {
      database.exec('ROLLBACK');
      throw error;
    }

    const { hooks, calls } = createHooks();
    const result = await runStartup(manager, hooks);

    expect(result).toEqual({ status: 'quit', reason: 'JOURNAL_RECOVERY_FAILED' });
    expect(calls.quit).toBe(1);
    expect(calls.error).toEqual(['Tool journal recovery failed']);
    expect(calls.databaseReady).toBe(1);
  });
});