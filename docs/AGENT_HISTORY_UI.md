# Agent History Read UI (B1-13)

Date: 2026-11-12. B1-12 passed minimal review; B1-13 awaits human review.

## Scope

Added a read-only `agent:history` IPC channel and preload method
`listAgentHistory({ agentId, limit, afterVersion? })`. Main reuses the
trusted-source guard, strict request/response schemas and fixed error mapping.
The Agent page loads history only after the user clicks `View history`.

The page shows version number, saved name and update time. It does not render
system prompts, tool IDs, policy IDs, credentials or model connection details.
History loading, unavailable and sanitized error states are bounded to the
selected Agent. No history mutation, restore, compare, delete, Runtime or
approval action is exposed.

## Boundary

History is a persisted configuration snapshot, not proof that the referenced
model, policy or tools are currently valid. The UI does not infer permissions
from it and does not start execution. Pagination of history is available at
the Main contract but this first UI slice loads at most 20 versions and does
not add a second-page control.

## Verification

Actual B1-13 validation:

- npm run test:unit: exit 0, 25 files / 619 tests, 1 new history UI test.
- npm run typecheck: exit 0.
- npx tsc -p tsconfig.electron.json --noEmit: exit 0.
- npm run lint: exit 0.
- git diff --check: no whitespace errors; existing LF/CRLF warnings only.

The preload bundle test covers the expanded allowlisted API. Renderer tests
cover explicit history loading, version display and prompt exclusion. No
production build, full Node isolation, real Electron restart, write IPC,
commit, push or PR was performed. C1 remains FAIL and B3 remains closed.

Next: human review, then either add bounded history pagination UI or design
the separately reviewed Agent write/confirmation boundary. Do not add restore
or run actions to this read surface.
