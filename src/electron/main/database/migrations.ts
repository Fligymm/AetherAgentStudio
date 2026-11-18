import type { Migration } from './database-types.js';
import { configurationMigration } from './configuration-migration.js';
import { agentMigration } from './agent-migration.js';
import { runMigration } from './run-migration.js';
import { runApprovalBindingMigration } from './run-approval-migration.js';
import { pendingTurnCipherMigration } from './pending-turn-cipher-migration.js';
import { pendingTurnMigration } from './pending-turn-migration.js';
import { permissionGrantMigration } from './permission-grant-migration.js';
import { approvalBindingV2Migration } from './approval-binding-v2-migration.js';
import { approvalPreviewMigration } from './approval-preview-migration.js';

export const initialMigration: Migration = {
  version: 1,
  name: 'initial-schema',
  checksum: 'aether-phase-2a-initial-schema-v1',
  up: (database) => {
    database.exec('PRAGMA user_version = 1');
  },
};

export const trustedToolsMigration: Migration = {
  version: 2,
  name: 'trusted-approvals-and-audit',
  checksum: 'aether-phase-4-trusted-approvals-and-audit-v2',
  up: (database) => {
    database.exec(`
      CREATE TABLE tool_approvals (
        id TEXT PRIMARY KEY,
        request_id TEXT NOT NULL,
        tool_id TEXT NOT NULL,
        request_hash TEXT NOT NULL CHECK(length(request_hash) = 64),
        context_hash TEXT NOT NULL CHECK(length(context_hash) = 64),
        policy_version TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('pending','approved','denied','expired','consumed')),
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        resolved_at TEXT,
        consumed_at TEXT
      ) STRICT;
      CREATE INDEX tool_approvals_request ON tool_approvals(request_id);
      CREATE TABLE tool_audit_events (
        id TEXT PRIMARY KEY,
        request_id TEXT NOT NULL,
        tool_id TEXT NOT NULL,
        risk_level TEXT CHECK(risk_level IN ('low','medium','high','critical')),
        agent_id TEXT,
        decision TEXT NOT NULL CHECK(decision IN ('allow','deny','require_approval','invalid')),
        reason TEXT NOT NULL CHECK(length(reason) BETWEEN 1 AND 100),
        approval_status TEXT CHECK(approval_status IN
          ('not_required','pending','approved','denied','invalid','expired','consumed')),
        execution_status TEXT NOT NULL CHECK(execution_status IN
          ('not_started','awaiting_approval','succeeded','failed')),
        created_at TEXT NOT NULL,
        input_summary TEXT CHECK(length(input_summary) <= 240),
        output_summary TEXT CHECK(length(output_summary) <= 240)
      ) STRICT;
      CREATE INDEX tool_audit_request ON tool_audit_events(request_id, created_at);
      PRAGMA user_version = 2;
    `);
  },
};

export const trustBoundaryMigration: Migration = {
  version: 3, name: 'approval-lifecycle-audit',
  checksum: 'aether-phase-45-approval-lifecycle-v1',
  up: (database) => database.exec(`
    ALTER TABLE tool_audit_events ADD COLUMN subject_id TEXT;
    CREATE TABLE approval_audit_events (
      id TEXT PRIMARY KEY, approval_id TEXT NOT NULL REFERENCES tool_approvals(id),
      request_id TEXT NOT NULL, tool_id TEXT NOT NULL, subject_id TEXT,
      from_status TEXT, to_status TEXT NOT NULL, reason TEXT NOT NULL,
      created_at TEXT NOT NULL
    ) STRICT;
    CREATE INDEX approval_audit_request ON approval_audit_events(request_id, created_at);
    PRAGMA user_version = 3;
  `),
};
export const executionJournalMigration: Migration = {
  version: 6,
  name: 'tool-execution-journal',
  checksum: 'aether-c1-tool-execution-journal-v1',
  up: (database) => database.exec(`
    CREATE TABLE tool_execution_journal (
      request_id TEXT PRIMARY KEY,
      tool_id TEXT NOT NULL,
      request_hash TEXT NOT NULL CHECK(length(request_hash) = 64),
      state TEXT NOT NULL CHECK(state IN ('intent','committed','failed')),
      result_json TEXT CHECK(result_json IS NULL OR length(result_json) <= 16384),
      reason TEXT CHECK(reason IS NULL OR length(reason) <= 100),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    ) STRICT;
    CREATE INDEX tool_execution_journal_state ON tool_execution_journal(state, updated_at);
    PRAGMA user_version = 6;
  `),
};

export const migrations = [initialMigration, trustedToolsMigration, trustBoundaryMigration,
  configurationMigration, agentMigration, executionJournalMigration, runMigration,
  runApprovalBindingMigration, pendingTurnMigration, pendingTurnCipherMigration,
  permissionGrantMigration, approvalBindingV2Migration, approvalPreviewMigration] as const;
