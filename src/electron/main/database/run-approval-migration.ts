import type { Migration } from './database-types.js';

export const runApprovalBindingMigration: Migration = {
  version: 8,
  name: 'run-tool-approval-binding',
  checksum: 'aether-b4-run-tool-approval-binding-v1',
  up: (database) => database.exec(`
    ALTER TABLE agent_runs ADD COLUMN approval_id TEXT;
    ALTER TABLE agent_runs ADD COLUMN tool_request_id TEXT;
    CREATE INDEX agent_runs_approval ON agent_runs(approval_id)
      WHERE approval_id IS NOT NULL;
    PRAGMA user_version = 8;
  `),
};