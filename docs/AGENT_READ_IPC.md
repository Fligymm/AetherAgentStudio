# Agent Read IPC (B1-10)

Date: 2026-11-12. User accepted B1-9; B1-10 awaits human review.

Follow-up: B1-10 has now passed human review. The display-only Agents page
uses this surface; see [UI boundary](AGENT_READ_UI.md).

## Exposed Surface

The Main process now composes `AgentRepository` with the code-owned
`policyReferenceExists` adapter after database initialization. The preload
exposes only:

- `listAgents({ limit, afterId?, query? })` through `agent:list`
- `getAgent(id)` through `agent:get`

Both are read-only. Copy, create, update, delete, history enumeration, policy
registration, database access, shell access and runtime execution are not
exposed. The `agent:list` request keeps a bounded 1-20 page; optional search
matches only name/description. Responses are validated again in preload and
the Main request handler.

## Security Boundary

Each Main handler uses the existing managed-window, exact-document, main-frame
source check before parsing arguments. Requests use strict shared Zod schemas;
responses use strict Agent schemas. Invalid Renderer input is rejected before
service execution. A service failure is converted to the fixed Main IPC error
set; `IPC_UNAVAILABLE` and `INVALID_RESPONSE` cannot be injected from the
service layer. Unexpected errors and diagnostics remain sanitized by the
existing request handler.

The service is installed only after migrations and database initialization.
Before that point, a valid read request returns fixed `DATABASE_ERROR`; it
cannot trigger initialization, fallback storage or a window-independent
database operation. Database initialization failure still follows the existing
quit path. The preload catches transport errors and validates the response,
returning `IPC_UNAVAILABLE` or `INVALID_RESPONSE` without raw exceptions.

Agent definitions contain free-text prompts. This read surface therefore
returns saved configuration to the trusted renderer, but it does not send
anything externally or authorize execution. The future UI must treat prompt
content as untrusted display data and must not turn list/get results into
permissions or tool contexts.

## Verification

Actual B1-10 validation:

- npm run test:unit: exit 0, 25 files / 616 tests.
- npm run typecheck: exit 0.
- npx tsc -p tsconfig.electron.json --noEmit: exit 0.
- npm run lint: exit 0.
- git diff --check: no whitespace errors; existing LF/CRLF warnings only.

The preload test builds the actual bundle and covers method allowlisting,
argument rejection and malformed response rejection. Existing source-guard
tests cover unmanaged windows, child frames, navigation, destroyed objects and
invalid origins. No real Electron launch, database restart, Renderer UI
integration, full Node isolation, production build, commit, push or PR was
performed. C1 remains FAIL and B3 remains closed.

Next: human review, then add Renderer display-only Agent list/get integration
with loading/error states, or pause for a separately approved production
runtime boundary. Do not expose Agent writes before confirmation and audit
requirements are defined.
