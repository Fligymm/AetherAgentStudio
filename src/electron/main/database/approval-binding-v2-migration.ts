import type { Migration } from './database-types.js';

/**
 * Approval binding v2. V1 rows are deliberately expired: a binding that lacks
 * agentId/runId must never be consumed by the v2 execution path.
 */
export const approvalBindingV2Migration: Migration = {
  version: 12,
  name: 'stage2-approval-binding-v2',
  checksum: 'aether-b4-stage2-approval-binding-v2',
  up: (database) => database.exec(`
    ALTER TABLE tool_approvals ADD COLUMN binding_version INTEGER NOT NULL DEFAULT 1
      CHECK(binding_version IN (1, 2));
    UPDATE tool_approvals
      SET status = 'expired',
          resolved_at = COALESCE(resolved_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      WHERE status IN ('pending', 'approved');
    PRAGMA user_version = 12;
  `),
};