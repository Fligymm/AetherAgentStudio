# Agent Read UI Search (B1-12)

Date: 2026-11-12. User accepted B1-11; B1-12 awaits human review.

Follow-up: B1-12 passed minimal review. B1-13 adds explicit read-only history
loading; see [history UI boundary](AGENT_HISTORY_UI.md).

## Scope

The display-only Agents page now supports a bounded search field and UUID
keyset pagination through the existing `agent:list` IPC. Search input is sent
as the shared `query` field, trimmed and bounded by the Main/Preload schemas.
Changing the query resets the cursor. A returned cursor exposes a `Next page`
button; each page replaces the current display and sends the prior cursor.

The UI does not claim cross-page snapshot consistency, total counts or
relevance sorting. Search remains name/description-only in Main; prompt text,
tool IDs, policy IDs and credentials are not search targets or displayed.

## Boundary

Loading, error/retry, desktop-unavailable and empty states remain available.
Create, edit, copy, delete, import, history and run actions remain disabled or
absent. Search is display-only and cannot authorize tools or alter persistence.
The page still uses `window.aether`, never Node/SQLite or direct IPC.

## Verification

Actual B1-12 validation:

- npm run test:unit: exit 0, 25 files / 618 tests, 1 new search/pagination test.
- npm run typecheck: exit 0.
- npx tsc -p tsconfig.electron.json --noEmit: exit 0.
- npm run lint: exit 0.

The renderer suite covers search request bounds, cursor reset, next-page
requests, keyboard focus after the new search control, populated display and
prompt exclusion. No production build, full Node isolation, real Electron
restart, write IPC, commit, push or PR was performed. C1 remains FAIL and B3
remains closed.

Next: human review, then choose Agent history read UI or begin a separately
reviewed write/confirmation boundary. Do not connect the disabled controls yet.
