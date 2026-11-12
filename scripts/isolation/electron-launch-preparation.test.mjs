import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import process from 'node:process';
import { bindElectronOutputs, prepareElectronLaunch } from './electron-launch-preparation.mjs';

// In-memory inventories and callbacks only; no build, files, Electron or SQLite.
function fixture() {
  const base = path.parse(process.cwd()).root;
  const root = path.join(base, 'aas-launch-fixture');
  const directories = Object.fromEntries(['renderer', 'main', 'preload', 'profile',
    'userData', 'sessionData', 'database', 'logs', 'rawEvidence', 'reports', 'buildCache']
    .map((role) => [role, path.join(root, role)]));
  const record = (file) => ({ path: file, type: 'file', size: 3, sha256: 'a'.repeat(64) });
  const outputs = {
    main: [record('electron/main/main.js'), record('shared/ipc.js')],
    renderer: [record('index.html'), record('assets/index.js')], preload: [record('preload.cjs')],
  };
  const calls = [];
  const prepared = {
    layout: { repository: path.join(base, 'aas-repository-fixture'), root, directories },
    manifest: { payload: { runId: 'run-1' }, integrity: { digest: 'b'.repeat(64) } },
    configurations: { expectedOutputs: { mainFiles: outputs.main.map((item) =>
      path.join(directories.main, item.path)) } },
  };
  const deps = {
    recheck() { calls.push('inputs'); },
    ownership(_plan, _manifest, states) { assert.deepEqual(states, ['completed']); calls.push('owner'); },
    inventory(directory) { calls.push('inventory'); return outputs[path.basename(directory)]; },
  };
  return { prepared, outputs, calls, deps };
}

test('binds outputs and generates exact Main configuration without launching', () => {
  const f = fixture();
  const binding = bindElectronOutputs(f.prepared, f.deps);
  assert.deepEqual(f.calls, ['owner', 'inputs', 'inventory', 'inventory', 'inventory', 'inputs', 'owner']);
  const result = prepareElectronLaunch(f.prepared, binding, f.deps);
  const config = JSON.parse(result.environmentPatch.AAS_ELECTRON_ISOLATION);
  assert.equal(config.schema, 'aas-electron-isolation/1');
  assert.equal(config.mainEntry, path.join(f.prepared.layout.directories.main, 'electron/main/main.js'));
  assert.equal(config.rendererEntry, path.join(f.prepared.layout.directories.renderer, 'index.html'));
  assert.equal(config.preloadEntry, path.join(f.prepared.layout.directories.preload, 'preload.cjs'));
  assert.equal(config.userData, f.prepared.layout.directories.userData);
  assert.equal(config.sessionData, f.prepared.layout.directories.sessionData);
  assert.equal(Object.keys(config).length, 9);
  assert.equal(result.status, 'NOT_RUN');
  assert.equal(result.preparation, 'OUTPUT_BINDING_MATCHED');
});

test('content changes, additions and removal invalidate a captured binding', () => {
  for (const mutation of [
    (f) => { f.outputs.renderer[1].sha256 = 'c'.repeat(64); },
    (f) => { f.outputs.renderer[1].size++; },
    (f) => { f.outputs.renderer.push({ ...f.outputs.renderer[1], path: 'assets/new.js' }); },
    (f) => { f.outputs.renderer.pop(); },
  ]) {
    const f = fixture(), binding = bindElectronOutputs(f.prepared, f.deps);
    // Capture must not alias mutable inventory records.
    mutation(f);
    assert.throws(() => prepareElectronLaunch(f.prepared, binding, f.deps));
  }
});

test('missing and unknown output files are refused at binding time', () => {
  for (const mutate of [
    (f) => { f.outputs.main.pop(); },
    (f) => { f.outputs.preload.push({ ...f.outputs.preload[0], path: 'extra.js' }); },
    (f) => { f.outputs.renderer.shift(); },
    (f) => { f.outputs.renderer.push({ ...f.outputs.renderer[0], path: 'unknown.txt' }); },
    (f) => { f.outputs.main[0].path = '../escape.js'; },
  ]) {
    const f = fixture(); mutate(f);
    assert.throws(() => bindElectronOutputs(f.prepared, f.deps));
  }
});

test('input and ownership failures prevent configuration preparation', () => {
  for (const key of ['recheck', 'ownership']) {
    const f = fixture();
    const binding = bindElectronOutputs(f.prepared, f.deps);
    assert.throws(() => prepareElectronLaunch(f.prepared, binding, {
      ...f.deps, [key]() { throw new Error('refused'); },
    }), /refused/u);
  }
});

test('binding tampering, another run and role aliases are refused', () => {
  const f = fixture(), binding = bindElectronOutputs(f.prepared, f.deps);
  binding.payload.configuration.runId = 'tampered';
  assert.throws(() => prepareElectronLaunch(f.prepared, binding, f.deps), /INTEGRITY/u);
  const g = fixture(), original = bindElectronOutputs(g.prepared, g.deps);
  g.prepared.manifest.payload.runId = 'another-run';
  assert.throws(() => prepareElectronLaunch(g.prepared, original, g.deps), /CHANGED/u);
  const h = fixture();
  h.prepared.layout.directories.userData = path.join(h.prepared.layout.root, 'alias');
  assert.throws(() => bindElectronOutputs(h.prepared, h.deps), /ALIAS/u);
});
