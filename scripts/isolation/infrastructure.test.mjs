import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import process from 'node:process';
import { fileURLToPath, URL } from 'node:url';
import { createHash } from 'node:crypto';
import { absolute, within, layout, assertFresh, workspaceSnapshot, preflight,
  createDirectories, makeManifest, verifyManifest, canonical, inputRecord,
  initializeRun, assertBuildReady } from './infrastructure.mjs';
import { buildConfigurations } from './build-config.mjs';

// All fixture writes are confined to one new external directory. Intentionally
// no teardown: failure scenes and logs are retained, including successful runs.
const temp = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'aas-b2-unit-'));
const repository = path.join(temp, 'repo');
fs.mkdirSync(repository);
const put = (name, value) => fs.writeFileSync(path.join(repository, name), value, { flag: 'wx' });
put('protected.diff', 'protected fixture');
put('input.txt', 'input fixture');
const actualRepository = fileURLToPath(new URL('../../', import.meta.url)).replace(/[\\/]$/u, '');
let sequence = 0;
const plan = (extra = {}) => layout({ repository, root: path.join(temp, `run-${++sequence}`), ...extra });
const baseline = { protected: [inputRecord(repository, 'protected.diff')] };
const inputs = ['input.txt'];
const untouched = (p) => assert.equal(fs.existsSync(p.root), false);
const options = { exclusiveParent: true };

test('01 external root valid and inert; normalized outputs and distinct SQLite sidecars', () => {
  const p = plan();
  untouched(p);
  assert.equal(absolute(p.root), p.root);
  assert.equal(path.dirname(p.databaseFile), p.directories.database);
  assert.equal(path.dirname(p.databaseWal), p.directories.database);
  assert.equal(path.dirname(p.databaseShm), p.directories.database);
  assert.equal(new Set(Object.values(p.directories)).size, 11);
});
test('02 repository root, descendants and ancestors rejected', () => {
  for (const root of [repository, path.join(repository, 'dist'), temp])
    assert.throws(() => plan({ root }), /OVERLAP/u);
});
test('03 traversal and relative paths rejected before writes', () => {
  assert.throws(() => plan({ root: `${temp}/unused/../escape` }), /TRAVERSAL/u);
  assert.throws(() => absolute('relative'));
});
test('04 Windows case, separators, sibling prefix and ambiguous syntax', () => {
  assert.equal(within('C:/Runs/A', 'c:\\runs\\a\\Main', 'win32'), true);
  assert.equal(within('C:/Runs/A', 'C:/Runs/Ab/Main', 'win32'), false);
  assert.equal(within('C:/Runs/A', 'D:/Runs/A', 'win32'), false);
  for (const item of ['C:/Runs/../escape', 'C:/Runs/name.', 'C:/Runs/name ',
    'C:/Runs/NUL', 'C:/Runs/x:stream', '//server/share/x', '//?/C:/runs'])
    assert.throws(() => absolute(item, 'win32'));
});
test('05 actual directory junction/symlink escape denied, scene retained', () => {
  const destination = path.join(temp, 'destination');
  const link = path.join(temp, 'junction');
  fs.mkdirSync(destination);
  fs.symlinkSync(destination, link, process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => plan({ root: path.join(link, 'escape') }), /LINK|REALPATH/u);
  assert.equal(fs.lstatSync(link).isSymbolicLink(), true);
  assert.deepEqual(fs.readdirSync(destination), []);
});
test('06 protected directory overlap denied', () => {
  const root = path.join(temp, 'protected-overlap');
  assert.throws(() => plan({ root, protectedPaths: [path.join(root, 'archive')] }), /PROTECTED/u);
  assert.equal(fs.existsSync(root), false);
});
test('07 unknown files and even empty previous runs are refused and retained', () => {
  const p = plan();
  fs.mkdirSync(p.root);
  assert.throws(() => assertFresh(p), /TARGET_ALREADY_EXISTS/u);
  const old = path.join(p.root, 'unknown.log');
  fs.writeFileSync(old, 'old scene', { flag: 'wx' });
  assert.throws(() => createDirectories(p, baseline, options));
  assert.equal(fs.readFileSync(old, 'utf8'), 'old scene');
});
test('08 overlapping build outputs and project defaults refused', () => {
  const root = path.join(temp, 'bad-build');
  assert.throws(() => plan({ root, directories: {
    renderer: path.join(root, 'same'), main: path.join(root, 'same'),
  } }), /OVERLAP/u);
  assert.throws(() => plan({ directories: { main: path.join(repository, 'dist-electron') } }), /OUTSIDE/u);
  assert.throws(() => plan({ directories: { renderer: path.join(repository, 'dist/renderer') } }), /OUTSIDE/u);
});
test('09 runtime role overlaps and database outside root refused', () => {
  const root = path.join(temp, 'bad-runtime');
  for (const role of ['database', 'rawEvidence', 'userData', 'sessionData'])
    assert.throws(() => plan({ root, directories: { [role]: path.join(root, 'profile') } }), /OVERLAP/u);
  assert.throws(() => plan({ directories: { database: repository } }), /OUTSIDE/u);
});
test('10 manifest canonical serialization, tamper and schema rejection', () => {
  const p = plan();
  const manifest = makeManifest(p, { inputs });
  assert.equal(verifyManifest(manifest, p, inputs), true);
  assert.equal(canonical({ z: 1, a: 2 }), canonical({ a: 2, z: 1 }));
  const modified = JSON.parse(JSON.stringify(manifest));
  modified.payload.mode = 'electron';
  assert.throws(() => verifyManifest(modified, p, inputs), /INTEGRITY/u);
  assert.throws(() => verifyManifest({ ...manifest, token: 'not-allowed' }, p, inputs));
  assert.throws(() => verifyManifest(manifest, p, ['protected.diff']));
  modified.integrity.digest = createHash('sha256').update(canonical(modified.payload)).digest('hex');
  assert.throws(() => verifyManifest(modified, p, inputs), /SCHEMA/u);
});
test('11 changed input hash invalidates manifest', () => {
  const p = plan();
  const manifest = makeManifest(p, { inputs });
  fs.writeFileSync(path.join(repository, 'input.txt'), 'changed input');
  assert.throws(() => verifyManifest(manifest, p, inputs), /INPUT_CHANGED/u);
});
test('12 protected hash changes block preflight', () => {
  const p = plan();
  fs.writeFileSync(path.join(repository, 'protected.diff'), 'changed protected');
  assert.throws(() => preflight(p, baseline), /PROTECTED_FILE_CHANGED/u);
  untouched(p);
});
test('13 failed preflight produces no directories or evidence', () => {
  const p = plan();
  const before = fs.readdirSync(temp).sort();
  assert.throws(() => createDirectories(p, baseline, options), /PROTECTED_FILE_CHANGED/u);
  assert.deepEqual(fs.readdirSync(temp).sort(), before);
  assert.throws(() => createDirectories(p, baseline), /PROTECTED_FILE_CHANGED/u);
});
test('14 failure scene is never automatically deleted', () => {
  const p = plan();
  fs.mkdirSync(p.root);
  const log = path.join(p.root, 'failure.log');
  fs.writeFileSync(log, 'retain');
  assert.throws(() => preflight(p, baseline));
  assert.equal(fs.readFileSync(log, 'utf8'), 'retain');
});
test('15 explicit successful creation only after fresh workspace preflight', () => {
  const p = plan({ repository: actualRepository });
  const current = workspaceSnapshot(actualRepository, ['AGENTS.md']);
  createDirectories(p, current, options);
  for (const directory of Object.values(p.directories)) assert.deepEqual(fs.readdirSync(directory), []);
  assert.throws(() => createDirectories(p, current, options), /TARGET_ALREADY_EXISTS/u);
});
test('16 build adapter is inert and confines compiler, Vite and cache outputs', () => {
  const repo = actualRepository;
  const p = layout({ repository: repo, root: path.join(temp, 'adapter') });
  const current = workspaceSnapshot(repo, ['AGENTS.md']);
  const configs = buildConfigurations(p, current);
  assert.equal(configs.renderer.build.emptyOutDir, false);
  assert.equal(configs.preload.build.emptyOutDir, false);
  assert.equal(configs.renderer.configLoader, 'runner');
  assert.equal(configs.main.options.incremental, false);
  assert.equal(configs.main.options.outDir, p.directories.main);
  assert.ok(configs.expectedOutputs.mainFiles.length > 0);
  for (const output of configs.expectedOutputs.mainFiles) assert.equal(within(p.directories.main, output), true);
  untouched(p);
});
test('17 branch/HEAD and untracked inventory changes block preflight', () => {
  const p = plan({ repository: actualRepository });
  const latest = workspaceSnapshot(actualRepository, ['AGENTS.md']);
  assert.throws(() => preflight(p, { ...latest, status: latest.status + '?? fixture' }), /WORKSPACE_CHANGED/u);
  assert.throws(() => preflight(p, { ...latest, head: '0'.repeat(40) }), /WORKSPACE_CHANGED/u);
  assert.throws(() => preflight(p, { ...latest, branch: 'other' }), /WORKSPACE_CHANGED/u);
  assert.throws(() => preflight(p, { ...latest, staged: 'changed staged inventory' }), /WORKSPACE_CHANGED/u);
  assert.throws(() => preflight(p, { ...latest, unstaged: 'changed unstaged inventory' }), /WORKSPACE_CHANGED/u);
  untouched(p);
});
test('17a missing upstream is explicit evidence and does not abort snapshot', () => {
  const current = workspaceSnapshot(repository, ['input.txt'], {
    gitRead: (_repo, args) => {
      if (args[0] === 'branch') return 'fixture';
      if (args[0] === 'rev-list') assert.fail('no upstream comparison allowed');
      return '';
    },
  });
  assert.equal(current.upstream, 'NONE');
  assert.equal(current.aheadBehind, 'UNKNOWN');
});
test('17b configured upstream is compared and Git failures are not hidden', () => {
  const gitRead = (_repo, args) => {
    if (args[0] === 'branch') return 'fixture';
    if (args[0] === 'for-each-ref') return 'origin/fixture\n';
    if (args[0] === 'rev-list') return '2\t1\n';
    return '';
  };
  const current = workspaceSnapshot(repository, ['input.txt'], { gitRead });
  assert.equal(current.upstream, 'origin/fixture');
  assert.equal(current.aheadBehind, '2\t1');
  for (const command of ['for-each-ref', 'rev-list', 'branch']) {
    const failure = Object.assign(new Error('GIT_QUERY_FAILED'), { status: 128 });
    assert.throws(() => workspaceSnapshot(repository, ['input.txt'], {
      gitRead: (repo, args) => {
        if (args[0] === command) throw failure;
        return gitRead(repo, args);
      },
    }), (error) => error === failure);
  }
});
test('18 unsupported Windows device/UNC/ADS aliases fail closed', () => {
  for (const item of ['C:relative', '\\\\server\\share\\run', '\\\\?\\C:\\run',
    'C:/run/COM1.txt', 'C:/run/a?b', 'C:/run/a:stream'])
    assert.throws(() => absolute(item, 'win32'));
});
test('19 retained fixture location', () => {
  process.stdout.write(`B2_RETAINED_FIXTURES=${temp}\n`);
});
test('20 exclusive manifest write, read-back integrity, unknown outputs block admission', () => {
  const p = plan({ repository: actualRepository });
  const current = workspaceSnapshot(actualRepository, ['AGENTS.md']);
  const selected = ['package.json', 'vite.config.ts'];
  const result = initializeRun(p, current, { ...options, inputs: selected });
  const saved = JSON.parse(fs.readFileSync(result.manifestPath, 'utf8'));
  assert.equal(verifyManifest(saved, p, selected), true);
  assert.equal(assertBuildReady(p, current, selected).manifest.integrity.digest, saved.integrity.digest);
  const unknown = path.join(p.directories.renderer, 'old.js');
  fs.writeFileSync(unknown, 'old output', { flag: 'wx' });
  assert.throws(() => assertBuildReady(p, current, selected), /OUTPUT_UNKNOWN/u);
  assert.equal(fs.readFileSync(unknown, 'utf8'), 'old output');
  assert.throws(() => initializeRun(p, current, { ...options, inputs: selected }));
  assert.deepEqual(JSON.parse(fs.readFileSync(result.manifestPath, 'utf8')), saved);
});
test('21 invalid manifest inputs fail before directory creation', () => {
  const p = plan();
  assert.throws(() => initializeRun(p, baseline, { ...options, inputs: ['../outside'] }));
  untouched(p);
  assert.throws(() => canonical(new Array(2)));
  const cycle = {}; cycle.self = cycle;
  assert.throws(() => canonical(cycle));
  assert.throws(() => canonical(Object.defineProperty({}, 'value', { get() { throw new Error('getter'); } })),
    /INVALID_CANONICAL_PROPERTY/u);
});
test('22 initialized build configurations require matching selected inputs and no unknown output', () => {
  const p = plan({ repository: actualRepository });
  const current = workspaceSnapshot(actualRepository, ['AGENTS.md']);
  const configs = buildConfigurations(p, current);
  initializeRun(p, current, { ...options, inputs: configs.inputs });
  const ready = buildConfigurations(p, current, { initialized: true });
  assert.equal(ready.renderer.build.outDir, p.directories.renderer);
  assert.equal(ready.preload.build.outDir, p.directories.preload);
  assert.equal(ready.renderer.envDir, p.root);
  assert.ok(ready.inputs.includes('src/renderer/main.tsx'));
  fs.writeFileSync(path.join(p.directories.main, 'unknown.js'), 'retain', { flag: 'wx' });
  assert.throws(() => assertBuildReady(p, current, configs.inputs), /OUTPUT_UNKNOWN/u);
});
