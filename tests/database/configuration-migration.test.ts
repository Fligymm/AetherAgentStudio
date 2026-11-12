import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { migrations as allMigrations } from '../../src/electron/main/database/migrations';
import { configurationMigration } from '../../src/electron/main/database/configuration-migration';
import { runMigrations } from '../../src/electron/main/database/migration-runner';
const migrations = allMigrations.slice(0, 3);

describe('configuration migration preparation', () => {
  it('upgrades v3 without changing existing records and is repeatable', () => {
    const database = new DatabaseSync(':memory:');
    try {
      runMigrations(database, migrations);
      const before = database.prepare('SELECT * FROM schema_migrations ORDER BY version').all();
      runMigrations(database, [...migrations, configurationMigration]);
      runMigrations(database, [...migrations, configurationMigration]);
      expect(database.prepare('SELECT * FROM schema_migrations WHERE version != 4 ORDER BY version')
        .all()).toEqual(before);
      expect(database.prepare('PRAGMA user_version').get()).toEqual({ user_version: 4 });
      expect(database.prepare('SELECT * FROM model_configurations').all()).toEqual([]);
      expect(database.prepare('SELECT * FROM app_settings').all()).toEqual([]);
    } finally { database.close(); }
  });

  it('rolls back all v4 changes if a later table creation fails', () => {
    const database = new DatabaseSync(':memory:');
    try {
      runMigrations(database, migrations);
      database.exec('CREATE TABLE app_settings (preserved TEXT);'
        + "INSERT INTO app_settings VALUES ('keep')");
      expect(() => runMigrations(database, [...migrations, configurationMigration])).toThrow();
      expect(database.prepare('SELECT * FROM app_settings').all()).toEqual([{ preserved: 'keep' }]);
      expect(database.prepare("SELECT name FROM sqlite_master WHERE name = 'model_configurations'")
        .all()).toEqual([]);
      expect(database.prepare('PRAGMA user_version').get()).toEqual({ user_version: 3 });
      expect(database.prepare('SELECT version FROM schema_migrations WHERE version = 4').all())
        .toEqual([]);
    } finally { database.close(); }
  });

  it('enforces singleton settings, preference enums and integer versions', () => {
    const database = new DatabaseSync(':memory:');
    try {
      runMigrations(database, [...migrations, configurationMigration]);
      const insert = database.prepare('INSERT INTO app_settings VALUES (?, ?, ?, ?, ?, ?)');
      const time = '2026-11-12T00:00:00.000Z';
      for (const args of [
        [2, 1, 'compact', 0, 'dark', time],
        [1, 0, 'compact', 0, 'dark', time],
        [1, 1.5, 'compact', 0, 'dark', time],
        [1, 1, 'other', 0, 'dark', time],
        [1, 1, 'compact', 2, 'dark', time],
        [1, 1, 'compact', 0, 'light', time],
      ]) expect(() => insert.run(...args)).toThrow();
      insert.run(1, 1, 'comfortable', 0, 'dark', time);
      expect(() => insert.run(1, 1, 'compact', 1, 'dark', time)).toThrow();
    } finally { database.close(); }
  });
});
