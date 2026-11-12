import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import process from 'node:process';
import { electronPreparationContract, strictCaseAdmission } from './electron-launch-contract.mjs';
import { assessElectronPreparation } from './electron-preflight.mjs';

// Pure tests: no fixture directories, real preflight, Electron, or database.
function plan() {
  const base = path.parse(process.cwd()).root;
  const root = path.join(base, 'aas-preparation-test');
  const directories = Object.fromEntries(['renderer', 'main', 'preload', 'profile',
    'userData', 'sessionData', 'database', 'logs', 'rawEvidence', 'reports', 'buildCache']
    .map((role) => [role, path.join(root, role)]));
  return { repository: path.join(base, 'aas-source-test'), root, directories };
}

test('runtime database follows production userData, not the legacy database role', () => {
  const p = plan(), result = electronPreparationContract(p, 'prepare-1');
  assert.equal(result.runtimeDatabase.file, path.join(p.directories.userData, 'data', 'aether.sqlite'));
  assert.equal(result.runtimeDatabase.wal, result.runtimeDatabase.file + '-wal');
  assert.equal(result.runtimeDatabase.shm, result.runtimeDatabase.file + '-shm');
  assert.equal(result.runtimeDatabase.reservedDatabaseDirectory, p.directories.database);
  assert.equal(result.launch.status, 'NOT_RUN');
  assert.equal(result.launch.executableConfiguration, false);
});

test('invalid run IDs, missing roles, aliases, overlap and escapes are rejected', () => {
  assert.throws(() => electronPreparationContract(plan(), '../run'));
  const p = plan();
  delete p.directories.logs;
  assert.throws(() => electronPreparationContract(p, 'run'));
  for (const value of [plan().repository, plan().root,
    path.join(plan().root, 'nested', 'renderer')]) {
    const changed = plan();
    changed.directories.renderer = value;
    assert.throws(() => electronPreparationContract(changed, 'run'));
  }
  const collision = plan();
  collision.directories.sessionData = collision.directories.userData;
  assert.throws(() => electronPreparationContract(collision, 'run'));
  const overlap = plan();
  overlap.repository = overlap.root;
  assert.throws(() => electronPreparationContract(overlap, 'run'));
});

test('workspace mismatch remains NOT_RUN and omits untrusted error contents', () => {
  let calls = 0;
  const result = assessElectronPreparation(plan(), {}, 'run', {
    checkWorkspace() { calls++; throw new Error('PRIVATE_PATH_OR_SECRET'); },
  });
  assert.equal(calls, 1);
  assert.equal(result.status, 'NOT_RUN');
  assert.equal(result.preparation, 'REFUSED');
  assert.equal(JSON.stringify(result).includes('PRIVATE'), false);
  assert.equal(Object.values(result.operations).every((value) => value === false), true);
});

test('invalid contract refuses before workspace access', () => {
  const result = assessElectronPreparation(plan(), {}, '../run', {
    checkWorkspace() { assert.fail('must not access workspace'); },
  });
  assert.equal(result.preparation, 'REFUSED');
});

test('matching workspace is preparation evidence, never launch authorization', () => {
  const p = plan();
  const result = assessElectronPreparation(p, {}, 'run', { checkWorkspace: () => p });
  assert.equal(result.preparation, 'WORKSPACE_PREFLIGHT_MATCHED');
  assert.equal(result.status, 'NOT_RUN');
  assert.equal(result.contract.blockers.includes('REAL_MAIN_ISOLATION_INTERFACE_NOT_RUNTIME_VERIFIED'), true);
  assert.equal(Object.values(result.operations).every((value) => value === false), true);
});

test('layout changes between checks fail closed', () => {
  const changed = plan();
  changed.directories.logs = path.join(changed.root, 'other-logs');
  assert.equal(assessElectronPreparation(plan(), {}, 'run', {
    checkWorkspace: () => changed,
  }).preparation, 'REFUSED');
});

const fatal = (armedSource) => ({ armedSource, policy: 'strict',
  monitorOrigin: 'unhandledRejection', code: 1, signal: null,
  parentTermination: false, explicitExit: false, survived: false });
test('strict admission requires both independent raw and derived fatal observations', () => {
  assert.equal(strictCaseAdmission(fatal('raw'), fatal('derived')).status, 'ELIGIBLE');
  for (const patch of [{ policy: 'warn-with-error-code' }, { code: 0 }, { code: null },
    { code: -1 }, { code: 256 },
    { signal: 'SIGTERM' }, { parentTermination: true }, { explicitExit: true },
    { survived: true }, { monitorOrigin: 'uncaughtException' }, { armedSource: 'raw' },
    { extra: true }]) {
    assert.equal(strictCaseAdmission(fatal('raw'), { ...fatal('derived'), ...patch }).status, 'NOT_RUN');
  }
  assert.equal(strictCaseAdmission(null, fatal('derived')).status, 'NOT_RUN');
  assert.equal(strictCaseAdmission(fatal('raw'), null).status, 'NOT_RUN');
});
