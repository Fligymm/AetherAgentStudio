import test from 'node:test';
import assert from 'node:assert/strict';
import { createElectronObservationManifest } from './electron-observation-manifest.mjs';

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
