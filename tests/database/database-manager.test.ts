import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { DatabaseManager } from '../../src/electron/main/database/database-manager';
import { DatabaseError } from '../../src/electron/main/database/database-errors';

describe('DatabaseManager', () => {
  let directory: string;
  beforeEach(async () => { directory = await mkdtemp(join(tmpdir(), 'aether-db-test-')); });
  afterEach(async () => { await rm(directory, { recursive: true, force: true }); });

  it('creates and reopens the application database', async () => {
    const first = new DatabaseManager(directory);
    await first.initialize();
    expect(first.currentState).toBe('ready');
    expect((await readFile(first.databasePath)).length).toBeGreaterThan(0);
    first.close();

    const second = new DatabaseManager(directory);
    await second.initialize();
    expect(second.currentState).toBe('ready');
    expect(second.getConnection().prepare('SELECT version FROM schema_migrations').all()).toEqual([{ version: 1 }, { version: 2 }, { version: 3 }, { version: 4 }, { version: 5 }, { version: 6 }, { version: 7 }, { version: 8 }, { version: 9 }, { version: 10 }, { version: 11 }, { version: 12 }, { version: 13 }]);
    second.close();
  });

  it('deduplicates concurrent initialization and blocks closed connections', async () => {
    const manager = new DatabaseManager(directory);
    await Promise.all([manager.initialize(), manager.initialize()]);
    manager.close();
    expect(() => manager.getConnection()).toThrow(DatabaseError);
    await expect(manager.initialize()).rejects.toMatchObject({ reason: 'NOT_READY' });
  });

  it('closes a connection that finishes initialization after close was requested', async () => {
    const manager = new DatabaseManager(directory);
    const initialization = manager.initialize();

    manager.close();

    await expect(initialization).rejects.toMatchObject({ reason: 'CLOSED' });
    expect(manager.currentState).toBe('closed');
    expect(() => manager.getConnection()).toThrow(DatabaseError);
  });

  it('keeps closed state when initialization fails after close was requested', async () => {
    const filePath = join(directory, 'not-a-directory');
    await import('node:fs/promises').then(({ writeFile }) => writeFile(filePath, 'not a directory'));
    const manager = new DatabaseManager(filePath);
    const initialization = manager.initialize();

    manager.close();

    await expect(initialization).rejects.toBeInstanceOf(DatabaseError);
    expect(manager.currentState).toBe('closed');
    expect(() => manager.getConnection()).toThrow(DatabaseError);
  });

  it('treats repeated close calls as idempotent', async () => {
    const manager = new DatabaseManager(directory);
    await manager.initialize();

    manager.close();
    manager.close();

    expect(manager.currentState).toBe('closed');
    expect(() => manager.getConnection()).toThrow(DatabaseError);
  });

  it('preserves the ready connection when closing it fails', async () => {
    const manager = new DatabaseManager(directory);
    await manager.initialize();
    const connection = manager.getConnection();
    const close = vi.spyOn(connection, 'close').mockImplementation(() => {
      throw new Error('close failed');
    });

    expect(() => manager.close()).toThrow('close failed');
    expect(manager.currentState).toBe('ready');
    expect(manager.getConnection()).toBe(connection);

    close.mockRestore();
    manager.close();
    expect(manager.currentState).toBe('closed');
  });

  it('shares one initialization promise for concurrent callers', async () => {
    const manager = new DatabaseManager(directory);
    const first = manager.initialize();
    const second = manager.initialize();

    await Promise.all([first, second]);

    expect(manager.currentState).toBe('ready');
    expect(manager.getConnection().prepare('SELECT version FROM schema_migrations').all()).toEqual([{ version: 1 }, { version: 2 }, { version: 3 }, { version: 4 }, { version: 5 }, { version: 6 }, { version: 7 }, { version: 8 }, { version: 9 }, { version: 10 }, { version: 11 }, { version: 12 }, { version: 13 }]);
    manager.close();
  });

  it('does not fall back to memory on an invalid database path', async () => {
    const filePath = join(directory, 'not-a-directory');
    await import('node:fs/promises').then(({ writeFile }) => writeFile(filePath, 'not a directory'));
    const manager = new DatabaseManager(filePath);
    await expect(manager.initialize()).rejects.toBeInstanceOf(DatabaseError);
    expect(manager.currentState).toBe('failed');
  });
});
