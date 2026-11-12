import type { DatabaseSync } from 'node:sqlite';
import { DatabaseError } from './database-errors.js';
import type { Migration } from './database-types.js';

interface AppliedMigration {
  version: number;
  name: string;
  checksum: string;
}

export function runMigrations(database: DatabaseSync, migrations: readonly Migration[]): void {
  if (migrations.some((migration, index) => migration.version <= 0
    || !migration.name || !migration.checksum
    || !Number.isInteger(migration.version)
    || (index > 0 && migration.version <= migrations[index - 1].version)
    || (migration.version !== index + 1))) {
    throw new DatabaseError('INCOMPATIBLE_SCHEMA');
  }
  const ordered = migrations;

  database.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL,
      checksum TEXT NOT NULL
    );
  `);

  const applied = database.prepare(
    'SELECT version, name, checksum FROM schema_migrations ORDER BY version',
  ).all() as unknown as AppliedMigration[];
  const known = new Map(ordered.map((migration) => [migration.version, migration]));
  for (const record of applied) {
    const migration = known.get(record.version);
    if (!migration || migration.name !== record.name || migration.checksum !== record.checksum) {
      throw new DatabaseError('INCOMPATIBLE_SCHEMA');
    }
  }
  if (applied.some((record, index) => record.version !== index + 1)) {
    throw new DatabaseError('INCOMPATIBLE_SCHEMA');
  }

  for (const migration of ordered) {
    if (applied.some((record) => record.version === migration.version)) continue;
    try {
      database.exec('BEGIN IMMEDIATE');
      migration.up(database);
      database.prepare(`
        INSERT INTO schema_migrations (version, name, applied_at, checksum)
        VALUES (?, ?, ?, ?)
      `).run(migration.version, migration.name, new Date().toISOString(), migration.checksum);
      database.exec('COMMIT');
    } catch (error) {
      try { database.exec('ROLLBACK'); } catch { /* preserve the migration failure */ }
      if (error instanceof DatabaseError) throw error;
      throw new DatabaseError('MIGRATION_FAILED', error);
    }
  }
}
