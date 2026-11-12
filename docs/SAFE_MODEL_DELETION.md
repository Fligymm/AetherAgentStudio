# Safe Model Deletion (B1-8)

Date: 2026-11-12. User accepted B1-7; B1-8 awaits human review.

## Contract

Main-only ConfigurationService.deleteModel accepts exactly
`{ id, expectedVersion }`. ID is a normalized UUID. Version is an integer
from 1 through 2147483647: deletion does not increment the version, so the
maximum version is valid. Success returns only `{ id }`.

Within a single BEGIN IMMEDIATE transaction the Repository:

1. Loads and validates the stored configuration; missing means NOT_FOUND.
2. Rejects a stale version with CONFLICT.
3. Rejects any credential-bound configuration with CONFLICT.
4. Rejects references from either current Agent definitions or any historical
   snapshot with CONFLICT.
5. Deletes exactly one row using ID and version conditions; commits only after
   success.

Foreign keys remain a second deletion barrier. No cascade, force, bulk delete,
history rewrite or implicit repair of malformed data is supported. Missing
reference tables/failed SQL produce fixed DATABASE_ERROR, not permissive
fallback. Corrupt model records cannot be removed through this API as a repair
shortcut. Referenced models remain blocked even after the Agent switches to
another model, because history still refers to the original.

Credential-bound models are deliberately not deleted. This layer never calls
protected storage or erases secrets. Existing target edits may clear a binding
without deleting its protected secret, as previously documented; this deletion
API does not recover those earlier orphaned references or introduce garbage
collection. A future credential lifecycle requires its own authorization,
ownership and recovery design.

## Authorization And Retention

This is an internal persistence method, not an authorization or approval
service. UUID/version checks are concurrency guards, not human consent.
No production caller or IPC is installed. Before using it on real data, a
trusted caller must obtain scoped user authorization and, for any future
Agent tool exposure, go through Registry/Policy/approval checks. This task
does not grant permission to delete existing user records.

Deletion is permanent logical removal, with no recycle bin or undo. It is
not secure erasure: SQLite pages, WAL files and backups can retain bytes.
The method does not VACUUM, purge backups or wipe files.
Agent, Agent history, settings and policy deletion remain unimplemented.
Future Run or other reference tables must extend deletion protection before
their data can depend on model configurations.

## Validation

Actual commands:

- npm run test:unit: exit 0, 25 files / 608 tests, 8 new.
- npm run typecheck: exit 0.
- npx tsc -p tsconfig.electron.json --noEmit: exit 0.
- npm run lint: exit 0.

Tests cover successful targeted removal and database reopen, strict inputs,
maximum/stale versions, credential binding, current and history-only references,
interleaved competing updates, SQL failure rollback, read-only/closed databases
and corruption rejection. New scenarios use only new external temporary
databases and retain fixtures after closing connections. They are not real
Electron restart or parallel stress evidence.

No migration, production wiring, IPC, UI or secure-store implementation was
added. No real user data was deleted, no real app or Smoke was started, no
production build or full Node isolation was run, and no commit/push/PR was
created. C1 remains FAIL and B3 remains closed.

Next: human review. Then scope Agent copy/search as non-destructive data-layer
work, or explicitly authorize a bounded production composition/IPC slice with
trusted sender validation, quotas and confirmation design. Do not silently
expand this model-only operation into Agent/history deletion.
