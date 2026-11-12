# Agent Persistence (B1-5)

Date: 2026-11-12. Implemented locally, awaiting human review.
The user accepted B1-4 before authorizing this slice; this is not acceptance
of all B1 work or of a product phase.

## B1-10 Read IPC

B1-9 has now passed human review. B1-10 composes the Agent service after
database initialization and exposes only validated `agent:list` and
`agent:get` through the existing trusted-source IPC boundary. See
[IPC boundary](AGENT_READ_IPC.md). No real Electron launch was performed.

## B1-9 Copy And Search

B1-8 has now passed human review. B1-9 adds non-destructive Agent copy and
name/description search; see [copy/search boundaries](AGENT_COPY_SEARCH.md).
No production entry point or Renderer access is installed.

## B1-7 Policy References

B1-6 has now passed human review. B1-7 adds a code-owned immutable policy
reference catalog and explicit Main callback adapter; see
[catalog semantics and validation](POLICY_CATALOG.md).
No production composition is installed and the Repository still defaults
to denying policy references. The policy-boundary discussion below records
the B1-5 callback design; there is still no persistent policy catalog.

## B1-6 Read Pagination

2026-11-12: a minimal B1-5 review found no blocking defect in the reviewed
migration, reference and history-transaction scope. This is not human phase
acceptance. Policy catalog integration and real Electron restart remain open.

Main-only `list({ limit, afterId? })` returns Agent definitions ordered by
immutable UUID, with optional `nextAfterId`. `listVersions({ agentId, limit,
afterVersion? })` returns snapshots in ascending version order, with optional
`nextAfterVersion`. Both requests are strict and limit pages to 1-20 records,
since definitions can contain long prompts. A missing Agent returns NOT_FOUND
for history; an existing Agent with no matching versions returns an empty page.
End pages omit the next cursor. Cursors are positions, not authority.

Rows returned in each page undergo the same schema and column-binding checks
as individual reads; any invalid returned row fails the whole request. No
model join or credential reference is returned. Read APIs do not recognize
policies or grant runtime permissions. These remain trusted Main APIs, not
safe Renderer/IPC entry points.

Pagination has no cross-request snapshot, total count, search or name sorting.
Agent edits do not move UUID positions. New UUIDs before the current cursor
require a fresh traversal; history appended after a request may appear in
later pages. History enumeration does not prove version continuity or audit
integrity. No migration, delete, Runtime, IPC or UI was added.

Actual B1-6 validation: npm run test:unit exit 0 (24 files / 593 tests, 5 new);
npm run typecheck, npx tsc -p tsconfig.electron.json --noEmit, and npm run lint
all exit 0. Tests cover request bounds, ordering, end cursors, Agent isolation,
metadata updates, appended versions, corrupted records and read-only/closed
databases. New fixtures are external temporary databases and are retained.
No production build, full Node isolation, Electron Smoke or real app restart
was run. B1-6 awaits human review; no commit, push or PR was created.

## Scope

- Migration v5 adds current definitions and version snapshots. Existing
  migration bodies and checksums remain unchanged. It is registered globally:
  the next real application startup will attempt v5. No real app was started.
- Main-only AgentRepository and AgentService support create, get, update with
  expectedVersion, and getVersion. UUID and time originate in Main.
- BEGIN IMMEDIATE covers reference checks, conditional current-row writes and
  snapshot inserts. A failed snapshot insert rolls back the current row.
- Versions have a unique (agent_id, version) key. Updates preserve createdAt,
  reject backward time and refuse to extend missing or mismatched current
  history. No snapshot mutation API exists; this is not a tamper-proof archive.
- Model references must exist and pass the model schema. Current and historical
  model references have foreign keys, blocking direct deletion of referenced
  model records. Model contents can still change; snapshots freeze Agent
  configuration only, not model contents, credentials or policy semantics.

## Policy Boundary

There is no persistent policy catalog in the current application. A trusted
Main caller must explicitly inject a synchronous PolicyReferenceExists callback.
Its default denies every reference. Only literal true admits a reference;
unknown IDs, thrown exceptions, promises and other values fail closed.
The callback runs inside each write transaction and must be deterministic,
side-effect-free and non-reentrant. It must not derive existence from model
output, imported declarations or Renderer claims.

This callback is an integration point, not a policy catalog, permission grant
or runtime authorization. No production callback is installed, no policy is
automatically created, and no application composition root is changed. The
Policy Engine and Tool Registry remain the sole tool authorization path.
Reads return saved configuration even if a policy later disappears; Runtime
must revalidate identity, references, policy and capabilities before execution.
No cross-store atomicity or policy-version pinning is claimed.

## Data And Errors

JSON is serialized only after strict Agent schema validation; reads bound its
length, parse it and validate identity/version/model-column bindings. SQL uses
bound parameters. Public errors use fixed Result messages and never return raw
SQL, paths, prompt contents, Zod diagnostics or exception details.

This is a trusted Main API, not a hostile live-object or IPC boundary. Free
text is not secret-scanned or encrypted by this layer. There are no dedicated
credential fields and model credential references are never joined into Agent
responses. Do not place secrets in prompts or other free-text fields.

The original B1-5 slice had no Agent list or history pagination; B1-6 adds these
above. There is still no search/copy/delete, history retention, IPC, UI, Runtime,
network, secure-store changes or real tools are included. C1 remains FAIL and
B3 remains closed.

## Verification

Executed for this slice:

- npm run test:unit: exit 0, 24 files / 588 tests; 17 new tests.
- npm run typecheck: exit 0.
- npx tsc -p tsconfig.electron.json --noEmit: exit 0.
- npm run lint: exit 0.

New tests use in-memory migration databases or new external aether-agent-
temporary databases, close connections and retain file fixtures. They cover
v4 upgrade/idempotence/DDL rollback, snapshots and reopen, rejected references,
default-deny policy recognition, stale/interleaved two-connection writes,
failed-history rollback, invalid metadata, corrupt data and model deletion
protection. The competing-write test is deterministic interleaving, not a
parallel stress test. Existing latest-schema assertions now expect v5; old
v2/v3/v4 rollback assertions remain intact.

No production build, full Node isolation, Electron Smoke, real user database
migration or actual application restart was executed. The Smoke script's
expected migration list was updated only. No commit, push or PR was created.

Next: human review, then define the trusted policy catalog and version semantics
before production wiring; define safe deletion rules separately. IPC/UI remain
separately gated.
