import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { canonical } from './infrastructure.mjs';
import {
  createElectronObservationManifest,
  verifyElectronObservationManifest,
} from './electron-observation-manifest.mjs';

const binding = {
  runId: 'manifest-run',
  outputBindingDigest: 'a'.repeat(64),
  executableBindingDigest: 'b'.repeat(64),
  launchDescriptionDigest: 'c'.repeat(64),
};
const buildManifest = {
  payload: {
    schema: 'aas-isolation-manifest', version: 2, runId: 'manifest-run',
    createdAt: '2026-11-12T00:00:00.000Z', mode: 'infrastructure-only',
    layout: {}, inputs: [], entry: 'main.js', expectedOutputs: {},
    processes: [], limitations: [],
  },
  integrity: { algorithm: 'sha256', digest: '' },
};

test('observation manifest refuses an unverified or structurally invalid envelope', () => {
  assert.throws(
    () => createElectronObservationManifest(buildManifest, binding, {}),
    /INVALID_ELECTRON_OBSERVATION_MANIFEST/,
  );
});

test('observation manifest refuses a build/run binding mismatch before composition', () => {
  const mismatched = { ...buildManifest, payload: { ...buildManifest.payload, runId: 'other-run' } };
  assert.throws(
    () => createElectronObservationManifest(mismatched, binding, {}),
    /INVALID_ELECTRON_OBSERVATION_MANIFEST/,
  );
});

const digest = (value) => createHash('sha256').update(canonical(value)).digest('hex');
const validBuildManifest = {
  payload: { ...buildManifest.payload },
  integrity: { algorithm: 'sha256', digest: '' },
};
validBuildManifest.integrity.digest = digest(validBuildManifest.payload);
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
const observationManifest = {
  payload: observationPayload,
  integrity: { algorithm: 'sha256', digest: digest(observationPayload) },
};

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
    /INVALID_ELECTRON_OBSERVATION_MANIFEST/,
  );
});
