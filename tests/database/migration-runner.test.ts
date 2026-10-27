import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { DatabaseError } from '../../src/electron/main/database/database-errors';
import { runMigrations } from '../../src/electron/main/database/migration-runner';
import type { Migration } from '../../src/electron/main/database/database-types';

describe('migration runner', () => {
  it('applies migrations in order and does not repeat them', () => {
    const database = new DatabaseSync(':memory:');
    const applied: number[] = [];
    const migrations: Migration[] = [1, 2].map((version) => ({
      version, name: `migration-${version}`, checksum: `checksum-${version}`,
      up: (db) => { applied.push(version); db.exec(`CREATE TABLE table_${version} (id INTEGER)`); },
    }));
    runMigrations(database, migrations);
    runMigrations(database, migrations);
    expect(applied).toEqual([1, 2]);
    expect(database.prepare('SELECT COUNT(*) AS count FROM schema_migrations').get()).toEqual({ count: 2 });
  });

  it('rolls back a failed migration and preserves previous data', () => {
    const database = new DatabaseSync(':memory:');
    database.exec("CREATE TABLE preserved (value TEXT); INSERT INTO preserved VALUES ('keep')");
    expect(() => runMigrations(database, [{
      version: 1, name: 'broken', checksum: 'broken',
      up: (db) => { db.exec('CREATE TABLE transient (id INTEGER)'); throw new Error('failure'); },
    }])).toThrow(DatabaseError);
    expect(database.prepare('SELECT * FROM preserved').all()).toEqual([{ value: 'keep' }]);
    expect(database.prepare("SELECT name FROM sqlite_master WHERE name = 'transient'").all()).toEqual([]);
  });

  it('rejects incompatible applied migrations', () => {
    const database = new DatabaseSync(':memory:');
    database.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL, checksum TEXT NOT NULL)');
    database.prepare('INSERT INTO schema_migrations VALUES (?, ?, ?, ?)').run(1, 'old', 'now', 'old-checksum');
    expect(() => runMigrations(database, [{
      version: 1, name: 'new', checksum: 'new-checksum', up: () => {},
    }])).toThrowError(new DatabaseError('INCOMPATIBLE_SCHEMA'));
  });

  it.each([
    [2, 1],
    [1, 1],
    [1, 3],
    [0, 1],
    [-1, 1],
    [1.5, 2],
  ])('rejects invalid migration collection %j before changing the database', (...versions) => {
    const database = new DatabaseSync(':memory:');
    const migrations = versions.map((version) => ({
      version,
      name: `migration-${version}`,
      checksum: `checksum-${version}`,
      up: (db: DatabaseSync) => db.exec(`CREATE TABLE changed_${String(version).replace('.', '_')} (id INTEGER)`),
    }));
    expect(() => runMigrations(database, migrations)).toThrowError(new DatabaseError('INCOMPATIBLE_SCHEMA'));
    expect(database.prepare("SELECT name FROM sqlite_master WHERE name = 'schema_migrations'").all()).toEqual([]);
  });
});
