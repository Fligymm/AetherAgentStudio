import type { Migration } from './database-types.js';

export const runMigration: Migration = {
  version: 7,
  name: 'agent-runs-and-events',
  checksum: 'aether-b4-agent-runs-and-events-v1',
  up: (database) => database.exec(`
    CREATE TABLE agent_runs (
      id TEXT PRIMARY KEY NOT NULL CHECK(length(id) = 36),
      agent_id TEXT NOT NULL REFERENCES agent_definitions(id),
      agent_version INTEGER NOT NULL CHECK(agent_version BETWEEN 1 AND 2147483647),
      model_config_id TEXT NOT NULL REFERENCES model_configurations(id),
      status TEXT NOT NULL CHECK(status IN
        ('queued','running','awaiting_approval','succeeded','failed','cancelled','timed_out')),
      stop_reason TEXT CHECK(stop_reason IN
        ('completed','failed','cancelled','timed_out','max_iterations',
         'policy_denied','approval_denied','approval_expired','error')),
      turn_count INTEGER NOT NULL DEFAULT 0 CHECK(turn_count BETWEEN 0 AND 100),
      tool_call_count INTEGER NOT NULL DEFAULT 0 CHECK(tool_call_count BETWEEN 0 AND 100),
      error_code TEXT CHECK(error_code IS NULL OR length(error_code) BETWEEN 1 AND 80),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      started_at TEXT,
      finished_at TEXT
    ) STRICT;
    CREATE INDEX agent_runs_agent_created ON agent_runs(agent_id, created_at, id);
    CREATE INDEX agent_runs_status_created ON agent_runs(status, created_at, id);
    CREATE INDEX agent_runs_created ON agent_runs(created_at, id);

    CREATE TABLE agent_run_events (
      id TEXT PRIMARY KEY NOT NULL CHECK(length(id) = 36),
      run_id TEXT NOT NULL REFERENCES agent_runs(id),
      sequence INTEGER NOT NULL CHECK(sequence BETWEEN 0 AND 100000),
      type TEXT NOT NULL CHECK(type IN
        ('run_created','run_started','model_requested','model_completed',
         'tool_requested','tool_completed','approval_requested','approval_resolved',
         'run_finished','run_cancelled','run_failed')),
      summary TEXT CHECK(summary IS NULL OR length(summary) <= 240),
      created_at TEXT NOT NULL,
      UNIQUE(run_id, sequence)
    ) STRICT;
    CREATE INDEX agent_run_events_run_sequence ON agent_run_events(run_id, sequence);
    PRAGMA user_version = 7;
  `),
};