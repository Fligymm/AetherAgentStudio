import type { Migration } from './database-types.js';

// Incremental migration; existing migration names and checksums remain unchanged.
export const configurationMigration: Migration = {
  version: 4,
  name: 'model-configurations-and-settings',
  checksum: 'aether-b1-model-configurations-and-settings-v1',
  up: (database) => database.exec(`
    CREATE TABLE model_configurations (
      id TEXT PRIMARY KEY NOT NULL CHECK(length(id) = 36),
      version INTEGER NOT NULL CHECK(version BETWEEN 1 AND 2147483647),
      name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 100),
      provider_type TEXT NOT NULL
        CHECK(provider_type IN ('openai-compatible', 'ollama')),
      base_url TEXT NOT NULL CHECK(length(base_url) BETWEEN 1 AND 2048),
      model_name TEXT NOT NULL CHECK(length(model_name) BETWEEN 1 AND 200),
      streaming INTEGER NOT NULL CHECK(streaming IN (0, 1)),
      tool_calling INTEGER NOT NULL CHECK(tool_calling IN (0, 1)),
      credential_ref TEXT CHECK(credential_ref IS NULL OR length(credential_ref) = 47),
      created_at TEXT NOT NULL CHECK(length(created_at) = 24),
      updated_at TEXT NOT NULL CHECK(length(updated_at) = 24 AND updated_at >= created_at)
    ) STRICT;
    CREATE TABLE app_settings (
      id INTEGER PRIMARY KEY CHECK(id = 1),
      version INTEGER NOT NULL CHECK(version BETWEEN 1 AND 2147483647),
      navigation_density TEXT NOT NULL
        CHECK(navigation_density IN ('comfortable', 'compact')),
      reduce_motion INTEGER NOT NULL CHECK(reduce_motion IN (0, 1)),
      appearance TEXT NOT NULL CHECK(appearance = 'dark'),
      updated_at TEXT NOT NULL CHECK(length(updated_at) = 24)
    ) STRICT;
    PRAGMA user_version = 4;
  `),
};
