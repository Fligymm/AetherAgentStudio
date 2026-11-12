# Agent Copy And Search (B1-9)

Date: 2026-11-12. User accepted B1-8; B1-9 awaits human review.

## Copy

Main-only `AgentService.copy({ sourceId, expectedVersion, name })` creates a
new independent Agent from the exact source version. The Repository performs
source read, expected-version check, history binding check, generated-ID
collision check, clock ordering, reference revalidation, current-row insert
and version-1 snapshot insert in one `BEGIN IMMEDIATE` transaction.

The copy receives a new UUID, version 1, and Main-generated `createdAt` and
`updatedAt`; the requested name is trimmed by the shared draft schema. All
other Agent draft fields are copied, including model/policy references and
requested tool IDs. Copying never copies the source ID or history and never
changes the source. A failed snapshot insert rolls back the new current row.
Stale, missing, malformed or corrupted sources fail closed. Policy/model
references are checked again; the operation does not grant permissions or
run tools. No implicit credential material is copied because Agent records
contain only model IDs, not credential references.

## Search

`AgentService.list({ limit, afterId?, query? })` retains UUID keyset pagination
with a 1-20 limit. `query` is optional, trimmed, 1-100 characters and free of
control characters. Matching is case-insensitive substring search over only
`name` and `description`. SQL parameters are bound, so `%`, `_`, quotes and
SQL text are literal input; `systemPrompt`, policy IDs and tool IDs are not
searched. Results use the same strict row/schema checks, and corrupted
matching rows fail the entire page.

Search has no total count, relevance score, name sort, snapshot isolation or
history search. Newly inserted IDs before a cursor need a new traversal.
Prompt content is not exposed merely because it is stored. This is a trusted
Main API, not an IPC or hostile live-object boundary.

## Verification

Actual B1-9 validation:

- npm run test:unit: exit 0, 25 files / 615 tests, 7 new.
- npm run typecheck: exit 0.
- npx tsc -p tsconfig.electron.json --noEmit: exit 0.
- npm run lint: exit 0.
- git diff --check: no whitespace errors; existing LF/CRLF warnings only.

Tests cover copy independence, first-history persistence and reopen, strict
requests, stale/colliding IDs, policy and model references, failed history
rollback, competing source updates, clock/database corruption, read-only and
closed storage, literal search metacharacters, prompt exclusion, bounded
search cursors and corrupted matching rows. New database fixtures are
temporary and retained. No production build, full Node isolation, Electron
Smoke, real restart, IPC/UI, commit, push or PR was performed. C1 remains FAIL
and B3 remains closed.

Next: human review, then select a bounded non-destructive production
composition or design the IPC sender/authorization boundary. Do not expose
copy/search to Renderer before that review.
