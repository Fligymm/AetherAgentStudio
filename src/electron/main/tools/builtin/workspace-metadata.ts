import { Buffer } from 'node:buffer';
import { lstatSync, realpathSync, type Stats } from 'node:fs';
import { lstat, readdir } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { CompletionPort } from '../tool-lifecycle.js';
import type { RegisteredTool, ToolRegistry } from '../tool-registry.js';
import type { TaskSpawner } from '../tool-task-scope.js';

/** Stage 1 policy limit: paths are at most 1 KiB. */
const MAX_RELATIVE_PATH_LENGTH = 1024;
const MAX_SEGMENT_LENGTH = 255;
const MAX_ROOT_LENGTH = 4096;
const DEFAULT_LIST_LIMIT = 100;
const MAX_LIST_LIMIT = 200;
/**
 * The journal rejects results over 16 KiB, so the list result is byte-bounded
 * below that even when the caller asks for the maximum entry count.
 */
const MAX_LIST_OUTPUT_BYTES = 12_000;
const WINDOWS_INVALID_CHARACTER = /[<>"|?*:]/u;
const WINDOWS_RESERVED_NAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu;
const TRAILING_DOT_OR_SPACE = /[. ]$/u;

export type WorkspaceMetadataErrorCode =
  | 'WORKSPACE_ROOT_INVALID'
  | 'WORKSPACE_PATH_INVALID'
  | 'WORKSPACE_LIMIT_INVALID'
  | 'WORKSPACE_ENTRY_NOT_FOUND'
  | 'WORKSPACE_ENTRY_NOT_DIRECTORY'
  | 'WORKSPACE_ENTRY_UNSAFE'
  | 'WORKSPACE_ENTRY_UNAVAILABLE';

/** Fixed reason codes only; never include a path, name or filesystem error. */
export class WorkspaceMetadataError extends Error {
  constructor(readonly code: WorkspaceMetadataErrorCode) {
    super(code);
    this.name = 'WorkspaceMetadataError';
  }
}

export type WorkspaceEntryKind = 'file' | 'directory' | 'other';

export type WorkspaceEntryMetadata = {
  readonly name: string;
  readonly kind: WorkspaceEntryKind;
  readonly size: number;
  readonly modifiedAt: string;
};

export type WorkspaceListOutput = {
  readonly entries: readonly WorkspaceEntryMetadata[];
};

export type WorkspaceStatOutput = WorkspaceEntryMetadata;

/**
 * The only accepted root type. It can be produced by `WorkspaceRoot.open` at
 * registration time; tools never accept a root from invocation input.
 */
const OPEN_ROOTS = new WeakSet<object>();

export class WorkspaceRoot {
  readonly absolutePath: string;

  private constructor(absolutePath: string) {
    this.absolutePath = absolutePath;
    OPEN_ROOTS.add(this);
    Object.freeze(this);
  }

  /** Trusted Main registration boundary: canonicalize and reject an unsafe root. */
  static open(root: unknown): WorkspaceRoot {
    if (typeof root !== 'string' || root.length === 0 || root.length > MAX_ROOT_LENGTH
      || Buffer.byteLength(root, 'utf8') > MAX_ROOT_LENGTH
      || hasControlCharacters(root) || !path.isAbsolute(root)) {
      throw new WorkspaceMetadataError('WORKSPACE_ROOT_INVALID');
    }
    let supplied: Stats;
    try { supplied = lstatSync(root); } catch {
      throw new WorkspaceMetadataError('WORKSPACE_ROOT_INVALID');
    }
    if (!supplied.isDirectory() || supplied.isSymbolicLink()) {
      throw new WorkspaceMetadataError('WORKSPACE_ROOT_INVALID');
    }
    let canonical: string;
    try { canonical = path.resolve(realpathSync.native(root)); } catch {
      throw new WorkspaceMetadataError('WORKSPACE_ROOT_INVALID');
    }
    let canonicalStats: Stats;
    try { canonicalStats = lstatSync(canonical); } catch {
      throw new WorkspaceMetadataError('WORKSPACE_ROOT_INVALID');
    }
    if (!canonicalStats.isDirectory() || canonicalStats.isSymbolicLink()) {
      throw new WorkspaceMetadataError('WORKSPACE_ROOT_INVALID');
    }
    return new WorkspaceRoot(canonical);
  }

  static assert(value: unknown): WorkspaceRoot {
    if (!(value instanceof WorkspaceRoot) || !OPEN_ROOTS.has(value)) {
      throw new WorkspaceMetadataError('WORKSPACE_ROOT_INVALID');
    }
    return value;
  }
}

function hasControlCharacters(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function isUnsafeSegment(segment: string): boolean {
  return segment.length === 0 || segment === '.' || segment === '..'
    || segment.length > MAX_SEGMENT_LENGTH
    || hasControlCharacters(segment)
    || WINDOWS_INVALID_CHARACTER.test(segment)
    || TRAILING_DOT_OR_SPACE.test(segment)
    || WINDOWS_RESERVED_NAME.test(segment);
}

/**
 * Pure relative-path parser. It deliberately rejects Windows and POSIX
 * absolute forms, separators that would create empty segments, `.`/`..`,
 * control characters, ADS/drive colons, reserved device names, trailing dots
 * or spaces, and overlong paths/segments.
 */
export function parseWorkspaceRelativePath(value: unknown): readonly string[] {
  if (typeof value !== 'string' || value.length === 0
    || value.length > MAX_RELATIVE_PATH_LENGTH
    || Buffer.byteLength(value, 'utf8') > MAX_RELATIVE_PATH_LENGTH
    || hasControlCharacters(value)) {
    throw new WorkspaceMetadataError('WORKSPACE_PATH_INVALID');
  }
  if (path.posix.isAbsolute(value) || path.win32.isAbsolute(value)
    || /^[a-zA-Z]:/u.test(value) || /^[\\/]/u.test(value)) {
    throw new WorkspaceMetadataError('WORKSPACE_PATH_INVALID');
  }
  const segments = value.split(/[\\/]/u);
  if (segments.some(isUnsafeSegment)) {
    throw new WorkspaceMetadataError('WORKSPACE_PATH_INVALID');
  }
  return Object.freeze(segments);
}

/** True only when `parseWorkspaceRelativePath` would accept the value. */
export function isValidWorkspaceRelativePath(value: unknown): boolean {
  try {
    parseWorkspaceRelativePath(value);
    return true;
  } catch {
    return false;
  }
}

function parseListLimit(value: unknown): number {
  if (value === undefined) return DEFAULT_LIST_LIMIT;
  if (typeof value !== 'number' || !Number.isInteger(value)
    || value < 1 || value > MAX_LIST_LIMIT) {
    throw new WorkspaceMetadataError('WORKSPACE_LIMIT_INVALID');
  }
  return value;
}

function fileSystemError(error: unknown): WorkspaceMetadataError {
  const code = typeof error === 'object' && error !== null && 'code' in error
    ? (error as NodeJS.ErrnoException).code : undefined;
  if (code === 'ENOENT' || code === 'ENOTDIR') {
    return new WorkspaceMetadataError('WORKSPACE_ENTRY_NOT_FOUND');
  }
  if (code === 'ENAMETOOLONG' || code === 'EINVAL') {
    return new WorkspaceMetadataError('WORKSPACE_PATH_INVALID');
  }
  return new WorkspaceMetadataError('WORKSPACE_ENTRY_UNAVAILABLE');
}

function isWithinRoot(rootPath: string, candidate: string): boolean {
  const relative = path.relative(rootPath, candidate);
  if (relative === '') return true;
  if (path.isAbsolute(relative)) return false;
  return !relative.split(/[\\/]/u).includes('..');
}

function resolveWithinRoot(root: WorkspaceRoot, segments: readonly string[]): string {
  const candidate = path.resolve(root.absolutePath, ...segments);
  if (!isWithinRoot(root.absolutePath, candidate)) {
    throw new WorkspaceMetadataError('WORKSPACE_PATH_INVALID');
  }
  return candidate;
}

interface ResolvedEntry {
  readonly absolutePath: string;
  readonly stats: Stats;
}

/**
 * Walk every component with `lstat` (never following links). Any symlink,
 * junction or other link component fails closed; intermediate components must
 * be directories.
 */
async function resolveExistingEntry(root: WorkspaceRoot, segments: readonly string[],
  expected: 'directory' | 'any'): Promise<ResolvedEntry> {
  const absolutePath = resolveWithinRoot(root, segments);
  let current = root.absolutePath;
  for (let index = 0; index < segments.length; index += 1) {
    current = path.join(current, segments[index] as string);
    let stats: Stats;
    try {
      stats = await lstat(current);
    } catch (error) {
      throw fileSystemError(error);
    }
    if (stats.isSymbolicLink()) {
      throw new WorkspaceMetadataError('WORKSPACE_ENTRY_UNSAFE');
    }
    const last = index === segments.length - 1;
    if (!last && !stats.isDirectory()) {
      throw new WorkspaceMetadataError('WORKSPACE_ENTRY_NOT_DIRECTORY');
    }
    if (last) {
      if (expected === 'directory' && !stats.isDirectory()) {
        throw new WorkspaceMetadataError('WORKSPACE_ENTRY_NOT_DIRECTORY');
      }
      return { absolutePath, stats };
    }
  }
  // Only reachable with an empty segment list, which the parser rejects.
  throw new WorkspaceMetadataError('WORKSPACE_PATH_INVALID');
}

async function resolveDirectory(root: WorkspaceRoot, segments: readonly string[]): Promise<string> {
  if (segments.length > 0) {
    return (await resolveExistingEntry(root, segments, 'directory')).absolutePath;
  }
  let stats: Stats;
  try {
    stats = await lstat(root.absolutePath);
  } catch (error) {
    throw fileSystemError(error);
  }
  if (stats.isSymbolicLink()) {
    throw new WorkspaceMetadataError('WORKSPACE_ENTRY_UNSAFE');
  }
  if (!stats.isDirectory()) {
    throw new WorkspaceMetadataError('WORKSPACE_ENTRY_NOT_DIRECTORY');
  }
  return root.absolutePath;
}

function classify(stats: Stats): WorkspaceEntryKind {
  if (stats.isFile()) return 'file';
  if (stats.isDirectory()) return 'directory';
  return 'other';
}

function metadataFor(name: string, stats: Stats): WorkspaceEntryMetadata {
  return Object.freeze({
    name,
    kind: classify(stats),
    size: Number.isSafeInteger(stats.size) ? stats.size : Number.MAX_SAFE_INTEGER,
    modifiedAt: stats.mtime.toISOString(),
  });
}

/** Names that are unsafe to echo into a model prompt or JSON result are skipped. */
function isSafeEntryName(name: string): boolean {
  return name.length > 0 && name !== '.' && name !== '..'
    && name.length <= MAX_SEGMENT_LENGTH
    && !hasControlCharacters(name)
    && !WINDOWS_INVALID_CHARACTER.test(name)
    && !TRAILING_DOT_OR_SPACE.test(name)
    && !WINDOWS_RESERVED_NAME.test(name);
}

/** Deterministic UTF-16 code-unit order, not locale order. */
function compareByName(left: WorkspaceEntryMetadata, right: WorkspaceEntryMetadata): number {
  if (left.name < right.name) return -1;
  if (left.name > right.name) return 1;
  return 0;
}

function boundEntries(entries: readonly WorkspaceEntryMetadata[],
  limit: number): WorkspaceEntryMetadata[] {
  const bounded: WorkspaceEntryMetadata[] = [];
  for (const entry of entries) {
    if (bounded.length >= limit) break;
    bounded.push(entry);
    if (Buffer.byteLength(JSON.stringify({ entries: bounded }), 'utf8') > MAX_LIST_OUTPUT_BYTES) {
      bounded.pop();
      break;
    }
  }
  return bounded;
}

const relativePathSchema = z.string().min(1).max(MAX_RELATIVE_PATH_LENGTH)
  .refine(isValidWorkspaceRelativePath, 'WORKSPACE_PATH_INVALID');

export const workspaceListInputSchema = z.strictObject({
  path: relativePathSchema.optional(),
  limit: z.number().int().min(1).max(MAX_LIST_LIMIT).optional(),
});

export const workspaceStatInputSchema = z.strictObject({
  path: relativePathSchema,
});

export const workspaceEntryMetadataSchema = z.strictObject({
  name: z.string().min(1).max(MAX_SEGMENT_LENGTH),
  kind: z.enum(['file', 'directory', 'other']),
  size: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  modifiedAt: z.iso.datetime(),
});

export const workspaceListOutputSchema = z.strictObject({
  entries: z.array(workspaceEntryMetadataSchema).max(MAX_LIST_LIMIT),
});

export const workspaceStatOutputSchema = workspaceEntryMetadataSchema;

export type WorkspaceListInput = z.infer<typeof workspaceListInputSchema>;
export type WorkspaceStatInput = z.infer<typeof workspaceStatInputSchema>;

/**
 * Read-only metadata listing under a fixed, already-validated root.
 *
 * Symlink entries are skipped rather than failing the whole listing: a single
 * link inside a directory must not make the directory unlistable, and no link
 * is ever followed or reported. Entries are sorted by UTF-16 code-unit order
 * and the result is bounded by both `limit` and a byte budget for the journal.
 */
export async function listWorkspaceMetadata(rootValue: WorkspaceRoot,
  input: WorkspaceListInput = {}): Promise<WorkspaceListOutput> {
  const root = WorkspaceRoot.assert(rootValue);
  const request: WorkspaceListInput = input ?? {};
  const limit = parseListLimit(request.limit);
  const segments = request.path === undefined ? [] : parseWorkspaceRelativePath(request.path);
  const directory = await resolveDirectory(root, segments);
  let entriesOnDisk;
  try {
    entriesOnDisk = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    throw fileSystemError(error);
  }
  const entries: WorkspaceEntryMetadata[] = [];
  for (const dirent of entriesOnDisk) {
    if (!isSafeEntryName(dirent.name) || dirent.isSymbolicLink()) continue;
    let stats: Stats;
    try {
      stats = await lstat(path.join(directory, dirent.name));
    } catch {
      // The entry changed while listing; omit it instead of surfacing a path.
      continue;
    }
    if (stats.isSymbolicLink()) continue;
    entries.push(metadataFor(dirent.name, stats));
  }
  entries.sort(compareByName);
  return Object.freeze({ entries: Object.freeze(boundEntries(entries, limit)) });
}

/** Read-only metadata for one relative path; no content, hash or link is read. */
export async function statWorkspaceMetadata(rootValue: WorkspaceRoot,
  input: WorkspaceStatInput): Promise<WorkspaceStatOutput> {
  const root = WorkspaceRoot.assert(rootValue);
  const segments = parseWorkspaceRelativePath(input?.path);
  const { stats } = await resolveExistingEntry(root, segments, 'any');
  return metadataFor(segments[segments.length - 1] as string, stats);
}

function projectEntry(output: unknown): WorkspaceEntryMetadata {
  const parsed = workspaceEntryMetadataSchema.parse(output);
  return Object.freeze({
    name: parsed.name,
    kind: parsed.kind,
    size: parsed.size,
    modifiedAt: parsed.modifiedAt,
  });
}

function createWorkspaceListTool(root: WorkspaceRoot): RegisteredTool<
  typeof workspaceListInputSchema, WorkspaceListOutput
> {
  return {
    id: 'workspace.list',
    name: 'List workspace metadata',
    description: 'Lists bounded read-only metadata (name, kind, size, modifiedAt) for a directory under the fixed workspace root. It does not read file content or hashes, never follows symlinks/reparse points, and never writes.',
    inputSchema: workspaceListInputSchema,
    outputSchema: workspaceListOutputSchema,
    projectOutput: (output: unknown): WorkspaceListOutput => {
      const parsed = workspaceListOutputSchema.parse(output);
      return Object.freeze({ entries: Object.freeze(parsed.entries.map(projectEntry)) });
    },
    riskLevel: 'low',
    requiredPermissions: ['workspace:read'],
    requiresApproval: false,
    enabled: true,
    lifecycleReview: {
      tasks: 'One bounded asynchronous metadata read task per invocation; no timers, listeners or handles are retained.',
      owner: 'B4 Stage 1 workspace metadata owner',
      rejection: 'A failed read reports failure without partial output; read-only work needs no rollback.',
      cancellation: 'The cooperative AbortSignal is checked before and after the read; filesystem calls themselves are not preemptible.',
      cleanup: 'The task ends after the lstat/readdir promises settle; no handle or child process survives it.',
      evidence: 'tests/workspace-metadata.test.ts covers success, sort order, limits, traversal, symlink escape, naming bounds and registration.',
    },
    kind: 'async',
    start: (input: WorkspaceListInput, port: CompletionPort, signal: AbortSignal,
      tasks: TaskSpawner): undefined => {
      void tasks.spawn(async () => {
        if (signal.aborted) {
          port.fail();
          port.quiescent();
          return;
        }
        try {
          const output = await listWorkspaceMetadata(root, input);
          if (signal.aborted) port.fail();
          else port.complete(output);
        } catch {
          port.fail();
        }
        port.quiescent();
      });
      return undefined;
    },
  };
}

function createWorkspaceStatTool(root: WorkspaceRoot): RegisteredTool<
  typeof workspaceStatInputSchema, WorkspaceStatOutput
> {
  return {
    id: 'workspace.stat',
    name: 'Stat workspace metadata',
    description: 'Returns bounded read-only metadata (name, kind, size, modifiedAt) for one relative path under the fixed workspace root. It does not read file content or hashes, rejects symlinks/reparse points and escaped paths, and never writes.',
    inputSchema: workspaceStatInputSchema,
    outputSchema: workspaceStatOutputSchema,
    projectOutput: (output: unknown): WorkspaceStatOutput => projectEntry(output),
    riskLevel: 'low',
    requiredPermissions: ['workspace:read'],
    requiresApproval: false,
    enabled: true,
    lifecycleReview: {
      tasks: 'One bounded asynchronous metadata read task per invocation; no timers, listeners or handles are retained.',
      owner: 'B4 Stage 1 workspace metadata owner',
      rejection: 'A failed stat reports failure without partial output; read-only work needs no rollback.',
      cancellation: 'The cooperative AbortSignal is checked before and after the read; filesystem calls themselves are not preemptible.',
      cleanup: 'The task ends after the lstat promises settle; no handle or child process survives it.',
      evidence: 'tests/workspace-metadata.test.ts covers file/directory kinds, missing paths, traversal, symlink escape, control characters and registration.',
    },
    kind: 'async',
    start: (input: WorkspaceStatInput, port: CompletionPort, signal: AbortSignal,
      tasks: TaskSpawner): undefined => {
      void tasks.spawn(async () => {
        if (signal.aborted) {
          port.fail();
          port.quiescent();
          return;
        }
        try {
          const output = await statWorkspaceMetadata(root, input);
          if (signal.aborted) port.fail();
          else port.complete(output);
        } catch {
          port.fail();
        }
        port.quiescent();
      });
      return undefined;
    },
  };
}

/**
 * Explicit opt-in registration only. Production startup, `createToolRuntime`
 * and every IPC/UI path intentionally do not call this function.
 */
export function registerWorkspaceMetadataTools(registry: ToolRegistry,
  options: { readonly root: string }): void {
  const root = WorkspaceRoot.open(options?.root);
  registry.register(createWorkspaceListTool(root));
  registry.register(createWorkspaceStatTool(root));
}