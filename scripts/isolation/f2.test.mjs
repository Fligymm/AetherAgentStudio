import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import process from 'node:process';
import { randomUUID } from 'node:crypto';
import {
  layout, canonical, makeManifest, verifyManifest, inputRecord, workspaceSnapshot, finalizeRun,
  outputInventory, validateOutputInventory, compareOutputInventory,
} from './infrastructure.mjs';
import { claimRun, contextFor, readRunState, assertOwned, transitionRun, failRun,
  verifyRunManifest, classifyRunScene } from './run-lifecycle.mjs';
import { buildEvidence, evidenceDigest, environmentEvidence, normalizeConfiguration,
  resolvedViteEvidence } from './build-evidence.mjs';
import { executeIsolationBuild } from './build-entry.mjs';

// Dedicated external fixture. Never clean up: preserve successful and failed scenes.
const temp = path.join(fs.realpathSync.native(os.tmpdir()), `aas-f2-${randomUUID()}`);
assert.equal(fs.existsSync(temp), false);
fs.mkdirSync(temp);
process.stdout.write(`F2_RETAINED_FIXTURES=${temp}\n`);
let index = 0;
function fixture() {
  const repository = path.join(temp, `repo-${++index}`);
  fs.mkdirSync(repository);
  fs.writeFileSync(path.join(repository, 'input.txt'), 'fixture', { flag: 'wx' });
  const plan = layout({ repository, root: path.join(temp, `run-${index}`) });
  const manifest = makeManifest(plan, { inputs: ['input.txt'], runId: `run-${index}` });
  return { plan, manifest, claim: () => claimRun(plan, manifest.payload.runId) };
}
const digest = 'a'.repeat(64);
const checked = () => {};

test('legal states and append-only publication retain previous evidence', () => {
  const f = fixture(), context = f.claim();
  assert.equal(readRunState(context).state, 'initializing');
  const first = fs.readFileSync(path.join(f.plan.root, '.aas-state-0000.json'), 'utf8');
  for (const state of ['ready', 'building', 'completed']) transitionRun(context, state, digest, checked);
  assert.equal(readRunState(context).state, 'completed');
  assert.equal(fs.readFileSync(path.join(f.plan.root, '.aas-state-0000.json'), 'utf8'), first);
  assert.equal(fs.readdirSync(f.plan.root).length, 9);
});

test('unknown, out-of-order, repeated and terminal transitions rejected', () => {
  const f = fixture(), context = f.claim();
  for (const state of ['unknown', 'building', 'completed'])
    assert.throws(() => transitionRun(context, state, digest, checked));
  transitionRun(context, 'ready', digest, checked);
  assert.throws(() => transitionRun(context, 'ready', digest, checked));
  transitionRun(context, 'failed', digest);
  for (const state of ['ready', 'building', 'completed']) assert.throws(() => transitionRun(context, state, digest, checked));
  assert.equal(readRunState(context).state, 'failed');
});

test('duplicate claim refuses without changing old evidence', () => {
  const f = fixture(), context = f.claim();
  const original = fs.readFileSync(path.join(f.plan.root, '.aas-owner.json'), 'utf8');
  assert.throws(f.claim, /TARGET_ALREADY_EXISTS|EEXIST/u);
  assert.equal(fs.readFileSync(path.join(f.plan.root, '.aas-owner.json'), 'utf8'), original);
  assertOwned(context);
});

test('ownership context cannot adopt pre-existing history', () => {
  const f = fixture();
  fs.mkdirSync(f.plan.root);
  fs.writeFileSync(path.join(f.plan.root, 'old.log'), 'retain', { flag: 'wx' });
  assert.throws(f.claim);
  assert.throws(() => contextFor(f.plan), /CONTEXT/u);
  assert.equal(fs.readFileSync(path.join(f.plan.root, 'old.log'), 'utf8'), 'retain');
});

test('runId mismatch and missing ownership evidence rejected', () => {
  const f = fixture(), context = f.claim();
  assert.throws(() => contextFor(f.plan, 'other'), /MISMATCH/u);
  const missing = { ...context, root: path.join(temp, 'missing') };
  assert.throws(() => readRunState(missing));
});

test('corrupt owner prevents state changes and unsafe failure fallback writes', () => {
  const f = fixture(), context = f.claim();
  fs.writeFileSync(path.join(f.plan.root, '.aas-owner.json'), '{"broken":true}');
  const before = fs.readdirSync(f.plan.root);
  assert.throws(() => transitionRun(context, 'ready', digest, checked));
  assert.equal(failRun(context), 'FAILURE_MARKER_UNSAFE_OR_UNWRITABLE_SCENE_RETAINED');
  assert.deepEqual(fs.readdirSync(f.plan.root), before);
});

test('corrupt and incomplete state are never treated as ready', () => {
  const f = fixture(), context = f.claim();
  // Corrupt only this dedicated fixture, never remove old evidence.
  fs.writeFileSync(path.join(f.plan.root, '.aas-state-0000.json'), '{}');
  assert.throws(() => readRunState(context));
  assert.throws(() => transitionRun(context, 'building', digest, checked));
  const other = fixture(), another = other.claim();
  fs.writeFileSync(path.join(other.plan.root, '.aas-state-0001.pending'), 'partial', { flag: 'wx' });
  assert.throws(() => readRunState(another), /INCOMPLETE/u);
});

test('missing state records refuse building without creating fallback evidence', () => {
  const f = fixture();
  fs.mkdirSync(f.plan.root);
  const marker = { schema: 'aas-run-owner/1', root: f.plan.root, runId: 'missing', token: 'fixture-token' };
  fs.writeFileSync(path.join(f.plan.root, '.aas-owner.json'), canonical(marker) + '\n', { flag: 'wx' });
  const stat = fs.lstatSync(f.plan.root, { bigint: true });
  const context = { root: f.plan.root, marker,
    identity: { dev: String(stat.dev), ino: String(stat.ino), birth: String(stat.birthtimeNs) } };
  assert.throws(() => transitionRun(context, 'building', digest, checked), /STATE_MISSING/u);
  assert.equal(failRun(context), 'FAILURE_MARKER_UNSAFE_OR_UNWRITABLE_SCENE_RETAINED');
  assert.deepEqual(fs.readdirSync(f.plan.root), ['.aas-owner.json']);
});

test('read-only scene classification never adopts or mutates a partial root', () => {
  const f = fixture();
  fs.mkdirSync(f.plan.root);
  fs.writeFileSync(path.join(f.plan.root, 'partial.log'), 'retain', { flag: 'wx' });
  const before = fs.readdirSync(f.plan.root).sort();
  const result = classifyRunScene(f.plan.root);
  assert.equal(result.classification, 'unclaimed-or-partial');
  assert.equal(result.recommendation, 'retain-no-adopt-no-cleanup');
  assert.deepEqual(fs.readdirSync(f.plan.root).sort(), before);
});

test('non-file owner marker is corrupt and remains read-only', () => {
  const f = fixture(), context = f.claim();
  assert.equal(readRunState(context).state, 'initializing');
  const markerPath = path.join(f.plan.root, '.aas-owner.json');
  // Keep the generated owner and valid json/pending pair in this new fixture.
  fs.renameSync(markerPath, path.join(f.plan.root, 'retained-owner.json'));
  fs.mkdirSync(markerPath);
  fs.writeFileSync(path.join(markerPath, 'retained.txt'), 'retain', { flag: 'wx' });
  const statePath = path.join(f.plan.root, '.aas-state-0000.json');
  const pendingPath = path.join(f.plan.root, '.aas-state-0000.pending');
  const stateBefore = fs.readFileSync(statePath, 'hex');
  assert.equal(fs.readFileSync(pendingPath, 'hex'), stateBefore);
  const snapshot = () => fs.readdirSync(f.plan.root).sort().map((name) => {
    const item = path.join(f.plan.root, name);
    return [name, fs.lstatSync(item).isDirectory()
      ? fs.readdirSync(item).sort().map((child) => [child, fs.readFileSync(path.join(item, child), 'hex')])
      : fs.readFileSync(item, 'hex')];
  });
  const before = snapshot();
  const result = classifyRunScene(f.plan.root);
  assert.equal(result.classification, 'corrupt-or-incomplete');
  assert.equal(result.evidence.includes('owner-marker-not-file'), true);
  assert.equal(result.evidence.includes('ownership-unproven'), true);
  assert.equal(result.state, null);
  assert.equal(result.runId, null);
  assert.equal(result.recommendation, 'retain-no-adopt-no-cleanup');
  assert.equal(result.unknown.includes('original-process-alive-or-stopped'), true);
  assert.deepEqual(snapshot(), before);
  assert.equal(fs.lstatSync(markerPath).isDirectory(), true);
  assert.equal(fs.readFileSync(path.join(markerPath, 'retained.txt'), 'utf8'), 'retain');
  assert.equal(fs.readFileSync(statePath, 'hex'), stateBefore);
  assert.equal(fs.readFileSync(pendingPath, 'hex'), stateBefore);
});

test('injected owner marker read EIO remains unreadable and read-only', (t) => {
  const f = fixture(), context = f.claim();
  assert.equal(readRunState(context).state, 'initializing');
  assert.equal(classifyRunScene(f.plan.root).classification, 'nonterminal-process-state-unknown');
  const markerPath = path.join(f.plan.root, '.aas-owner.json');
  const snapshot = () => fs.readdirSync(f.plan.root).sort().map((name) => {
    const file = path.join(f.plan.root, name);
    return [name, fs.lstatSync(file).isFile(), fs.readFileSync(file, 'hex')];
  });
  const before = snapshot();
  const original = fs.readFileSync;
  const fault = Object.assign(new Error('INJECTED_OWNER_MARKER_EIO'), { code: 'EIO' });
  let injected = 0;
  // Production also imports this node:fs object; only this marker read fails.
  const mock = t.mock.method(fs, 'readFileSync', function (file, ...args) {
    if (file === markerPath) {
      injected++;
      throw fault;
    }
    return original.call(this, file, ...args);
  });
  try {
    const result = classifyRunScene(f.plan.root);
    assert.equal(injected, 1);
    assert.equal(result.classification, 'corrupt-or-incomplete');
    assert.equal(result.evidence.includes('owner-marker-unreadable'), true);
    for (const evidence of ['owner-marker-missing', 'owner-marker-invalid', 'owner-marker-not-file'])
      assert.equal(result.evidence.includes(evidence), false);
    assert.equal(result.evidence.includes('ownership-unproven'), true);
    assert.equal(result.state, null);
    assert.equal(result.runId, null);
    assert.equal(result.recommendation, 'retain-no-adopt-no-cleanup');
    assert.equal(result.unknown.includes('original-process-alive-or-stopped'), true);
  } finally { mock.mock.restore(); }
  assertOwned(context);
  assert.deepEqual(snapshot(), before);
});

test('output inventory detects additions, removals and content changes', () => {
  const f = fixture();
  const output = path.join(f.plan.root, 'output');
  fs.mkdirSync(f.plan.root);
  fs.mkdirSync(output);
  fs.writeFileSync(path.join(output, 'old.js'), 'old', { flag: 'wx' });
  const before = outputInventory(output);
  fs.writeFileSync(path.join(output, 'old.js'), 'changed');
  fs.writeFileSync(path.join(output, 'new.js'), 'new', { flag: 'wx' });
  fs.renameSync(path.join(output, 'old.js'), path.join(output, 'renamed.js'));
  const after = outputInventory(output);
  const diff = compareOutputInventory(before, after);
  assert.deepEqual(diff.removed.map((item) => item.path), ['old.js']);
  assert.deepEqual(diff.added.map((item) => item.path), ['new.js', 'renamed.js']);
  assert.deepEqual(diff.changed, []);
});

test('output inventory comparison rejects malformed, ambiguous and duplicate records', () => {
  const valid = { path: 'asset.js', type: 'file', size: 1, sha256: 'a'.repeat(64) };
  for (const invalid of [
    [{ ...valid, path: '' }],
    [{ ...valid, path: '../asset.js' }],
    [{ ...valid, path: 'dir\\asset.js' }],
    [{ ...valid, path: '/asset.js' }],
    [{ ...valid, path: 'C:asset.js' }],
    [{ ...valid, path: 'NUL.txt' }],
    [{ ...valid, path: 'dir/./asset.js' }],
    [{ ...valid, size: -1 }],
    [{ ...valid, size: 1.5 }],
    [{ ...valid, sha256: 'not-a-hash' }],
    [{ ...valid, type: 'directory' }],
    [{ path: 'asset.js', type: 'file', size: 1 }],
    [{ ...valid, extra: true }],
    [valid, { ...valid }],
    [valid, { ...valid, path: 'ASSET.js' }],
  ]) assert.throws(() => compareOutputInventory(invalid, []));
  assert.equal(compareOutputInventory([valid], [{ ...valid, size: 2 }]).changed.length, 1);
  assert.equal(compareOutputInventory([valid], [{ ...valid, sha256: 'b'.repeat(64) }]).changed.length, 1);
  const caseChanged = compareOutputInventory([valid], [{ ...valid, path: 'ASSET.js' }]);
  assert.deepEqual(caseChanged.added, []);
  assert.deepEqual(caseChanged.removed, []);
  assert.equal(caseChanged.changed.length, 1);
  assert.equal(compareOutputInventory([valid], [{ ...valid }]).changed.length, 0);
  assert.equal(compareOutputInventory([valid], [{ ...valid, path: 'ASSET.js', sha256: 'b'.repeat(64) }])
    .changed.length, 1);
  assert.throws(() => compareOutputInventory([], [{ ...valid, size: -1 }]));
  assert.deepEqual(validateOutputInventory([valid]), [valid]);
});

test('strict owner schema classifies malformed fields without mutating evidence', () => {
  const f = fixture();
  fs.mkdirSync(f.plan.root);
  const owner = { schema: 'aas-run-owner/1', root: f.plan.root, runId: 'schema-test', token: 'token' };
  const invalid = [{}, { ...owner, schema: 'wrong' }, { ...owner, extra: true },
    ...Object.keys(owner).map((key) => Object.fromEntries(Object.entries(owner).filter(([k]) => k !== key))),
    ...Object.keys(owner).map((key) => ({ ...owner, [key]: 123 })),
    { ...owner, root: 'relative' }, { ...owner, root: temp }, { ...owner, token: '' }];
  const file = path.join(f.plan.root, '.aas-owner.json');
  for (const value of invalid) {
    fs.writeFileSync(file, canonical(value) + '\n');
    const before = fs.readFileSync(file);
    const names = fs.readdirSync(f.plan.root);
    const result = classifyRunScene(f.plan.root);
    assert.equal(result.classification, 'corrupt-or-incomplete');
    assert.equal(result.evidence.includes('owner-marker-invalid'), true);
    assert.equal(result.recommendation, 'retain-no-adopt-no-cleanup');
    assert.deepEqual(fs.readFileSync(file), before);
    assert.deepEqual(fs.readdirSync(f.plan.root), names);
  }
});

test('injected readdir I/O failure propagates instead of returning a valid classification', (t) => {
  const f = fixture(), context = f.claim();
  const before = fs.readdirSync(f.plan.root).sort()
    .map((name) => [name, fs.readFileSync(path.join(f.plan.root, name)).toString('hex')]);
  const original = fs.readdirSync;
  const fault = Object.assign(new Error('INJECTED_READDIR_EIO'), { code: 'EIO' });
  const mock = t.mock.method(fs, 'readdirSync', function (directory, ...args) {
    if (directory === f.plan.root) throw fault;
    return original.call(this, directory, ...args);
  });
  try { assert.throws(() => classifyRunScene(f.plan.root), (error) => error === fault); }
  finally { mock.mock.restore(); }
  assertOwned(context);
  assert.deepEqual(fs.readdirSync(f.plan.root).sort()
    .map((name) => [name, fs.readFileSync(path.join(f.plan.root, name)).toString('hex')]), before);
});

test('scene classification covers marker, state, pending and terminal evidence without mutation', () => {
  const cases = [
    ['invalid marker', (f) => {
      fs.mkdirSync(f.plan.root); fs.writeFileSync(path.join(f.plan.root, '.aas-owner.json'), '{broken');
    }, 'corrupt-or-incomplete', 'owner-marker-invalid'],
    ['empty marker', (f) => {
      fs.mkdirSync(f.plan.root); fs.writeFileSync(path.join(f.plan.root, '.aas-owner.json'), '{}');
    }, 'corrupt-or-incomplete', 'owner-marker-invalid'],
    ['wrong schema marker', (f) => {
      fs.mkdirSync(f.plan.root); fs.writeFileSync(path.join(f.plan.root, '.aas-owner.json'),
        canonical({ schema: 'wrong', root: f.plan.root, runId: 'bad', token: 'token' }) + '\n');
    }, 'corrupt-or-incomplete', 'owner-marker-invalid'],
    ['valid owner without state', (f) => {
      fs.mkdirSync(f.plan.root); fs.writeFileSync(path.join(f.plan.root, '.aas-owner.json'),
        canonical({ schema: 'aas-run-owner/1', root: f.plan.root, runId: 'missing', token: 'token' }) + '\n');
    }, 'indeterminate-retain', 'state-records-missing'],
  ];
  for (const [, setup, classification, evidence] of cases) {
    const f = fixture(); setup(f); const before = fs.readdirSync(f.plan.root).sort();
    const result = classifyRunScene(f.plan.root);
    assert.equal(result.classification, classification);
    assert.equal(result.evidence.includes(evidence), true);
    assert.equal(result.unknown.includes('original-process-alive-or-stopped'), true);
    assert.deepEqual(fs.readdirSync(f.plan.root).sort(), before);
  }
  const f = fixture(), context = f.claim();
  const before = fs.readdirSync(f.plan.root).sort();
  assert.equal(classifyRunScene(f.plan.root).classification, 'nonterminal-process-state-unknown');
  transitionRun(context, 'ready', f.manifest.integrity.digest, checked);
  assert.equal(classifyRunScene(f.plan.root).classification, 'nonterminal-process-state-unknown');
  transitionRun(context, 'building', f.manifest.integrity.digest, checked);
  assert.equal(classifyRunScene(f.plan.root).classification, 'nonterminal-process-state-unknown');
  transitionRun(context, 'completed', f.manifest.integrity.digest, checked);
  assert.equal(classifyRunScene(f.plan.root).classification, 'terminal-evidence-present');
  assert.deepEqual(fs.readdirSync(f.plan.root).sort().includes('.aas-owner.json'), before.includes('.aas-owner.json'));
});

test('scene classification rejects unknown state, path failure and I/O failure without adoption', () => {
  const f = fixture(), context = f.claim();
  const state = path.join(f.plan.root, '.aas-state-0001.json');
  fs.writeFileSync(state, canonical({
    schema: 'aas-run-state/1', runId: context.marker.runId, token: 'wrong',
    sequence: 1, previous: 'x', state: 'mystery', manifestDigest: null,
  }) + '\n', { flag: 'wx' });
  assert.equal(classifyRunScene(f.plan.root).classification, 'corrupt-or-incomplete');
  assert.equal(classifyRunScene(path.join(temp, 'does-not-exist')).classification,
    'unsafe-path-or-unreadable');
  const file = path.join(temp, `not-directory-${randomUUID()}`);
  fs.writeFileSync(file, 'file', { flag: 'wx' });
  assert.equal(classifyRunScene(file).classification, 'unsafe-non-directory');
  assert.equal(fs.existsSync(state), true);
});

test('scene classification preserves failed, corrupt, mismatched and pending evidence byte for byte', () => {
  for (const scenario of ['failed', 'corrupt', 'mismatch', 'pending']) {
    const f = fixture(), context = f.claim();
    if (scenario === 'failed') failRun(context);
    if (scenario === 'corrupt') fs.writeFileSync(path.join(f.plan.root, '.aas-state-0000.json'), '{}');
    if (scenario === 'mismatch') {
      const file = path.join(f.plan.root, '.aas-state-0000.json');
      const event = JSON.parse(fs.readFileSync(file, 'utf8'));
      event.runId = 'not-owner';
      fs.writeFileSync(file, canonical(event) + '\n');
    }
    if (scenario === 'pending')
      fs.writeFileSync(path.join(f.plan.root, '.aas-state-0001.pending'), 'partial', { flag: 'wx' });
    const snapshot = () => fs.readdirSync(f.plan.root).sort()
      .map((name) => [name, fs.readFileSync(path.join(f.plan.root, name)).toString('hex')]);
    const before = snapshot();
    const result = classifyRunScene(f.plan.root);
    assert.equal(result.classification, scenario === 'failed' ? 'terminal-evidence-present' : 'corrupt-or-incomplete');
    assert.equal(result.recommendation, 'retain-no-adopt-no-cleanup');
    assert.equal(result.unknown.includes('original-process-alive-or-stopped'), true);
    if (scenario !== 'failed') assert.equal(result.evidence.includes('state-records-invalid-or-incomplete'), true);
    assert.deepEqual(snapshot(), before);
  }
});

test('finalization input failure marks an owned initialization failed without replacing evidence', () => {
  const f = fixture(), context = f.claim();
  fs.writeFileSync(path.join(f.plan.repository, 'input.txt'), 'changed input');
  assert.throws(() => finalizeRun(f.plan, {}, { inputs: ['input.txt'] }, f.manifest), /FAILED/u);
  assert.equal(readRunState(context).state, 'failed');
  const before = fs.readdirSync(f.plan.root);
  assert.throws(() => finalizeRun(f.plan, {}, { inputs: ['input.txt'] }, f.manifest));
  assert.deepEqual(fs.readdirSync(f.plan.root), before);
});

test('Manifest mismatch and missing validator refuse ready/building', () => {
  const f = fixture(), context = f.claim();
  assert.throws(() => transitionRun(context, 'ready', digest), /VALIDATOR/u);
  assert.throws(() => transitionRun(context, 'ready', digest, () => { throw new Error('Manifest mismatch'); }));
  assert.equal(readRunState(context).state, 'initializing');
  transitionRun(context, 'ready', f.manifest.integrity.digest, checked);
  const modified = JSON.parse(JSON.stringify(f.manifest));
  modified.integrity.digest = digest;
  assert.throws(() => verifyRunManifest(f.plan, modified, ['ready']), /MISMATCH/u);
});

test('failed initialization is identifiable; failure text is never persisted', () => {
  const f = fixture(), context = f.claim();
  try { throw new Error('TOP_SECRET'); } catch { failRun(context); }
  assert.equal(readRunState(context).state, 'failed');
  for (const file of fs.readdirSync(f.plan.root))
    assert.equal(fs.readFileSync(path.join(f.plan.root, file), 'utf8').includes('TOP_SECRET'), false);
});

test('state update collision fails closed, preserving pending file and prior states', () => {
  const f = fixture(), context = f.claim();
  const conflict = path.join(f.plan.root, '.aas-state-0001.pending');
  fs.writeFileSync(conflict, 'collision', { flag: 'wx' });
  assert.throws(() => transitionRun(context, 'ready', digest, checked));
  assert.equal(fs.readFileSync(conflict, 'utf8'), 'collision');
  assert.equal(failRun(context), 'FAILURE_MARKER_UNSAFE_OR_UNWRITABLE_SCENE_RETAINED');
});

test('exclusive claim collision has one winner, no directory cleanup', async () => {
  const f = fixture();
  const results = await Promise.allSettled([Promise.resolve().then(f.claim), Promise.resolve().then(f.claim)]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(results.filter((r) => r.status === 'rejected').length, 1);
  assert.equal(fs.existsSync(f.plan.root), true);
});

function buildFixture() {
  const f = fixture();
  const d = f.plan.directories;
  const inline = (role) => ({ root: f.plan.repository, mode: 'production', base: './',
    envDir: f.plan.root, cacheDir: d.buildCache, build: { outDir: d[role], emptyOutDir: false, write: true },
    plugins: [{ name: 'test-plugin', transform() { return null; } }], resolve: {}, css: {},
  });
  const configurations = { main: { fileNames: ['input.txt'], options: { outDir: d.main } },
    renderer: inline('renderer'), preload: inline('preload'), expectedOutputs: { mainFiles: [] } };
  const sessions = Object.fromEntries(['renderer', 'preload'].map((role) =>
    [role, { config: configurations[role], version: '1.0.0', build: async () => {} }]));
  const tools = { node: process.versions.node, packages: {
    typescript: { version: '1.0.0' }, vite: { version: '1.0.0' },
  } };
  return { ...f, configurations, sessions, tools };
}

test('actual resolved options, plugins and tool versions all affect evidence', () => {
  const f = buildFixture();
  const value = () => buildEvidence(f.configurations, f.sessions, f.tools, {});
  const original = evidenceDigest(value());
  f.sessions.renderer.config.css.modules = { scopeBehaviour: 'local' };
  assert.notEqual(evidenceDigest(value()), original);
  const changed = evidenceDigest(value());
  f.sessions.renderer.config.plugins[0].transform = () => 'different';
  assert.notEqual(evidenceDigest(value()), changed);
  const plugins = evidenceDigest(value());
  f.tools.packages.vite.version = '2.0.0';
  assert.notEqual(evidenceDigest(value()), plugins);
});

test('missing resolved fields, missing toolchain and undeclared env rejected', () => {
  const f = buildFixture();
  assert.throws(() => resolvedViteEvidence({ plugins: [] }));
  f.tools.packages.typescript = { missing: true };
  assert.throws(() => buildEvidence(f.configurations, f.sessions, f.tools, {}), /INCOMPLETE/u);
  assert.throws(() => environmentEvidence({ VITE_SECRET: 'secret' }));
  assert.throws(() => environmentEvidence({ NODE_OPTIONS: '--require=unsafe' }));
});

test('secret values, define literals and function source are hashes, not plaintext', () => {
  const f = buildFixture();
  f.sessions.renderer.config.define = { password: '"SUPER_SECRET_VALUE"' };
  const env = environmentEvidence({ OPENAI_API_KEY: 'SECRET_API_KEY' });
  const text = canonical(buildEvidence(f.configurations, f.sessions, f.tools, env));
  assert.equal(text.includes('SUPER_SECRET_VALUE'), false);
  assert.equal(text.includes('SECRET_API_KEY'), false);
  assert.equal(env.secrets.OPENAI_API_KEY, true);
  assert.throws(() => normalizeConfiguration(Object.defineProperty({}, 'x', { get() { return 'secret'; } })));
});

test('Vite 8 alias getters and class plugins are bound; pre-build snapshot stays stable', () => {
  class BuiltinPlugin {
    constructor() { this.name = 'builtin'; this.transform = { filter: { id: /fixture/ } }; }
  }
  const config = { rolldownOptions: { output: { inlineDynamicImports: true } } };
  Object.defineProperty(config, 'rollupOptions', {
    enumerable: true, get() { return this.rolldownOptions; },
  });
  const normalized = JSON.parse(canonical(normalizeConfiguration(config)));
  assert.equal(normalized.type, 'object');
  const plugin = JSON.parse(canonical(normalizeConfiguration(new BuiltinPlugin())));
  assert.equal(plugin.type, 'class');
  assert.equal(plugin.constructor, 'BuiltinPlugin');
  assert.throws(() => normalizeConfiguration(Object.defineProperty({}, 'x', {
    enumerable: true, get() { return 'secret'; },
  })), /CONFIGURATION_ACCESSOR_UNSUPPORTED/u);

  const f = buildFixture();
  f.sessions.renderer = { ...f.sessions.renderer, config: {
    ...f.configurations.renderer,
    plugins: [{ ...f.configurations.renderer.plugins[0] }],
  } };
  const resolvedVite = {
    renderer: resolvedViteEvidence(f.sessions.renderer.config),
    preload: resolvedViteEvidence(f.sessions.preload.config),
  };
  const binding = buildEvidence(f.configurations, f.sessions, f.tools, {}, { resolvedVite });
  const pluginInstance = f.sessions.renderer.config.plugins[0];
  Object.defineProperty(pluginInstance, 'transform', {
    enumerable: true, get() { return { filter: { id: /mutated/ }, order: 'pre' }; },
  });
  assert.throws(() => buildEvidence(f.configurations, f.sessions, f.tools, {}),
    /CONFIGURATION_ACCESSOR_UNSUPPORTED/u);
  const afterBuild = buildEvidence(f.configurations, f.sessions, f.tools, {}, { resolvedVite });
  assert.equal(canonical(afterBuild), canonical(binding));
});

test('Manifest build configuration and input changes invalidate verification', () => {
  const f = buildFixture();
  const binding = buildEvidence(f.configurations, f.sessions, f.tools, {});
  const manifest = makeManifest(f.plan, { inputs: ['input.txt'], runId: 'binding', buildConfiguration: binding });
  assert.equal(verifyManifest(manifest, f.plan, ['input.txt'], binding), true);
  const other = { ...binding, configurationDigest: digest };
  assert.throws(() => verifyManifest(manifest, f.plan, ['input.txt'], other));
  fs.writeFileSync(path.join(f.plan.repository, 'input.txt'), 'changed');
  assert.throws(() => verifyManifest(manifest, f.plan, ['input.txt'], binding));
  const modified = JSON.parse(JSON.stringify(manifest));
  modified.payload.runId = 'tampered';
  assert.throws(() => verifyManifest(modified, f.plan, ['input.txt'], binding), /INTEGRITY/u);
});

// Git inventories are injected; file enumeration/hashing uses the real fixture FS.
function snapshotFixture() {
  const f = fixture();
  const repo = f.plan.repository;
  const gitRead = (_repo, args) => {
    if (args[0] === 'ls-files') {
      if (!args.includes('--others')) return 'input.txt\0';
      return fs.readdirSync(repo).filter((name) => name !== 'input.txt' && !name.endsWith('.log'))
        .map((name) => `${name}\0`).join('');
    }
    return '';
  };
  return { ...f, snapshot: () => workspaceSnapshot(repo, ['input.txt'], { gitRead }) };
}

test('untracked content/size changes detected even with the same Git inventory', () => {
  const f = snapshotFixture();
  const file = path.join(f.plan.repository, 'untracked.txt');
  fs.writeFileSync(file, 'aaa', { flag: 'wx' });
  const first = f.snapshot();
  fs.writeFileSync(file, 'bbb');
  const second = f.snapshot();
  assert.notEqual(canonical(first), canonical(second));
  fs.writeFileSync(file, 'longer');
  assert.notEqual(second.untracked[0].size, f.snapshot().untracked[0].size);
});

test('added/deleted/renamed inventories change snapshots', () => {
  const f = snapshotFixture();
  const first = f.snapshot();
  fs.writeFileSync(path.join(f.plan.repository, 'added'), 'value', { flag: 'wx' });
  assert.notEqual(canonical(first), canonical(f.snapshot()));
  // Inject Git's changed inventory rather than deleting retained fixture files.
  const removedInventory = workspaceSnapshot(f.plan.repository, ['input.txt'], {
    gitRead: (_repo, args) => args[0] === 'ls-files' && !args.includes('--others') ? 'input.txt\0' : '',
  });
  assert.deepEqual(removedInventory.untracked, []);
  fs.renameSync(path.join(f.plan.repository, 'added'), path.join(f.plan.repository, 'renamed'));
  assert.equal(f.snapshot().untracked[0].path, 'renamed');
});

test('ignored files are explicitly outside protection; isolated output changes excluded', () => {
  const f = snapshotFixture();
  const before = f.snapshot();
  fs.writeFileSync(path.join(f.plan.repository, 'ignored.log'), 'ignored', { flag: 'wx' });
  const context = f.claim();
  fs.writeFileSync(path.join(f.plan.root, 'output.js'), 'output', { flag: 'wx' });
  assert.equal(canonical(f.snapshot()), canonical(before));
  assert.match(before.ignoredPolicy, /not-protected/u);
  assertOwned(context);
});

test('input traversal and actual directory junction escape are refused', () => {
  const f = fixture();
  assert.throws(() => inputRecord(f.plan.repository, '../outside'));
  const link = path.join(f.plan.repository, 'escape');
  fs.symlinkSync(temp, link, process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => inputRecord(f.plan.repository, 'escape/outside'));
});

test('Windows-specific reparse behavior requires Windows', { skip: process.platform !== 'win32'
  ? 'NOT VERIFIED: Windows filesystem required' : false }, () => {
  assert.throws(() => layout({ repository: temp, root: '\\\\server\\share\\run' }));
});

for (const scenario of ['success', 'before', 'after', 'version']) {
test(`fake build lifecycle: ${scenario}, no real compiler or Vite loaded`, async () => {
  const f = buildFixture(), context = f.claim();
  transitionRun(context, 'ready', f.manifest.integrity.digest, checked);
  let checks = 0, fakeEmits = 0, fakeBuilds = 0;
  for (const session of Object.values(f.sessions)) session.build = async () => { fakeBuilds++; };
  if (scenario === 'version') f.sessions.renderer.version = 'different';
  const fakeTs = {
    version: '1.0.0', DiagnosticCategory: { Error: 1 },
    createCompilerHost: () => ({ writeFile() { assert.fail('no fixture output expected'); } }),
    createProgram: () => ({ emit() { fakeEmits++; return { emitSkipped: false, diagnostics: [] }; } }),
    getPreEmitDiagnostics: () => [],
  };
  const prepared = { configurations: f.configurations, layout: f.plan, sessions: f.sessions,
    manifest: f.manifest, toolchain: f.tools };
  const result = executeIsolationBuild(prepared, {
    loadTools: async () => ({ default: fakeTs }), verify: () => {},
    recheck: () => {
      checks++;
      if ((scenario === 'before' && checks === 1) || (scenario === 'after' && checks === 4))
        throw new Error('input changed');
    },
  });
  if (scenario === 'success') await result;
  else await assert.rejects(result, /FAILED/u);
  assert.equal(fakeEmits, ['before', 'version'].includes(scenario) ? 0 : 1);
  assert.equal(fakeBuilds, ['before', 'version'].includes(scenario) ? 0 : 2);
  assert.equal(readRunState(context).state, scenario === 'success' ? 'completed' : 'failed');
  assert.equal(fs.existsSync(f.plan.root), true);
});
}
