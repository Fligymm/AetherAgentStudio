# Phase 4.5 Trust Boundary Hardening

Date: 2026-10-28. Implementation under review, NOT human acceptance.
This document supersedes conflicting Phase 4 interface descriptions, not the
project architecture. No tool IPC, approval IPC, Runtime, business tool, native
confirmation UI, real file-write tool, shell tool or remote operation was added.

## A. Findings

- H1: `resolve(id, decision, capability)` verifies a separate approval capability
  using the Policy Engine's authority, including explicit tool and low/medium
  risk scopes. Missing, forged, expired, revoked and out-of-scope capabilities
  fail closed for BOTH approval and denial. A request is not an approval credential.
- H2: plain contexts are no longer accepted. Main-only `ContextAuthority` uses an
  instance-private WeakMap keyed by an opaque frozen object. Copying fields,
  declaring system, adding permissions, agentId or runId grants nothing.
  High AND critical risk now always deny, including internal principals.
- H3: tools must register an output Zod Schema AND explicit public projection.
  Executor bounds raw data, parses the Schema, bounds transformed data, projects,
  then bounds and detaches public data. There is no raw-result fallback.
- M1: approval creation, approval, denial, expiry, consumption and key rejection
  paths have correlated lifecycle events in the same SQLite transaction as the
  corresponding state change.
- M2: bounded JSON preflight precedes Zod and canonicalization; the parsed result
  is bounded again. Sparse arrays and unsupported data fail closed.

## B. Authority and Calling Chain

The production application does NOT yet instantiate a tool authority or executor.
`new ContextAuthority()` and `new PolicyEngine(registry)` have no authorization
source and deny ordinary objects. No high-privilege identity is hardcoded.

A future trusted Main composition root must supply an `authorize(session)`
callback backed by authenticated sessions / a trusted confirmation provider.
That callback returns a validated internal grant, never a forwarded request grant.
It receives an opaque session handle, not trusted-by-default Renderer fields.
Only the composition root may possess `issue`, `revoke` or the authority instance.
The policy stores a reference to the same instance; a capability from another
authority is invalid even when its fields or subject would have matched.

Current minimal grant:

- `subjectId`: non-sensitive Main-assigned internal principal identifier.
- `permissions`: snapshot from the trusted authorization callback.
- `approvalTools`, `approvalRisks`: independent approval authority scopes.
- Authority-generated random capability ID, internal actor, policy version v2,
  and expiration (default five minutes, maximum one hour).
- No Agent or Run identity is supported or invented. Such plain-object contexts
  are rejected. Genuine Runtime identity/session/run binding remains upstream work.

Call chain: trusted session provider -> authority issue -> policy verification ->
parameter preflight / Zod / snapshot -> execution intent audit -> optional
approval create / explicitly authorized resolve / bound consume -> final
capability verification -> registered tool -> safe output -> completion audit.
Capabilities and permission arrays are frozen; revocation/expiry is checked
again immediately before invocation. Concurrent revocation cannot cancel a tool
already running; future cancellation requires a separate execution contract.

`tests/helpers/tool-authority.ts` is a TEST-ONLY source using distinct opaque
session handles for request and approval. It is not production authentication.
The capability protects object provenance inside cooperating Main modules. It
is not cryptographic authentication, a JavaScript sandbox, or protection against
arbitrary hostile code execution in Main. Never expose policy/authority objects,
registered execution callbacks or issuance through generic IPC or to a tool.

Real desktop confirmation remains deliberately absent. A future Main-controlled
native confirmation provider must bind an explicit user decision to approval ID,
request hash, principal, tool/risk, deadline and session, then issue a scoped
decision capability. A legal WebContents sender alone proves neither business
identity nor user consent. No approving production callback is currently wired.

## C. Output Contract

Every registered tool needs `outputSchema` and `projectOutput`. Both are trusted,
reviewed Main code, not imported code or model output. Registration snapshots and
freezes metadata/permissions; metadata listing omits execution/projection functions.
No real business output projection has been registered in the application.

Projection is a tool-specific allowlist/minimization contract, not secret-name
pattern matching. For example, the security test projects only `public.count`
and discards a nested opaque credential whose key is not a known secret label.
Review must ensure every exposed string is genuinely public. An identity
projection or permissive Schema is NOT proof of credential redaction. No generic
algorithm is claimed to recognize all secrets in arbitrary allowed text.
Unknown complex values are rejected; schema-specific public Error messages must
be separately designed, not copied from Error objects or stacks.

All raw, transformed and projected values go through bounded JSON. Values
containing Error, Date, bigint, functions, symbols, accessors, non-enumerable
payload properties, unsupported prototypes, cycles, non-finite numbers or
undefined output are rejected. Plain JSON is cloned recursively and frozen;
public results do not retain tool-owned references. Results are not silently
truncated. Tool errors, SQL errors and validation errors leave Main only as stable
codes; raw errors/outputs are not logged or used as diagnostic fallbacks.

Outcome distinctions:

- Invocation succeeds and output is safe: `succeeded`, public `data`, EXECUTED.
- Invocation succeeds but output is unsafe: `failed`, OUTPUT_INVALID,
  `executionCompleted: true`, no data; execution audit remains `succeeded`
  because the TOOL completed, while the reason identifies failed output handling.
- Invocation throws: `failed`, EXECUTION_FAILED, execution audit `failed`.
- Completion audit fails: AUDIT_FAILED_AFTER_EXECUTION, completed true, no data,
  regardless of output validity. No automatic retry.
- A revoked/expired context at final verification: INVALID_REQUEST, not_started,
  no invocation (an already consumed approval stays consumed).

## D. Lifecycle Audit Consistency

Migration v3 preserves migration v1/v2 names and checksums, adds
`approval_audit_events` and a nullable internal `subject_id` on execution audit.
Existing audit `agent_id` is preserved, but internal subjects are NOT stored as
fake Agents. Legacy approvals with policy v1 cannot be consumed under policy v2.
Restart loses capability provenance intentionally; old approval bindings do not
become executable from reconstructed fields.

Each lifecycle row has a random event ID, approval ID, request ID, tool ID,
nullable subject, previous/next state, enum reason and timestamp. The event's
subject is the creator/consumer for those operations and the approver for a
decision. Failed permission checks include a subject only if it can be verified.
Expiry has no fabricated subject. Rejections retain the same previous/next state.
Unknown IDs and structurally invalid IDs/decisions have no stored approval to
correlate; they return false / a controlled error without invented lifecycle rows.

`DatabaseRepository.transaction` uses synchronous BEGIN IMMEDIATE / COMMIT /
ROLLBACK on its manager connection. State change and lifecycle insert both commit
or neither does. No external injectable audit sink is allowed to replace this
transactional lifecycle insert. Read-only, closed, trigger failure and rollback
paths fail closed. Expiry is lazy and also uses SQLite's clock; no background
sweeper is claimed. Expiry and the requested subsequent transition are separate
transactions, each with its own atomic lifecycle event.

`AuditRepository.findApprovalEvents` provides validated bounded internal reads.
Execution audit and external tool invocation are NOT part of the approval-state
transaction. Consumption can commit before intent audit or invocation fails,
burning the grant. No distributed atomicity / exactly-once execution is claimed.
If a denial audit cannot persist, an error is returned without approving anything.
Persistent audit failure prevents writes; no durable alternate record of that
failure can be guaranteed in the same unavailable database.

## E. Normalization and Budgets

Shared limits: depth 24, 4096 visited nodes, array length 1024, 256 object
properties, 16384 UTF-16 units per string/key, and 65536 UTF-8 serialized bytes.
Independent limits apply before recursive mapping/Schema parsing/serialization.
Array length is checked before index inspection; sparse arrays are rejected.
Object enumeration stops at the property cap, before key sorting or cloning;
descriptors are checked without invoking getters. No `toJSON` is invoked.
Native object reflection and trusted Schema/projection implementations are not
an execution sandbox: hostile Proxy traps or malicious custom Main code require
process isolation, not a claim that JSON budgets bound arbitrary JS execution.

Cycles, NaN/infinities and unsupported values fail. Negative zero normalizes to
JSON zero so execution and binding agree. Optional undefined OBJECT properties
are omitted before input parsing (matching missing/default semantics); array
undefined and root undefined are rejected. Output undefined is always rejected.
Zod defaults/transforms operate on a detached budgeted snapshot, and their output
is checked again and frozen. Schemas must be synchronous, deterministic,
side-effect-free trusted definitions; they cannot be imported executable code.

Canonical hashing sorts keys; the same normalized snapshot goes to execution.
Approval re-evaluation must match Executor's expected normalized input hash.
No fallback on a normalization mismatch is allowed. Bindings also include the
verified capability ID, subject, permission snapshot, expiry and policy version.
A new capability for the same subject cannot consume an old capability's grant.
Input/identity hashes are not encryption for low-entropy sensitive inputs.

## F. L1 and I1

L1: existing order is ascending `created_at`, then insertion `rowid`, NOT newest
1000. New bounded reads fetch 1001 rows, return at most the first 1000 with
`hasMore`. Legacy `findByRequestId` throws AUDIT_UNAVAILABLE rather than silently
returning incomplete history. Lifecycle reads likewise expose `hasMore`.
This is truncation detection, NOT cursor pagination or a complete-history API.
Future cursors must bind request/filter and `(created_at, stable event sequence)`,
with a deterministic tie-breaker and a snapshot boundary. Rowid must not be
assumed stable across database reconstruction. Proposed next-stage query cap:
1000 per call, default 100; bounded date ranges and quotas before IPC.
Retention remains no automatic deletion. Before real traffic, define storage
quota, operator-authorized export/retention, and fail-closed behavior when full;
never silently purge approval evidence to recover space.

I1: request ID is validated UUID, but NOT UNIQUE in approval or execution history.
Same request without an approval may create multiple pending approvals; independently
approved records can each authorize one attempt. Repeated low-risk requests may
execute again. A consumed approval blocks reuse of THAT grant, not the request.
No result store, replay recovery or external side-effect recovery was added.

Before real effects, design scoped unique request/operation keys and normalized
fingerprint conflict rejection; persist accepted/in-progress/completed/unknown
outcomes; store only validated/minimized results for safe retrieval; bind provider
idempotency keys where available; define operator reconciliation where outcome is
unknown. Required fault tests: duplicate requests, simultaneous workers, changed
payload under same key, crash before/after consume, crash before/after external
commit, lost response, failed result/audit persistence, restart, timeout,
cancellation and expired/revoked authorization during recovery. Never infer safe
retry from a missing completion event. Approval consumption alone solves none
of the external transaction gap.

## G. Scope

Changed tool modules: approval-binding, approval-service, audit,
audit-repository, policy-engine, tool-executor, tool-registry.
New Main modules: trusted-context and bounded-json.
Database: repository transaction helper; appended migration v3 only.
Tests: trust-boundary and helpers/tool-authority added; approval-service,
policy-engine, tool-executor, tool-registry, database-manager and audit-repository
adapted/extended. Electron database smoke expects migration v3.
Docs: this report and references in ARCHITECTURE, SECURITY and TEST_PLAN.
Existing uncommitted Phase 4 work is preserved; this is not a clean-HEAD change
inventory. PAGE_SECURITY.diff must remain byte-identical.

## H. Verification

Tests use isolated mkdtemp SQLite files or :memory:, bounded adversarial fixtures,
and no real tools. Existing Worker test validates the conditional SQLite UPDATE
primitive, NOT the whole service/transaction protocol across worker processes.
Electron smoke explicitly uses a temporary userData profile and deletes only that
profile; it does not open the real user profile. Build outputs remain under
dist/renderer and dist-electron according to existing configuration.
No package, lockfile, dependency or remote repository change is required.

Executed verification:

- `npm test -- tests/trust-boundary.test.ts tests/approval-service.test.ts tests/policy-engine.test.ts tests/tool-executor.test.ts tests/tool-registry.test.ts tests/database/audit-repository.test.ts`: 6 files, 94 tests passed.
- `npm test`: 15 files, 245 tests passed.
- `npm run typecheck`: passed.
- `npm run lint`: passed.
- `npm run build`: Renderer, Main TypeScript and Preload build passed.
- `npm run test:electron-database`: passed; Electron Node 24.22.0,
  two isolated-profile launches, migrations v1/v2/v3, reused database.
- `git diff --check`: passed; Git reports existing LF/CRLF conversion warnings,
  not whitespace errors. Untracked source/tests additionally reviewed directly.
- PAGE_SECURITY.diff SHA-256 matches the initial value.

Vite reports an existing config-loader warning about the extensionless
`./src/shared/page-csp` import. It is not suppressed or changed in this task.
No CI/PR was created or invoked. These are local automated results only.

## I. Workspace Baseline

Branch: chore/workspace-recovery.
HEAD and live remote branch: 93ccbadc7eea939146a69b0314d9a9ba816e676c.
Initial modified tracked files: docs/ARCHITECTURE.md, docs/SECURITY.md,
scripts/electron-database-smoke.mjs, database/migrations.ts,
tests/database/database-manager.test.ts. Initial untracked files include all
Phase 4 tools/tests and PAGE_SECURITY.diff. No reset, cleanup, commit, push or PR.
PAGE_SECURITY.diff initial SHA-256:
30A656DCA7A3923E9EA3B3850663061BE6AEAADFCD3BB094A2485F49482F22E5.

## J. IPC Gate

Not approved to expose tool/approval IPC. Internal contracts have been hardened,
but real session authorization, genuine Agent/Run provenance, trusted desktop
confirmation, IPC request quotas, public audit projection, timeout/cancellation,
complete pagination/retention and operation-level recovery still require design,
implementation and human review. Do not equate automated test success with
Phase 4.5 acceptance or production authorization readiness.

## K. Boundary Gap Fixes (2026-10-29, Pending Human Review)

C1: invocation no longer awaits arbitrary return values. Synchronous values go
directly to bounded JSON; accessor/function `then` properties are rejected
without invocation. Async support accepts only native Promises with exactly
Promise.prototype and no own keys. Subclasses, decorated Promises, proxies of
Promises and custom thenables are unsupported. The intrinsic Promise observer
boxes fulfillment before Executor awaits it, avoiding a second assimilation of
unchecked output. Registry typing remains Output | Promise<Output>; runtime
restrictions above narrow what is supported. All registrations are currently
test fixtures; production has no registered tools. Output failure retains
OUTPUT_INVALID, completed true, succeeded invocation audit and no data.

Native Promise resolution (including async function return) can itself assimilate
a thenable BEFORE Executor receives fulfillment. Async producers must therefore
be trusted Main code that does not resolve untrusted executable objects. This is
not a sandbox for malicious tool implementations. No timeout or cancellation was
added: a genuinely pending native Promise can still wait indefinitely. A direct
never-settling custom thenable is rejected immediately without invoking it.

## L. C1 Lifecycle Prototype (2026-10-29, Implementation Under Review)

The prototype replaces the old `execute(): Output | Promise<Output>` registration
shape with an explicit `kind: 'sync'`/`kind: 'async'` definition. Sync tools use
`run(input)`; async tools use `start(input, completionPort, signal): undefined`.
The registry rejects old, mixed, or unreviewed definitions. The review metadata
documents task ownership, rejection handling, cancellation, cleanup and evidence;
it is a release-review input, not a JavaScript sandbox or independent proof.

Sync-tool admission is a trust and review boundary, not an automatic property
of `startSync()`. A sync tool is admitted only as trusted Main-process code
whose concrete implementation has been manually reviewed against the
no-background-task contract and whose relevant tests are identified in the
review record. Registration success does not prove that an implementation
cannot create a Promise, derived Promise, timer, listener, microtask or
post-throw side effect. The isolated probe includes positive controls for
these known counterexamples; those controls show that the scenarios can occur
and that the probe reports them, not that arbitrary JavaScript is completely
observable.

The current Registry validates only that the six review fields are non-empty,
bounded strings. It does not verify a source revision, implementation digest,
test identifier or reviewer approval; those associations and the independent
review remain a manual admission gate, not a runtime-enforced grant.

The frozen completion port exposes only `complete(value)`, `fail()` and
`quiescent()`. The only valid sequence is `complete -> quiescent` or
`fail -> quiescent`. Notifications before `start` returns remain candidates.
Duplicate, out-of-order, post-failure and post-return notifications do not read
payloads and cannot restore a quarantined call. Missing quiescence remains
unsettled; no timeout or cancellation is converted into a production terminal
state. The executor never awaits a tool return value and never reads its
`then`, `constructor` or `Symbol.species`.

`quiescent()` means that the trusted tool declares protocol-level convergence.
It does not independently prove that original or derived Promises have
settled, rejections were handled, timers and listeners were removed,
third-party work has stopped, or that no new background task or side effect
will be created. Manual counters and event-loop barriers in the probe are
controlled-fixture evidence only.

`tool-lifecycle-smoke.mjs` and `tool-lifecycle-probe.mjs` are test-only
process harnesses. They distinguish a watchdog termination from execution
completion. The harness checks task and cleanup counters, controlled event-loop
barriers, original and derived rejection observations, and strict-mode negative
controls. Node and Electron runs are evidence for reviewed fixtures, not proof
that arbitrary Main-process JavaScript is isolated.

Local verification on 2026-10-29: targeted `npm test -- tests/tool-lifecycle.test.ts
tests/tool-registry.test.ts tests/tool-executor.test.ts tests/trust-boundary.test.ts
tests/policy-engine.test.ts tests/approval-service.test.ts
tests/database/audit-repository.test.ts` passed (7 files, 150 tests); `npm test`
passed (16 files, 301 tests); `npm run typecheck`, `npm run lint`, `npm run build`
and `npm run test:electron-database` passed. `node scripts/tool-lifecycle-smoke.mjs
--runtime=node` passed 34 cases on Node 24.18.0. The same command with
`--runtime=electron` passed 34 cases on Electron 44.9.0 / Node 24.22.0.
Both included raw/derived rejection positive controls, strict-mode controls,
and watchdog-only quarantine cases. `git diff --check` passed (existing
LF/CRLF notices only). These results do not change acceptance: C1 remains FAIL
pending human review and broader tool ownership evidence. Phase 4.5 is not
accepted.

The probe also contains sync-tool admission counterexamples for background
Promises, synchronous throw after scheduling work, timers, listeners, nested
microtasks and post-return side effects. The parent harness classifies these
only when the child emits the corresponding background-side-effect event; a
non-zero exit, watchdog timeout or protocol failure alone is insufficient.
Node and Electron results remain separate, and no probe result covers a
production Agent Runtime because none is connected in this phase.

### C1 probe evidence correction (2026-10-30)

The child no longer emits the fixture-derived `expected` flag, and the parent
does not use such a flag as an acceptance condition. Rejection evidence comes
from the process `unhandledRejection` event and identity lookup of the actual
Promise in the fixture-owned map, not a case-name success declaration.
The parent checks the case identity, event type, actual raw/derived origin or
callback source, relevant Executor-return ordering, and exit classification.
Background reports are instrumentation in controlled callbacks, not an
independent detector of arbitrary side effects. The parent's expected exit-code
table is a test oracle, not evidence that a violation occurred.

Build and runtime verification for this correction are recorded separately
from the historical results above. Fresh output must be checked against an
in-memory TypeScript emit using the current tsconfig and compiler; timestamps
alone are not content evidence. C1 and Phase 4.5 remain FAIL pending independent
ownership/convergence review.

Verification executed for this correction on 2026-10-30 (not historical evidence):

- Targeted `npm test -- tests/tool-lifecycle.test.ts tests/tool-registry.test.ts
  tests/tool-executor.test.ts tests/trust-boundary.test.ts tests/policy-engine.test.ts
  tests/approval-service.test.ts tests/database/audit-repository.test.ts`:
  exit 0, 7 files / 150 tests passed.
- `npm test`: exit 0, 16 files / 301 tests passed.
- `npm run typecheck` and `npm run lint`: exit 0.
- `npm run build`: exit 0; Renderer, Main TypeScript and Preload built.
- `npm run test:electron-database`: exit 0; its own Electron rebuild ran
  after the full build, followed by two temporary-profile database launches,
  migrations v1/v2/v3 and database reuse.
- After both builds completed, TypeScript 6.0.3 emitted current sources into
  memory using tsconfig.electron.json. All 23 Main/shared outputs, including
  all 10 tools modules, matched disk output byte-for-byte. No verification
  output was written to disk. An initial all-output comparison exited 1 at
  preload.js because the subsequent Vite preload build replaces that output
  directory; the successful comparison was explicitly scoped to Main/shared,
  including the probe's imported modules and their compiled dependencies.
- Only after that content check, `node scripts/tool-lifecycle-smoke.mjs
  --runtime=node`: exit 0, 42 cases passed, Node 24.18.0.
- Separately, `node scripts/tool-lifecycle-smoke.mjs --runtime=electron`:
  the ordinary 40 cases reached their expected classifications on Electron
  44.9.0 / Node 24.22.0, but the command exited 1 at the strict-raw case.
  Electron emitted `UnhandledPromiseRejectionWarning` and exited 0 for that
  child rather than producing the required strict fatal monitor event. The
  harness therefore correctly reported a failed strict control; Electron
  strict rejection evidence is not accepted.

The existing Vite extensionless page-csp import warning remains. The content
comparison establishes the probe's compiled-module correspondence for this
verification sequence, not reproducibility across arbitrary environments.
Strict controls require a strict rejection-armed event naming the raw/derived
source and an `uncaughtExceptionMonitor` event whose origin is
`unhandledRejection`, in addition to abnormal non-zero exit and absence of
`DRAINED`. No new claim of complete task observation or production readiness
follows.

### Strict rejection contract and launch preflight (2026-10-30)

This is a TEST HARNESS correction, not a production lifecycle fix or human
acceptance. ToolLifecycle, ToolExecutor, Registry, Policy, Approval and SQLite
sources were not changed. C1 and Phase 4.5 remain FAIL.

The previous strict-raw/strict-derived path installed a monitor but did not
verify the runtime policy. Neither case matched the later leak predicate, so
survival could reach DRAINED and explicit app.exit(0). The shared run rejection
handler could also call exit(1), which is not runtime-fatal evidence.

The corrected probe treats strict case names as strict even when --strict is
missing. It verifies the policy at READY and again before invocation. A missing
reader, non-strict policy, inconsistent request or invalid RUN message reports
STRICT_NOT_RUN / PROBE_FAILED and remains alive for parent cleanup, without
creating the target rejection. Once armed, a strict case has no path to DRAINED
or an explicit exit; survival reports STRICT_SURVIVED. Even accidental calls
to the shared exit helper report STRICT_CONTRACT_VIOLATION instead of exiting.
Strict events use synchronous bounded fixture output so fatal termination does
not depend on asynchronous stdout flushing. None of these markers is fatal
success evidence.

The smoke generates a standalone CommonJS diagnostic inside its temporary
profile. It imports no project code, database or ToolExecutor. Run only this
preflight with:

```text
node scripts/tool-lifecycle-smoke.mjs --runtime=electron --strict-policy-only
node scripts/tool-lifecycle-smoke.mjs --runtime=node --strict-policy-only
```

Both raw and derived diagnostics always run and retain their failed evidence.
They record argv, execArgv, the harness-controlled NODE_OPTIONS value, versions,
Chromium switch visibility, listener counts, and the policy before rejection.
The policy reader is Node's internal/options.getOptionValue, enabled with
--expose-internals. This is version-specific diagnostic evidence, not a public
Electron policy API or a supported production setting. An unavailable reader
fails closed. Publicly observable event and process behavior must also agree.
Inherited NODE_OPTIONS and ELECTRON_RUN_AS_NODE are removed from test children
to keep the launch reproducible; no machine or production settings are changed.

The diagnostic observes process.emit without adding an unhandledRejection
listener or attaching handlers to the target Promise. Raw and derived events
are associated with actual Promise identities in its map. Existing exception
handlers remain installed. Electron's blocking error dialog is suppressed and
reported if reached; that marker disqualifies fatal success. Explicit process
or app exit calls are recorded and disqualify success. The diagnostic keeps
itself alive; parent watchdog cleanup is recorded separately from natural
termination and is never fatal evidence.

Acceptance retains the armed raw/derived source and monitor origin
unhandledRejection requirements. It additionally requires verified policy and
event ordering, exactly one of each required event, a closed child with an
integer non-zero exit code and no signal, and no success-tail, explicit-exit,
failure or survival marker. A monitor event alone cannot pass. Both independent
preflights must pass before either full strict ToolExecutor control is launched;
each full child also rechecks its own policy. The 40 ordinary cases retain their
existing event, source and exit assertions. Failure of a full strict control is
reported independently without suppressing the other strict result.

Launch experiments in this task used Electron 44.9.0 / embedded Node 24.22.0;
the standalone Node reference was 24.18.0:

- Baseline Electron args: --user-data-dir=<temporary-profile>,
  --expose-internals, --unhandled-rejections=strict, <temporary-policy.cjs>,
  --case=strict-raw or --case=strict-derived, --strict. NODE_OPTIONS was absent
  and ELECTRON_RUN_AS_NODE was unset. In both cases argv and Chromium showed
  the strict argument, execArgv was [], and the reader returned
  warn-with-error-code both at READY and immediately before rejection.
  unhandledRejection was observed with the correct raw/derived identity;
  uncaughtExceptionMonitor was not observed. The child survived with
  process.exitCode=1, and parent cleanup closed it with code=null / SIGTERM.
  That signal is the parent's termination, not a runtime-fatal rejection.
- Only after the baseline failed, the external experiment changed ONE launch
  variable: adding NODE_OPTIONS=--unhandled-rejections=strict while retaining
  the same CLI arguments. Both raw and derived were repeated. Electron exposed
  the environment value (with a trailing space), but policy and events were
  unchanged: warn-with-error-code, the correct unhandledRejection, no monitor,
  survival, and parent cleanup code=null / SIGTERM. This configuration was NOT
  adopted as a fix. The precise reason this NODE_OPTIONS route did not produce
  strict behavior remains unlocated; presence of the variable proves no policy.
- Listener counts before Electron rejection were unhandledRejection=0,
  uncaughtExceptionMonitor=1, uncaughtException=1. No explicit exit event was
  reported by these diagnostics. The existing exception handler remains a
  separate consideration for any future genuinely strict Electron launch.
- Node CLI reference: policy=strict at READY and before rejection, monitor
  origin=unhandledRejection, process exit event and parent close code=1 with
  no signal or explicit exit. No unhandledRejection dispatch was observed
  before fatal termination. Both raw and derived preflights passed.

No additional speculative Electron configurations were tried. Reliable strict
Electron behavior is NOT established. Full Electron strict-raw and
strict-derived are NOT_RUN with STRICT_POLICY_PREFLIGHT_FAILED, not PASS and
not NOT_APPLICABLE. The overall Electron harness reports failed and exits 1
even when all 40 ordinary cases satisfy their classifications.

Actual validation in this task (separate from all earlier records):

- External regression checks against the current harness function: 116
  synthetic positive/negative classifier assertions passed. These test absent
  events, wrong source/origin/policy/order, duplicate events, null/string/zero
  exit codes, signals, watchdogs, explicit exits and failure/survival markers;
  they are unit evidence, not runtime-fatal evidence.
- Eight real Node child guard regressions passed: raw/derived under warn,
  unavailable internal reader, missing --strict and invalid RUN message.
  Each remained alive until parent cleanup, with no armed rejection,
  monitor, DRAINED or EXIT. These are intentionally NOT fatal controls.
- The first external experiment command completed its four observations but
  exited 1 during temporary-directory cleanup (EBUSY). The temporary fixture's
  child working directory was moved outside the profile and cleanup retries
  were added; the full experiment/regression command then exited 0. This
  cleanup retry does not affect the event/exit acceptance criteria.
- npm test: exit 0, 16 files / 301 tests passed.
- npm run typecheck and npm run lint: exit 0.
- npm run build: exit 0. The existing Vite extensionless page-csp import
  warning remains; no warning suppression or unrelated config change.
- npm run test:electron-database: exit 0, two temporary-profile launches,
  migrations v1/v2/v3 and database reuse.
- After both builds, TypeScript 6.0.3 emitted current sources into memory:
  all 23 Main/shared outputs, including all 10 tools outputs, matched the
  current disk build byte-for-byte; no comparison outputs were written.
- node scripts/tool-lifecycle-smoke.mjs --runtime=node: exit 0, both independent
  preflights and all 42 lifecycle cases passed. Full strict raw and derived
  each had the required monitor origin and natural child exit code 1.
- node scripts/tool-lifecycle-smoke.mjs --runtime=electron: exit 1. Both
  independent preflights failed; all 40 ordinary lifecycle cases reached
  their expected classifications. Full strict raw and derived were NOT_RUN.
- Protection review: branch chore/workspace-recovery and HEAD
  93ccbadc7eea939146a69b0314d9a9ba816e676c unchanged; original Git status
  entries retained. Content fingerprints of 97 tracked/untracked files found
  changes only in the two lifecycle scripts and this document. PAGE_SECURITY.diff
  retained SHA-256
  30A656DCA7A3923E9EA3B3850663061BE6AEAADFCD3BB094A2485F49482F22E5.
  git diff --check passed with existing LF/CRLF notices only. No Git write
  operation, production source edit or additional project script was made.

Remaining gaps: a verified strict Electron launch, the behavior of its existing
exception handler under that launch, and independent ownership/convergence
review. No result establishes arbitrary tool isolation, production lifecycle
safety, C1 acceptance or Phase 4.5 acceptance.

C2: Reflect.ownKeys materializes ALL own keys, including hidden and Symbol keys.
The total count is checked before descriptor traversal, sorting or cloning;
each key's length and byte budget are checked before sorting/normalization.
Hidden payload properties, Symbol keys, sparse arrays and accessors still fail.
Array length is read via a data descriptor rather than an ordinary property get.
Reflection must allocate the full key collection first; the limits do NOT bound
that initial allocation, trap CPU/memory, or arbitrary hostile Proxy execution.
Reflection exceptions are caught by the enclosing policy/output boundary.
Trusted globals/prototypes must not be modified by hostile Main code.

C3: execute accepts unknown at runtime. A plain Object.prototype envelope with
at most five allowed enumerable own data properties is copied using descriptors
to a private null-prototype snapshot, then parsed by the existing strict Schema.
Reflection, snapshot creation and Schema parsing share one catch boundary. No
thrown value's message, stack, coercion or other properties are inspected.
All envelope failures return INVALID_REQUEST and attempt a not_started audit
under invalid-request and a fresh ID; failed auditing only adds unavailable and
never permits execution. Subsequent policy/approval paths read only parsed data.
Input normalization remains in Policy Engine; context capability identity is
preserved by reference, not JSON cloning. Schema fields and binding semantics
are unchanged. Main-provided policy, registry, Schema/projection implementations,
UUID/time sources and native intrinsics remain trusted, not sandboxed.

Regression coverage in trust-boundary.test.ts includes no-call accessor/thenable
checks, immediate never-thenable rejection, sync/native async success, unsupported
Promise forms, early long-key/count rejection, hidden/Symbol properties,
reflection failures, envelope prototypes/Schema failure and failed denial audit.
Existing tests continue to cover cycles, depth/string/node/byte budgets and
exact normalized approval-to-execution binding.

Local verification for these gap fixes (not the historical section H results):
targeted trust-boundary / executor / registry / policy / approval / audit tests:
6 files, 106 passed; full npm test: 15 files, 257 passed (12 added cases).
npm run typecheck, npm run lint, npm run build and
npm run test:electron-database all exited 0. Electron smoke used two launches
of one isolated temporary profile, migrations v1/v2/v3 and database reuse.
The existing Vite extensionless-import warning remains unchanged.

## M. C1 First Repair: Owned Tasks and Terminal Commit (2026-10-30)

Implementation awaiting independent and human review; C1 and Phase 4.5 are NOT
accepted. This section supersedes the lifecycle/return contract in K and L,
not their historical verification results. The requested original
development-task-book (2) and independent original C1 criteria remain unavailable;
docs/开发任务书.md is not asserted to be an identical replacement.

### Execution scope

Each invoked ToolLifecycle allocates a separate Main-only ToolTaskScope with a
random executionId, independent of requestId. Sync callbacks receive
run(input, tasks); async callbacks receive start(input, port, signal, tasks).
Existing callbacks taking fewer arguments remain compatible. The frozen
CompletionPort still contains only complete, fail and quiescent.

Tools receive only a frozen TaskSpawner, not the scope's seal/commit authority.
spawn(factory, optionalCleanup) registers before invoking trusted Main code.
Factories return void or Promise<void>; cleanup has the same contract. Rejected
work and cleanup are caught without inspecting or logging thrown values.
The observation handle's settled Promise always fulfills with a bounded outcome
(executionId, taskId, status), including REJECTED or CLEANUP_FAILED; fulfillment
of that handle does not mean that the task succeeded. Snapshots expose pending
count, parent IDs, task states and issue codes, not raw errors or results.
Admission is bounded to 1024 tasks per execution.

Scope states are OPEN -> SEALED -> SETTLED -> COMMITTED, with QUARANTINED
on errors. After result and quiescent notification, Lifecycle enters
DRAINING_TASKS. While pending tasks exist the scope remains OPEN, not closing:
an active parent may register children during its runner or cleanup. Children
belong to the same executionId and remain counted after their parent ends.
An ended parent's child capability is rejected even if the root remains OPEN.
All task factories must return the Promise representing their entire work.

When the last runner AND its registered cleanup have ended, the scope seals
synchronously before notifying Lifecycle. There is no user callback between
the zero-pending check and sealing. SEALED rejects every new factory, and
SETTLED records that the registered set has drained. These are synchronous
milestones, not an interval in which new tasks can enter. A rejected registration
does not invoke its factory and records an issue; catching the rejection in the
tool does not restore eligibility for success. Quarantine closes admission but
keeps observing existing tasks and invoking their cleanup. It does not cancel
them or promise that they will eventually stop.

The scope provides task/cleanup ownership, not timer, listener or I/O adapters.
A registered cleanup is actually invoked and awaited by the scope; a failed or
never-settling cleanup cannot be treated as successful convergence. Completion
of cleanup alone is not an independent proof that an OS resource was released.
No real resource tool was introduced.

### Audit and final return

The old race separated waitForQuiescence's internal check from its caller's
continuation. A nested audit microtask could quarantine between those points,
and finishAudit used to silently skip mutation while Executor returned success.

The new sequence is invocation/result notification -> registered task and
cleanup drain -> scope seal/settlement -> output checking -> beginAudit ->
synchronous execution report -> finishAudit -> scheduling checkpoint ->
commitReturn -> immediate return. The checkpoint is NOT a stop detector or an
arbitrary-microtask-depth guarantee.

finishAudit no longer commits RETURNED. It requires an audit attempt in the
correct state, records the outcome once, and cannot skip CREATED to RETURNED
or overwrite a committed outcome. commitReturn validates Lifecycle state, the
recorded audit result and the scope's SETTLED/zero-pending/no-issue state.
Scope COMMITTED and Lifecycle RETURNED are then written in the same synchronous
job, with no await, user callback or mutable tool payload access between check
and commit. The RETURNED write is the terminal linearization point. Executor
never awaits again on the successful commit path. Commit with a failed audit
only permits the existing AUDIT_FAILED_AFTER_EXECUTION error, never success.

A protocol violation before that point makes commit fail. If it invalidates an
already attempted execution report, Executor appends LIFECYCLE_INVALIDATED /
failed and returns failed, no data, executionCompleted:false. The earlier
EXECUTED report is retained as history, NOT rewritten or silently erased.
Consumers must inspect the correlated final event; an individual EXECUTED row
is not proof of terminal commitment. Correction write failure adds
auditStatus:unavailable and still cannot return success. The existing synchronous
audit sink/database transaction is not made atomic with JavaScript memory or
external effects; crash consistency and durable correction during database
failure remain unsolved. No database migration or new audit column was added.

After successful terminal commitment, stale completion notifications or task
admission attempts are rejected/diagnosed without changing either committed
state or completion audit. No newly registered factory runs. This does not
prevent an unregistered callback from executing its own unrelated effects.

### Trust boundary and deferred work

This remains cooperating trusted Main code, not a JavaScript sandbox. Unreturned
or unregistered Promises, derived chains, global microtasks/timers/listeners,
direct fs/network/database/process operations, and detached work created by a
factory or cleanup are NOT automatically owned. The producer must route nested
work through spawn and return/await its actual task lifetime. Returned task
observation handles do not automatically own chains callers derive from them.
Review metadata is still a manual admission record, not enforced source approval.
No async_hooks, Worker, subprocess or dependency was added for tracking.

Timeout, cancellation/stop confirmation, provider idempotency, unknown external
outcomes, recovery, process isolation, Runtime and tool/approval IPC remain
deferred. A missing quiescent notification or pre-audit quarantine can still
leave execute pending indefinitely, even after all registered tasks settle.
No automatic retry or claim of external side-effect rollback is made.

### Verification for this repair

Actual final checks on 2026-10-30, Node 24.18.0 / Vitest 5.0.5:

- Targeted Vitest: exit 0, 7 files / 173 tests passed, no failed tests.
  tool-lifecycle 47; tool-executor 36; tool-registry 6; trust-boundary 46;
  policy-engine 5; approval-service 15; database/audit-repository 18.
  The two edited test files retain their old cases and add 23 expanded cases.
- `npm run typecheck`: exit 0.
- `node node_modules/typescript/bin/tsc --noEmit -p tsconfig.electron.json`:
  exit 0; no Main build output was emitted.
- `npm run lint`: exit 0; no --fix or cache flag was used.
- `git diff --check`: exit 0 with the existing tracked-file LF/CRLF warnings.
  Untracked repair files are inspected directly because Git diff does not
  include their contents.

The test entry was an inline `node --input-type=module` stdin harness, not
`npm test` with its default Vite config. Its actual setup was:

```js
import { startVitest } from 'vitest/node';
import { mkdtemp, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname, basename } from 'node:path';
const parent = await realpath(tmpdir());
const cache = await mkdtemp(join(parent, 'aether-c1-vitest-'));
let context;
try {
  context = await startVitest('test', [
    'tests/tool-lifecycle.test.ts', 'tests/tool-executor.test.ts',
    'tests/tool-registry.test.ts', 'tests/trust-boundary.test.ts',
    'tests/policy-engine.test.ts', 'tests/approval-service.test.ts',
    'tests/database/audit-repository.test.ts',
  ], { config: false, watch: false, cache: false, reporters: ['default'] },
  { configFile: false, cacheDir: cache });
} finally {
  await context?.close();
  if (dirname(cache) !== parent || !basename(cache).startsWith('aether-c1-vitest-')) {
    throw new Error('UNSAFE_CACHE_PATH');
  }
  await rm(cache, { recursive: true, force: true });
}
```

Selected tests use fresh mkdtemp SQLite directories, no user database. The
runner uses its own fresh cache directory; cleanup occurs after Vitest closes.
No existing build/test outputs are overwritten. No full-suite, build,
electron-database, lifecycle Node/Electron or Electron strict Probe was run.
Existing compiled outputs intentionally remain unchanged and must NOT be used
as evidence for the repaired sources.

Regression coverage includes synchronous and one/two-level audit notification
reentry, the last checkpoint continuation, durable invalidation event ordering
in temporary SQLite, correction audit failure, registered work and asynchronous
cleanup gates, parent/child and cleanup-created child lifetimes, scope closure,
rejection observation, start/factory exceptions, stale capabilities, per-call
identity, admission bounds and invalid/repeated terminal state transitions.
The scheduling tests do not prove observation of arbitrary unregistered tasks.

Workspace branch/HEAD remain the recorded chore/workspace-recovery /
93ccbadc7eea939146a69b0314d9a9ba816e676c baseline. No branch, commit, push,
merge, dependency, database-schema, IPC, Runtime or business-tool change.
The original tracked modifications and untracked work are not attributed to
this repair. PAGE_SECURITY.diff remains protected at SHA-256
30A656DCA7A3923E9EA3B3850663061BE6AEAADFCD3BB094A2485F49482F22E5.
The 119 files outside the eight repair paths (excluding .git and node_modules)
retain aggregate path/content SHA-256
1314f2c2f0f629727f004ebbff6c3fa56a9630b030343c6faaa9cec73d579b96.
Automated results are not human acceptance of this repair, C1 or Phase 4.5.

## N. Synchronous Admission and Failed Drain (2026-10-31)

This authorized follow-up supersedes M's admission and pre-audit quarantine
behavior, not its historical test results. Implementation awaits independent
and human review. C1 remains FAIL; Phase 4.5 is not accepted.

### Admission contract and compatibility

ToolTaskScope.runRoot is a Main-only, one-shot invocation boundary. It gives
the tool a frozen root TaskSpawner, not the scope or its mutation methods.
A module-private synchronous context holds the current scope and parent
record. Each runner and cleanup gets its own context during its synchronous
call; try/finally restores the previous context even across nested invocations
and exceptions. No context propagates through await, Promise reactions,
queueMicrotask, timers or listeners. No async_hooks or dependency was added.

Admission requires OPEN, a still-active parent if present, and an exact
current scope/parent match. Outside a window it fails with
REGISTRATION_WINDOW_CLOSED; foreign scope and root/child mixing fail with
SCOPE_MISMATCH and PARENT_MISMATCH. Ended parents and closed scopes remain
rejected. ROOT_REENTRY prevents reopening a root window. Rejection records
an issue and removes success eligibility BEFORE throwing; catching it cannot
repair eligibility. A foreign spawner misuse inside a controlled synchronous
window also quarantines the current calling scope, so that caller cannot
catch the error and commit successfully. Outside any window only the spawner's
owning scope is identifiable; arbitrary asynchronous callers are not attributed
to another execution. This is a deliberate limit of the narrowed contract.
Previously COMMITTED scopes retain their terminal state, including when a
stale spawner is misused, but a current offending caller still fails.

Root spawn is supported only inside run/start's synchronous call. Child spawn
is supported inside its owning runner or cleanup's synchronous prefix.
An async function may return its actual work Promise; task lifetime includes
that entire Promise and the registered cleanup Promise. However, spawn after
the first await is now rejected even if the parent Promise is still pending.
An already-fulfilled Promise whose scope observer has not run does NOT reopen
an admission window. Tools must synchronously register the task tree, or
register children in a later scope-invoked cleanup's synchronous prefix.
They must not use a saved root spawner inside a child or sibling context.

Call-site review found lifecycle invocation in ToolExecutor and direct scope
fixtures in tool-lifecycle.test.ts; production has no composed tool chain.
Direct scope fixtures now enter runRoot. The previous successful parent/child
test registers its child before await and retains its independent parent/child
gates; a separate negative test covers the newly forbidden post-await call.
Callbacks ignoring the extra TaskSpawner argument remain compatible.
Registry.get still exposes callbacks to trusted Main code; this change does
not make direct callback invocation impossible or immutable schemas secure.

The legacy scripts/tool-lifecycle-probe.mjs and its smoke classifier expect
pre-audit protocol quarantine to leave the API pending indefinitely. They
were not changed or run in this limited repair and are NOT compatible
acceptance evidence for the new failure-return contract. Existing compiled
outputs are likewise not evidence for current sources.

### Drain is separate from eligibility

Admission still records and increments pending before invoking the factory.
Children remain counted after parents finish. A task's runner rejection is
observed, its cleanup is invoked and awaited, and cleanup rejection is
recorded. The outcome handle fulfills with REJECTED/CLEANUP_FAILED, not a
false success. No raw rejection data is logged.

Normal OPEN -> SEALED -> SETTLED -> COMMITTED remains unchanged. Quarantine
closes admission irreversibly but continues observing all admitted runners
and cleanups. Draining can notify lifecycle when pending reaches zero without
changing QUARANTINED into SETTLED or COMMITTED.

Lifecycle now distinguishes QUARANTINED_UNSETTLED (admitted work outstanding,
or the invocation still on its stack) from QUARANTINED_DRAINED (the invocation
has ended and all admitted runners/cleanups have ended). It wakes Executor
only after these prerequisites. Executor skips output handling after isolation,
appends LIFECYCLE_INVALIDATED/failed and returns failure with no data after
drain. An output/audit/checkpoint violation likewise cannot restore commit.
The normal commit remains one synchronous check/write segment.

A sync run throw alone remains EXECUTION_FAILED after its registered work
drains; async start throw is a protocol violation and returns
LIFECYCLE_INVALIDATED after drain. Rejection, cleanup failure and caught
registration violations also return protocol failure only after drain.
Missing quiescent without a violation still waits. An admitted runner or
cleanup that never settles still waits, including after isolation. There is
no Promise.race timeout or claim that a checkpoint stops work.

### Return and audit semantics

Every ToolExecutionResult now requires externalOutcome:

- not_started: this Executor attempt did not begin tool invocation, including
  invalid/denied input, pending approval and pre-invocation audit failure.
- unknown: invocation began; no independent external-result confirmation
  mechanism exists. This applies to succeeded, output failure, thrown
  invocation, protocol failure and post-invocation audit failure alike.

The field describes this invocation attempt, not past calls using the same
request ID. Unknown is NOT permission to retry, proof of an external failure,
or a statement that an external effect necessarily occurred. Drain proves
only that admitted Promise/cleanup lifetimes ended, not OS-resource release
or confirmation of external effects. No confirmed-success/failure value is
invented. No external business operation was connected.

status/reason remain the Executor's result, separate from externalOutcome.
executionCompleted retains its legacy meaning: an invalidated protocol
returns false even when the admitted set has drained; it is not a pending
count, external-result confirmation or rollback indicator.

Original execution reports remain history; final invalidation is appended.
Failure of either the attempted execution report or its correction sets
auditStatus:unavailable, even if the other write succeeds. Missing auditStatus
means no observed write failure for that return path, NOT durable complete
history, a durable terminal-commit marker or crash atomicity.
completionAudit in lifecycle diagnostics concerns the original execution
report attempt; it is not an acknowledgement of the separate correction row.
If correction fails, stored history may end with EXECUTED/succeeded despite
the failed API result. No deletion, migration or alternate durable sink is
introduced to conceal that gap.

### Regression evidence and limits

New deterministic tests include:

- rejects a cross-execution spawner and drains both executions without
  starting the foreign factory;
- rejects a committed foreign spawner without changing its old success or
  allowing the current caller to succeed;
- rejects root-in-child / child-in-root even when the tool catches the
  registration error;
- rejects child registration after await while keeping the parent promise owned;
- rejects registration after fulfillment before the scope observer has updated
  the parent;
- rejects an ended parent capability while a sibling still keeps the scope open;
- drains two children without clearing quarantine when cleanup fails
  (protocol-first / cleanup-first);
- awaits a throwing factory cleanup and a separately running task before
  returning protocol failure;
- does not claim an isolated blocked task stopped at an event-loop checkpoint;
- cannot reopen the root admission window after its invocation ends;
- reports not_started for eight pre-invocation failure/approval cases;
- keeps execution history and reports independent audit failures, covering
  all four execution-report/correction failure combinations.

Assertions cover admission side effects, scope/parent IDs, task states,
pending counts before/after gate release, no premature API return, final
failure or success, output suppression, and memory/isolated SQLite audit rows.
Existing tests also cover successful parent/child and cleanup-created child
drain, stale committed references, synchronous run throw, async start throw,
runner/cleanup rejection and depth 0/1/2 audit reentry.

Remaining limits: this checks cooperating synchronous execution contexts,
not the real-world identity of arbitrary functions called inside a valid
window. Hostile Main code, mutable schemas/closures and trusted intrinsic
tampering are not sandboxed. Unregistered and detached async work, global
timers/microtasks/listeners, direct I/O, timeout, cancellation/stop confirmation,
external idempotency/reconciliation, crash recovery and process isolation
remain unresolved. None of these tests establishes C1 acceptance.

### Actual verification for N

Final local verification completed on 2026-10-31 (Asia/Shanghai), after the
initial targeted runs on 2026-10-30:

- Targeted inline Vitest run: 2 files / 106 passed at the intermediate revision.
- Final expanded inline Vitest run: 15 files / 325 passed, zero failed files
  or unhandled errors. Lifecycle: 59; Executor: 48. The two changed test files
  retain prior scenarios with the authorized new expectations and add 24
  parameterized cases in total.
- npm run typecheck: exit 0.
- node node_modules/typescript/bin/tsc --noEmit -p tsconfig.electron.json: exit 0.
- npm run lint: exit 0, no fix/cache flag.
- Isolated Main/Renderer/Preload production build: exit 0. Main used tsc -p
  tsconfig.electron.json --outDir <fresh-temp>/main; both Vite builds used
  their existing config files, configLoader:runner, separate temporary
  cacheDir and build.outDir paths, and emptyOutDir:false. No project build
  output was replaced. This was not npm run build with its normal output paths.
- git diff --check: no whitespace errors, existing LF/CRLF notices only.

The final test command was node --input-type=module with this stdin harness;
no harness file was created in the project:

```js
import { startVitest } from 'vitest/node';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname, basename } from 'node:path';
const parent = await realpath(tmpdir());
const isolated = await mkdtemp(join(parent, 'aether-owned-final-'));
process.env.TEMP = isolated;
process.env.TMP = isolated;
let context;
try {
  context = await startVitest('test', [], {
    config: false, watch: false, cache: false, reporters: ['default'],
    exclude: ['tests/preload.test.ts', '**/node_modules/**', '**/.git/**'],
  }, { configFile: false, cacheDir: join(isolated, 'vite-cache') });
  if (!context || context.state.getUnhandledErrors().length
    || context.state.getFiles().some(file => file.result?.state === 'fail')) {
    process.exitCode = 1;
  }
} finally {
  await context?.close();
  if (dirname(isolated) !== parent || !basename(isolated).startsWith('aether-owned-final-')) {
    throw new Error('UNSAFE_TEMP_PATH');
  }
  await rm(isolated, { recursive: true, force: true });
}
```

Database fixtures use their existing fresh mkdtemp directories (or :memory:);
TEMP/TMP redirect these below the new test root. No user database is opened.
The existing approval SQLite Worker test was run unchanged; no production
Worker/process isolation was added.

NOT RUN: the complete default npm test suite and tests/preload.test.ts.
That test's internal Vite build uses the default bundle config loader, which
can write into project node_modules/.vite-temp despite its temporary bundle
output. It was excluded to preserve the required cache boundary, not reported
as passing. The standalone isolated Preload production build above is not a
substitute for its IPC behavioral tests. Electron database smoke, lifecycle
Probe/Smoke and strict Electron controls were not run. The default npm run
build was not run because it overwrites existing outputs.

The workspace branch/HEAD remain chore/workspace-recovery /
93ccbadc7eea939146a69b0314d9a9ba816e676c. Initial and final full Git status
entries match; these eight repair files were already untracked, so Git status
alone cannot show their content changes. An in-memory SHA-256 inventory of
127 files outside .git/node_modules found exactly the eight authorized repair
paths changed, no added/deleted files and no other content changes, including
existing build outputs. PAGE_SECURITY.diff retains SHA-256
30A656DCA7A3923E9EA3B3850663061BE6AEAADFCD3BB094A2485F49482F22E5.
No branch, commit, push, merge, installation, migration, Renderer IPC or
production process change was made. These checks are implementation evidence,
not independent review, human acceptance, or a C1/Phase 4.5 PASS.

## O. Synchronous Audit Acknowledgement and Probe Repair (2026-10-31)

This is the authorized minimal follow-up to the independent read-only review.
It supersedes N's statement that the legacy Probe is incompatible; N's actual
verification results remain historical evidence, not results of this repair.
Implementation awaits human review. C1 remains FAIL; Phase 4.5 is not accepted.
No database schema, dependencies, IPC, Runtime or process architecture changed.

### Contract and alternatives

The selected contract is `AuditSink.record(event): undefined`: trusted adapters
must finish their synchronous backend write before returning exactly undefined,
or throw. This narrows void rather than adding an asynchronous API, new receipt
type, retry grant or public result field. Type assertions in the Executor test
reject functions returning void or Promise<void>. Both existing sink methods
now declare undefined. Existing correctly implemented synchronous callers keep
their behavior; one test mock now explicitly returns undefined after revoke().

Alternatives considered:

- Keeping void and adding only a comment would retain the assignability and
  ignored-return bug identified in the review.
- A receipt/token would require more implementation/caller changes and still
  could not prove that an arbitrary adapter really wrote its backend.
- Awaiting asynchronous sinks would expand the supported contract and its
  scheduling surface. It is not needed for the existing synchronous SQLite
  implementation and was not adopted.

AuditRepository is the legal synchronous SQLite adapter: validation and INSERT
run before return; errors throw AUDIT_UNAVAILABLE. MemoryAuditSink is a legal
synchronous MEMORY-only fixture: its acknowledgement means memory insertion,
not persistence. There is no production memory fallback. Sinks are trusted Main
code and require implementation review; undefined is a completion assertion,
not independent evidence that arbitrary code has written durable storage.
A no-op or a sink that starts detached work and lies by returning undefined
cannot be detected by this interface. This repair does not claim otherwise.

Executor checks the runtime return as unknown, not merely whether the call
threw. Every non-undefined value, including a pending/fulfilled/rejected Promise,
thenable, object or primitive, is an invalid acknowledgement and immediately
produces recorded=false. It is never awaited or later promoted to success.
A fresh Promise observer adopts the invalid return with non-throwing fulfillment
and rejection handlers. This handles delayed rejection and promise-like
adapter returns without granting execution or write confirmation. No rejection
message, stack or payload is inspected or logged.

Adoption can execute a returned thenable's getter/method; these are trusted
adapter callbacks, not tool/model output. This is not a hostile-JavaScript
sandbox or a guarantee about detached chains, tampered Promise protocols,
modified intrinsics or arbitrary executable objects that deliberately evade
observation. Adapters must not conceal promises or break native Promise
observation. This change does not observe arbitrary Main-process asynchronous
work or change the stricter, no-reflection tool start-return boundary.

### Return, state and audit consequences

- Invalid intent acknowledgement: no ToolLifecycle/tool invocation begins;
  AUDIT_UNAVAILABLE, auditStatus unavailable, executionCompleted false,
  externalOutcome not_started.
- Invalid execution-report acknowledgement after drain: no data or success;
  AUDIT_FAILED_AFTER_EXECUTION, unavailable, completed true, outcome unknown.
  Normal error termination can still commit the scope and enter RETURNED with
  completionAudit failed. COMMITTED here is not a successful API result.
- Protocol invalidation during report/checkpoint: the unchanged synchronous
  commitReturn refuses success. Executor attempts LIFECYCLE_INVALIDATED and
  returns failed, completed false, outcome unknown.
- Invalid correction acknowledgement or synchronous correction throw:
  unavailable remains visible even when EXECUTED was successfully inserted.
  Failure of the report remains visible even if correction succeeds.
- Late adapter fulfillment/write does not change the returned failure or the
  memory completionAudit. The SQLite history may subsequently contain an
  EXECUTED report, which is not proof of terminal successful return.

No await was added to the audit call or to commitReturn. The synchronous
terminal check/write segment is unchanged. An unavailable audit is not proof
of external failure, absence of effects, or permission to retry.

Database writes, memory termination, the returned result and external effects
are four distinct observations. They remain non-atomic. A successfully written
original report can survive a failed correction; a process can crash between an
external effect and any subsequent write. No durable terminal-commit marker,
recovery log, reconciliation, idempotency, timeout/cancellation, stop confirmation,
process isolation, unregistered-work control or Runtime integration was added.

### Regression tests

tests/tool-executor.test.ts adds 22 cases, retaining the previous 48:

- A synchronous SQLite success checks returned data/outcome, missing unavailable,
  RETURNED/COMMITTED, zero pending, tool effects and actual intent/report row order.
- Fifteen cases cross intent, execution report and invalidation correction with
  synchronous throw, pending Promise, gated delayed rejection, rejecting thenable
  and already-rejected Promise. They check result/auditStatus/outcome/completed,
  state/pending, tool effects, attempted writes and actual SQLite row sequence.
- Returned rejection observers are instrumented on the returned Promise itself.
  No test-owned catch is attached to hide a missing Executor observer. Rejections
  are released after the API result when applicable; a setImmediate barrier checks
  the process unhandledRejection listener and the observer counter without sleep.
- A report/correction double invalid acknowledgement races a queued lifecycle
  notification and checks that both writes remain unconfirmed.
- A gated late successful SQLite write proves that unavailable/failed is never
  promoted after return, despite a later EXECUTED history row.
- Four non-undefined primitive/object acknowledgements fail before invocation.

Existing depth 0/1/2 audit-reentry tests and all four synchronous report/correction
failure combinations remain. tests/trust-boundary.test.ts changes only the
revoke mock's explicit undefined return; its original security assertions remain.
Type assertions additionally reject async and void-returning sink signatures.
The test fixtures use temporary databases; no user/project database is opened.

### Probe and Smoke

The old no-pending quarantine expectations (returns zero, one intent row,
QUARANTINED_UNSETTLED and watchdog) are replaced with failed/unknown,
executionCompleted false, no data/unavailable, QUARANTINED_DRAINED, zero pending
and ALLOWED -> LIFECYCLE_INVALIDATED history. Late notification payload traps
must still remain untouched and cannot restore success or add audit rows.

Two explicit registered-task fixtures distinguish the other cases:

- quarantine-pending retains one RUNNING task, zero API returns and one intent
  row across an event-loop barrier; the watchdog is harness termination only.
- quarantine-drain first checks the same pending state, releases runner work,
  checks CLEANING/pending=1 and zero returns, then releases cleanup. Only after
  the task outcome fulfills may the API return protocol failure with zero counters.

Smoke now expects watchdog only for missing-quiescent and quarantine-pending;
drained protocol failures must naturally exit zero after their strong assertions.
The parent checks the returned API, diagnostics, counters and ordered audit reasons.
Raw/derived rejection identity checks, forbidden getter checks, post-return effect
controls, abnormal-exit classifications and strict-policy/fatal controls remain.
Deliberately leaked tool Promises still produce negative evidence, even though
the API now returns a drained protocol failure. Neither that API failure nor
watchdog termination proves unregistered work has stopped.

### Actual verification for O

All results below were executed for this revision, separately from N:

- Initial npm run typecheck: exit 1, the existing revoke mock returned void.
  After the one-line compatibility change, both subsequent runs: exit 0.
- Initial isolated targeted tests: exit 0, 7 files / 218 passed. After adding
  the late-success test, final isolated run: exit 0, 7 files / 219 passed,
  zero failed files or reported unhandled errors. Executor 70; Lifecycle 59;
  trust-boundary 46; Registry 6; Policy 5; Approval 15; AuditRepository 18.
- node node_modules/typescript/bin/tsc --noEmit -p tsconfig.electron.json:
  initial and final runs exit 0.
- npm run lint: both runs exit 0; no fix or cache flag.
- node --check scripts/tool-lifecycle-probe.mjs and the equivalent smoke
  command: exit 0.
- Isolated Main tsc emit: exit 0; 25 generated outputs matched a second
  current-source in-memory TypeScript emit byte-for-byte, including the modules
  imported by Probe. Project dist/dist-electron were not overwritten.
- Updated Node Smoke: exit 0, Node 24.18.0; 44 cases reached their required
  classifications, including both new gate cases and full strict raw/derived
  controls. Both independent strict-policy preflights passed. Strict children
  exited 1 naturally with origin unhandledRejection, as required; these are
  intentional negative controls, not unexpected audit-adapter rejections.
- git diff --check: exit 0 with existing tracked LF/CRLF notices only.
  Untracked repair contents were separately compared against their in-memory
  before snapshots using git diff --no-index. Exit 1 there denotes differences.
- An initial rg invocation used an unsupported Windows literal wildcard path
  and exited 1; the search was rerun using explicit directories and -g filters.

The actual test entry was PowerShell's literal here-string piped to
node --input-type=module with the following JavaScript:

```js
import { startVitest } from 'vitest/node';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname, basename } from 'node:path';
const parent = await realpath(tmpdir());
const isolated = await mkdtemp(join(parent, 'aether-audit-tests-'));
process.env.TEMP = isolated;
process.env.TMP = isolated;
let context;
try {
  context = await startVitest('test', [
    'tests/tool-executor.test.ts', 'tests/tool-lifecycle.test.ts',
    'tests/trust-boundary.test.ts', 'tests/tool-registry.test.ts',
    'tests/policy-engine.test.ts', 'tests/approval-service.test.ts',
    'tests/database/audit-repository.test.ts',
  ], { config: false, watch: false, cache: false, reporters: ['default'] },
  { configFile: false, cacheDir: join(isolated, 'vite-cache') });
  if (!context || context.state.getUnhandledErrors().length ||
      context.state.getFiles().some(file => file.result?.state === 'fail')) process.exitCode = 1;
} finally {
  await context?.close();
  if (dirname(isolated) !== parent ||
      !basename(isolated).startsWith('aether-audit-tests-')) throw new Error('UNSAFE_TEMP_PATH');
  await rm(isolated, { recursive: true, force: true });
}
```

The separate Node Probe/Smoke entry was also inline node --input-type=module.
It created a fresh realpath(tmpdir())/aether-audit-probe-* root, copied the
current package.json, both exact script files and the installed zod package
into that root, then executed these child commands with shell disabled:

```text
node node_modules/typescript/bin/tsc -p tsconfig.electron.json --outDir <isolated>/dist-electron
node <isolated>/scripts/tool-lifecycle-smoke.mjs --runtime=node
```

The compiler cwd was the project; smoke cwd and TEMP/TMP were the isolated root.
Before launching Smoke, a TypeScript createProgram/emit callback read each emitted
file and asserted byte equality with its current-source in-memory emit (25 files).
Copied script/package bytes were also compared. No dependency was installed.
Both roots were removed only after completion and only after checking their
resolved parent and fixed generated basename prefixes. No existing directory
or project build output was removed or used as repaired-source runtime evidence.

NOT RUN: default npm test/full suite, Renderer/Preload builds, default npm run
build, Electron database smoke, Electron lifecycle Smoke and Electron strict
controls. The scoped seven-file suite is not a full-suite PASS. No Electron
strict acceptance follows from Node; its earlier failed preflight is not repaired
or reclassified here. No CI, PR, commit, push, fetch or remote mutation was run.

### Workspace protection and acceptance

Before edits, branch and HEAD matched the requested baseline:
chore/workspace-recovery / 93ccbadc7eea939146a69b0314d9a9ba816e676c.
git remote -v showed the existing origin; git log -5 --oneline was read.
Only existing files were patched. No branch switching, installation, reset,
checkout, clean, stash, commit, push or dependency/schema/config change occurred.

The complete before status is recorded below; the after status is identical
because all eight changed files were already untracked (including the tools
directory). Status equality alone is not used as content protection evidence:

```text
 M docs/ARCHITECTURE.md
 M docs/SECURITY.md
 M docs/TEST_PLAN.md
 M scripts/electron-database-smoke.mjs
 M src/electron/main/database/migrations.ts
 M src/electron/main/database/repository.ts
 M tests/database/database-manager.test.ts
?? PAGE_SECURITY.diff
?? docs/TRUST_BOUNDARY_HARDENING.md
?? scripts/tool-lifecycle-probe.mjs
?? scripts/tool-lifecycle-smoke.mjs
?? src/electron/main/tools/
?? tests/approval-service.test.ts
?? tests/database/audit-repository.test.ts
?? tests/helpers/
?? tests/policy-engine.test.ts
?? tests/tool-executor.test.ts
?? tests/tool-lifecycle.test.ts
?? tests/tool-registry.test.ts
?? tests/trust-boundary.test.ts
```

A 127-file before inventory (excluding .git/node_modules, including existing
ignored build outputs) and original text snapshots were retained in memory.
Final SHA-256 comparison identified precisely these eight changed paths:
audit.ts, audit-repository.ts, tool-executor.ts, tool-executor.test.ts,
trust-boundary.test.ts, tool-lifecycle-probe.mjs, tool-lifecycle-smoke.mjs,
and this document. The other 119 files retained their content hashes; no files
were added or deleted. Final full status matched before byte-for-byte; branch
and HEAD still matched the baseline. Existing ignored build outputs were unchanged.
PAGE_SECURITY.diff before SHA-256 = after SHA-256:
30A656DCA7A3923E9EA3B3850663061BE6AEAADFCD3BB094A2485F49482F22E5.

Before -> after SHA-256 (paths relative to the project root):

```text
src/electron/main/tools/audit.ts
09397F26FE033C0959143A6CE643909E4A393F2EBA7EF742AE6735E1577F48B5 -> 5A4D2910E4838A0754AA40E85FA9530234F1A522366F5F9FD95CEA646E34BB9C
src/electron/main/tools/audit-repository.ts
852ED3B50771E6A2FAE81532A19CEDF5752B8834F9F69437450D2B0D3347BEF5 -> D3B46D75A9B2703C27C3F6368DAABB54F06AC0F850FCDC1F6349D3BEF9774BA9
src/electron/main/tools/tool-executor.ts
DF92E2FE70413068741330EC7595BD2CF976A41ADE2E407FF48F815765830F94 -> C4AA1776BD5BAC7AB319532D4BAF22993A36D86346C011B338854FA422B809CB
tests/tool-executor.test.ts
DAF0A958F36ACCE801D8964E8246BF9B2B5DCCACD215795584C1B4F9CF9F8BFE -> 12B86C05AFA0B087AED35FA3F50DD77823526CA005CD24CDE67DB82FD0D91F31
tests/trust-boundary.test.ts
C074BD8460F73C21D9DC4301899DF11CCE092E3BF9E62E9BC9E9FD0D17A750B9 -> A1507B124E6CA5FE06E01AD67E0B124AD4FC934876A10DD5C641670AE37E3162
scripts/tool-lifecycle-probe.mjs
5091E709FF682B8CC9635653C6A894E119D766171AC5E9BCBFFE4D4333E90625 -> F8B52EBF6B149BEAE5CDB30E9F23FE245F4F5679656D65E0B3A982BBCFC342B9
scripts/tool-lifecycle-smoke.mjs
50791B8FA25F2B099E44852B0D026C0776F3521B1BF9B01EDD7D8ECF6BDE98EE -> 8D1C8FE98F73538FFD0BF9CE3A9440BEE14C8144B99CA9ACA433B10C55C68AA2
docs/TRUST_BOUNDARY_HARDENING.md before
4361CC6AE014B2642735749D46372B209AC12C4EA0CBEB3CCBF9EDCFE130AA99
```

This document's final hash is emitted separately in the delivery verification,
because a file cannot contain its own final content hash.

## Archive and human acceptance record

Recorded during the 2026-10-31 handover and archive pass:

- Local decision: `ACCEPTED — LOCAL AUDIT CONTRACT FIX`.
- Scope: the reviewed audit contract, runtime return-value observation,
  three-stage failure expression, lifecycle terminal-state constraints, and
  aligned Probe/Smoke behavior.
- This is a local acceptance of the reviewed repair only. It is not C1
  acceptance.
- C1 overall status remains `FAIL`.
- Production IPC integration and real side-effect execution remain closed.

The original evidence directory was found and copied without changing its
contents:

`C:\Users\Administrator\AppData\Local\AetherAgentStudio\evidence\phase-4.5-audit-contract-acceptance-20261031-011123`

The archive contains the copied command records, stdout/stderr, Vitest JSON,
Node Smoke output, isolated compilation material, workspace snapshots, and
post-hoc manifests. The manifests, archive metadata, and this acceptance
section are newly generated archive/documentation metadata, not historical
execution logs. The source directory remains at
`C:\Users\ADMINI~1\AppData\Local\Temp\aas-evidence-ftPC8S`.

The following risks remain open: exceptional async thenables may produce an
`unhandledRejection`; audit persistence, external effects, and returned
terminal states are not atomic; crash recovery and external reconciliation,
operation idempotency, unregistered async work, timeout/cancellation, and stop
confirmation remain unresolved. Electron lifecycle behavior, Electron strict
controls, Renderer/Preload builds, and Electron database Smoke remain
unverified. The pre-repair snapshot cannot be reconstructed.

This record does not authorize production IPC, real file changes, or other
real side effects. C1 remains closed and each follow-up requires an
independent task and acceptance decision.

Local regression conclusions: synchronous acknowledgement PASS within trusted
reviewed adapters; returned async acknowledgement rejection/observation PASS
for the tested Promise/thenable contract; correction-failure expression PASS;
updated Node Probe/Smoke contract PASS. These are implementation evidence,
not independent or human acceptance. C1 overall remains FAIL. Complete durable
consistency, unregistered work, cancellation/timeouts, stop confirmation,
external reconciliation and crash recovery remain unresolved.
