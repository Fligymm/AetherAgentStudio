import path from 'node:path';
import { absolute, canonical, expectedOutputs, within } from './infrastructure.mjs';

const roles = ['renderer', 'main', 'preload', 'profile', 'userData', 'sessionData',
  'database', 'logs', 'rawEvidence', 'reports', 'buildCache'];

// This is a preparation contract, never an executable launch configuration.
export function electronPreparationContract(plan, runId) {
  canonical(plan);
  if (typeof runId !== 'string' || !/^[a-zA-Z0-9-]{1,80}$/u.test(runId))
    throw new Error('ELECTRON_RUN_ID_REQUIRED');
  const root = absolute(plan.root);
  const repository = absolute(plan.repository);
  if (within(root, repository) || within(repository, root))
    throw new Error('ELECTRON_REPOSITORY_OVERLAP');
  if (!plan.directories || Object.keys(plan.directories).sort().join(',')
    !== [...roles].sort().join(',')) throw new Error('ELECTRON_DIRECTORY_ROLES');
  const seen = new Set();
  for (const role of roles) {
    const directory = absolute(plan.directories[role]);
    if (directory !== plan.directories[role] || path.dirname(directory) !== root)
      throw new Error('ELECTRON_DIRECT_CHILD_REQUIRED');
    const key = directory.toLowerCase();
    if (seen.has(key)) throw new Error('ELECTRON_DIRECTORY_COLLISION');
    seen.add(key);
  }
  const databaseFile = path.join(plan.directories.userData, 'data', 'aether.sqlite');
  return {
    schema: 'aas-electron-preparation/1', runId, root, repository,
    directories: { ...plan.directories },
    outputs: expectedOutputs(plan),
    runtimeDatabase: {
      file: databaseFile, wal: databaseFile + '-wal', shm: databaseFile + '-shm',
      source: 'DatabaseManager(userData)/data/aether.sqlite',
      reservedDatabaseDirectory: plan.directories.database,
      legacyLayoutDatabaseIsNotRuntimeDatabase: true,
    },
    launch: { status: 'NOT_RUN', executableConfiguration: false },
    blockers: [
      'REAL_MAIN_ISOLATION_INTERFACE_NOT_RUNTIME_VERIFIED',
      'EXTERNAL_MODULE_RESOLUTION_NOT_VERIFIED',
      'POST_BUILD_OUTPUT_ATTESTATION_NOT_VERIFIED',
      'PARENT_DIRECTORY_TRUST_NOT_VERIFIED',
      'PROCESS_IDENTITY_AND_TREE_OBSERVATION_NOT_VERIFIED',
    ],
    limitations: ['lexical-contract-only', 'not-filesystem-ownership-proof',
      'not-build-or-runtime-evidence', 'no-cleanup-authorization'],
  };
}

export function strictCaseAdmission(raw, derived) {
  const accepted = (result) => {
    if (!result || typeof result !== 'object') return false;
    try { canonical(result); } catch { return false; }
    return Object.keys(result).sort().join(',')
      === 'armedSource,code,explicitExit,monitorOrigin,parentTermination,policy,signal,survived'
      && result.policy === 'strict' && result.monitorOrigin === 'unhandledRejection'
      && Number.isInteger(result.code) && result.code > 0 && result.code <= 255
      && result.signal === null
      && result.parentTermination === false && result.explicitExit === false
      && result.survived === false;
  };
  const eligible = accepted(raw) && raw.armedSource === 'raw'
    && accepted(derived) && derived.armedSource === 'derived';
  return {
    status: eligible ? 'ELIGIBLE' : 'NOT_RUN',
    scope: 'supplied-evidence-classification-only',
    reason: eligible ? 'SUPPLIED_FATAL_FIELDS_MATCHED' : 'STRICT_POLICY_PREFLIGHT_REQUIRED',
  };
}
