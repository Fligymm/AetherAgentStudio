# Workspace metadata tools (`workspace.list`, `workspace.stat`)

**Status:** implementation and unit tests complete; **not registered by default, not wired into
Main, not reachable through IPC/UI, and B4 is not opened.** No permission grant or feature flag
was added. This is an out-of-tree Stage 1 building block for
[B4 production tool policy](B4_PRODUCTION_TOOL_POLICY.md) §5.4.

## 1. Contract

Both tools are read-only metadata tools with a **fixed root supplied at registration**. Invocation
input may only contain a relative path; it can never select a root, drive, URL, environment
variable, shell command, or credential.

| | `workspace.list` | `workspace.stat` |
|---|---|---|
| Input | `{ path?: string, limit?: number }` | `{ path: string }` |
| `path` | optional relative directory under the fixed root | required relative path under the fixed root |
| `limit` | integer `1..200`; default `100` | — |
| Output | `{ entries: [{ name, kind, size, modifiedAt }] }` | `{ name, kind, size, modifiedAt }` |
| `kind` | `file`, `directory`, or `other` | `file`, `directory`, or `other` |
| `size` | `lstat` size in bytes (clamped to `Number.MAX_SAFE_INTEGER`) | same |
| `modifiedAt` | `mtime` as an ISO-8601 UTC timestamp (`...Z`) | same |
| Permission | `workspace:read` | `workspace:read` |
| Risk | `low` | `low` |
| Approval | not required | not required |
| Enabled | `true` (registration gating is separate) | `true` |
| Effects | filesystem metadata read only; no content, hash, shell, write or network | same |

The result intentionally omits the absolute/relative path, content, hashes, file handles, inode
numbers, ownership and link targets. Entries are sorted by UTF-16 code-unit order (not locale
collation), so ordering is deterministic across machines. `limit` is an upper bound: the result is
also bounded by a 12,000-byte JSON budget below the journal's 16 KiB limit, so a maximum-count
request may return fewer entries when names are long.

## 2. Registration API (explicit opt-in only)

```ts
import { registerWorkspaceMetadataTools } from './builtin/workspace-metadata.js';

// `root` must come from trusted Main configuration, never from renderer, IPC,
// imported Agent configuration or model output.
registerWorkspaceMetadataTools(registry, { root });
```

`WorkspaceRoot.open(root)` is the only way to create a root token. It requires an absolute path, an
existing directory, no control characters, and no symlink/junction at the root itself; the stored
root is the canonicalized real path. Helpers accept only such a token, so no arbitrary filesystem
root can be passed as tool input.

**Not registered/default-off (explicit):**

- `registerWorkspaceMetadataTools` is **not called** by
  `src/electron/main/tools/runtime.ts`, `src/electron/main/startup.ts`, `src/electron/main/main.ts`,
  any IPC handler, or any renderer code.
- `createToolRuntime(manager, { builtins: true })` still registers only `text.normalize`; a test in
  `tests/workspace-metadata.test.ts` asserts this catalog.
- The `workspace:read` permission is **not granted to any production identity**. The default
  zero-permission renderer is denied with `MISSING_PERMISSION`; there is no grant/revoke UI, no
  `tool_policy_flags` wiring, no stage flag, no IPC and no UI. Tests inject a Main-only
  `ContextAuthority` grant solely to exercise the allowed executor/journal path.
- There is no B4 Stage 1 opening. The tools cannot be reached through production startup.

## 3. Security model

### 3.1 Path validation (pure, unit-testable)

`parseWorkspaceRelativePath` rejects:

- non-strings, empty strings, and paths over 1,024 UTF-8 bytes;
- POSIX absolute paths (`/...`), Windows drive paths (`C:\...`), drive-relative paths (`C:foo`),
  UNC paths (`\\server\share`, `//server/share`) and extended-length prefixes (`\\?\...`);
- `.` and `..` segments, empty segments (double or trailing separators), and both `/` and `\`
  separators;
- NUL and other C0/DEL control characters;
- segments over 255 UTF-16 code units;
- Windows-cross-platform hazards: `<>"|?*:`, trailing dot or space, and reserved device names such
  as `CON`, `PRN`, `AUX`, `NUL`, `COM1..9`, `LPT1..9` (including `CON.txt`).

These rules are stricter than POSIX in a few places (for example a colon or a trailing space in a
POSIX filename is rejected) so the same contract holds on every platform.

After parsing, the resolved candidate is checked with `path.relative` against the canonical root;
an absolute relative result or a `..` component fails with `WORKSPACE_PATH_INVALID`.

### 3.2 No link following

- Every path component is checked with `lstat`, never `stat`, and any component whose
  `isSymbolicLink()` is true fails with `WORKSPACE_ENTRY_UNSAFE`. Intermediate components must be
  directories. Node reports Windows junctions as symbolic links to `lstat`, so junctions at a path
  component are rejected too.
- `workspace.stat` rejects a link as the final component; `workspace.list` rejects a link used as
  the requested directory.
- **Choice for list entries:** a symlink/junction *inside* a listed directory is **skipped**, not
  reported and not followed. One link must not make an otherwise valid directory unlistable, and
  the tool never exposes a link target. Unsafe entry names (control characters, overlong names,
  reserved names, trailing dot/space, invalid characters) are skipped for the same defensive
  reason.

### 3.3 No file content, hash, shell or writes

The module imports only `lstat`, `readdir`, `lstatSync`, `realpathSync` and path utilities. It has
no `readFile`, `open`, `readlink`, `stat` (follow), `exec`, `spawn`, database, network or write
operation. File content is never loaded, so no content hash can be produced; this matches the B4
Stage 1 D1 decision. Errors carry a fixed code only — never an absolute path, filename, OS error
message or stack.

### 3.4 Bounded output

- At most 200 entries by input contract.
- The serialized `{ entries }` result is capped at 12,000 bytes, below the execution journal's
  16 KiB per-result limit. This prevents a long-name listing from failing after the read.
- `name` is at most 255 code units; `size` is a non-negative safe integer; `modifiedAt` matches
  `z.iso.datetime()` (UTC `Z` form).
- Output schemas are strict objects, and `projectOutput` re-parses and returns only the whitelisted
  fields.

### 3.5 Error codes (internal helpers)

| Code | Meaning |
|---|---|
| `WORKSPACE_ROOT_INVALID` | root is not an absolute existing non-link directory |
| `WORKSPACE_PATH_INVALID` | path syntax, containment, reserved name or length violation |
| `WORKSPACE_LIMIT_INVALID` | `limit` is not an integer in `1..200` |
| `WORKSPACE_ENTRY_NOT_FOUND` | path does not exist (or is not a directory on the way) |
| `WORKSPACE_ENTRY_NOT_DIRECTORY` | requested directory is a file, or an intermediate is not a directory |
| `WORKSPACE_ENTRY_UNSAFE` | symlink/junction/reparse link detected at a component |
| `WORKSPACE_ENTRY_UNAVAILABLE` | other filesystem read failure |

Through the tool executor, a helper failure becomes `status: 'failed'`,
`reason: 'EXECUTION_FAILED'`; a projection/schema mismatch becomes `OUTPUT_INVALID`. The fixed
internal codes are not exposed to the renderer or model.

## 4. Limitations

1. **TOCTOU (residual).** Checks and reads are path-based (`lstat`, then `readdir`/`lstat`). A local
   attacker who can mutate the workspace concurrently could replace a checked directory with a
   link between operations. Node does not expose a portable no-follow directory-handle API. The
   tool has no writes or other effects, so the worst case is unauthorized metadata disclosure, not
   code execution. This is the known Stage 1 G13 gap (target-state recheck is a Stage 2 design item).
2. **Reparse points beyond symlinks/junctions.** Node's `lstat` exposes symlink/junction state but
   not every Windows reparse-point type (for example some cloud placeholders or mount points).
   Such entries are not positively identified as links. The fixed root and all components must be
   ordinary directories as reported by `lstat`.
3. **Case sensitivity.** Containment uses the host path semantics (`path.relative` is
   case-insensitive on Windows). Two names differing only by case are normal distinct entries on
   POSIX and collapse on Windows as usual.
4. **List scan is not count-capped.** `readdir` enumerates the directory before sorting; only the
   *output* is bounded. A huge directory consumes time/memory proportional to its entry count and
   is limited only by the invocation timeout. No streaming/top-N implementation is provided here.
5. **List may return fewer than `limit`.** The 12,000-byte output budget wins over the entry-count
   request.
6. **Symlink entries are skipped, not reported.** Callers cannot distinguish "absent" from
   "unsafe/skipped" through `workspace.list`; use `workspace.stat` on a known path if a rejection is
   needed.
7. **`workspace.stat` cannot stat the root** because `path` is required and must name an entry. Use
   `workspace.list` with no `path` for the root directory.
8. **Metadata only.** Sizes are `lstat` sizes (directories and special files are platform-specific),
   `mtime` granularity is filesystem-dependent, and no content hash/integrity check is possible by
   design.
9. **Cancellation is cooperative.** The abort signal is checked before and after filesystem calls;
   an in-flight `lstat`/`readdir` syscall is not preemptible.
10. **Platform coverage.** Tests ran on Windows. The symlink test creates a junction when
    available; if the host cannot create links, that test is skipped by the test framework (and the
    implementation still rejects links by `lstat`).
11. **No integration surface.** No IPC, preload, renderer, settings UI, feature flag, grant/revoke,
    migration, audit UI or production registration was added. No B4 stage was opened.
12. **Model-facing JSON Schema omits refinements.** `z.toJSONSchema` projects structural limits but
    not the `.refine` path grammar, so a future model tool definition would not display the full
    path rules. Enforcement remains in the refined schema and `PolicyEngine` (malformed paths stay
    `INVALID_PARAMETERS`); no model/UI exposure exists in this change.
13. **Root parent links.** The root itself must not be a link; parent components of a trusted root
    are canonicalized at registration, so a root reached through a symlinked parent is stored as its
    real path.
14. **Hardlinks are not detected.** A hardlink is an ordinary file to `lstat`; if one inside the
    root shares an inode with data outside it, only name/size/mtime metadata is returned. No content
    is read, so no outside file body is exposed by this tool.

## 5. Tests

`tests/workspace-metadata.test.ts` uses temporary directories and covers:

- list/stat success and exact metadata fields; file vs directory kinds; ISO UTC timestamps;
- stable name sort (UTF-16 code-unit order); `limit` bounds and schema bounds;
- absolute, drive, UNC, extended-length, `..`, double/trailing separator, control-character,
  reserved-name, ADS/colon and oversized path/name rejection;
- symlink escape rejection at file/stat/list components, skip behavior for list entries, and no
  outside content in output;
- no content read: a secret file body is written to disk and asserted absent from output; stat has
  no `content`/`hash` fields;
- missing paths, non-directory targets, and fixed error codes without leaking the root path;
- registration of exactly `workspace.list` and `workspace.stat` with `workspace:read`, low risk,
  no approval, enabled, serializable ≤8,192-char schemas, duplicate/invalid-root rejection, and
  output projection whitelisting;
- runtime gating: default composition root has no workspace tools; the zero-permission renderer is
  denied with `MISSING_PERMISSION` and no journal intent; with an explicitly injected
  `workspace:read` grant, execution succeeds through the real executor/journal and a missing path
  fails as `EXECUTION_FAILED`.

## 6. Verification

Run on branch `codex/b4-workspace-metadata` (base `main` @ `11c4550`):

```powershell
npx vitest run tests/workspace-metadata.test.ts
npm run typecheck
npx tsc -p tsconfig.electron.json --noEmit
npm run lint
npm run test:unit
```

Results are recorded in the delivery report. This document does not constitute human acceptance or
a B4 stage opening. No commit, push, merge or PR was performed.

### Recorded results (2026-11-17, Windows)

| Check | Command | Result |
|---|---|---|
| New tests | `npx vitest run tests/workspace-metadata.test.ts` | 1 file / **11 tests passed**, exit 0 |
| Targeted tools | `npx vitest run tests/workspace-metadata.test.ts tests/tool-text-normalize.test.ts tests/tool-registry.test.ts tests/tool-runtime.test.ts` | 4 files / **28 tests passed**, exit 0 |
| Full unit | `npm run test:unit` | **58 files / 1,092 tests passed**, exit 0 |
| Typecheck | `npm run typecheck` | exit 0 |
| Electron typecheck | `npx tsc -p tsconfig.electron.json --noEmit` | exit 0 |
| Lint | `npm run lint` | exit 0 |

This was a source/test/docs change in the working tree only. No packaging, Electron smoke, packaged
build, database migration, remote push, merge or PR was performed. Full Node isolation tests were
not run because the change is limited to an unregistered Main-side read-only module and its unit
test.