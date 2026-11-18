import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  WORKSPACE_WRITE_LIMITS, WorkspaceWriteError, makeWorkspaceDirectory,
  registerWorkspaceWriteTools, writeWorkspaceFile,
} from '../src/electron/main/tools/builtin/workspace-write';
import { WorkspaceRoot } from '../src/electron/main/tools/builtin/workspace-metadata';
import { ToolRegistry } from '../src/electron/main/tools/tool-registry';

let directory: string;
let root: WorkspaceRoot;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'aether-workspace-write-'));
  await mkdir(join(directory, 'docs'));
  root = WorkspaceRoot.open(directory);
});
afterEach(async () => { await rm(directory, { recursive: true, force: true }); });

describe('workspace write tools', () => {
  it('creates a file only when absent and returns bounded metadata', async () => {
    const result = writeWorkspaceFile(root, { path: 'docs/note.txt', content: 'hello' });
    expect(result).toEqual({ path: 'docs/note.txt', bytes: 5, created: true });
    expect(await readFile(join(directory, 'docs/note.txt'), 'utf8')).toBe('hello');
    expect(() => writeWorkspaceFile(root, { path: 'docs/note.txt', content: 'x' }))
      .toThrow(new WorkspaceWriteError('WORKSPACE_ALREADY_EXISTS'));
    expect(await readFile(join(directory, 'docs/note.txt'), 'utf8')).toBe('hello');
  });

  it('supports dry-run without touching the filesystem', async () => {
    expect(writeWorkspaceFile(root, { path: 'docs/new.txt', content: 'abc', dryRun: true }))
      .toEqual({ path: 'docs/new.txt', bytes: 3, created: false });
    await expect(readFile(join(directory, 'docs/new.txt'))).rejects.toThrow();
    expect(makeWorkspaceDirectory(root, { path: 'newdir', dryRun: true }))
      .toEqual({ path: 'newdir', created: false, recursive: false });
  });

  it('rejects traversal, absolute paths, symlink components and missing parents', async () => {
    expect(() => writeWorkspaceFile(root, { path: '../escape.txt', content: 'x' }))
      .toThrow();
    expect(() => writeWorkspaceFile(root, { path: 'C:\\escape.txt', content: 'x' }))
      .toThrow();
    await symlink(join(directory, 'docs'), join(directory, 'link'), 'junction');
    expect(() => writeWorkspaceFile(root, { path: 'link/escape.txt', content: 'x' }))
      .toThrow(new WorkspaceWriteError('WORKSPACE_PATH_UNSAFE'));
    expect(() => writeWorkspaceFile(root, { path: 'missing/note.txt', content: 'x' }))
      .toThrow(new WorkspaceWriteError('WORKSPACE_PARENT_MISSING'));
  });

  it('enforces the 64 KiB content bound', () => {
    expect(() => writeWorkspaceFile(root, {
      path: 'docs/big.txt', content: 'x'.repeat(WORKSPACE_WRITE_LIMITS.contentBytes + 1),
    })).toThrow();
  });

  it('creates directories with explicit recursive semantics', () => {
    expect(makeWorkspaceDirectory(root, { path: 'a/b', recursive: true }))
      .toEqual({ path: 'a/b', created: true, recursive: true });
    expect(() => makeWorkspaceDirectory(root, { path: 'a/b', recursive: true }))
      .toThrow(new WorkspaceWriteError('WORKSPACE_ALREADY_EXISTS'));
    expect(() => makeWorkspaceDirectory(root, { path: 'c/d' }))
      .toThrow(new WorkspaceWriteError('WORKSPACE_PARENT_MISSING'));
  });

  it('registers both tools as medium risk, approval-required and workspace:write gated', () => {
    const registry = new ToolRegistry();
    registerWorkspaceWriteTools(registry, { root: directory });
    const tools = registry.list();
    expect(tools.map((tool) => tool.id)).toEqual(['workspace.write-file', 'workspace.mkdir']);
    for (const tool of tools) {
      expect(tool).toMatchObject({ riskLevel: 'medium', requiresApproval: true,
        requiredPermissions: ['workspace:write'], enabled: true });
    }
  });

  it('does not allow overwriting through a symlink target', async () => {
    await writeFile(join(directory, 'docs', 'existing.txt'), 'keep');
    await symlink(join(directory, 'docs', 'existing.txt'), join(directory, 'docs', 'link.txt'));
    expect(() => writeWorkspaceFile(root, { path: 'docs/link.txt', content: 'x' }))
      .toThrow(new WorkspaceWriteError('WORKSPACE_PATH_UNSAFE'));
  });
});