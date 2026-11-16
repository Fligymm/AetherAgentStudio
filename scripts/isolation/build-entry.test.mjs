import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import process from 'node:process';
import {
  validateOptions, readIsolationOptions, prepareIsolationBuild, runIsolationBuild,
  executeIsolationBuild, assertViteResolved, configurationBinding,
} from './build-entry.mjs';
import { absolute, within } from './infrastructure.mjs';

// Pure phase tests: no fixture writes, compiler imports, Git or PowerShell calls.
const base = path.parse(process.cwd()).root;
const options = () => ({
  schema: 'aas-isolated-build/1', mode: 'production',
  root: path.join(base, 'aas-f1-pure-run'), runId: 'pure-test', exclusiveParent: true,
  baseline: { protected: [{ path: 'PAGE_SECURITY.diff', sha256: 'a'.repeat(64) }] },
});

function fixture(failure) {
  const calls = [];
  let writes = 0;
  const root = options().root;
  const repository = path.join(base, 'aas-f1-repository');
  const directories = Object.fromEntries(['renderer', 'main', 'preload', 'buildCache']
    .map((role) => [role, path.join(root, role)]));
  const plan = { root, repository, directories };
  const vite = (role) => ({
    root: repository, mode: 'production', base: './', envDir: root,
    cacheDir: directories.buildCache, configLoader: 'runner',
    configFile: path.join(repository, role === 'renderer' ? 'vite.config.ts' : 'vite.preload.config.ts'),
    build: { outDir: directories[role], emptyOutDir: false, write: true },
    plugins: [{ name: 'fixture-plugin' }], resolve: {}, css: {},
  });
  const configurations = {
    main: { fileNames: ['fixture.ts'], options: { outDir: directories.main,
      rootDir: path.join(repository, 'src'), incremental: false, composite: false } },
    renderer: vite('renderer'), preload: vite('preload'), inputs: ['fixture.ts'],
    expectedOutputs: { mainFiles: [] },
  };
  function phase(name, result) {
    return (...args) => {
      calls.push(name);
      if (failure === name) throw new Error(name);
      return typeof result === 'function' ? result(...args) : result;
    };
  }
  const deps = {
    planLayout: phase('layout', (input) => {
      absolute(input.root);
      if (within(repository, input.root)) throw new Error('repository overlap');
      return plan;
    }),
    workspacePreflight: phase('workspace'),
    configure: phase('configure', configurations),
    createManifest: phase('manifest', {}),
    claim: phase('claim', plan),
    resolveSessions: phase('resolve', {
      renderer: { config: configurations.renderer },
      preload: { config: configurations.preload },
    }),
    tools: phase('tools', {}), environment: phase('environment', {}),
    bind: phase('manifest-check', {}),
    finalize: phase('initialize', () => { writes++; return { layout: plan, manifest: {} }; }),
    admit: phase('admit'),
  };
  return { calls, configurations, plan, deps, writes: () => writes };
}

for (const [label, phase] of [
  ['workspace preflight', 'workspace'], ['invalid isolation path', 'layout'],
  ['Manifest integrity', 'manifest-check'], ['protected file validation', 'workspace'],
  ['post-initialization admission', 'admit'],
]) {
  test(`${label} failure prevents executor invocation`, async () => {
    const f = fixture(phase);
    let executed = 0;
    await assert.rejects(runIsolationBuild(options(), {
      prepare: (input) => prepareIsolationBuild(input, f.deps),
      verify: () => {}, execute: () => { executed++; },
    }));
    assert.equal(executed, 0);
    if (phase !== 'admit') assert.equal(f.writes(), 0);
  });
}

test('actual invalid path validation blocks executor without filesystem access', async () => {
  let calls = 0;
  await assert.rejects(runIsolationBuild({ ...options(), root: 'relative' }, {
    prepare: () => { calls++; }, execute: () => { calls++; },
  }));
  assert.equal(calls, 0);
});

test('overlapping output selection is rejected before initialization/execution', async () => {
  const f = fixture();
  f.configurations.preload.build.outDir = f.configurations.renderer.build.outDir;
  let executed = 0;
  await assert.rejects(runIsolationBuild(options(), {
    prepare: (input) => prepareIsolationBuild(input, f.deps),
    execute: () => { executed++; },
  }), /VITE_INLINE_CONFIGURATION_ESCAPE/u);
  assert.equal(executed, 0);
  assert.equal(f.writes(), 0);
});

test('all preconditions permit only the injected callback, not a real build', async () => {
  const f = fixture();
  let executed = 0;
  await runIsolationBuild(options(), {
    prepare: (input) => prepareIsolationBuild(input, f.deps),
    verify: () => { f.calls.push('verify'); },
    execute: (prepared) => {
      executed++;
      assert.equal(prepared.configurations, f.configurations);
      f.calls.push('execute');
    },
  });
  assert.equal(executed, 1);
  assert.deepEqual(f.calls, ['layout', 'workspace', 'configure', 'manifest',
    'claim', 'resolve', 'tools', 'environment', 'manifest-check', 'initialize', 'admit', 'verify', 'execute']);
});

test('final Manifest check failure blocks execution', async () => {
  let executed = 0;
  await assert.rejects(runIsolationBuild(options(), {
    prepare: () => ({}), verify: () => { throw new Error('MANIFEST_INTEGRITY'); },
    execute: () => { executed++; },
  }), /FAILED/u);
  assert.equal(executed, 0);
});

test('explicit config and production mode are mandatory', () => {
  assert.throws(() => readIsolationOptions([]), /EXPLICIT/u);
  for (const patch of [{ mode: 'development' }, { exclusiveParent: 'not-proof' }, { baseline: {} },
    { runId: '../escape' }, { unknown: true }])
    assert.throws(() => validateOptions({ ...options(), ...patch }));
});

test('Vite final configuration rejects output and cleanup overrides', () => {
  const f = fixture();
  const inline = f.configurations.renderer;
  assertViteResolved(inline, inline, f.plan);
  for (const changes of [{ outDir: path.join(base, 'dist') }, { emptyOutDir: true },
    { rolldownOptions: { output: { dir: path.join(base, 'outside') } } },
    { rolldownOptions: { output: { entryFileNames: '../outside.js' } } }]) {
    assert.throws(() => assertViteResolved(
      { ...inline, build: { ...inline.build, ...changes } }, inline, f.plan));
  }
});

test('resolved Vite env loading is disabled or confined to the isolated root', () => {
  const f = fixture();
  const inline = f.configurations.renderer;
  assert.doesNotThrow(() => assertViteResolved({ ...inline, envDir: false }, inline, f.plan));
  assert.throws(() => assertViteResolved({
    ...inline, envDir: path.join(base, 'outside-env'),
  }, inline, f.plan), /VITE_RESOLVED/u);
});

test('configuration binding changes when actual compiler/Vite options change', () => {
  const f = fixture();
  const before = JSON.stringify(configurationBinding(f.configurations));
  f.configurations.main.options.target = 99;
  assert.notEqual(JSON.stringify(configurationBinding(f.configurations)), before);
});

test('executor refuses before fake emit when lifecycle publication fails', async () => {
  const f = fixture();
  const order = [];
  const fakeTs = {
    version: 'test-ts',
    DiagnosticCategory: { Error: 1 },
    createCompilerHost(opts) {
      assert.equal(opts, f.configurations.main.options);
      return { writeFile() { assert.fail('unexpected write'); } };
    },
    createProgram(files, opts) {
      assert.equal(files, f.configurations.main.fileNames);
      assert.equal(opts, f.configurations.main.options);
      return { emit() { order.push('emit'); return { emitSkipped: false, diagnostics: [] }; } };
    },
    getPreEmitDiagnostics: () => [],
  };
  const sessions = Object.fromEntries(['renderer', 'preload'].map((role) => [role, {
    version: 'test-vite', config: f.configurations[role], build: async () => { order.push(role); },
  }]));
  // Only fake tools are loaded; the lifecycle refusal must prevent even fake emit.
  await assert.rejects(executeIsolationBuild({
    configurations: f.configurations, layout: f.plan, sessions,
    manifest: { payload: { runId: 'pure-test' }, integrity: { digest: 'a'.repeat(64) } },
    toolchain: { packages: { typescript: { version: 'test-ts' }, vite: { version: 'test-vite' } } },
  }, {
    loadTools: async () => ({ default: fakeTs }), verify: () => {},
    ownership: () => ({}), recheck: () => {},
    lifecycle: () => { throw new Error('unowned fixture refuses state publication'); },
  }), /FAILED/u);
  assert.deepEqual(order, []);
});

test('resolved Vite escape is rejected by the same guard used by builder setup', () => {
  const f = fixture();
  assert.throws(() => assertViteResolved({
    ...f.configurations.renderer, build: { ...f.configurations.renderer.build, emptyOutDir: true },
  }, f.configurations.renderer, f.plan), /VITE_RESOLVED/u);
});
