import type { Migration } from './database-types.js';

/** Bounded, non-secret approval preview (path/bytes/operation) for the UI. */
export const approvalPreviewMigration: Migration = {
  version: 13,
  name: 'stage2-approval-preview',
  checksum: 'aether-b4-stage2-approval-preview',
  up: (database) => database.exec(`
    ALTER TABLE tool_approvals ADD COLUMN preview_json TEXT
      CHECK(preview_json IS NULL OR length(preview_json) <= 4096);
    PRAGMA user_version = 13;
  `),
};