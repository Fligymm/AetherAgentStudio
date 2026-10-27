import type { Migration } from './database-types.js';

export const initialMigration: Migration = {
  version: 1,
  name: 'initial-schema',
  checksum: 'aether-phase-2a-initial-schema-v1',
  up: (database) => {
    database.exec('PRAGMA user_version = 1');
  },
};

export const migrations = [initialMigration] as const;
