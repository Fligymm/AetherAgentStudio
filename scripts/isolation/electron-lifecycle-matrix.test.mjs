import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { after, test } from 'node:test';
import {
  buildMatrixResult, evaluateMatrixRun, reevaluateMatrix, runLifecycleMatrix,
} from './electron-lifecycle-matrix.mjs';
import { appendJournalEvent, createJournal } from './lifecycle-journal.mjs';

const roots = [];
const temp = (prefix) => {
  const root = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), prefix));
  roots.push(root);
  return root;
};
after(() => {
  for (const root of roots) fs.rmSync(root, { recursive: true, force: true });
});

const summary = (stop = 'STOPPED') => ({
  stop: { classification: stop }, workspace: { status: 'MATCHED' },
  jobObject: { verdict: 'EMPTY_AFTER_STOP', afterStop: { active: 0 } },
  database: { present: true }, exit: { code: 0 },
});
const run = (id, stop = 'STOPPED') => ({
  runId: id, root: `C:\\tmp\\${id}`, summary: summary(stop),
  journal: { status: 'COMPLETE' }, evidence: { summary: `C:\\tmp\\${id}\\summary.json` },
});

test('matrix classifies normal and forced runs against fixed evidence', () => {
  assert.equal(evaluateMatrixRun(run('a')).verdict, 'PASS');
  const forced = evaluateMatrixRun(run('b', 'TERMINATED_ABSENT'), { stopMode: 'force' });
  assert.equal(forced.verdict, 'PASS');
  const forcedWithExitCode = evaluateMatrixRun({
    ...run('b2', 'TERMINATED_ABSENT'),
    summary: { ...summary('TERMINATED_ABSENT'), exit: { code: 1 } },
  }, { stopMode: 'force' });
  assert.equal(forcedWithExitCode.verdict, 'PASS');
  assert.equal(evaluateMatrixRun(run('c'), { stopMode: 'force' }).verdict, 'FAIL');
  const failed = evaluateMatrixRun(run('d', 'DESCENDANTS_REMAIN'));
  assert.equal(failed.verdict, 'FAIL');
  assert.deepEqual(failed.failed, ['stop']);
});

test('matrix supports ten runs and records concurrency two', () => {
  const runs = Array.from({ length: 10 }, (_, index) => run(`r${index + 1}`));
  const result = buildMatrixResult({
    matrixId: 'w20m-ten', runs, concurrency: 2,
    startedAt: 'a', completedAt: 'b',
  });
  assert.equal(result.repeats, 10);
  assert.equal(result.concurrency, 2);
  assert.equal(result.status, 'PASS');
  assert.ok(result.limitations.includes('concurrent-runs-share-one-host'));
  assert.ok(result.limitations.includes(
    'concurrency-is-worker-level-and-may-not-overlap-due-serialized-builds'));
  assert.throws(() => buildMatrixResult({
    matrixId: 'w20m-eleven', runs: [...runs, run('r11')],
    startedAt: 'a', completedAt: 'b',
  }), /MATRIX_RUNS_INVALID/u);
});

test('matrix refuses incomplete run sets and duplicate ids', () => {
  assert.throws(() => buildMatrixResult({
    matrixId: 'w20m-test', runs: [], startedAt: 'a', completedAt: 'b',
  }), /MATRIX_RUNS_INVALID/u);
  assert.throws(() => buildMatrixResult({
    matrixId: 'bad id', runs: [run('a')], startedAt: 'a', completedAt: 'b',
  }), /MATRIX_ID_INVALID/u);
  assert.throws(() => buildMatrixResult({
    matrixId: 'w20m-test', runs: [run('a'), run('a')], startedAt: 'a', completedAt: 'b',
  }), /MATRIX_RUN_ID_DUPLICATE/u);
  assert.throws(() => buildMatrixResult({
    matrixId: 'w20m-test', runs: [run('a')], forceRuns: 1, startedAt: 'a', completedAt: 'b',
  }), /MATRIX_FORCE_RUNS_INVALID/u);
});

test('matrix runner preserves a fixed failure code and failure evidence', {
  skip: process.platform !== 'win32',
}, async () => {
  const output = path.join(temp('aas-matrix-fail-'), 'evidence');
  await assert.rejects(runLifecycleMatrix({
    repeats: 1, forceRuns: 0, output, matrixId: 'w20m-fail',
    experiment: async () => { throw new Error('BUILD_PREPARATION_FAILED_TEST'); },
  }), /MATRIX_RUN_FAILED_BUILD_PREPARATION_FAILED_TEST/u);
  const failure = JSON.parse(fs.readFileSync(path.join(output, 'matrix-failure.json'), 'utf8'));
  assert.equal(failure.status, undefined);
  assert.equal(failure.failures[0].code, 'BUILD_PREPARATION_FAILED_TEST');
});

test('matrix runner copies evidence and writes checksums', {
  skip: process.platform !== 'win32',
}, async () => {
  const output = path.join(temp('aas-matrix-out-'), 'evidence');
  const experiment = async ({ runId, root, stopMode }) => {
    fs.mkdirSync(path.join(root, 'rawEvidence'), { recursive: true });
    const file = path.join(root, 'rawEvidence', 'lifecycle-summary.json');
    fs.writeFileSync(file, `${JSON.stringify(summary(
      stopMode === 'force' ? 'TERMINATED_ABSENT' : 'STOPPED'))}\n`);
    const journal = createJournal(path.join(root, 'rawEvidence', 'lifecycle-journal'),
      { runId });
    appendJournalEvent(journal.directory, { phase: 'completed' });
    return {
      runId, root, summary: JSON.parse(fs.readFileSync(file, 'utf8')),
      journal: { status: 'COMPLETE' }, evidence: { summary: file },
    };
  };
  const result = await runLifecycleMatrix({
    repeats: 2, forceRuns: 1, output, matrixId: 'w20m-unit', experiment,
  });
  assert.equal(result.status, 'PASS');
  assert.equal(result.runs.length, 2);
  assert.equal(result.runs[1].stopMode, 'force');
  assert.equal(fs.existsSync(path.join(output, 'matrix-summary.json')), true);
  assert.equal(fs.existsSync(path.join(output, 'matrix-evidence.json')), true);
  assert.equal(fs.existsSync(path.join(output, 'run-1', 'lifecycle-summary.json')), true);
  const sums = fs.readFileSync(path.join(output, 'SHA256SUMS'), 'utf8');
  assert.match(sums, /matrix-summary\.json/u);
  assert.match(sums, /run-2\/lifecycle-summary\.json/u);
  const again = reevaluateMatrix(output);
  assert.equal(again.status, 'PASS');
  assert.equal(fs.existsSync(path.join(output, 'matrix-summary.previous.json')), true);
});