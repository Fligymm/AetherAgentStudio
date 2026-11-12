# Agent Read UI (B1-11)

Date: 2026-11-12. User accepted B1-10; B1-11 awaits human review.

Follow-up: B1-11 has now passed human review. B1-12 adds bounded search and
next-page navigation; see [search boundary](AGENT_READ_UI_SEARCH.md).

## Scope

The Agents page now consumes the existing read-only Preload API through a
small `useAgents` hook. It renders loading, sanitized error/retry, desktop
unavailable, empty and populated states. Populated rows show name,
description, version and model ID. Prompt text is deliberately not rendered.

Create remains disabled with an explicit availability note. There are no edit,
copy, delete, import, policy, credential, model connection or run controls.
The page does not call IPC directly; it uses `window.aether.listAgents`, and
the hook validates the Result with the shared response schema.

## Boundary

The UI is display-only and treats returned configuration as untrusted text.
It does not infer permissions from tool IDs or policy IDs, expose credentials,
or start Runtime work. Search and pagination controls are not added here yet;
the first UI slice uses the bounded first page (`limit: 20`) only.

Browser preview without the desktop bridge reports a safe unavailable state.
Transport errors, malformed responses and fixed failure envelopes produce a
generic error state with retry; raw exceptions and payloads are not displayed.
No real Electron launch or user data access was performed.

## Verification

Actual B1-11 validation:

- npm run test:unit: exit 0, 25 files / 617 tests, 1 new UI test.
- npm run typecheck: exit 0.
- npx tsc -p tsconfig.electron.json --noEmit: exit 0.
- npm run lint: exit 0.
- git diff --check: no whitespace errors; existing LF/CRLF warnings only.

The UI test verifies populated read-only data, prompt exclusion, disabled
creation and the bounded IPC request. Existing renderer tests retain empty,
loading, unavailable, retry and keyboard navigation coverage. No production
build, full Node isolation, real Electron restart, IPC write surface, commit,
push or PR was performed. C1 remains FAIL and B3 remains closed.

Next: human review, then decide whether to add read-only search/pagination UI
or define the separately reviewed write/confirmation boundary. Do not connect
the disabled controls to persistence without that review.
