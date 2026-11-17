import type { Migration } from './database-types.js';

/**
 * Stage 1 permission-grant storage. These tables intentionally declare no
 * foreign keys: the connection does enforce them, but agent grants and audit
 * events must survive an Agent deletion long enough for the Main-side deletion
 * hook to revoke them in the same transaction as the delete. Integrity is
 * owned by PermissionGrantRepository, not by SQLite cascades.
 */
export const permissionGrantMigration: Migration = {
  version: 11,
  name: 'b4-production-tool-permissions',
  checksum: 'aether-b4-production-tool-permissions-v1',
  up: (database) => database.exec(`
    CREATE TABLE agent_permission_grants (
      agent_id TEXT NOT NULL,
      permission TEXT NOT NULL,
      granted_at TEXT NOT NULL,
      granted_by TEXT NOT NULL CHECK(granted_by IN ('user_explicit')),
      grant_version INTEGER NOT NULL CHECK(grant_version >= 1),
      revoked_at TEXT,
      revoke_reason TEXT CHECK(revoke_reason IN
        ('user_revoked','agent_deleted','tool_unavailable','policy_change')),
      PRIMARY KEY (agent_id, permission)
    ) STRICT;

    CREATE TABLE permission_grant_events (
      id TEXT PRIMARY KEY,
      agent_id TEXT NOT NULL,
      permission TEXT NOT NULL,
      action TEXT NOT NULL CHECK(action IN ('granted','revoked','regranted')),
      actor TEXT NOT NULL CHECK(actor IN ('user')),
      created_at TEXT NOT NULL
    ) STRICT;
    CREATE INDEX permission_grant_events_agent
      ON permission_grant_events(agent_id, created_at);

    CREATE TABLE tool_policy_flags (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL CHECK(value IN ('0','1','2','3')),
      updated_at TEXT NOT NULL,
      updated_by TEXT NOT NULL CHECK(updated_by IN ('user','startup_default'))
    ) STRICT;

    PRAGMA user_version = 11;
  `),
};