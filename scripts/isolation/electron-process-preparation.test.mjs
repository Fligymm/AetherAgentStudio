import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import process from 'node:process';
import { Buffer } from 'node:buffer';
import { bindElectronExecutable, restrictedEnvironment,
  prepareElectronProcess } from './electron-process-preparation.mjs';
import { bindElectronOutputs } from './electron-launch-preparation.mjs';

// Synthetic open file and metadata; no filesystem fixture or subprocess.
export function executableFixture() {
  let content = Buffer.from('electron fixture'), offset = 0;
  const file = path.join(path.parse(process.cwd()).root, 'electron-fixture', 'electron.exe');
  const stat = () => ({
    dev: 1n, ino: 2n, size: BigInt(content.length), mtimeNs: 3n, ctimeNs: 4n, birthtimeNs: 5n,
    isFile: () => true, isSymbolicLink: () => false, isDirectory: () => true,
  });
  const io = {
    inspect: (p) => p, stat, fstat: stat,
    open() { offset = 0; return 1; }, close() {},
    read(_fd, buffer) {
      const count = content.copy(buffer, 0, offset);
      offset += count; return count;
    },
  };
  return { file, io, change() { content = Buffer.from('changed executable'); } };
}

test('executable identity is read-only and distinguishes hashes from authentication', () => {
  const f = executableFixture(), binding = bindElectronExecutable(f.file, f.io);
  assert.equal(binding.payload.path, f.file);
  assert.equal(binding.payload.size, 16);
  assert.match(binding.payload.sha256, /^[a-f0-9]{64}$/u);
  assert.equal(binding.payload.digitalSignature, 'NOT_VERIFIED');
  assert.equal(binding.payload.packageVersion, 'NOT_OBSERVED');
  assert.equal(binding.payload.sourceAuthentication, 'NOT_VERIFIED');
  f.change();
  assert.notDeepEqual(bindElectronExecutable(f.file, f.io), binding);
});

test('invalid, noncanonical, linked, nonfile and unreadable executables fail closed', () => {
  const f = executableFixture();
  for (const file of ['electron.exe', '', path.dirname(f.file) + path.sep + '.' + path.sep + 'electron.exe'])
    assert.throws(() => bindElectronExecutable(file, f.io));
  for (const method of ['inspect', 'stat', 'open', 'read', 'fstat']) {
    assert.throws(() => bindElectronExecutable(f.file, {
      ...f.io, [method]() { throw new Error('private failure'); },
    }), /UNVERIFIABLE/u);
  }
  for (const override of [{ isFile: () => false }, { isSymbolicLink: () => true }, { size: 0n }]) {
    assert.throws(() => bindElectronExecutable(f.file, {
      ...f.io, stat: () => ({ ...f.io.stat(), ...override }),
    }), /UNVERIFIABLE/u);
  }
  let closed = false;
  assert.throws(() => bindElectronExecutable(f.file, {
    ...f.io, fstat: () => ({ ...f.io.stat(), ino: 99n }), close() { closed = true; },
  }));
  assert.equal(closed, true);
});

test('Windows environment allowlist excludes runtime pollution and credentials', () => {
  const windows = 'C:\\Windows';
  const env = restrictedEnvironment({ SystemRoot: windows, WINDIR: windows,
    NODE_OPTIONS: '--inspect', node_path: 'bad', ELECTRON_RUN_AS_NODE: '1',
    PATH: 'bad', API_KEY: 'private', AAS_ELECTRON_ISOLATION: 'bad' }, '{}', 'win32');
  assert.deepEqual(Object.keys(env).sort(), ['AAS_ELECTRON_ISOLATION', 'SystemRoot', 'WINDIR']);
  assert.equal(env.AAS_ELECTRON_ISOLATION, '{}');
  assert.throws(() => restrictedEnvironment({ SystemRoot: windows, systemroot: windows,
    WINDIR: windows }, '{}', 'win32'), /DUPLICATE/u);
  assert.throws(() => restrictedEnvironment({}, '{}', 'win32'), /REQUIRED/u);
  assert.throws(() => restrictedEnvironment({ SystemRoot: 'relative', WINDIR: windows }, '{}', 'win32'));
});

function processFixture() {
  const f = executableFixture();
  const root = path.join(path.parse(f.file).root, 'aas-process-fixture');
  const directories = Object.fromEntries(['renderer', 'main', 'preload', 'profile',
    'userData', 'sessionData', 'database', 'logs', 'rawEvidence', 'reports', 'buildCache']
    .map((role) => [role, path.join(root, role)]));
  const prepared = {
    layout: { root, repository: path.join(path.parse(root).root, 'aas-repository'), directories },
    manifest: { payload: { runId: 'process-test' }, integrity: { digest: 'a'.repeat(64) } },
    configurations: { expectedOutputs: { mainFiles: [path.join(root, 'main/electron/main/main.js')] } },
  };
  let changed = false, inventories = 0;
  const launchDependencies = {
    recheck() {}, ownership() {},
    inventory(dir) {
      inventories++;
      return [{ path: { main: 'electron/main/main.js', renderer: 'index.html',
        preload: 'preload.cjs' }[path.basename(dir)],
      type: 'file', size: 1, sha256: (changed ? 'c' : 'b').repeat(64) }];
    },
  };
  const binding = bindElectronOutputs(prepared, launchDependencies);
  const executable = bindElectronExecutable(f.file, f.io);
  const options = { cwd: root, platform: process.platform,
    environment: process.platform === 'win32' ? {
      SystemRoot: 'C:\\Windows', WINDIR: 'C:\\Windows', NODE_OPTIONS: '--inspect',
      ELECTRON_RUN_AS_NODE: '1', SECRET: 'not-in-child', TEMP: 'C:\\shared',
    } : { NODE_OPTIONS: '--inspect', SECRET: 'not-in-child' } };
  const dependencies = { io: f.io, launchDependencies };
  return { ...f, prepared, binding, executable, options, dependencies,
    changeOutputs() { changed = true; }, inventories: () => inventories };
}

test('output configuration, executable, isolated cwd and fixed args form a NOT_RUN description', () => {
  const f = processFixture();
  const result = prepareElectronProcess(f.prepared, f.binding, f.executable, f.options, f.dependencies);
  assert.equal(result.status, 'NOT_RUN');
  assert.equal(result.authorized, false);
  assert.equal(result.options.shell, false);
  assert.deepEqual(result.args, [f.prepared.configurations.expectedOutputs.mainFiles[0]]);
  const config = JSON.parse(result.options.env.AAS_ELECTRON_ISOLATION);
  assert.equal(config.runId, 'process-test');
  assert.equal(config.mainEntry, result.args[0]);
  assert.equal(result.options.env.SECRET, undefined);
  assert.equal(result.options.env.NODE_OPTIONS, undefined);
  if (process.platform === 'win32')
    assert.equal(result.options.env.TEMP, f.prepared.layout.directories.userData);
  assert.equal(f.inventories(), 9); // Capture, initial recheck, final recheck.
});

test('changed executable bytes, identities, paths and output bindings block descriptions', () => {
  for (const mutate of [
    (f) => f.change(),
    (f) => { f.executable.payload.path = path.join(path.dirname(f.file), 'other.exe'); },
    (f) => { f.dependencies.io = { ...f.io, fstat: () => ({ ...f.io.stat(), ino: 99n }) }; },
    (f) => f.changeOutputs(),
    (f) => { f.binding.payload.runId = 'tampered'; },
    (f) => { f.dependencies.launchDependencies.recheck = () => { throw new Error('inputs'); }; },
    (f) => { f.dependencies.launchDependencies.ownership = () => { throw new Error('owner'); }; },
    (f) => { f.dependencies.io = { ...f.io, close() { throw new Error('private'); } }; },
  ]) {
    const f = processFixture(); mutate(f);
    assert.throws(() => prepareElectronProcess(f.prepared, f.binding, f.executable,
      f.options, f.dependencies));
  }
});

test('file mutation during reading and path reinspection failures are refused', () => {
  for (const fault of ['metadata', 'path', 'read-size']) {
    const f = executableFixture();
    let reads = 0, inspections = 0;
    assert.throws(() => bindElectronExecutable(f.file, {
      ...f.io,
      inspect(file) {
        if (++inspections > 1 && fault === 'path') throw new Error('reparse');
        return file;
      },
      stat() {
        return { ...f.io.stat(), mtimeNs: fault === 'metadata' && reads > 0 ? 99n : 3n };
      },
      read(fd, buffer) {
        reads++;
        return fault === 'read-size' ? buffer.length + 1 : f.io.read(fd, buffer);
      },
    }), /UNVERIFIABLE/u);
  }
});

test('arbitrary command options, cwd escape and final output races are refused', () => {
  for (const options of [
    { args: ['--inspect'] }, { shell: true }, { executable: 'other' },
    { cwd: process.cwd() }, { platform: 'other' },
  ]) {
    const f = processFixture();
    assert.throws(() => prepareElectronProcess(f.prepared, f.binding, f.executable,
      { ...f.options, ...options }, f.dependencies));
  }
  const f = processFixture();
  f.dependencies.io = { ...f.io, close() { f.changeOutputs(); } };
  assert.throws(() => prepareElectronProcess(f.prepared, f.binding, f.executable,
    f.options, f.dependencies), /OUTPUTS_CHANGED/u);
});
