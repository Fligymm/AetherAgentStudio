import type { Migration } from './database-types.js';

export const pendingTurnCipherMigration: Migration = {
  version: 10,
  name: 'agent-run-pending-turn-cipher',
  checksum: 'aether-b4-pending-turn-cipher-v1',
  up: (database) => database.exec(`
    ALTER TABLE agent_run_pending_turns ADD COLUMN payload_ciphertext TEXT
      CHECK(payload_ciphertext IS NULL OR length(payload_ciphertext) <= 65536);
    ALTER TABLE agent_run_pending_turns ADD COLUMN cipher_version TEXT
      CHECK(cipher_version IS NULL OR length(cipher_version) BETWEEN 1 AND 32);
    PRAGMA user_version = 10;
  `),
};