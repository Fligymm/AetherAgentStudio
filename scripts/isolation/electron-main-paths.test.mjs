import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath, pathToFileURL, URL } from 'node:url';
import process from 'node:process';
import console from 'node:console';
import ts from 'typescript';
import { bindElectronOutputs, prepareElectronLaunch } from './electron-launch-preparation.mjs';

const source = fs.readFileSync(new URL('../../src/electron/main/main.ts', import.meta.url), 'utf8');
// Transpile in memory only. No Electron import, SQLite, fixture, or build output.
const code = ts.transpileModule(source.replaceAll('import.meta.url', '__mainUrl'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const base = path.parse(process.cwd()).root;
const root = path.join(base, 'aas-main-test');
const config = () => ({
  schema: 'aas-electron-isolation/1', runId: 'test',
  repository: path.join(base, 'aas-repository-test'), root,
  mainEntry: path.join(root, 'main/electron/main/main.js'),
  rendererEntry: path.join(root, 'renderer/index.html'),
  preloadEntry: path.join(root, 'preload/preload.cjs'),
  userData: path.join(root, 'userData'), sessionData: path.join(root, 'sessionData'),
});

async function boot(raw, { packaged = false, link = null, missing = null,
  main = config().mainEntry } = {}) {
  const calls = [], paths = {};
  let ready;
  const app = {
    isPackaged: packaged,
    setPath(key, value) { paths[key] = value; calls.push(['setPath', key]); },
    getPath(key) { return paths[key] ?? '/default-profile'; },
    whenReady() { return { then(fn) { ready = fn; } }; },
    on() {}, quit() { calls.push(['quit']); }, getVersion() { return 'test'; },
  };
  class Window {
    constructor(options) { calls.push(['window', options.webPreferences]); this.webContents = { once() {} }; }
    on() {}
    loadURL(value) { calls.push(['url', value]); return Promise.resolve(); }
    loadFile(value) { calls.push(['file', value]); return Promise.resolve(); }
  }
  const files = new Set([config().mainEntry, config().rendererEntry, config().preloadEntry]);
  const mocks = {
    electron: { app, BrowserWindow: Window, ipcMain: { handle() { calls.push(['ipc']); } } },
    zod: { z: { null: () => null, tuple: () => ({}) } },
    'node:path': path,
    'node:url': { fileURLToPath, pathToFileURL },
    'node:fs': {
      lstatSync(file) {
        if (file === missing) throw Object.assign(new Error('fixture missing'), { code: 'ENOENT' });
        return {
        isSymbolicLink: () => file === link,
        isFile: () => files.has(file), isDirectory: () => !files.has(file),
      }; },
      realpathSync: { native: (file) => file },
    },
    '../../shared/ipc.js': {},
    '../../shared/agent-definition.js': { agentDefinitionSchema: {} },
    '../../shared/model-config.js': { publicModelConfigSchema: {} },
    '../../shared/model-provider.js': { modelCredentialResultSchema: {} },
    './ipc/handle-request.js': { createRequestHandler: () => () => {} },
    './ipc/tool-ipc.js': {
      createToolExecuteHandler: () => () => {},
      createToolCancelHandler: () => () => {},
    },
    './startup.js': { runStartup: () => ({ status: 'continue' }) },
    './ipc/trusted-source.js': {},
    './ipc/provider-connection-ipc.js': {
      createProviderConnectionTestHandler: () => () => {},
      createProviderConnectionCancelHandler: () => () => {},
      ProviderConnectionCoordinator: class {},
    },
    './ipc/model-invocation-ipc.js': {
      createModelInvokeHandler: () => () => {},
      createModelInvocationCancelHandler: () => () => {},
      ModelInvocationCoordinator: class {},
    },
    './page-policy.js': { installPagePolicy() {} },
    './database/database-errors.js': { DatabaseError: class extends Error {} },
    './database/database-manager.js': { DatabaseManager: class {
      constructor(userData) { calls.push(['database', path.join(userData, 'data/aether.sqlite')]); }
      async initialize() {}
    } },
    './database/agent-repository.js': { AgentRepository: class {} },
    './database/configuration-repository.js': { ConfigurationRepository: class {} },
    './services/agent-service.js': { AgentService: class {} },
    './services/configuration-service.js': { ConfigurationService: class {} },
    './services/credential-service.js': { CredentialService: class {} },
    './services/provider-connection-service.js': { ProviderConnectionService: class {} },
    './services/model-invocation-service.js': { ModelInvocationService: class {} },
    './providers/provider-adapters.js': { createProviderMap: () => new Map() },
    './providers/http-transport.js': { NodeHttpTransport: class {} },
    './providers/electron-credential-store.js': { createElectronCredentialStore: () => ({}) },
    './tools/policy-catalog.js': { policyReferenceExists: () => true },
    './tools/runtime.js': {
      createToolRuntime: () => ({
        recover: () => ({ status: 'NO_OPEN_INTENTS' }),
        catalog: () => [],
        execute: async () => ({ status: 'invalid', requestId: '00000000-0000-4000-8000-000000000000' }),
      }),
    },
  };
  try {
    vm.runInNewContext(code, {
      exports: {}, __mainUrl: pathToFileURL(main).href,
      process: { platform: process.platform, env: raw === undefined ? {} : { AAS_ELECTRON_ISOLATION: raw } },
      console, require(name) {
        assert.ok(Object.hasOwn(mocks, name), `unexpected import ${name}`);
        return mocks[name];
      },
    });
    if (ready) await ready();
    return { calls, paths };
  } catch (error) { return { calls, error }; }
}

test('unpackaged isolated Main uses explicit files and sets profiles before startup', async () => {
  const c = config(), result = await boot(JSON.stringify(c));
  assert.equal(result.error, undefined);
  assert.deepEqual(result.paths, { userData: c.userData, sessionData: c.sessionData });
  assert.deepEqual(result.calls.slice(0, 3).map((item) => item[0]), ['setPath', 'setPath', 'ipc']);
  assert.equal(result.calls.find((item) => item[0] === 'file')[1], c.rendererEntry);
  assert.equal(result.calls.find((item) => item[0] === 'window')[1].preload, c.preloadEntry);
  assert.equal(result.calls.find((item) => item[0] === 'database')[1],
    path.join(c.userData, 'data/aether.sqlite'));
  assert.equal(result.calls.some((item) => item[0] === 'url'), false);
});

test('ordinary development and packaged loading remain unchanged', async () => {
  const development = await boot(undefined);
  assert.equal(development.calls.find((item) => item[0] === 'url')[1], 'http://127.0.0.1:5173/');
  const packaged = await boot(undefined, { packaged: true });
  assert.equal(packaged.calls.some((item) => item[0] === 'file'), true);
  assert.deepEqual(packaged.paths, {});
});

test('invalid explicit configuration never falls back or starts IPC/database/window', async () => {
  const c = config();
  for (const raw of ['', '{', 'null', '[]', JSON.stringify({ ...c, extra: true }),
    JSON.stringify({ ...c, rendererEntry: path.join(c.repository, 'dist/renderer/index.html') }),
    JSON.stringify({ ...c, sessionData: c.userData }),
    JSON.stringify({ ...c, root: c.repository }),
    JSON.stringify({ ...c, runId: '../escape' })]) {
    const result = await boot(raw);
    assert.equal(result.error?.message, 'INVALID_ELECTRON_ISOLATION_CONFIGURATION');
    assert.deepEqual(result.calls, []);
  }
});

test('entry identity mismatch, missing file and linked profile refuse startup', async () => {
  for (const options of [{ main: path.join(root, 'other.js') }, { link: config().userData },
    { missing: config().rendererEntry }]) {
    const result = await boot(JSON.stringify(config()), options);
    assert.equal(result.error?.message, 'INVALID_ELECTRON_ISOLATION_CONFIGURATION');
    assert.deepEqual(result.calls, []);
  }
});

test('parent-generated output-bound configuration is accepted by Main', async () => {
  const c = config();
  const directories = Object.fromEntries(['renderer', 'main', 'preload', 'profile',
    'userData', 'sessionData', 'database', 'logs', 'rawEvidence', 'reports', 'buildCache']
    .map((role) => [role, path.join(root, role)]));
  const prepared = {
    layout: { root, repository: c.repository, directories },
    manifest: { payload: { runId: c.runId }, integrity: { digest: 'a'.repeat(64) } },
    configurations: { expectedOutputs: { mainFiles: [c.mainEntry] } },
  };
  const deps = {
    recheck() {}, ownership() {},
    inventory(directory) {
      const entries = { main: 'electron/main/main.js', renderer: 'index.html', preload: 'preload.cjs' };
      const file = entries[path.basename(directory)];
      return [{ path: file, type: 'file', size: 1, sha256: 'b'.repeat(64) }];
    },
  };
  const binding = bindElectronOutputs(prepared, deps);
  const launch = prepareElectronLaunch(prepared, binding, deps);
  const result = await boot(launch.environmentPatch.AAS_ELECTRON_ISOLATION);
  assert.equal(result.error, undefined);
  assert.equal(result.calls.find((item) => item[0] === 'file')[1], c.rendererEntry);
  assert.equal(result.calls.find((item) => item[0] === 'window')[1].preload, c.preloadEntry);
});
