import { Buffer } from 'node:buffer';
import { lstatSync, mkdirSync, writeFileSync } from 'node:fs';
import { relative, resolve, sep } from 'node:path';
import { z } from 'zod';
import type { ToolRegistry } from '../tool-registry.js';
import { WorkspaceRoot, parseWorkspaceRelativePath } from './workspace-metadata.js';

export const WORKSPACE_WRITE_LIMITS = Object.freeze({ contentBytes: 64 * 1024, pathBytes: 1024 });

export class WorkspaceWriteError extends Error {
  constructor(readonly code:
    'WORKSPACE_PATH_UNSAFE' | 'WORKSPACE_ALREADY_EXISTS' | 'WORKSPACE_PARENT_MISSING'
    | 'WORKSPACE_WRITE_FAILED') {
    super(code);
    this.name = 'WorkspaceWriteError';
  }
}

const relativePathSchema = z.string().min(1).max(1024).refine((value) => {
  try { parseWorkspaceRelativePath(value); return true; } catch { return false; }
}, 'INVALID_WORKSPACE_PATH');

export const workspaceWriteFileInputSchema = z.strictObject({
  path: relativePathSchema,
  content: z.string().refine((value) => Buffer.byteLength(value, 'utf8')
    <= WORKSPACE_WRITE_LIMITS.contentBytes, 'CONTENT_TOO_LARGE'),
  dryRun: z.boolean().optional(),
});
export type WorkspaceWriteFileInput = z.infer<typeof workspaceWriteFileInputSchema>;

export const workspaceWriteFileOutputSchema = z.strictObject({
  path: z.string().min(1).max(1024),
  bytes: z.number().int().min(0).max(WORKSPACE_WRITE_LIMITS.contentBytes),
  created: z.boolean(),
});
export type WorkspaceWriteFileOutput = z.infer<typeof workspaceWriteFileOutputSchema>;

export const workspaceMkdirInputSchema = z.strictObject({
  path: relativePathSchema,
  recursive: z.boolean().optional(),
  dryRun: z.boolean().optional(),
});
export type WorkspaceMkdirInput = z.infer<typeof workspaceMkdirInputSchema>;

export const workspaceMkdirOutputSchema = z.strictObject({
  path: z.string().min(1).max(1024),
  created: z.boolean(),
  recursive: z.boolean(),
});
export type WorkspaceMkdirOutput = z.infer<typeof workspaceMkdirOutputSchema>;

function safeTarget(root: WorkspaceRoot, segments: readonly string[]): {
  absolutePath: string; relativePath: string;
} {
  const absolutePath = resolve(root.absolutePath, ...segments);
  const rel = relative(root.absolutePath, absolutePath);
  if (rel === '' || rel === '..' || rel.startsWith(`..${sep}`) || resolve(root.absolutePath, rel) !== absolutePath) {
    throw new WorkspaceWriteError('WORKSPACE_PATH_UNSAFE');
  }
  return { absolutePath, relativePath: rel.split(sep).join('/') };
}

function assertNoSymlinkComponents(root: WorkspaceRoot, absolutePath: string): void {
  const rel = relative(root.absolutePath, absolutePath);
  if (rel === '' || rel === '..' || rel.startsWith(`..${sep}`)) {
    throw new WorkspaceWriteError('WORKSPACE_PATH_UNSAFE');
  }
  let current = root.absolutePath;
  for (const part of rel.split(sep)) {
    current = resolve(current, part);
    try {
      const stat = lstatSync(current);
      if (stat.isSymbolicLink()) throw new WorkspaceWriteError('WORKSPACE_PATH_UNSAFE');
    } catch (error) {
      if (error instanceof WorkspaceWriteError) throw error;
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw new WorkspaceWriteError('WORKSPACE_PATH_UNSAFE');
    }
  }
}

function parentOf(root: WorkspaceRoot, absolutePath: string): string {
  const parent = resolve(absolutePath, '..');
  const rel = relative(root.absolutePath, parent);
  if (rel === '..' || rel.startsWith(`..${sep}`)) {
    throw new WorkspaceWriteError('WORKSPACE_PATH_UNSAFE');
  }
  return parent;
}

function parentExists(parent: string): boolean {
  try {
    const stat = lstatSync(parent);
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new WorkspaceWriteError('WORKSPACE_PARENT_MISSING');
    }
    return true;
  } catch (error) {
    if (error instanceof WorkspaceWriteError) throw error;
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw new WorkspaceWriteError('WORKSPACE_WRITE_FAILED');
  }
}

export function writeWorkspaceFile(root: WorkspaceRoot,
  input: WorkspaceWriteFileInput): WorkspaceWriteFileOutput {
  const parsed = workspaceWriteFileInputSchema.parse(input);
  const segments = parseWorkspaceRelativePath(parsed.path);
  const { absolutePath, relativePath } = safeTarget(root, segments);
  assertNoSymlinkComponents(root, absolutePath);
  if (!parentExists(parentOf(root, absolutePath))) {
    throw new WorkspaceWriteError('WORKSPACE_PARENT_MISSING');
  }
  const bytes = Buffer.byteLength(parsed.content, 'utf8');
  if (parsed.dryRun === true) return { path: relativePath, bytes, created: false };
  try {
    writeFileSync(absolutePath, parsed.content, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      throw new WorkspaceWriteError('WORKSPACE_ALREADY_EXISTS');
    }
    throw new WorkspaceWriteError('WORKSPACE_WRITE_FAILED');
  }
  return { path: relativePath, bytes, created: true };
}

export function makeWorkspaceDirectory(root: WorkspaceRoot,
  input: WorkspaceMkdirInput): WorkspaceMkdirOutput {
  const parsed = workspaceMkdirInputSchema.parse(input);
  const segments = parseWorkspaceRelativePath(parsed.path);
  const { absolutePath, relativePath } = safeTarget(root, segments);
  assertNoSymlinkComponents(root, absolutePath);
  const recursive = parsed.recursive === true;
  if (!recursive && !parentExists(parentOf(root, absolutePath))) {
    throw new WorkspaceWriteError('WORKSPACE_PARENT_MISSING');
  }
  if (parsed.dryRun === true) return { path: relativePath, created: false, recursive };
  try { lstatSync(absolutePath); throw new WorkspaceWriteError('WORKSPACE_ALREADY_EXISTS'); }
  catch (error) {
    if (error instanceof WorkspaceWriteError) throw error;
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw new WorkspaceWriteError('WORKSPACE_WRITE_FAILED');
    }
  }
  try {
    mkdirSync(absolutePath, { recursive, mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      throw new WorkspaceWriteError('WORKSPACE_ALREADY_EXISTS');
    }
    throw new WorkspaceWriteError('WORKSPACE_WRITE_FAILED');
  }
  return { path: relativePath, created: true, recursive };
}

const lifecycleReview = Object.freeze({
  tasks: 'None outside the synchronous filesystem call; no timers or subprocesses.',
  owner: 'Main tool runtime; fixed WorkspaceRoot token supplied at registration.',
  rejection: 'Rejected calls write or create nothing; dryRun does not touch the filesystem.',
  cancellation: 'Synchronous create-only operation; no partial overwrite path.',
  cleanup: 'None; only a new file or directory is created.',
  evidence: 'Workspace write tests cover create-only, dry-run, path/symlink rejection and size bounds.',
});

export function registerWorkspaceWriteTools(registry: ToolRegistry, options: { root: string }): void {
  const root = WorkspaceRoot.open(options.root);
  registry.register({
    id: 'workspace.write-file',
    name: 'Write workspace file',
    description: 'Creates a new UTF-8 file inside the fixed agent workspace. Never overwrites and never deletes. Requires per-call approval.',
    inputSchema: workspaceWriteFileInputSchema,
    outputSchema: workspaceWriteFileOutputSchema,
    projectOutput: (output: unknown) => workspaceWriteFileOutputSchema.parse(output),
    riskLevel: 'medium', requiredPermissions: ['workspace:write'],
    requiresApproval: true, enabled: true, lifecycleReview,
    approvalPreview: (input: unknown) => { const value = workspaceWriteFileInputSchema.parse(input);
      return { operation: 'write-file', path: value.path,
        bytes: Buffer.byteLength(value.content, 'utf8'), createOnly: true }; },
    kind: 'sync', run: (input: WorkspaceWriteFileInput) => writeWorkspaceFile(root, input),
  });
  registry.register({
    id: 'workspace.mkdir',
    name: 'Create workspace directory',
    description: 'Creates a new directory inside the fixed agent workspace. Never deletes. Requires per-call approval.',
    inputSchema: workspaceMkdirInputSchema,
    outputSchema: workspaceMkdirOutputSchema,
    projectOutput: (output: unknown) => workspaceMkdirOutputSchema.parse(output),
    riskLevel: 'medium', requiredPermissions: ['workspace:write'],
    requiresApproval: true, enabled: true, lifecycleReview,
    approvalPreview: (input: unknown) => { const value = workspaceMkdirInputSchema.parse(input);
      return { operation: 'mkdir', path: value.path, createOnly: true,
        recursive: value.recursive === true }; },
    kind: 'sync', run: (input: WorkspaceMkdirInput) => makeWorkspaceDirectory(root, input),
  });
}
