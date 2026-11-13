# Test Runner Boundaries

## Commands

- `npm run test:unit`: Vitest collects only `tests/**/*.test.{ts,tsx}`.
- `npm run test:isolation`: Node runs `scripts/isolation/*.test.mjs` with a
  600000 ms per-file timeout. A timeout is a failure, never a pass.
- `npm test`: runs both commands sequentially and propagates failures.
- `npm run test:electron-safe-storage`: builds Electron Main/Preload and runs
  `scripts/electron-safe-storage-smoke.mjs`. It launches two isolated Electron
  probe processes with a temporary workspace profile and a one-time random test
  secret, then verifies real `safeStorage` write, cross-process reopen and
  credential unbind. It does not read the user profile, write a real credential,
  or make a network request. See [SAFE_STORAGE_SMOKE.md](SAFE_STORAGE_SMOKE.md).
- `npm run test:model-invocation:local`: builds Electron Main/Preload and runs
  `scripts/model-invocation-smoke.mjs` against a local Ollama endpoint
  (`http://127.0.0.1:11434` by default). It uses a temporary model configuration
  and an empty credential store, sends a fixed prompt, and prints only fixed
  flags/latency/character counts. It does not write SQLite, read a real user
  credential, or call a cloud provider. See
  [MODEL_INVOCATION.md](MODEL_INVOCATION.md).
- `npm run test:electron-b2-e2e`: builds Renderer/Main/Preload, launches the real
  Electron Main entry in production `file:` mode with a temporary profile, drives
  the actual Models UI, and calls local Ollama (`qwen2.5:3b` by default). It
  covers success, strict validation, same-model conflict/cancel, unavailable
  provider, malformed-body redaction, real `safeStorage` test credential and
  unregistered sender rejection; it prints fixed flags only and scans SQLite /
  credential files for prompt, response and plaintext test secret persistence.
  It is not an installer/asar/signed-package test. See
  [B2_CLOSURE_VALIDATION.md](B2_CLOSURE_VALIDATION.md).
- `npm run test:electron-b2-packaged`: builds the app, copies the installed
  Electron distribution to a temporary directory, assembles `resources/app`
  with the built renderer, compiled Main/Preload, `zod` and the test probe, then
  launches the copied `electron.exe` without an app argument. The probe observes
  `app.isPackaged=true` and runs the same Models UI/Ollama matrix. It uses only
  a temporary profile and prints fixed flags; it is a portable packaged
  directory, not an installer, asar archive or signed release. It temporarily
  copies several hundred MB and cleans up afterward. See
  [B2_CLOSURE_VALIDATION.md](B2_CLOSURE_VALIDATION.md).

Do not import `node:test` suites into Vitest. Such files can execute fixture
code while Vitest reports zero collected tests.

Windows isolation tests perform repeated read-only NTFS/reparse-point checks
through bounded PowerShell subprocesses. Node may buffer results by file;
quiet output alone is not a hung-process diagnosis. Retain fixture directories
printed by the runner. Do not delete scenes or weaken path checks to speed up
tests. `npm test` and the isolation runner do not authorize real Electron
launches or builds. The separate B2-7 safeStorage smoke, B2 closure Electron
E2E and packaged-directory E2E explicitly launch Electron for isolated,
test-only profiles under the user's B2-7/B2 closure authorization; they are not
a general launch/build authorization.

## Workspace Metadata

Upstream configuration is queried explicitly. An unconfigured or detached
branch records `upstream: NONE` and `aheadBehind: UNKNOWN`. Git query failures,
including status 128 for a configured but unusable upstream, propagate.
This metadata is not remote-sync evidence or build/launch authorization.
Existing preflight checks compare the complete baseline; they do not enforce
a separate remote-sync gate.

Infrastructure tests protect tracked `AGENTS.md`, not an untracked local
review artifact. The existing `PAGE_SECURITY.diff` must remain untouched.

## Delivery Scope

The infrastructure snapshot commit includes its existing local dependencies
(`run-lifecycle.mjs`, `build-config.mjs`) and infrastructure tests so imports
resolve in the committed version. This records a minimal infrastructure slice,
not acceptance of the other uncommitted isolation/lifecycle work.

The runner fix is a separate local commit. Other pre-existing application,
database, isolation, and documentation changes remain outside these commits.
Validation in the dirty workspace covers those additional local tests too;
it is not proof that every tested file belongs to these commits.

No remote push, PR, CI result, real Electron run, production build, cleanup,
or phase acceptance is implied. Human review is required.

## Verification On 2026-11-12

- Final `npm test`: exit 0; Vitest 17 files / 372 tests passed; Node 150 tests
  passed, 0 failed/cancelled/skipped, duration 213615 ms.
- `npm run typecheck`, `npm run lint`, and
  `npx tsc -p tsconfig.electron.json --noEmit`: exit 0.
- Staged diff whitespace checks passed. A scoped common-credential-pattern scan
  had no matches; this is not a comprehensive secret audit.
- `PAGE_SECURITY.diff` SHA-256 remained
  `30A656DCA7A3923E9EA3B3850663061BE6AEAADFCD3BB094A2485F49482F22E5`.
- The minimal recheck found no blocking issue in the runner separation and
  upstream handling. It is a self-review, not independent or human acceptance.
- Production build and real Electron verification were not run; existing output
  directories and retained fixture scenes were not overwritten or cleaned.
- PR/CI checks remain pending because no remote push was authorized.

The prior quiet interval was not proof of a hang. Vitest had also collected
Node suites incorrectly; runner separation fixes that collection problem.
The Windows filesystem checks still take minutes and are deliberately retained.
