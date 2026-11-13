import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { EventEmitter } from 'node:events';
import path from 'node:path';
import process from 'node:process';
import { canonical } from './infrastructure.mjs';
import { buildEvidence } from './build-evidence.mjs';
import { bindElectronOutputs } from './electron-launch-preparation.mjs';
import { bindElectronExecutable, prepareElectronProcess } from './electron-process-preparation.mjs';
import { observeBoundElectronProcess } from './electron-observation-evidence.mjs';
import {
  createElectronObservationManifest,
  verifyElectronObservationManifest,
} from './electron-observation-manifest.mjs';

const digest = (value) => createHash('sha256').update(canonical(value)).digest('hex');
const clone = (value) => JSON.parse(canonical(value));
const seal = (payload) => ({ payload, integrity: { algorithm: 'sha256', digest: digest(payload) } });
const invalid = { message: 'INVALID_ELECTRON_OBSERVATION_MANIFEST' };

const binding = {
  runId: 'manifest-run',
  outputBindingDigest: 'a'.repeat(64),
  executableBindingDigest: 'b'.repeat(64),
  launchDescriptionDigest: 'c'.repeat(64),
};

const buildPayload = () => ({
  schema: 'aas-isolation-manifest', version: 2, runId: 'manifest-run',
  createdAt: '2026-11-12T00:00:00.000Z', mode: 'infrastructure-only',
  layout: {}, inputs: [], entry: 'main.js', expectedOutputs: {},
  processes: [], limitations: [],
});
const infrastructureManifest = () => seal(buildPayload());
const isolatedBuildManifest = (buildConfiguration = realBuildConfiguration()) =>
  seal({ ...buildPayload(), mode: 'isolated-build', buildConfiguration });

// The same producer used by build-entry.mjs finalize(), not a hand-written shape.
function realBuildConfiguration() {
  const outDir = (role) => path.join(path.parse(process.cwd()).root,
    'aas-build-configuration-fixture', role);
  const resolved = (role) => ({
    root: outDir('repository'), mode: 'production', base: '/',
    build: { outDir: outDir(role) },
    plugins: [{ name: 'fixture-plugin' }], resolve: {}, css: {}, env: {},
  });
  const configurations = {
    main: { fileNames: ['fixture.ts'], options: { outDir: outDir('main') } },
    renderer: { build: { outDir: outDir('renderer') } },
    preload: { build: { outDir: outDir('preload') } },
    expectedOutputs: { mainFiles: [path.join(outDir('main'), 'electron/main/main.js')] },
  };
  const sessions = {
    renderer: { config: resolved('renderer') }, preload: { config: resolved('preload') },
  };
  const toolchain = { node: 'test-node',
    packages: { typescript: { version: 'test-ts' }, vite: { version: 'test-vite' } } };
  const environment = { nodeEnv: 'unset', secrets: {
    OPENAI_API_KEY: false, ANTHROPIC_API_KEY: false, GITHUB_TOKEN: false } };
  return buildEvidence(configurations, sessions, toolchain, environment);
}

// Real producer/validator fixture from electron-observation-evidence.test.mjs.
// All files and child events are simulated; no process is spawned and no disk is read.
function evidenceFixture() {
  const root = path.join(path.parse(process.cwd()).root, 'aas-observation-manifest-fixture');
  const file = path.join(path.parse(root).root, 'electron-fixture.exe');
  const directories = Object.fromEntries(['renderer', 'main', 'preload', 'profile',
    'userData', 'sessionData', 'database', 'logs', 'rawEvidence', 'reports', 'buildCache']
    .map((role) => [role, path.join(root, role)]));
  const prepared = {
    layout: { root, repository: path.join(path.parse(root).root,
      'aas-observation-manifest-repository'), directories },
    manifest: { payload: { runId: 'manifest-run' }, integrity: { digest: 'a'.repeat(64) } },
    configurations: { expectedOutputs: { mainFiles: [path.join(root, 'main/electron/main/main.js')] } },
  };
  let offset = 0, tick = 0;
  const bytes = Buffer.from('simulated executable');
  const stat = (target = file) => ({
    dev: 1n, ino: 2n, size: BigInt(bytes.length), mtimeNs: 3n, ctimeNs: 4n, birthtimeNs: 5n,
    isFile: () => target === file, isDirectory: () => target !== file,
    isSymbolicLink: () => false,
  });
  const io = {
    inspect: (target) => target, stat, fstat: () => stat(file),
    open() { offset = 0; return 1; }, close() {},
    read(_fd, buffer) { const count = bytes.copy(buffer, 0, offset); offset += count; return count; },
  };
  const launchDependencies = {
    ownership() {}, recheck() {},
    inventory(dir) {
      return [{ path: { main: 'electron/main/main.js', renderer: 'index.html',
        preload: 'preload.cjs' }[path.basename(dir)], type: 'file', size: 1,
      sha256: 'b'.repeat(64) }];
    },
  };
  const outputBinding = bindElectronOutputs(prepared, launchDependencies);
  const executableBinding = bindElectronExecutable(file, io);
  const options = {
    cwd: root, platform: process.platform,
    environment: process.platform === 'win32'
      ? { SystemRoot: 'C:\\Windows', WINDIR: 'C:\\Windows', TOKEN: 'parent-secret' }
      : { TOKEN: 'parent-secret' },
  };
  const child = new EventEmitter();
  child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.pid = 100;
  child.kill = () => { throw new Error('no kill allowed'); };
  const processDependencies = { io, launchDependencies };
  const description = prepareElectronProcess(prepared, outputBinding, executableBinding,
    options, processDependencies);
  const session = observeBoundElectronProcess(prepared, outputBinding, executableBinding,
    options, child, {
      processDependencies,
      clock: () => ({ wallTime: new Date(1700000000000 + tick).toISOString(), monotonicMs: tick++ }),
    });
  child.emit('spawn');
  child.stdout.emit('data', 'DRAINED\n');
  child.stdout.emit('end'); child.stderr.emit('end');
  child.emit('exit', 0, null); child.emit('close', 0, null);
  const evidence = session.snapshot();
  const expectedBinding = {
    runId: prepared.manifest.payload.runId,
    outputBindingDigest: outputBinding.integrity.digest,
    executableBindingDigest: executableBinding.integrity.digest,
    launchDescriptionDigest: digest(description),
  };
  return { evidence, expectedBinding };
}

test('observation manifest refuses an unverified or structurally invalid envelope', () => {
  assert.throws(
    () => createElectronObservationManifest(infrastructureManifest(), binding, {}),
    invalid,
  );
});

test('observation manifest refuses a build/run binding mismatch before composition', () => {
  const mismatched = seal({ ...buildPayload(), runId: 'other-run' });
  assert.throws(
    () => createElectronObservationManifest(mismatched, binding, {}),
    invalid,
  );
});

const validBuildManifest = seal(buildPayload());
const observationPayload = {
  schema: 'aas-electron-observation-manifest/1',
  runId: 'manifest-run',
  buildManifestDigest: validBuildManifest.integrity.digest,
  binding,
  evidence: {
    integrityDigest: 'd'.repeat(64),
    status: 'CAPTURED_ADAPTER_EVIDENCE',
    classification: 'CAPTURED',
    scope: 'SUPPLIED_PROCESS_ADAPTER_ONLY',
    runtimeVerification: 'NOT_VERIFIED',
    processTree: 'UNKNOWN',
    externalStop: 'EVIDENCE_INSUFFICIENT',
  },
  authorization: {
    executionAuthorized: false,
    cleanupAuthorized: false,
    archiveWritten: false,
  },
  limitations: [],
};
const observationManifest = seal(observationPayload);

test('observation manifest verifier accepts a bound, intact build manifest', () => {
  assert.equal(
    verifyElectronObservationManifest(observationManifest, validBuildManifest, binding),
    true,
  );
});

test('observation manifest verifier rechecks the build payload digest', () => {
  const tamperedBuild = {
    payload: { ...validBuildManifest.payload, mode: 'tampered' },
    integrity: validBuildManifest.integrity,
  };
  assert.throws(
    () => verifyElectronObservationManifest(observationManifest, tamperedBuild, binding),
    invalid,
  );
});

test('observation manifest create → verify closes the loop for infrastructure-only builds', () => {
  const { evidence, expectedBinding } = evidenceFixture();
  const build = infrastructureManifest();
  const created = createElectronObservationManifest(build, expectedBinding, evidence);
  assert.equal(created.payload.schema, 'aas-electron-observation-manifest/1');
  assert.equal(created.payload.buildManifestDigest, build.integrity.digest);
  assert.equal(created.payload.authorization.executionAuthorized, false);
  assert.equal(created.integrity.digest, digest(created.payload));
  assert.equal(verifyElectronObservationManifest(created, build, expectedBinding), true);
});

test('observation manifest create → verify closes the loop for isolated builds with real buildConfiguration', () => {
  const { evidence, expectedBinding } = evidenceFixture();
  const build = isolatedBuildManifest();
  assert.equal(build.payload.mode, 'isolated-build');
  assert.equal(build.payload.buildConfiguration.schema, 'aas-build-configuration/2');
  assert.match(build.payload.buildConfiguration.configurationDigest, /^[a-f0-9]{64}$/u);

  const created = createElectronObservationManifest(build, expectedBinding, evidence);
  assert.equal(created.payload.schema, 'aas-electron-observation-manifest/1');
  assert.equal(created.payload.buildManifestDigest, build.integrity.digest);
  // The observation schema is unchanged: no buildConfiguration copy was introduced.
  assert.deepEqual(Object.keys(created.payload).sort(), ['authorization', 'binding',
    'buildManifestDigest', 'evidence', 'limitations', 'runId', 'schema']);
  assert.equal(Object.hasOwn(created.payload, 'buildConfiguration'), false);
  assert.equal(verifyElectronObservationManifest(created, build, expectedBinding), true);
});

test('observation manifest verifier refuses tampered create output', () => {
  const { evidence, expectedBinding } = evidenceFixture();
  const build = infrastructureManifest();
  const created = createElectronObservationManifest(build, expectedBinding, evidence);

  const unsealed = clone(created);
  unsealed.payload.evidence.scope = 'TAMPERED';
  assert.throws(() => verifyElectronObservationManifest(unsealed, build, expectedBinding), invalid);

  for (const change of [
    (p) => { p.buildManifestDigest = 'f'.repeat(64); },
    (p) => { p.runId = 'other-run'; },
    (p) => { p.binding.outputBindingDigest = 'f'.repeat(64); },
    (p) => { p.evidence.scope = 'TAMPERED'; },
    (p) => { p.evidence.runtimeVerification = 'VERIFIED'; },
    (p) => { p.evidence.processTree = 'STOPPED'; },
    (p) => { p.evidence.externalStop = 'STOPPED'; },
    (p) => { p.authorization.cleanupAuthorized = true; },
    (p) => { p.limitations = 'none'; },
    (p) => { p.extra = 'unexpected'; },
  ]) {
    const forged = clone(created);
    change(forged.payload);
    forged.integrity.digest = digest(forged.payload);
    assert.throws(() => verifyElectronObservationManifest(forged, build, expectedBinding), invalid);
  }
});

test('observation manifest refuses buildConfiguration tampering that bypasses the build digest', () => {
  const { evidence, expectedBinding } = evidenceFixture();
  const build = isolatedBuildManifest();
  const created = createElectronObservationManifest(build, expectedBinding, evidence);

  const tampered = clone(build);
  tampered.payload.buildConfiguration.configurationDigest = 'f'.repeat(64);
  assert.throws(() => createElectronObservationManifest(tampered, expectedBinding, evidence), invalid);
  assert.throws(() => verifyElectronObservationManifest(created, tampered, expectedBinding), invalid);

  // A resealed build manifest is a different build; the retained observation
  // manifest still binds the original digest and must refuse it.
  const resealed = clone(tampered);
  resealed.integrity.digest = digest(resealed.payload);
  assert.throws(() => verifyElectronObservationManifest(created, resealed, expectedBinding), invalid);
  const recreated = createElectronObservationManifest(resealed, expectedBinding, evidence);
  assert.equal(verifyElectronObservationManifest(recreated, resealed, expectedBinding), true);
});

test('observation manifest refuses buildConfiguration/mode mismatches on both sides', () => {
  const { evidence, expectedBinding } = evidenceFixture();
  const configuration = realBuildConfiguration();
  const created = createElectronObservationManifest(infrastructureManifest(),
    expectedBinding, evidence);
  for (const manifest of [
    seal({ ...buildPayload(), mode: 'infrastructure-only', buildConfiguration: configuration }),
    seal({ ...buildPayload(), mode: 'isolated-build' }),
    seal({ ...buildPayload(), mode: 'unknown-mode' }),
    seal({ ...buildPayload(), mode: 'unknown-mode', buildConfiguration: configuration }),
  ]) {
    assert.throws(() => createElectronObservationManifest(manifest, expectedBinding, evidence), invalid);
    assert.throws(() => verifyElectronObservationManifest(created, manifest, expectedBinding), invalid);
  }
});

test('observation manifest refuses unknown build payload keys', () => {
  const { evidence, expectedBinding } = evidenceFixture();
  const configuration = realBuildConfiguration();
  const created = createElectronObservationManifest(infrastructureManifest(),
    expectedBinding, evidence);
  for (const manifest of [
    seal({ ...buildPayload(), adapter: 'unexpected' }),
    seal({ ...buildPayload(), mode: 'isolated-build', buildConfiguration: configuration,
      adapter: 'unexpected' }),
  ]) {
    assert.throws(() => createElectronObservationManifest(manifest, expectedBinding, evidence), invalid);
    assert.throws(() => verifyElectronObservationManifest(created, manifest, expectedBinding), invalid);
  }
});

test('observation manifest refuses non-data, accessor and oversized buildConfiguration', () => {
  const { evidence, expectedBinding } = evidenceFixture();
  const rawManifest = (buildConfiguration) => ({
    payload: { ...buildPayload(), mode: 'isolated-build', buildConfiguration },
    integrity: { algorithm: 'sha256', digest: 'a'.repeat(64) },
  });

  // These values are canonical-encodable, so give the manifest a real digest.
  // The rejection then comes from assertBuildConfiguration, not a digest mismatch.
  for (const configuration of [null, [], 'unexpected']) {
    const manifest = seal({
      ...buildPayload(), mode: 'isolated-build', buildConfiguration: configuration,
    });
    assert.throws(() => createElectronObservationManifest(
      manifest, expectedBinding, evidence), invalid);
  }

  // These values cannot form a canonical payload at all; the fixed error is the
  // end-to-end rejection even though a digest cannot be produced for them.
  for (const configuration of [
    Object.assign(Object.create(null), { schema: 'aas-build-configuration/2' }),
    { schema: 'aas-build-configuration/2', hook: () => {} },
    { schema: 'aas-build-configuration/2', [Symbol('hidden')]: true },
  ]) {
    assert.throws(() => createElectronObservationManifest(
      rawManifest(configuration), expectedBinding, evidence), invalid);
  }

  let reads = 0;
  const accessor = {};
  Object.defineProperty(accessor, 'compiler', {
    enumerable: true, get() { reads++; throw new Error('getter-secret'); },
  });
  assert.throws(() => createElectronObservationManifest(
    rawManifest(accessor), expectedBinding, evidence), invalid);
  assert.equal(reads, 0);

  // Canonical for exactly 1 MiB, but the encoded configuration exceeds the
  // bounded digest input. The build digest itself is valid, so the bound rejects.
  const oversized = seal({
    ...buildPayload(), mode: 'isolated-build',
    buildConfiguration: { schema: 'aas-build-configuration/2', note: 'x'.repeat(1024 * 1024) },
  });
  assert.throws(() => createElectronObservationManifest(
    oversized, expectedBinding, evidence), invalid);
});