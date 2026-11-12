import type { Migration } from './database-types.js';

export const agentMigration: Migration = {
  version: 5,
  name: 'agent-definitions-and-history',
  checksum: 'aether-b1-agent-definitions-and-history-v1',
  up: (database) => database.exec(`
    CREATE TABLE agent_definitions (
      id TEXT PRIMARY KEY NOT NULL CHECK(length(id) = 36),
      version INTEGER NOT NULL CHECK(version BETWEEN 1 AND 2147483647),
      model_config_id TEXT NOT NULL REFERENCES model_configurations(id),
      definition_json TEXT NOT NULL CHECK(length(definition_json) BETWEEN 1 AND 262144
        AND json_valid(definition_json))
    ) STRICT;
    CREATE TABLE agent_versions (
      agent_id TEXT NOT NULL REFERENCES agent_definitions(id),
      version INTEGER NOT NULL CHECK(version BETWEEN 1 AND 2147483647),
      model_config_id TEXT NOT NULL REFERENCES model_configurations(id),
      definition_json TEXT NOT NULL CHECK(length(definition_json) BETWEEN 1 AND 262144
        AND json_valid(definition_json)),
      PRIMARY KEY (agent_id, version)
    ) STRICT;
    PRAGMA user_version = 5;
  `),
};
