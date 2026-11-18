import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { migrations } from '../../src/electron/main/database/migrations';
import { runMigrations } from '../../src/electron/main/database/migration-runner';

describe('agent migration', () => {
  it('upgrades v4 repeatably without modifying prior migration records or configuration data', () => {
    const database = new DatabaseSync(':memory:');
    try {
      runMigrations(database, migrations.slice(0, 4));
      const before = database.prepare('SELECT * FROM schema_migrations ORDER BY version').all();
      database.exec(`INSERT INTO app_settings VALUES
        (1, 1, 'compact', 1, 'dark', '2026-11-12T00:00:00.000Z')`);
      runMigrations(database, migrations);
      runMigrations(database, migrations);
      expect(database.prepare('SELECT * FROM schema_migrations WHERE version < 5 ORDER BY version')
        .all()).toEqual(before);
      expect(database.prepare('PRAGMA user_version').get()).toEqual({ user_version: 13 });
      expect(database.prepare('SELECT navigation_density, reduce_motion FROM app_settings').get())
        .toEqual({ navigation_density: 'compact', reduce_motion: 1 });
      expect(database.prepare('SELECT * FROM agent_definitions').all()).toEqual([]);
      expect(database.prepare('SELECT * FROM agent_versions').all()).toEqual([]);
    } finally { database.close(); }
  });

  it('rolls back the first table and version marker when the second DDL conflicts', () => {
    const database = new DatabaseSync(':memory:');
    try {
      runMigrations(database, migrations.slice(0, 4));
      database.exec("CREATE TABLE agent_versions (preserved TEXT);"
        + "INSERT INTO agent_versions VALUES ('keep')");
      expect(() => runMigrations(database, migrations)).toThrow();
      expect(database.prepare('SELECT * FROM agent_versions').all()).toEqual([{ preserved: 'keep' }]);
      expect(database.prepare("SELECT name FROM sqlite_master WHERE name = 'agent_definitions'")
        .all()).toEqual([]);
      expect(database.prepare('PRAGMA user_version').get()).toEqual({ user_version: 4 });
      expect(database.prepare('SELECT version FROM schema_migrations WHERE version = 5').all())
        .toEqual([]);
    } finally { database.close(); }
  });
});
