import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { canonical } from './infrastructure.mjs';
import { validateElectronObservationEvidence } from './electron-evidence-validation.mjs';

const sha256 = (value) => createHash('sha256').update(canonical(value)).digest('hex');
const digest = (value) => createHash('sha256').update(canonical(value)).digest('hex');
const fail = () => { throw new Error('INVALID_ELECTRON_OBSERVATION_MANIFEST'); };
const keys = (value, expected) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).sort().join(',') !== expected.slice().sort().join(',')) fail();
};
const runId = (value) => typeof value === 'string' && /^[a-zA-Z0-9-]{1,80}$/u.test(value);
const binding = (value) => {
  keys(value, ['runId', 'outputBindingDigest', 'executableBindingDigest', 'launchDescriptionDigest']);
  if (!runId(value.runId)
    || ![value.outputBindingDigest, value.executableBindingDigest, value.launchDescriptionDigest]
      .every((item) => typeof item === 'string' && /^[a-f0-9]{64}$/u.test(item))) fail();
};
const buildPayloadKeys = ['schema', 'version', 'runId', 'createdAt', 'mode', 'layout',
  'inputs', 'entry', 'expectedOutputs', 'processes', 'limitations'];
const buildModes = ['infrastructure-only', 'isolated-build'];
// buildConfiguration is opaque build evidence produced by build-evidence.mjs. It is
// accepted only as bounded canonical data so the build manifest digest covers every
// byte of it without adding a second, separately trusted representation.
const MAX_BUILD_CONFIGURATION_BYTES = 1024 * 1024;
const assertBuildConfiguration = (value) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.getPrototypeOf(value) !== Object.prototype
    || Object.getOwnPropertySymbols(value).length) fail();
  let encoded;
  try { encoded = canonical(value); } catch { fail(); }
  if (Buffer.byteLength(encoded, 'utf8') > MAX_BUILD_CONFIGURATION_BYTES) fail();
};
const assertBuildManifest = (value) => {
  keys(value, ['payload', 'integrity']);
  keys(value.integrity, ['algorithm', 'digest']);
  if (value.integrity.algorithm !== 'sha256'
    || !/^[a-f0-9]{64}$/u.test(value.integrity.digest)) fail();
  const payload = value.payload;
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) fail();
  const descriptor = Object.getOwnPropertyDescriptor(payload, 'buildConfiguration');
  const hasBuildConfiguration = descriptor !== undefined;
  // Only buildConfiguration may extend the base payload; any other extra key fails.
  keys(payload, hasBuildConfiguration
    ? [...buildPayloadKeys, 'buildConfiguration'] : buildPayloadKeys);
  if (hasBuildConfiguration) {
    if (!Object.hasOwn(descriptor, 'value') || !descriptor.enumerable) fail();
    // Validate the configuration before hashing the whole payload so the
    // 1 MiB bound is applied before the expensive canonical digest.
    assertBuildConfiguration(descriptor.value);
  }
  if (value.integrity.digest !== sha256(payload)) fail();
  // Read payload fields only after the digest's canonical pass. This preserves
  // the accessor rejection and avoids invoking getters during composition.
  if (!buildModes.includes(payload.mode)
    || (payload.mode === 'isolated-build') !== hasBuildConfiguration) fail();
  if (payload.schema !== 'aas-isolation-manifest'
    || payload.version !== 2
    || !runId(payload.runId)) fail();
};

// Compose already validated evidence without adding execution, archive, or cleanup authority.
export function createElectronObservationManifest(buildManifest, expectedBinding, envelope) {
  try {
    assertBuildManifest(buildManifest);
    binding(expectedBinding);
    if (buildManifest.payload.runId !== expectedBinding.runId) fail();

    const validated = validateElectronObservationEvidence(envelope, expectedBinding);
    const evidence = validated.evidence;
    if (evidence.payload.binding.runId !== buildManifest.payload.runId) fail();
    const payload = {
      schema: 'aas-electron-observation-manifest/1',
      runId: buildManifest.payload.runId,
      buildManifestDigest: buildManifest.integrity.digest,
      binding: JSON.parse(canonical(expectedBinding)),
      evidence: {
        integrityDigest: envelope.integrity.digest,
        status: evidence.payload.evidenceStatus,
        classification: evidence.payload.observation.classification,
        scope: evidence.payload.scope,
        runtimeVerification: validated.runtimeVerification,
        processTree: validated.processTree,
        externalStop: evidence.payload.externalStop,
      },
      authorization: {
        executionAuthorized: false,
        cleanupAuthorized: false,
        archiveWritten: false,
      },
      limitations: [
        'digest-is-not-source-authentication',
        'supplied-adapter-evidence-only',
        'no-independent-process-identity',
        'no-descendant-observation',
        'no-raw-evidence-archive',
        'not-a-real-lifecycle-verification',
      ],
    };
    const detached = JSON.parse(canonical(payload));
    return { payload: detached, integrity: { algorithm: 'sha256', digest: digest(detached) } };
  } catch (error) {
    if (error?.message === 'INVALID_ELECTRON_OBSERVATION_EVIDENCE') fail();
    fail();
  }
}

export function verifyElectronObservationManifest(manifest, buildManifest, expectedBinding) {
  try {
    assertBuildManifest(buildManifest);
    keys(manifest, ['payload', 'integrity']);
    keys(manifest.integrity, ['algorithm', 'digest']);
    if (manifest.integrity.algorithm !== 'sha256'
      || manifest.integrity.digest !== digest(manifest.payload)) fail();
    binding(expectedBinding);
    if (buildManifest.payload.runId !== expectedBinding.runId) fail();
    keys(manifest.payload, ['schema', 'runId', 'buildManifestDigest', 'binding',
      'evidence', 'authorization', 'limitations']);
    keys(manifest.payload.evidence, ['integrityDigest', 'status', 'classification',
      'scope', 'runtimeVerification', 'processTree', 'externalStop']);
    keys(manifest.payload.authorization, ['executionAuthorized', 'cleanupAuthorized',
      'archiveWritten']);
    if (manifest.payload.schema !== 'aas-electron-observation-manifest/1'
      || manifest.payload.runId !== expectedBinding.runId
      || manifest.payload.buildManifestDigest !== buildManifest.integrity.digest
      || canonical(manifest.payload.binding) !== canonical(expectedBinding)
      || manifest.payload.evidence.scope !== 'SUPPLIED_PROCESS_ADAPTER_ONLY'
      || manifest.payload.evidence.runtimeVerification !== 'NOT_VERIFIED'
      || manifest.payload.evidence.processTree !== 'UNKNOWN'
      || manifest.payload.evidence.externalStop !== 'EVIDENCE_INSUFFICIENT'
      || Object.values(manifest.payload.authorization).some((value) => value !== false)
      || !Array.isArray(manifest.payload.limitations)) fail();
    return true;
  } catch { fail(); }
}
