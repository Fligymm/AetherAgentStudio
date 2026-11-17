import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { lstat, mkdir, mkdtemp, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { DatabaseManager } from '../src/electron/main/database/database-manager';
import {
  isValidWorkspaceRelativePath,
  listWorkspaceMetadata,
  parseWorkspaceRelativePath,
  registerWorkspaceMetadataTools,
  statWorkspaceMetadata,
  WorkspaceMetadataError,
  WorkspaceRoot,
  workspaceListInputSchema,
  workspaceStatInputSchema,
} from '../src/electron/main/tools/builtin/workspace-metadata';
import { createToolRuntime } from '../src/electron/main/tools/runtime';
import { ToolRegistry, ToolRegistryError } from '../src/electron/main/tools/tool-registry';
import { ContextAuthority } from '../src/electron/main/tools/trusted-context';

let directory: string;
let root: WorkspaceRoot;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'aether-workspace-metadata-'));
  root = WorkspaceRoot.open(directory);
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

async function rejectWithCode(action: () => Promise<unknown>, code: string): Promise<void> {
  await expect(action()).rejects.toMatchObject({ code });
}

function parseCode(value: unknown): string | undefined {
  try {
    parseWorkspaceRelativePath(value);
    return undefined;
  } catch (error) {
    return (error as WorkspaceMetadataError).code;
  }
}

async function createDirectoryLink(target: string, link: string): Promise<boolean> {
  try {
    await symlink(target, link, process.platform === 'win32' ? 'junction' : 'dir');
    return true;
  } catch {
    return false;
  }
}

describe('workspace metadata helpers', () => {
  it('lists deterministic metadata, keeps directories and files distinct, and never reads content', async () => {
    const secret = 'TOPSECRET-CONTENT-MUST-NOT-APPEAR';
    await writeFile(join(directory, 'beta.txt'), 'B');
    await writeFile(join(directory, 'alpha.txt'), 'A');
    await writeFile(join(directory, 'secret.txt'), secret);
    await mkdir(join(directory, 'nested'));
    await writeFile(join(directory, 'nested', 'child.txt'), 'child');

    const listed = await listWorkspaceMetadata(root, {});
    expect(listed.entries.map((entry) => entry.name))
      .toEqual(['alpha.txt', 'beta.txt', 'nested', 'secret.txt']);
    expect(listed.entries.map((entry) => entry.kind))
      .toEqual(['file', 'file', 'directory', 'file']);
    expect(JSON.stringify(listed)).not.toContain(secret);

    const fileStat = await statWorkspaceMetadata(root, { path: 'alpha.txt' });
    expect(Object.keys(fileStat).sort()).toEqual(['kind', 'modifiedAt', 'name', 'size']);
    expect(fileStat).toMatchObject({ name: 'alpha.txt', kind: 'file', size: 1 });
    expect(fileStat.modifiedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u);
    expect(new Date(fileStat.modifiedAt).toISOString()).toBe(fileStat.modifiedAt);
    expect(JSON.stringify(fileStat)).not.toContain(secret);
    expect('content' in fileStat).toBe(false);
    expect('hash' in fileStat).toBe(false);

    const directoryStat = await statWorkspaceMetadata(root, { path: 'nested' });
    expect(directoryStat).toMatchObject({ name: 'nested', kind: 'directory' });
    const nested = await listWorkspaceMetadata(root, { path: 'nested' });
    expect(nested.entries.map((entry) => entry.name)).toEqual(['child.txt']);
  });

  it('sorts by name, applies the limit as an upper bound, and rejects invalid limits', async () => {
    for (const name of ['e.txt', 'c.txt', 'a.txt', 'd.txt', 'b.txt']) {
      await writeFile(join(directory, name), name);
    }

    expect((await listWorkspaceMetadata(root, { limit: 2 })).entries.map((entry) => entry.name))
      .toEqual(['a.txt', 'b.txt']);
    expect((await listWorkspaceMetadata(root, { limit: 1 })).entries.map((entry) => entry.name))
      .toEqual(['a.txt']);
    expect((await listWorkspaceMetadata(root, { limit: 200 })).entries).toHaveLength(5);
    expect((await listWorkspaceMetadata(root, {})).entries).toHaveLength(5);

    await rejectWithCode(() => listWorkspaceMetadata(root, { limit: 0 }), 'WORKSPACE_LIMIT_INVALID');
    await rejectWithCode(() => listWorkspaceMetadata(root, { limit: 201 }), 'WORKSPACE_LIMIT_INVALID');
    await rejectWithCode(() => listWorkspaceMetadata(root, { limit: 1.5 }), 'WORKSPACE_LIMIT_INVALID');
    expect(workspaceListInputSchema.safeParse({ limit: 200 }).success).toBe(true);
    expect(workspaceListInputSchema.safeParse({ limit: 0 }).success).toBe(false);
    expect(workspaceListInputSchema.safeParse({ limit: 201 }).success).toBe(false);
  });

  it('rejects absolute, drive, UNC, traversal, control and overlong paths', () => {
    const valid = ['a', 'a/b.txt', 'nested/child.txt', 'café notes.txt', 'a'.repeat(255)];
    for (const value of valid) {
      expect(parseCode(value), value.slice(0, 40)).toBeUndefined();
      expect(isValidWorkspaceRelativePath(value)).toBe(true);
    }

    const invalid = [
      '', '..', '../outside', 'a/../../outside', './a', 'a//b', 'a/', 'a\\',
      '/etc/passwd', '\\\\server\\share', '//server/share', 'C:\\Windows', 'C:relative',
      '\\\\?\\C:\\Windows', 'a\u0000b', 'a\nb', 'a\tb', 'a\u007fb',
      'CON', 'con.txt', 'PRN', 'a:b', 'stream.txt:ads', 'a.', 'a ', 'a'.repeat(256),
      'a/'.repeat(600) + 'x',
    ];
    for (const value of invalid) {
      expect(parseCode(value), JSON.stringify(value.slice(0, 40))).toBe('WORKSPACE_PATH_INVALID');
      expect(isValidWorkspaceRelativePath(value)).toBe(false);
    }

    expect(workspaceStatInputSchema.safeParse({ path: 'a/b.txt' }).success).toBe(true);
    expect(workspaceStatInputSchema.safeParse({ path: '/etc/passwd' }).success).toBe(false);
    expect(workspaceStatInputSchema.safeParse({ path: 'a/../b' }).success).toBe(false);
    expect(workspaceStatInputSchema.safeParse({ path: 'a\u0000b' }).success).toBe(false);
    expect(workspaceStatInputSchema.safeParse({ path: 'a'.repeat(256) }).success).toBe(false);
    expect(workspaceStatInputSchema.safeParse({}).success).toBe(false);
    expect(workspaceStatInputSchema.safeParse({ path: 'a.txt', extra: true }).success).toBe(false);
    expect(workspaceListInputSchema.safeParse({ path: 'nested', limit: 5 }).success).toBe(true);
    expect(workspaceListInputSchema.safeParse({ path: '../nested' }).success).toBe(false);
    expect(workspaceListInputSchema.safeParse({ path: 'nested', extra: true }).success).toBe(false);
  });

  it('rejects a link at any component and skips link entries while listing', async (context) => {
    const outsideDirectory = await mkdtemp(join(tmpdir(), 'aether-workspace-outside-'));
    let link: string | undefined;
    try {
      const outsideSecret = 'OUTSIDE-SECRET-MUST-NOT-APPEAR';
      await writeFile(join(outsideDirectory, 'outside-secret.txt'), outsideSecret);
      link = join(directory, 'escape');
      if (!await createDirectoryLink(outsideDirectory, link)) {
        // Creating links needs privileges on some Windows configurations.
        context.skip();
        return;
      }
      await mkdir(join(directory, 'real-dir'));

      const listed = await listWorkspaceMetadata(root, {});
      expect(listed.entries.map((entry) => entry.name)).toEqual(['real-dir']);
      expect(JSON.stringify(listed)).not.toContain(outsideSecret);

      await rejectWithCode(() => statWorkspaceMetadata(root, { path: 'escape' }),
        'WORKSPACE_ENTRY_UNSAFE');
      await rejectWithCode(() => statWorkspaceMetadata(root, { path: 'escape/outside-secret.txt' }),
        'WORKSPACE_ENTRY_UNSAFE');
      await rejectWithCode(() => listWorkspaceMetadata(root, { path: 'escape' }),
        'WORKSPACE_ENTRY_UNSAFE');

      const insideLink = join(directory, 'inside-link');
      if (await createDirectoryLink(join(directory, 'real-dir'), insideLink)) {
        await rejectWithCode(() => statWorkspaceMetadata(root, { path: 'inside-link' }),
          'WORKSPACE_ENTRY_UNSAFE');
        await unlink(insideLink).catch(() => undefined);
      }
    } finally {
      if (link) await unlink(link).catch(() => undefined);
      await rm(outsideDirectory, { recursive: true, force: true });
    }
  });

  it('reports missing paths and non-directory list targets without leaking paths', async () => {
    await writeFile(join(directory, 'file.txt'), 'x');
    await rejectWithCode(() => listWorkspaceMetadata(root, { path: 'missing' }),
      'WORKSPACE_ENTRY_NOT_FOUND');
    await rejectWithCode(() => statWorkspaceMetadata(root, { path: 'missing' }),
      'WORKSPACE_ENTRY_NOT_FOUND');
    await rejectWithCode(() => listWorkspaceMetadata(root, { path: 'file.txt' }),
      'WORKSPACE_ENTRY_NOT_DIRECTORY');
    await rejectWithCode(() => statWorkspaceMetadata(root, { path: 'file.txt/child' }),
      'WORKSPACE_ENTRY_NOT_DIRECTORY');
    await rejectWithCode(async () => statWorkspaceMetadata(root, { path: undefined as never }),
      'WORKSPACE_PATH_INVALID');

    try {
      await statWorkspaceMetadata(root, { path: 'missing' });
    } catch (error) {
      expect(error).toBeInstanceOf(WorkspaceMetadataError);
      expect((error as Error).message).toBe('WORKSPACE_ENTRY_NOT_FOUND');
      expect((error as Error).message).not.toContain(directory);
    }
  });

  it('validates the fixed root and refuses arbitrary root values', async () => {
    const file = join(directory, 'root-file.txt');
    await writeFile(file, 'x');
    for (const invalid of ['relative', '', undefined, null, 42, file,
      join(directory, 'missing'), join(directory, 'a\u0000b')]) {
      expect(() => WorkspaceRoot.open(invalid)).toThrow(WorkspaceMetadataError);
      try {
        WorkspaceRoot.open(invalid);
      } catch (error) {
        expect((error as WorkspaceMetadataError).code).toBe('WORKSPACE_ROOT_INVALID');
      }
    }
    expect(() => WorkspaceRoot.assert({ absolutePath: directory }))
      .toThrow(WorkspaceMetadataError);
    expect(() => WorkspaceRoot.assert(directory)).toThrow(WorkspaceMetadataError);
    const opened = WorkspaceRoot.open(directory);
    expect(isAbsolute(opened.absolutePath)).toBe(true);
    expect((await lstat(opened.absolutePath)).isDirectory()).toBe(true);
    expect(WorkspaceRoot.open(opened.absolutePath).absolutePath).toBe(opened.absolutePath);
  });
});

describe('workspace metadata registration', () => {
  it('registers exactly two explicitly gated low-risk read-only tools', () => {
    const registry = new ToolRegistry();
    registerWorkspaceMetadataTools(registry, { root: directory });

    const metadata = registry.list();
    expect(metadata.map((tool) => tool.id)).toEqual(['workspace.list', 'workspace.stat']);
    for (const tool of metadata) {
      expect(tool).toMatchObject({
        riskLevel: 'low',
        requiredPermissions: ['workspace:read'],
        requiresApproval: false,
        enabled: true,
      });
      expect(JSON.stringify(z.toJSONSchema(tool.inputSchema)).length).toBeLessThanOrEqual(8192);
      expect(JSON.stringify(z.toJSONSchema(tool.outputSchema)).length).toBeLessThanOrEqual(8192);
    }

    expect(workspaceListInputSchema.safeParse({ path: 'nested', limit: 20 }).success).toBe(true);
    expect(workspaceStatInputSchema.safeParse({ path: 'alpha.txt' }).success).toBe(true);
    expect(registry.get('workspace.list').inputSchema.safeParse({ path: '../x' }).success)
      .toBe(false);
    expect(registry.get('workspace.stat').inputSchema.safeParse({ path: 'C:\\x' }).success)
      .toBe(false);

    const projected = registry.get('workspace.stat').projectOutput({
      name: 'alpha.txt', kind: 'file', size: 1,
      modifiedAt: '2026-01-01T00:00:00.000Z',
    });
    expect(projected).toEqual({
      name: 'alpha.txt', kind: 'file', size: 1,
      modifiedAt: '2026-01-01T00:00:00.000Z',
    });
    expect(() => registry.get('workspace.stat').projectOutput({
      name: 'alpha.txt', kind: 'file', size: 1,
      modifiedAt: '2026-01-01T00:00:00.000Z', content: 'secret',
    })).toThrow();

    try {
      registerWorkspaceMetadataTools(registry, { root: directory });
      throw new Error('expected duplicate registration to fail');
    } catch (error) {
      expect(error).toBeInstanceOf(ToolRegistryError);
      expect((error as ToolRegistryError).code).toBe('DUPLICATE_TOOL');
    }
  });

  it('rejects an invalid fixed root before registering anything', async () => {
    const file = join(directory, 'not-a-root.txt');
    await writeFile(file, 'x');
    for (const invalid of ['relative', file, join(directory, 'missing')]) {
      const registry = new ToolRegistry();
      try {
        registerWorkspaceMetadataTools(registry, { root: invalid });
        throw new Error('expected root rejection');
      } catch (error) {
        expect((error as WorkspaceMetadataError).code).toBe('WORKSPACE_ROOT_INVALID');
      }
      expect(registry.list()).toEqual([]);
    }
  });
});

describe('workspace metadata runtime gating', () => {
  let databaseDirectory: string;
  let manager: DatabaseManager;

  beforeEach(async () => {
    databaseDirectory = await mkdtemp(join(tmpdir(), 'aether-workspace-metadata-db-'));
    manager = new DatabaseManager(databaseDirectory);
    await manager.initialize();
  });

  afterEach(async () => {
    manager.close();
    await rm(databaseDirectory, { recursive: true, force: true });
  });

  it('is not registered by the default production composition root', () => {
    const runtime = createToolRuntime(manager, { builtins: true });
    expect(runtime.catalog().map((tool) => tool.id)).toEqual(['text.normalize']);
  });

  it('denies the zero-permission renderer without creating a journal intent', async () => {
    const runtime = createToolRuntime(manager);
    registerWorkspaceMetadataTools(runtime.registry, { root: directory });
    await writeFile(join(directory, 'alpha.txt'), 'A');

    const requestId = randomUUID();
    expect(await runtime.execute({ toolId: 'workspace.list', input: {}, requestId }))
      .toMatchObject({ status: 'denied', reason: 'MISSING_PERMISSION',
        externalOutcome: 'not_started' });
    expect(runtime.journal.find(requestId)).toBeUndefined();
  });

  it('executes through the executor when Main explicitly grants workspace:read', async () => {
    const authority = new ContextAuthority((session) => session === 'renderer'
      ? { subjectId: 'renderer', permissions: ['workspace:read'],
        approvalTools: [], approvalRisks: [] }
      : undefined);
    const runtime = createToolRuntime(manager, { authority });
    registerWorkspaceMetadataTools(runtime.registry, { root: directory });
    await writeFile(join(directory, 'alpha.txt'), 'A');

    const requestId = randomUUID();
    const result = await runtime.execute({
      toolId: 'workspace.stat', input: { path: 'alpha.txt' }, requestId,
    });
    expect(result).toMatchObject({ status: 'succeeded', requestId,
      data: { name: 'alpha.txt', kind: 'file', size: 1 } });
    expect(runtime.journal.find(requestId)).toMatchObject({ state: 'committed' });

    const listId = randomUUID();
    expect(await runtime.execute({
      toolId: 'workspace.list', input: { limit: 5 }, requestId: listId,
    })).toMatchObject({ status: 'succeeded', requestId: listId,
      data: { entries: [{ name: 'alpha.txt', kind: 'file', size: 1 }] } });
    expect(runtime.journal.find(listId)).toMatchObject({ state: 'committed' });

    const missingId = randomUUID();
    expect(await runtime.execute({
      toolId: 'workspace.stat', input: { path: 'missing.txt' }, requestId: missingId,
    })).toMatchObject({ status: 'failed', reason: 'EXECUTION_FAILED' });
    expect(runtime.journal.find(missingId)).toMatchObject({ state: 'failed' });
  });
});