# Electron Lifecycle Isolation Verification Plan

**Phase:** 4.5-B1\\
**Status:** planned; this document is design only, not execution evidence\\
**Observed baseline:** `chore/workspace-recovery`,
`93ccbadc7eea939146a69b0314d9a9ba816e676c`

## 1. Scope and gate

This plan verifies controlled Electron lifecycle behavior. It does not
authorize production Agent Runtime, Tool IPC, real file mutation, third-party
tools, schema changes, timeout/cancellation implementation, lifecycle redesign,
or audit-interface expansion.

`C1 = FAIL`

Node Probe success does not establish Electron success. Electron Smoke success
does not establish C1 success. Main-process exit does not prove external work
stopped. `QUARANTINED_DRAINED` does not prove that OS resources, descendants,
handles, or external work are gone.

## 2. Source-verified baseline

| Area | Actual source and behavior | Status |
|---|---|---|
| Package Main | `package.json:7` points to `dist-electron/electron/main/main.js` | Exists |
| Main startup | `src/electron/main/main.ts:53-76` initializes DB, creates `BrowserWindow`, and quits on non-Darwin window closure | Exists |
| DB path | `database-manager.ts:21-22` uses `<userData>\data\aether.sqlite`; `main.ts:54` supplies `app.getPath('userData')` | Exists |
| Renderer | `main.ts:14-15,38-41` uses Vite dev URL or project `dist/renderer/index.html` | Exists, not isolated |
| Lifecycle Probe | `scripts/tool-lifecycle-probe.mjs:6-11` imports project `dist-electron`; lines 29-31 set Electron paths | Exists, project-build dependent |
| Lifecycle Smoke | `scripts/tool-lifecycle-smoke.mjs:145-163,195-214` uses `spawn`, `child.kill()`, watchdog, and close classification | Exists, no proven descendant cleanup |
| DB Smoke | `scripts/electron-database-smoke.mjs:16-24,38-42` uses temp profile, project cwd, and `taskkill`; lines 77-79 remove profile | Exists, cleanup/contamination gaps |
| Build outputs | `vite.config.ts:18`, `vite.preload.config.ts:4-12`, `tsconfig.electron.json:9` default to project `dist`/`dist-electron` | Project-local |
| External build | No verified project-external build mechanism | **待实现** |
| Process-tree manager | No verified PID-tree, Job Object, or equivalent mechanism | **待实现** |
| Complete manifest | No existing harness records every required hash/process/cleanup field | **待实现** |

The existing Probe and Smoke are references, not proof of isolated real-Main
verification.

## 3. Project-external build contract

No later Electron test may use default project `dist` or `dist-electron`.
Before EL-02, EL-03, EL-06, or EL-14, a separate implementation task must:

1. create a unique build root outside the project and realpath-check it;
2. give Renderer, Preload, and Main explicit paths below that root;
3. keep build, `userData`, SQLite, and evidence roots distinct;
4. launch explicit isolated files, not `package.json.main` or stale output;
5. hash outputs before launch and bind the child result to that manifest;
6. prove project outputs, sources, lockfiles, and prior evidence are unchanged.

Current Vite/TypeScript defaults are project-local. This plan does not assume
an unverified CLI flag is sufficient. Configuration or script changes are
separate prerequisites and are not implemented here.

## 4. Real Electron launch contract

The test design must distinguish:

- **Node lifecycle Probe:** isolated compiled modules without Electron;
- **Electron lifecycle Probe:** Electron loads the isolated Probe;
- **real Electron Main:** isolated Main performs actual DB/window startup;
- **minimal Main Harness:** separate reviewed entry if real Main cannot be
  isolated without Renderer/database coupling.

The current Main has no verified injection point. It derives DB from
`app.getPath('userData')`, initializes migrations, then creates a window. A
real-Main harness is therefore **待实现** unless it explicitly supplies:

- Electron executable/version and isolated Main/Renderer/Preload files;
- unique `userData` and `sessionData`;
- DB below the owned user-data root;
- no development server and no project Renderer fallback;
- current build/source manifest;
- observable DB init, window-load, close, error, exit, and PID results.

Loading project `dist-electron` or merely passing `--user-data-dir` is
insufficient.

## 5. Windows process-tree contract

Record separately:

1. parent termination request;
2. termination utility completion and its exit status;
3. managed child exit/close;
4. each known descendant exit;
5. external observation confirming known identities are gone;
6. resource safety for cleanup.

`child.kill()` is a request, not tree proof. `taskkill /T /F` is acceptable
only with checked exit code, stderr, target PID, and completion event, followed
by independent polling. Compare these approaches before implementation:
Node kill, checked `taskkill`, and Windows Job Object or equivalent.

Each process record must include PID, parent PID, creation time or identity
token, executable path if available, redacted argument hash, run ID, request
and exit timestamps, watchdog state, and descendant observations. The claim is
limited to identified processes belonging to this run. No design proves that
the whole OS has no residual handles or external effects. Ambiguity means
`EVIDENCE INSUFFICIENT`, retain the scene, and stop.

## 6. Lifecycle and external-stop evidence

`QUIESCENT` means normal protocol quiet. `QUARANTINED_UNSETTLED` means owned
work remains pending. `QUARANTINED_DRAINED` means that protocol-owned work later
reached zero pending with quarantine retained. Parent exit, Electron exit,
descendant exit, and external-effect stop are separate observations.

Self-reported `QUIESCENT`, `DRAINED`, or `STOPPED` messages are protocol
evidence only. They must be joined with parent stream parsing, exit code/signal,
identity-aware descendant checks, and resource checks. Watchdog is never
execution completion.

## 7. Promise and thenable design

The matrix must separately cover native rejection, synchronous throw, `then`
getter throw, synchronous `then` invocation throw, asynchronous thenable
rejection, never-settling thenable, `Symbol.species` failure, custom thenable,
rejection during quarantine, and strict `unhandledRejection`.

Every case records rejection event, origin, handled state, Executor return,
lifecycle states, parent result, child code/signal, and external process-stop
observations. A registered `unhandledRejection` listener is not strict
acceptance. Strict acceptance requires runtime policy observation before fault,
machine-readable marker, expected final behavior, code/signal checks, and
parent-side capture.

## 8. Evidence root and cleanup

Every run uses a unique project-external evidence root and run ID. It must not
reuse or overwrite the historical archive. Record start/end times; branch,
HEAD, status; source/config/script/build hashes; executable, args, cwd,
redacted environment; all isolation paths; raw stdout/stderr and hashes;
exit/signal/watchdog/termination events; process observations; cleanup report;
and residual resources.

Keep distinct:

1. raw execution logs;
2. post-run manifests;
3. later indexes;
4. analysis reports.

Cleanup is allowed only after absolute/realpath checks, run-marker ownership
checks, known descendant termination, and evidence preservation. Unbounded
recursive deletion is prohibited. Uncertain paths or processes cause a stop;
failed scenes remain in a separate external failure root.

## 9. No-op preflight

Before any case, a separate preflight must create and check unique external
build, userData, DB, and evidence roots; verify intended files resolve below
them; prove project outputs, sources, lockfiles, DBs, and historical evidence
are unchanged; verify child observation and cleanup ownership; and confirm the
evidence root is new. It may write only its owned external metadata. It must
not run Electron, build, migrate, or open an existing DB. Failure stops the
matrix.

## 10. Revised test matrix

All entries are planned. `待实现` means no verified current command exists.

| ID | Target | Entry | Isolation and read/write | Process/timeout | Expected/failure | Cleanup/evidence | C1 impact |
|---|---|---|---|---|---|---|---|
| EL-01 | No-op isolation | `待实现` preflight | External build/userData/DB/evidence; project read-only | No Electron; fixed limit | All roots owned; any project change fails | Retain failed root; preflight JSON/hashes | Hard gate |
| EL-02 | Renderer build | `待实现` isolated Vite entry | External output only; reads source | Build watchdog | Current-source hashes; default output use fails | Owned build cleanup; manifest/log | Local build |
| EL-03 | Preload/Main build | `待实现` isolated Vite/TS entry | External output only | Build watchdog | Current-source outputs; stale/mismatched fails | Owned cleanup; output hashes | Local build |
| EL-04 | Node reference | Smoke `--runtime=node` after isolated build | External profile/evidence | Node child, watchdog, grace | Cases classify correctly; protocol-only success insufficient | Descendant check; JSON/stdout/stderr/PIDs | Does not prove Electron |
| EL-05 | Electron Probe | Smoke `--runtime=electron` after isolation | External build/profile/evidence | Electron child, watchdog, grace | Electron-specific result and marker | Process-tree proof; logs/JSON | Electron local only |
| EL-06 | Real Main | `待实现` harness | External Main/Renderer/Preload/userData/DB | Startup/shutdown watchdog | Current build starts, DB/window outcomes and exit contract observed | Retain failed scene; Main/DB/PID logs | Does not prove C1 |
| EL-07 | Strict rejection | Isolated strict Probe | External profile/evidence | Fatal grace; code/signal | Runtime policy plus final termination agree | Descendant check; policy/result JSON | Electron evidence only |
| EL-08 | Sync throw | Probe `sync-fail` | External profile/evidence | Standard case limit | Error propagated, not success | Result JSON/log | Local |
| EL-09 | Thenables | `待实现` expanded Probe | External profile/evidence | Case limit plus watchdog | Each origin independently classified | Retain ambiguity; case logs | Risk remains open |
| EL-10 | Pending quarantine | Probe `quarantine-pending` | No real effects; external profile | Short watchdog + grace | Pending snapshot; no claimed OS stop | Do not delete with uncertain PID | Protocol only |
| EL-11 | Drained quarantine | Probe `quarantine-drain` | No real effects; external profile | Standard limit | Pending zero plus external child evidence | Descendant check; snapshots | Protocol only |
| EL-12 | Parent timeout/tree | `待实现` watchdog harness | External profile/evidence | Request, utility, child, descendants separately | No managed descendant remains | Retain on uncertainty; process JSON | Hard gate |
| EL-13 | Nonzero/abnormal exit | `待实现` crash harness | External profile/evidence | Code/signal/watchdog distinction | Marker and exit classification agree | Retain abnormal scene | Local |
| EL-14 | DB Smoke | Existing script only after isolated-build redesign | External build/userData/DB/evidence | Two child launches, 15s plus grace | Migration/reuse and paths match | Verify ownership before cleanup; DB/log metadata | DB only |
| EL-15 | Renderer/Preload boundary | Isolated build plus existing tests as reference | External build/evidence | Build watchdog | No unexpected bridge; no stale output | Owned build cleanup; hashes | Boundary only |
| EL-16 | Workspace protection | Parent wrapper | Project read-only; external roots writable | Every child observed | Status/hashes unchanged | Stop, never restore; inventories | Hard gate |
| EL-17 | Evidence binding | `待实现` manifest generator | External evidence only | No app process | Parent/child hashes agree | Manifest/index labeled post-run | Evidence only |
| EL-18 | Cleanup failure | `待实现` controller | External failure root | Cleanup grace; later cases stop | Uncertain resources retained | No broad delete; residual manifest | Hard gate |

Each row requires: unique ID, goal, entry, preconditions, build/userData/DB/
evidence paths, read/write scope, parent/child/descendant behavior, watchdog
and grace period, code/signal/process evidence, observable result, failure
standard, safe cleanup, evidence files, and C1 limitation.

## 11. Run order and stop conditions

Implement/review isolation prerequisites first. Run EL-01 alone, then bind
EL-02/EL-03 outputs through EL-17, then Node, Electron Probe, real Main, and
DB cases. Run EL-16 and EL-18 after every case and at the end. Archive raw
logs before creating manifests or indexes.

Stop for path escape, project mutation, stale output, hash mismatch, watchdog
without confirmed tree exit, unexpected signal, missing fatal marker, uncertain
PID identity, evidence collision, or cleanup ownership failure.

## 12. Required implementation prerequisites

Still **待实现**: project-external build orchestration; real-Main startup
harness; Windows process-tree observation and stronger group teardown
evaluation; complete manifest generation; ownership-checked cleanup with
retained failure scenes; expanded thenable and parent-timeout fixtures.

No default build, Electron Smoke, migration, or termination experiment should
run before the relevant prerequisite is independently reviewed.

## 13. C1 gate

No single test, Electron Smoke, or complete matrix can automatically change
C1. It remains `FAIL` until exceptional thenables, durable audit/effect
atomicity, crash recovery and reconciliation, operation idempotency,
unregistered async work, timeout/cancellation, and stop confirmation are
separately addressed and accepted. Production IPC, third-party tools, and side
effects remain independently gated.

2026-11-14: an isolation control plane now provides durable journaling,
idempotent effects, recovery reporting, deadline/cancellation, a sealed async
work registry and thenable classification, with tests and a second W2-0 run.
This is **partial implementation only**: it is not wired into the production
`ToolExecutor`, does not make audit/effect atomic, cannot see unregistered
timers, and has no Job Object/handle stop proof. C1 stays `FAIL`.

## 14. Preparation implementation, 2026-11-12

The user approved proceeding from the independent review to preparation work.
This does not constitute acceptance of the implementation or runtime evidence.
The existing isolation build orchestration is implemented but has not been
verified by a real build under this gate; earlier "待实现" entries describe the
historical plan, not absence of the current scripts.

Added preparation-only modules:

- `scripts/isolation/electron-launch-contract.mjs`: pure lexical preparation
  contract, explicit outputs and separate userData/sessionData roles. The
  runtime database follows existing production behavior:
  `userData/data/aether.sqlite`, with adjacent WAL/SHM. The infrastructure
  `database/aether-test.sqlite` fields remain unchanged for compatibility and
  MUST NOT be interpreted as the real Main database. The sibling database
  directory is reserved, not a claim that Main uses it.
- `scripts/isolation/electron-preflight.mjs`: read-only assessment using the
  existing workspace preflight. It never claims a root, creates directories,
  builds, launches, opens a database, or cleans up. It is not EL-01 execution:
  the owned external metadata step remains gated. Even matching preflight
  returns NOT_RUN with explicit unimplemented prerequisites.
- `scripts/isolation/electron-preparation.test.mjs`: pure tests with injected
  workspace checks; no external fixture or Electron/SQLite invocation.

`strictCaseAdmission` only classifies supplied data fields. ELIGIBLE means those
fields match necessary conditions, not verified provenance, event order,
executable identity, captured logs, or permission to launch a strict case.
Actual independent raw/derived controls and evidence binding are still required.

The real Main cannot currently consume separate renderer/preload paths or select
file mode while unpackaged. No bootstrap, monkey patch, transformed Main, copied
replacement Main, or junction workaround is introduced. Production Main and
database code remain unchanged. A minimal production startup-path interface needs
separate explicit file-level approval before implementation; a substitute entry
would only be a Harness and must not be labeled real Main verification.

Remaining gates: parent ACL/trust validation; ignored output/database protection;
post-build allowed output inventory including directory nodes; external ESM
dependency resolution; executable and output attestation; identity-aware process
observation; evidence archive; owned cleanup policy. These modules do not fix
TOCTOU, crash recovery, directory durability, or establish process termination.
No actual build, Electron, SQLite, termination, or cleanup is authorized by a
matching preparation result. C1 remains FAIL; real-Main execution remains NOT_RUN.

Validation for this preparation increment (2026-11-12):
`node --test scripts/isolation/electron-preparation.test.mjs scripts/isolation/build-entry.test.mjs`
exited 0: 21 tests passed, no failures/skips/cancellations. This includes seven
new pure tests and fourteen existing injected control-flow tests.
`node node_modules/eslint/bin/eslint.js scripts/isolation/electron-launch-contract.mjs scripts/isolation/electron-preflight.mjs scripts/isolation/electron-preparation.test.mjs`
exited 0 without fix/cache. `git --no-optional-locks diff --check` exited 0 with
existing tracked-file LF/CRLF notices; untracked module contents were reviewed
directly. No full filesystem test suite, typecheck, real preflight, build,
Electron, SQLite, process termination, or cleanup was run. Await human review.

## 15. Main interface increment, 2026-11-12

Explicit permission was granted for minimal changes to `src/electron/main/main.ts`.
The earlier section 14 interface blocker is superseded by this implementation,
not by runtime acceptance. No other production module was modified.

Main reads optional `AAS_ELECTRON_ISOLATION` as JSON with exactly these fields:
`schema` (`aas-electron-isolation/1`), `runId`, `repository`, `root`, `mainEntry`,
`rendererEntry`, `preloadEntry`, `userData`, `sessionData`.
Paths must be canonical absolute existing paths without linked ancestors;
root and repository must not overlap. Required layout:

```text
<root>/main/electron/main/main.js  (must be the executing Main)
<root>/renderer/index.html
<root>/preload/preload.cjs
<root>/userData/
<root>/sessionData/
```

Profiles must already exist. Main sets both Electron paths before ready and
always loads the explicit Renderer file in isolation mode, even when unpackaged.
DatabaseManager remains unchanged and uses `userData/data/aether.sqlite`.
Absent configuration preserves existing development/packaged behavior; present
but empty, malformed, extra-field, invalid-path or missing-file configuration
throws a fixed error before IPC registration, DB initialization or window
creation. There is no fallback for an invalid explicit isolation request.

This environment variable is a trusted parent launch interface, not an
authentication mechanism or permission grant. Root ownership, NTFS reparse
attributes, parent trust, TOCTOU control, output hashes and dependency resolution
still require the external harness checks. Main does not claim those properties.
The preparation contract therefore remains NOT_RUN, now identifying this
interface as implemented but not runtime verified.

Validation: in-memory Main tests with mocked Electron/filesystem plus existing
preparation tests passed 11/11; `tsc -p tsconfig.electron.json --noEmit --incremental false`
passed. No disk emit, real Electron, SQLite Smoke or lifecycle Smoke was run.

## 16. Parent configuration and output binding increment

The user accepted section 15 and authorized the next preparation increment.
`scripts/isolation/electron-launch-preparation.mjs` adds two read-only APIs:

- `bindElectronOutputs(prepared)` requires the existing in-process completed
  build ownership context and rechecks bound inputs before/after inventory.
  It captures a detached canonical file inventory and SHA-256 binding to runId,
  build Manifest digest, and the exact Main isolation configuration.
- `prepareElectronLaunch(prepared, binding)` verifies integrity, reobserves
  ownership/inputs/output files and rejects changes, then returns
  `environmentPatch.AAS_ELECTRON_ISOLATION` plus explicit mainEntry. It returns
  NOT_RUN, does not spawn, and must be called again immediately before any
  future authorized launch. Do not merge arbitrary inherited Node/Electron
  options into a future child environment without a separate launch policy.

Main files must exactly match the compiler's expected output list; Preload
must contain only preload.cjs; Renderer requires index.html and permits files
under assets only. Public files outside that conservative contract are refused,
not silently accepted. Fixed Main role names are required; layout aliases fail.
Output inventory still excludes directory nodes, is not atomic or authenticated,
and does not establish absence of external plugin effects. This is not a complete
EL-17 attestation or a build-entry integration: callers must retain the prepared
object and binding in the same process; historical runs cannot be adopted.

No production files changed in this increment. Tests use injected in-memory
inventories/checks and an in-memory mocked Main, with no fixture creation.
Real build, executable binding, external module resolution, parent trust,
process-tree control, evidence archive and runtime verification remain gated.

Related tests: 17/17 passed using
`node --test scripts/isolation/electron-launch-preparation.test.mjs scripts/isolation/electron-main-paths.test.mjs scripts/isolation/electron-preparation.test.mjs`.
An initial lint pass after adding the cross-interface test flagged its multiline
property access; that formatting was corrected before the final checks.

## 17. Executable binding and passive observation preparation, 2026-11-12

This increment is implementation plus simulated tests, awaiting human review.
It does not authorize or establish a real build or lifecycle run. `C1 = FAIL`
is unchanged.

Added `scripts/isolation/electron-process-preparation.mjs`:

- `bindElectronExecutable(absolutePath)` accepts an explicit canonical local
  path only, reuses `inspectPath` ancestor/link/Windows reparse checks, requires
  a nonempty regular file up to 512 MiB, and hashes through an open descriptor
  in bounded chunks. It compares descriptor/path identity, size and timestamps
  before/after reading and records path, size, SHA-256 and file identity.
  Failures are refused with fixed errors; nothing executes the file.
- Package version is `NOT_OBSERVED`; digital signature and source
  authentication are independently `NOT_VERIFIED`. Neither a package version
  nor an unkeyed digest authenticates the executable as Electron.
- `prepareElectronProcess(prepared, outputBinding, executableBinding, options)`
  wraps the existing `prepareElectronLaunch` API. It requires exactly explicit
  `cwd`, `environment`, and host `platform`, fixes cwd to the owned isolation
  root, and fixes args to `[isolatedMainEntry]`. Extra keys such as shell,
  executable overrides or additional args are rejected. It rechecks outputs
  and executable binding before returning and rechecks outputs again last.
- Child environment is rebuilt, never spread from the parent. On Windows only
  SystemRoot/WINDIR/TEMP/TMP are admitted (case-insensitive duplicate names
  fail); SystemRoot and WINDIR must be canonical matching absolute paths.
  The delivered TEMP/TMP are forced to this run's userData directory. Only the
  generated AAS_ELECTRON_ISOLATION is added. PATH, NODE_OPTIONS, NODE_PATH,
  ELECTRON_RUN_AS_NODE and other variables, including credentials, are excluded.
  Non-Windows environments admit only the generated isolation configuration.
- The description has `shell: false`, piped output, ignored stdin,
  `status: NOT_RUN` and `authorized: false`. Its environment is launch data,
  not log data; the separate evidence summary contains environment names only.
  There is no launcher, CLI, npm command, installer or download path.

Added `scripts/isolation/electron-process-observer.mjs`:

- `observeElectronProcess(child, { runId, identity })` is a passive injectable
  event adapter. It separately records ordered spawn/error/exit/close events,
  validated exit codes/signals, observed PID, watchdog indications and parent
  termination requests. The latter two methods only record observations;
  they never start timers or issue termination calls.
- Classification separates NATURAL_EXIT, ABNORMAL_EXIT, SPAWN_FAILURE,
  TIMEOUT, PARENT_TERMINATION and EVIDENCE_INSUFFICIENT. Exit and close must
  agree for natural/abnormal classification. Invalid, conflicting, reversed
  or duplicate terminal events are insufficient rather than successful.
- Supplied identity requires PID, parent PID and a creation identity token;
  observed PID mismatch is insufficient. Supplied identity is not independent
  OS verification. Missing identity and absent descendant observation never
  become stop proof: processTree is always UNKNOWN, externalStop is always
  EVIDENCE_INSUFFICIENT, and cleanupAuthorized is always false.
- Each stream is capped at 64 KiB and each line at 4096 characters; the event
  journal is capped at 128 entries. UTF-8 decoding handles chunks and incomplete
  lines. Overflow/error/duplicate-end anomalies are conservative failures.
  Only bounded exact protocol-marker counters are retained, not arbitrary raw
  child text or error messages. DRAINED/STOPPED claims never establish OS stop.

Tests added in `electron-process-preparation.test.mjs` and
`electron-process-observer.test.mjs` use injected in-memory files/metadata and
EventEmitters. No real filesystem fixture or run directory is created.
Coverage includes executable changes/read failures/links, path and metadata
changes during reading, polluted environments, arbitrary option refusal,
existing output binding integration and final recheck failure, exit variants,
spawn failure, watchdog/parent requests, ordering/duplicates/missing events,
UTF-8/partial lines/limits, and insufficient PID/tree evidence.

Actual checks for this increment:

```text
node --test scripts/isolation/electron-process-preparation.test.mjs scripts/isolation/electron-process-observer.test.mjs scripts/isolation/electron-launch-preparation.test.mjs scripts/isolation/electron-main-paths.test.mjs scripts/isolation/electron-preparation.test.mjs scripts/isolation/build-entry.test.mjs
45 passed; 0 failed, skipped or cancelled.

node node_modules/eslint/bin/eslint.js scripts/isolation/electron-process-preparation.mjs scripts/isolation/electron-process-preparation.test.mjs scripts/isolation/electron-process-observer.mjs scripts/isolation/electron-process-observer.test.mjs
Exit 0. Initial unused-import and unsafe-finally findings were fixed.

node node_modules/typescript/bin/tsc -p tsconfig.electron.json --noEmit --incremental false
Exit 0; no production source changes or emitted build output.
```

Tracked `git diff --check` exited 0. The four new modules were also checked
with `git diff --no-index --check` against `/dev/null`, with no whitespace
findings (exit 1 denotes added-file differences). Checking this entire
pre-existing untracked plan against `/dev/null` reported its existing two-space
Markdown line breaks at lines 3 and 4; those were preserved. The appended
section was separately checked and has no trailing whitespace. Git's existing
LF/CRLF notices were not treated as permission to normalize unrelated files.

Native executable checks (including existing PowerShell-based read-only NTFS
attribute inspection) were not exercised by these simulated tests. Windows
process-tree observation/Job Objects, independently acquired creation identity,
real watchdog enforcement, termination, full timestamped/raw evidence archive,
signature/source verification, parent trust and external dependency resolution
remain unverified or unimplemented. Sequential rechecks are not atomic with a
future spawn and do not solve TOCTOU. No historical run adoption, automatic
cleanup, real Electron launch, SQLite Smoke, process termination or directory
cleanup was performed. Real lifecycle verification still requires separate
explicit authorization and human acceptance.

## 18. Bound observation evidence preparation, 2026-11-12

The user explicitly accepted the section 17 implementation in human review,
then requested development of the next module. That acceptance does not
authorize real execution. This increment advances the observation/evidence
preparation boundary only; it awaits its own human review. `C1 = FAIL`.

Added `scripts/isolation/electron-observation-evidence.mjs` and its simulated
test file. `observeBoundElectronProcess(prepared, outputBinding,
executableBinding, options, child, dependencies)` calls the existing
`prepareElectronProcess` rechecks before installing passive listeners.
It binds the run ID, output binding digest, executable binding digest and
canonical launch-description digest to a detached, SHA-256-sealed evidence
snapshot. No launcher or executable CLI is added.

The module reuses the existing process classifier rather than creating a
second lifecycle state machine. It adds:

- A parent-side journal capped at 128 entries, with validated ISO wall times,
  nonnegative integer monotonic milliseconds and event sequence numbers.
  Clock errors, malformed times and backwards wall/monotonic time degrade
  evidence rather than silently obtaining a successful capture status.
- Separate stdout/stderr SHA-256 digests over at most 64 KiB per stream.
  Accepted-byte hashes are independent of chunk boundaries, including split
  UTF-8 sequences. Oversized chunks or total overflow stop that stream's hash
  capture and mark it truncated, never presenting a prefix as complete output.
- Explicit attachment-window coverage and separate end/truncated/failed flags.
  Capture completeness requires stream ends plus child close, no capture
  anomaly and an undisposed observation session. Missing/duplicate stream ends,
  data after end/close, stream errors and event overflow remain insufficient.
- Fixed event names only: raw child output, raw error messages and complete
  environments are not returned. The description is hashed locally, not logged.
  Snapshots are detached so callers cannot mutate live binding/journal state.
- Validation of required event-adapter capabilities, refusal of a visibly
  already-terminal child, and rollback of registered listeners when attachment
  fails, including partially registered listeners in the underlying observer.
  Explicit disposal only removes listeners; it neither stops a process nor
  authorizes cleanup, and subsequent snapshots are evidence-insufficient.

One adjacent observer fix is included: invalid out-of-range exit codes are
now stored as null while retaining the insufficient-evidence flag. Previously
an enormous integer could remain in a snapshot and prevent canonical evidence
serialization. A regression case covers this in both observer and evidence
integration tests. No production code or process permissions changed.

`CAPTURED_ADAPTER_EVIDENCE` describes only a bounded observation window on the
supplied adapter. It is not process provenance, OS identity acquisition,
execution success, complete historical logs, authenticated evidence, or
independent stop proof. Snapshots always retain:

```text
scope = SUPPLIED_PROCESS_ADAPTER_ONLY
runtimeVerification = NOT_VERIFIED
processTree = UNKNOWN
externalStop = EVIDENCE_INSUFFICIENT
executionAuthorized = false
cleanupAuthorized = false
rawArchive = NOT_WRITTEN
```

Events before attachment cannot be recovered or ruled out by inspecting a
supplied adapter. Its connection to a genuinely launched executable is not
proven merely by storing a matching description digest. The digest is unkeyed,
not authentication or encryption. This is not a complete EL-17 manifest or a
durable raw evidence archive. It does not remove the TOCTOU, parent trust,
dependency-resolution, independent PID/creation-identity or descendant gates.

Actual validation:

```text
node --test scripts/isolation/electron-observation-evidence.test.mjs scripts/isolation/electron-process-preparation.test.mjs scripts/isolation/electron-process-observer.test.mjs scripts/isolation/electron-launch-preparation.test.mjs scripts/isolation/electron-main-paths.test.mjs scripts/isolation/electron-preparation.test.mjs scripts/isolation/build-entry.test.mjs
53 passed; 0 failed, skipped or cancelled.

node node_modules/eslint/bin/eslint.js scripts/isolation/electron-observation-evidence.mjs scripts/isolation/electron-observation-evidence.test.mjs scripts/isolation/electron-process-observer.mjs scripts/isolation/electron-process-observer.test.mjs
Exit 0.

node node_modules/typescript/bin/tsc -p tsconfig.electron.json --noEmit --incremental false
Exit 0, no emitted output.
```

Tests use only in-memory files/metadata, injected clocks and EventEmitters.
They exercise binding refusal before listener installation; timestamp
validation; natural, abnormal, signal, spawn-error, watchdog and parent-request
cases; partial/chunked data; stream and journal bounds; missing/duplicate/late
events; detached evidence integrity; omission of synthetic secret text;
PID mismatch; listener rollback; and explicit disposal.

Tracked `git diff --check` exited 0. The two new modules and two locally
changed observer files also passed `git diff --no-index --check` against
`/dev/null` without whitespace findings; exit 1 indicates file differences.
This appended section separately passed its trailing-whitespace check.
Existing LF/CRLF notices and historical Markdown line breaks were preserved.

No real filesystem fixture, run directory, build, Electron launch, SQLite
access, process termination, archive write, directory cleanup, commit, push or
PR was performed. Real lifecycle work remains separately authorized and this
increment is not yet accepted.

## 19. Observation evidence consumer validation, 2026-11-12

The independent local review of section 18 concluded PASS WITH GAPS, with no
blocking implementation finding and one missing launch-description digest
equality assertion. The user subsequently requested the next work item.
This increment addresses that assertion and adds a pure evidence consumer
boundary; it does not retrospectively upgrade the review or historical gates.
The current increment awaits human review.

Changes are limited to a new
`scripts/isolation/electron-evidence-validation.mjs`, additional tests in
`electron-observation-evidence.test.mjs`, and this record. Production source,
the observation producer, process permissions and executable launch behavior
are unchanged.

`validateElectronObservationEvidence(envelope, expectedBinding)`:

- Requires a consumer-supplied retained binding containing runId, output
  binding digest, executable binding digest and launch-description digest.
  Callers must obtain it from their own preparation context, not copy it from
  the received envelope. The four fields must match exactly.
- Validates the exact v1 envelope, payload and nested data shapes, bounded
  arrays/counters/strings, SHA-256 fields, timestamps and fixed safety flags.
  Unexpected fields, accessors, symbols, sparse arrays and unsupported data
  shapes are rejected before canonical hashing; it does not invoke getters.
- Checks envelope integrity after structural validation and checks runId
  consistency, classification versus supplied observer flags, stream capture
  completeness fields, and the known digest for an empty byte stream.
- Applies additional ordering and cross-field checks to positive
  CAPTURED_ADAPTER_EVIDENCE claims: valid nondecreasing times, matching observer
  and journal event types, event cardinality and ordering, identity/PID
  agreement when supplied, single stream ends, matching byte counts, valid
  termination code/signal combinations, and no disposal/truncation/failure.
- Accepts structurally valid degraded producer snapshots as
  EVIDENCE_INSUFFICIENT without upgrading them. Acceptance means a supplied
  data envelope passed the consumer's checks, not that all observations are
  complete or trustworthy.
- Returns a detached envelope with status VALIDATED_SUPPLIED_EVIDENCE,
  runtimeVerification NOT_VERIFIED, processTree UNKNOWN, and execution/cleanup
  authorization false. All refusal paths use the fixed
  INVALID_ELECTRON_OBSERVATION_EVIDENCE error without raw input or exception
  content. It has no filesystem, SQLite, process-control or archive-writing
  adapter and no executable CLI.

The existing producer integration test now independently obtains the expected
description through `prepareElectronProcess`, computes its canonical SHA-256
and asserts equality with launchDescriptionDigest, instead of checking only
the digest's format. Seven consumer integration tests reuse the existing
in-memory fixture; there is no new filesystem fixture. They cover actual
producer snapshots, detached results, each expected-binding mismatch, unsigned
mutations, resealed malformed/overclaiming envelopes, partial/error/overflow/
disposed evidence, abnormal exits and requests, plus schema/accessor/array
limits and fixed-error behavior.

Actual validation:

```text
node --test scripts/isolation/electron-observation-evidence.test.mjs scripts/isolation/electron-process-preparation.test.mjs scripts/isolation/electron-process-observer.test.mjs scripts/isolation/electron-launch-preparation.test.mjs scripts/isolation/electron-main-paths.test.mjs scripts/isolation/electron-preparation.test.mjs scripts/isolation/build-entry.test.mjs
60 passed; 0 failed, skipped or cancelled.

node node_modules/eslint/bin/eslint.js scripts/isolation/electron-evidence-validation.mjs scripts/isolation/electron-observation-evidence.test.mjs
Exit 0.

node node_modules/typescript/bin/tsc -p tsconfig.electron.json --noEmit --incremental false
Exit 0, no emitted output.
```

The first focused test run passed 14/15: one new test tried to reseal a
noncanonical enormous number before calling the validator. The fixture was
corrected to use a canonically representable but out-of-range code, with a
separate direct huge-number refusal assertion. Initial lint findings concerned
the test's unconfigured global structuredClone; tests now use the existing
canonical JSON copy pattern. No production checks were relaxed.

Validation is not authentication, independent event replay or verification of
nonempty stream hashes against raw output (which this module never receives).
It cannot prove the adapter's actual executable, recover pre-attachment events,
acquire OS creation identities, observe descendants or prove external stop.
Consumers must not treat a freshly recomputed unkeyed seal, or expected
bindings copied from an envelope, as trusted provenance.

Tracked `git diff --check` exited 0. The new validator and changed test file
passed `git diff --no-index --check` against `/dev/null` without whitespace
findings (exit 1 denotes file differences), and this appended section passed
its trailing-whitespace check. Existing LF/CRLF notices and historical
Markdown line breaks were preserved.

No real build, Electron, SQLite, disk fixture, run directory, archive write,
process termination, directory cleanup, commit, push or PR was performed.
`C1 = FAIL`, historical PASS WITH GAPS, B3 closed, processTree UNKNOWN and
unpassed real lifecycle verification remain unchanged. Independent identity,
descendant observation and durable raw evidence archival remain later gates.

## 20. Observation manifest composition preparation, 2026-11-12

The accepted review of section 19 authorized the next preparation item. A new
pure module, `scripts/isolation/electron-observation-manifest.mjs`, composes an
existing isolation build manifest with independently retained Electron binding
data and a consumer-validated observation envelope. It refuses a malformed build
manifest, run ID mismatch, binding mismatch, or changed manifest integrity.

The resulting `aas-electron-observation-manifest/1` is detached and records only
bounded status/classification and digest references. It does not write a file,
create a run directory, archive raw output, authenticate a source, acquire an
OS process identity, observe descendants, launch or terminate a process, or
authorize cleanup. It permanently retains `runtimeVerification = NOT_VERIFIED`,
`processTree = UNKNOWN`, `externalStop = EVIDENCE_INSUFFICIENT`, and all
authorization flags false.

The module has pure rejection tests only. They use no filesystem, SQLite,
Electron, process control, archive write, or cleanup. This preparation item is
not a complete EL-17 manifest and does not change `C1 = FAIL`, historical
PASS WITH GAPS, B3, or any real lifecycle gate.

## 21. Process-tree observation contract preparation, 2026-11-12

The next preparation item adds
`scripts/isolation/electron-process-tree-preparation.mjs`. It defines a
strict, injectable report shape for future process identity and descendant
observation. The current implementation performs only data validation and
conservative normalization; it does not enumerate Windows processes, acquire
handles, terminate processes, or clean directories.

Supplied adapter claims remain `processTree = UNKNOWN` and
`externalStop = EVIDENCE_INSUFFICIENT`. A future `STOPPED` result is accepted
as stop evidence only when both identity and descendant sources are explicitly
marked independent OS queries. The module itself does not implement such
queries and grants no execution, termination, or cleanup authority.

Tests are in-memory only. This preparation does not change `C1 = FAIL`,
current lifecycle evidence limits, or the requirement for an independently
reviewed Windows implementation.

## 23. Workspace protection decision preparation, 2026-11-12

The next preparation item adds
`scripts/isolation/electron-workspace-protection.mjs`. It compares retained
workspace and protected-file digests plus explicit change flags. Matching
inputs produce a read-only `MATCHED` assessment; any mismatch produces
`REFUSED`. The module never restores, stages, overwrites, cleans, or mutates
the project and does not grant execution authorization.

Tests are in-memory only. This preparation does not replace the existing
filesystem preflight, does not authorize a build or lifecycle run, and leaves
`C1 = FAIL` unchanged.

## 22. Cleanup decision preparation, 2026-11-12

The next preparation item adds
`scripts/isolation/electron-cleanup-preparation.mjs`. It is a read-only
decision boundary for ownership, terminal scene state, process-tree evidence,
external-stop evidence, and observation quality. It never adopts historical
directories, scans or deletes files, writes a manifest, terminates a process,
or authorizes cleanup.

Unknown ownership, nonterminal scenes, missing or degraded evidence, and
unconfirmed process trees produce `RETAIN_SCENE`. Even a complete-looking
independent evidence combination remains `NOT_AUTHORIZED` until a separate
human authorization step exists. Tests are in-memory only. `C1 = FAIL`,
`processTree = UNKNOWN` for current lifecycle evidence, and all cleanup gates
remain unchanged.

## 24. A1 preparation contract hardening, 2026-11-12

This supersedes section 21's source-label promotion and clarifies section 23.
Implementation and scoped automated verification await independent review and
human acceptance; no C1/B3 gate change is asserted.

- Workspace digest equality produces MATCHED only. `buildAuthorized` and
  `executionAuthorized` remain false. No approval input is introduced.
- A missing root identity with no descendants remains unknown evidence.
  A non-null root must match rootPid and cannot name itself as parent.
  Descendants require a root identity, unique non-root PIDs, nonempty creation
  identities and parent chains reaching the root. Self-parenting, root-parent
  reuse, disconnected chains and cycles are rejected regardless of list order.
- Source labels, including INDEPENDENT_OS_QUERY, are unverified caller data.
  This pure module always returns identityStatus/descendantStatus UNKNOWN,
  processTree UNKNOWN and externalStop EVIDENCE_INSUFFICIENT, with
  execution/termination/cleanup authorization false. A real reviewed OS adapter
  and provenance boundary remain separate future work.
- No production callers were found for these two preparation functions.
  Cleanup decision and observation manifest implementations were not changed.

Regression-first execution of the two changed test files against the old
implementation exited 1: 25 tests, 14 passed, 11 failed. After repair, this
command exited 0: 30 passed, zero failures/skips/cancellations/todo:

```text
node --test scripts/isolation/electron-observation-manifest.test.mjs scripts/isolation/electron-process-tree-preparation.test.mjs scripts/isolation/electron-workspace-protection.test.mjs scripts/isolation/electron-cleanup-preparation.test.mjs
```

`npm run typecheck`, `npm run lint`, and
`node node_modules/typescript/bin/tsc --noEmit -p tsconfig.electron.json`
each exited 0. Tests used in-memory reports only. Full Vitest/Node suites,
builds, Electron/database Smoke, OS process queries/control, real fixtures,
cleanup and durability experiments were not run. No dependency, database,
IPC or Runtime architecture changed. `C1 = FAIL`, B3 closed and all
real-lifecycle/cleanup gates remain unchanged.

## 25. Observation manifest buildConfiguration compatibility, 2026-11-13

The Observation Manifest composition layer now accepts the build manifest shape
that `manifestFor()` emits for isolated builds. This is a compatibility fix,
not a new authority boundary:

- `infrastructure-only` requires `mode: infrastructure-only` and no
  `buildConfiguration`;
- `isolated-build` requires `mode: isolated-build` and a plain,
  canonical-encodable `buildConfiguration`;
- unknown payload keys, mixed modes and configuration/accessor shapes are
  refused;
- `buildConfiguration` remains covered by the build manifest's unkeyed
  SHA-256 payload digest and is not copied into the observation manifest;
- validation of the bounded configuration occurs before the full payload
  digest, while mode/schema/runId reads occur after the canonical digest pass
  so accessors are not invoked;
- the observation manifest schema/version and all false authorization fields
  are unchanged.

The create -> verify path is tested for both build manifest shapes. This is
still preparation evidence only: no production caller is wired, no real
Electron lifecycle was run, and the results do not change `C1 = FAIL` or B3.

Review reference and the current invariants are in
[Electron Observation Manifest 与 Evidence Binding 审查参考](ELECTRON_OBSERVATION_MANIFEST.md).
PR #9 review-fix CI run 43385621288 passed (2m17s); the PR remains open for
human review and merge authorization.

## 26. W2-0 real Windows lifecycle fixture, 2026-11-14

A single real isolated-Main lifecycle was executed under the authorization
recorded in the [task advancement plan](任务推进书.md) and the
[W2-0 plan](W2-0_C1_A3_PLAN.md). It adds an actual OS process adapter, not a
new acceptance claim.

Observed on run `w20-mwfx3835-f365`:

- root PID 704 with creation time `2026-11-14T04:44:11.3403870Z`, plus three
  `electron.exe` descendants with independently captured creation times;
- DevTools target close returned HTTP 200; root exited with code 0 and no
  signal; observer classified `NATURAL_EXIT`;
- the post-close snapshot contained none of the four captured identities;
- SQLite initialized at `userData/data/aether.sqlite` (81920 bytes);
- the project workspace digest and protected-file digest were unchanged;
- no forced termination was requested.

The implementation is
`scripts/isolation/electron-lifecycle-run.mjs` plus
`scripts/isolation/electron-windows-process-observer.mjs` (8 pure tests). Raw
JSON/log evidence and checksums are retained under
`docs/evidence/w2-0/w20-mwfx3835-f365/`, with limitations in its README and the
[report](W2-0_C1_A3_REPORT.md).

This does **not** close C1 or accept A3. The run used a single fixture, an
administrator host, `--no-sandbox`, a low-integrity test root, a copied `zod`
module and DevTools target close. It is snapshot evidence, not a Job Object or
handle-level stop proof. The other C1 items (exceptional thenables, durable
audit/effect atomicity, crash recovery/reconciliation, idempotency,
unregistered async work, timeout/cancellation) remain unimplemented or
unverified. C1 stays FAIL, A3 is not accepted, and B4/Runtime/tool work remains
out of scope.

## 27. C1 control-plane preparation, 2026-11-14

`scripts/isolation/lifecycle-journal.mjs` adds isolation-level primitives for
the remaining C1 items:

- chained write-ahead journal with fsynced `.pending` records and no-replace
  `.json` publication;
- `runEffectOnce` idempotent effect keys, committed/failed/reconciled replay,
  and `outcome-unknown` for an open intent;
- `recoverJournal`/`reconcileOpenEffect` that report recovery state and require
  independent reconciliation instead of retrying;
- `withDeadline` and `AsyncWorkRegistry` with fixed timeout/cancellation
  classifications and a seal that refuses late registrations;
- `settleThenable` classification for getter throw, `then` invocation throw,
  asynchronous rejection and a never-settling thenable.

`electron-lifecycle-run.mjs` writes spawn/stop intent and commit events into
`rawEvidence/lifecycle-journal`. The second real run
`w20-mwg01w1q-dob3` completed with root PID 13872, three descendants, DevTools
close HTTP 200, exit 0, `STOPPED`, `MATCHED`, database 81920 bytes and a
`COMPLETE` journal. Evidence is retained under
`docs/evidence/w2-0/w20-mwg01w1q-dob3/`; see
[C1 control plane](C1_CONTROL_PLANE.md).

This remains a preparation/control-plane result. The module is not imported by
production `ToolExecutor`; journaling is not an atomic commit with audit or an
external effect; the registry cannot detect work that bypasses it; and stop
proof is only partial. C1 stays `FAIL`, A3 is not accepted, and
B4/Runtime/tool work remains out of scope.

Windows Job Object supervision was added in
`scripts/isolation/electron-windows-job-object.mjs`. A long-lived PowerShell
helper creates the job before the target starts, assigns the target by PID, and
queries `ActiveProcesses`; it can terminate the job by handle. The run
`w20-mwg18lbb-8ylr` reported active 1 before stop and 0 after stop, with root PID
17644 and three descendants absent. The earlier false `DESCENDANTS_REMAIN` from
PID reuse was fixed by excluding candidates whose creation time predates the
root.

`scripts/isolation/electron-lifecycle-matrix.mjs` ran three real cases
(`w20m-mwg23zan-b5ao`): two DevTools-close runs classified `STOPPED` and one
Job Object force-termination run classified `TERMINATED_ABSENT`; all three had
`EMPTY_AFTER_STOP`, a complete journal, and matched workspace. The first
aggregation incorrectly required exit code 0 for the forced run; the same raw
evidence was re-evaluated after fixing that check, with the original FAIL
retained in `.previous.json`.

Limitations remain: assignment occurs after spawn, so a pre-assignment
descendant can escape; breakaway is not excluded; active-process count is not a
per-handle termination proof; the matrix has only three runs, one machine, an
administrator/Low Integrity fixture, and no concurrent, corruption, ordinary
user, or installer coverage. Evidence is under
`docs/evidence/w2-0/w20-mwg18lbb-8ylr/` and
`docs/evidence/w2-0/w20m-job-20261114b/`. C1 stays `FAIL`, A3 is not accepted,
and B4/Runtime/tool work remains out of scope.
