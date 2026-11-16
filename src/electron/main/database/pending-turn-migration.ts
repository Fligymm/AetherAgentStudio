import type { Migration } from './database-types.js';

/**
 * Durable pending model turn for approval-resumed model loops.
 *
 * The prompt/protocol/tool-input echo the bounded values the runtime already
 * holds in memory; they are plaintext local data (see docs/B4_RUN_CONTRACT.md).
 * Every column is length-checked so a corrupt or hostile writer cannot grow the
 * resume payload without bound.
 */
export const pendingTurnMigration: Migration = {
  version: 9,
  name: 'agent-run-pending-turns',
  checksum: 'aether-b4-agent-run-pending-turns-v1',
  up: (database) => database.exec(`
    CREATE TABLE agent_run_pending_turns (
      run_id TEXT PRIMARY KEY NOT NULL CHECK(length(run_id) = 36)
        REFERENCES agent_runs(id),
      prompt TEXT NOT NULL CHECK(length(prompt) BETWEEN 1 AND 4096),
      protocol TEXT NOT NULL CHECK(length(protocol) <= 1024),
      tool_id TEXT NOT NULL CHECK(length(tool_id) BETWEEN 1 AND 100),
      tool_input_json TEXT NOT NULL CHECK(length(tool_input_json) <= 16384),
      turn_count INTEGER NOT NULL CHECK(turn_count BETWEEN 0 AND 100),
      tool_call_count INTEGER NOT NULL CHECK(tool_call_count BETWEEN 0 AND 100),
      approval_id TEXT NOT NULL CHECK(length(approval_id) = 36),
      updated_at TEXT NOT NULL CHECK(length(updated_at) BETWEEN 20 AND 40)
    ) STRICT;
    CREATE INDEX agent_run_pending_turns_updated
      ON agent_run_pending_turns(updated_at);
    PRAGMA user_version = 9;
  `),
};