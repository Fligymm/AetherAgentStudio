import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { build } from 'vite';
import type { AetherAPI } from '../src/shared/ipc';

let output: string;
let directory: string;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'aether-preload-test-'));
  await build({
    configFile: resolve('vite.preload.config.ts'),
    logLevel: 'silent',
    build: { outDir: directory, emptyOutDir: false },
  });
  output = await readFile(join(directory, 'preload.cjs'), 'utf8');
}, 30000);

afterAll(async () => {
  // Only remove the temporary directory created by this test.
  if (directory) await rm(directory, { recursive: true, force: true });
});

function execute(payload: unknown, rejected = false) {
  let exposed: AetherAPI | undefined;
  const invoke = rejected ? vi.fn().mockRejectedValue(payload) : vi.fn().mockResolvedValue(payload);
  const expose = vi.fn((name: string, api: AetherAPI) => {
    expect(name).toBe('aether');
    exposed = api;
  });
  const require = vi.fn((id: string) => {
    if (id !== 'electron') throw new Error(`Forbidden sandbox import: ${id}`);
    return { contextBridge: { exposeInMainWorld: expose }, ipcRenderer: { invoke } };
  });
  runInNewContext(output, { require });
  return { api: exposed!, invoke, expose, require };
}

describe('sandbox preload bundle', () => {
  it('runs as a self-contained classic script using only the Electron require', async () => {
    const payload = { name: 'Aether Agent Studio', version: '0.1.0' };
    const { api, invoke, expose, require } = execute(payload);
    expect(Object.keys(api)).toEqual(['getAppInfo']);
    expect(await api.getAppInfo()).toEqual(payload);
    expect(expose).toHaveBeenCalledTimes(1);
    expect(require).toHaveBeenCalledWith('electron');
    expect(require).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledExactlyOnceWith('app:get-info');
  });

  it.each([
    { name: '', version: '0.1.0' },
    { name: 'Aether', version: 1 },
    { name: 'Aether', version: 'x'.repeat(31) },
  ])('rejects malformed main-process replies: %j', async (payload) => {
    await expect(execute(payload).api.getAppInfo()).rejects.toThrow();
  });

  it('propagates IPC rejection instead of returning a fabricated version', async () => {
    await expect(execute(new Error('IPC unavailable'), true).api.getAppInfo()).rejects.toThrow('IPC unavailable');
  });
});
