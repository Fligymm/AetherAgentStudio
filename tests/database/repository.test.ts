import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, beforeEach, afterEach, it } from 'vitest';
import { DatabaseManager } from '../../src/electron/main/database/database-manager';
import { DatabaseError } from '../../src/electron/main/database/database-errors';
import { DatabaseRepository } from '../../src/electron/main/database/repository';

interface ProbeRow {
  id: number;
  value: string;
}

class RepositoryProbe extends DatabaseRepository {
  constructor(manager: DatabaseManager) {
    super(manager);
  }

  createTable(): void {
    this.execute('CREATE TABLE repository_probe (id INTEGER PRIMARY KEY, value TEXT NOT NULL)');
  }

  insert(value: string): number | bigint {
    return this.execute('INSERT INTO repository_probe (value) VALUES (?)', [value]).lastInsertRowid;
  }

  findByValue(value: string): ProbeRow | undefined {
    return this.queryOne<ProbeRow>(
      'SELECT id, value FROM repository_probe WHERE value = ?',
      [value],
    );
  }

  list(): ProbeRow[] {
    return this.query<ProbeRow>('SELECT id, value FROM repository_probe ORDER BY id');
  }

  fail(): void {
    this.query('SELECT missing_column FROM repository_probe');
  }
}

describe('DatabaseRepository', () => {
  let directory: string;
  let manager: DatabaseManager;
  let repository: RepositoryProbe;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'aether-repository-test-'));
    manager = new DatabaseManager(directory);
    await manager.initialize();
    repository = new RepositoryProbe(manager);
    repository.createTable();
  });

  afterEach(async () => {
    manager.close();
    await rm(directory, { recursive: true, force: true });
  });

  it('uses the manager connection and maps rows into typed results', () => {
    const firstId = repository.insert('alpha');
    repository.insert('beta');

    expect(firstId).toBe(1);
    expect(repository.findByValue('alpha')).toEqual({ id: 1, value: 'alpha' });
    expect(repository.list()).toEqual([
      { id: 1, value: 'alpha' },
      { id: 2, value: 'beta' },
    ]);
    expect(manager.getConnection().prepare('SELECT COUNT(*) AS count FROM repository_probe').get())
      .toEqual({ count: 2 });
  });

  it('binds values instead of treating input as SQL', () => {
    const value = "alpha' OR 1 = 1 --";
    repository.insert(value);

    expect(repository.findByValue(value)).toEqual({ id: 1, value });
    expect(repository.list()).toHaveLength(1);
  });

  it('propagates database errors', () => {
    expect(() => repository.fail()).toThrow();
  });

  it('does not execute silently after the manager closes', () => {
    manager.close();

    expect(() => repository.list()).toThrowError(new DatabaseError('NOT_READY'));
  });

  it('keeps probe data isolated from the application database path', () => {
    expect(manager.databasePath).toContain(directory);
  });
});
