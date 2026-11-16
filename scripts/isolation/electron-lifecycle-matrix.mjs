import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { clearTimeout, setTimeout } from 'node:timers';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { inspectPath } from './infrastructure.mjs';
import { recoverJournal } from './lifecycle-journal.mjs';
import { runLifecycleExperiment } from './electron-lifecycle-run.mjs';
import { captureWindowsProcessSnapshot } from './electron-windows-process-observer.mjs';

/**
 * Repeatable W2-0 matrix. It intentionally runs the real lifecycle experiment
 * rather than injecting a fake result. A matrix is still not C1/A3 acceptance.
 */

const RUN_ID = /^[A-Za-z0-9-]{1,80}$/u;
const MAX_RUNS = 10;

export function evaluateMatrixRun(run, { stopMode = 'devtools' } = {}) {
  if (!run || typeof run !== 'object') throw new Error('MATRIX_RUN_INVALID');
  if (!['devtools', 'force'].includes(stopMode)) throw new Error('MATRIX_STOP_MODE_INVALID');
  const summary = run.summary;
  if (!summary || typeof summary !== 'object') throw new Error('MATRIX_SUMMARY_INVALID');
  const expectedStop = stopMode === 'force' ? 'TERMINATED_ABSENT' : 'STOPPED';
  const checks = [
    ['stop', summary.stop?.classification === expectedStop],
    ['workspace', summary.workspace?.status === 'MATCHED'],
    ['job-object', summary.jobObject?.verdict === 'EMPTY_AFTER_STOP'],
    ['journal', run.journal?.status === 'COMPLETE'],
    ['database', summary.database?.present === true],
    ['root-exit', stopMode === 'force'
      ? Number.isSafeInteger(summary.exit?.code)
      : summary.exit?.code === 0],
  ];
  const failed = checks.filter(([, ok]) => !ok).map(([name]) => name);
  return {
    runId: run.runId,
    stopMode,
    expectedStop,
    actualStop: summary.stop?.classification ?? null,
    jobObject: summary.jobObject?.verdict ?? null,
    jobActiveAfter: summary.jobObject?.afterStop?.active ?? null,
    workspace: summary.workspace?.status ?? null,
    journal: run.journal?.status ?? null,
    verdict: failed.length ? 'FAIL' : 'PASS',
    failed,
    root: run.root,
    evidence: run.evidence,
  };
}

export function buildMatrixResult({ matrixId, runs, forceRuns = 0, concurrency = 1,
  startedAt, completedAt, overlap = false, overlapProof = null, preassign = false }) {
  if (typeof matrixId !== 'string' || !RUN_ID.test(matrixId)) throw new Error('MATRIX_ID_INVALID');
  if (!Array.isArray(runs) || runs.length < 1 || runs.length > MAX_RUNS)
    throw new Error('MATRIX_RUNS_INVALID');
  if (!Number.isSafeInteger(forceRuns) || forceRuns < 0 || forceRuns >= runs.length)
    throw new Error('MATRIX_FORCE_RUNS_INVALID');
  if (!Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > runs.length)
    throw new Error('MATRIX_CONCURRENCY_INVALID');
  if (typeof overlap !== 'boolean') throw new Error('MATRIX_OVERLAP_INVALID');
  if (typeof preassign !== 'boolean') throw new Error('MATRIX_PREASSIGN_INVALID');
  if (overlap && (!overlapProof || overlapProof.bothObserved !== true))
    throw new Error('MATRIX_OVERLAP_NOT_OBSERVED');
  const ids = new Set();
  for (const run of runs) {
    if (!run || typeof run.runId !== 'string' || !RUN_ID.test(run.runId))
      throw new Error('MATRIX_RUN_ID_INVALID');
    if (ids.has(run.runId)) throw new Error('MATRIX_RUN_ID_DUPLICATE');
    ids.add(run.runId);
  }
  const normal = runs.length - forceRuns;
  const evaluated = runs.map((run, index) => evaluateMatrixRun(run, {
    stopMode: index < normal ? 'devtools' : 'force',
  }));
  return {
    schema: 'aas-w2-0-matrix/1',
    matrixId,
    startedAt,
    completedAt,
    repeats: runs.length,
    normalRuns: normal,
    forceRuns,
    concurrency,
    overlap,
    preassign,
    status: evaluated.every((run) => run.verdict === 'PASS') ? 'PASS' : 'FAIL',
    runs: evaluated,
    limitations: [
      'single-machine-fixture',
      'not-a-c1-or-a3-acceptance',
      'same-admin-low-integrity-environment',
      preassign ? 'job-object-assigned-before-resume' : 'job-object-assigned-after-spawn',
      ...(concurrency > 1 ? (overlap
        ? ['concurrent-runs-share-one-host', 'two-instance-overlap-barrier-observed-before-stop']
        : ['concurrent-runs-share-one-host',
          'concurrency-is-worker-level-and-may-not-overlap-due-serialized-builds'])
        : ['serial-runs-only']),
      'matrix-does-not-cover-database-corruption-or-straggler-injection',
      'raw-run-directories-retained-under-the-system-temp-directory',
    ],
  };
}

function checksums(directory) {
  const root = inspectPath(directory);
  const lines = [];
  const walk = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      if (entry.name === 'SHA256SUMS') continue;
      const file = path.join(current, entry.name);
      if (entry.isDirectory()) walk(file);
      else if (entry.isFile() && !entry.isSymbolicLink()) {
        const data = fs.readFileSync(file);
        lines.push(`${createHash('sha256').update(data).digest('hex')}  ${
          path.relative(root, file).split(path.sep).join('/')}`);
      }
    }
  };
  walk(root);
  return lines.sort();
}

function copyEvidence(source, target) {
  const root = inspectPath(source);
  if (!fs.lstatSync(root).isDirectory()) throw new Error('MATRIX_EVIDENCE_INVALID');
  fs.mkdirSync(target, { recursive: false, mode: 0o700 });
  const files = fs.readdirSync(root, { withFileTypes: true });
  for (const entry of files) {
    const from = path.join(root, entry.name);
    const to = path.join(target, entry.name);
    if (entry.isDirectory()) copyEvidence(from, to);
    else if (entry.isFile() && !entry.isSymbolicLink())
      fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
  }
}

export function reevaluateMatrix(output) {
  const target = inspectPath(path.resolve(output));
  const evidenceFile = path.join(target, 'matrix-evidence.json');
  const previous = JSON.parse(fs.readFileSync(evidenceFile, 'utf8'));
  if (!previous || typeof previous !== 'object' || !Array.isArray(previous.evidence)
    || previous.evidence.length < 1 || !Number.isSafeInteger(previous.forceRuns))
    throw new Error('MATRIX_EVIDENCE_INVALID');
  const runs = previous.evidence.map((item) => {
    if (!item || typeof item.summary !== 'string' || typeof item.runId !== 'string')
      throw new Error('MATRIX_EVIDENCE_ENTRY_INVALID');
    const summaryFile = inspectPath(item.summary);
    const summary = JSON.parse(fs.readFileSync(summaryFile, 'utf8'));
    const journal = recoverJournal(path.join(path.dirname(summaryFile), 'lifecycle-journal'));
    return { runId: item.runId, root: item.directory, summary,
      journal: { status: journal.status },
      evidence: { summary: summaryFile } };
  });
  const result = buildMatrixResult({
    matrixId: previous.matrixId, runs, forceRuns: previous.forceRuns,
    startedAt: previous.startedAt, completedAt: new Date().toISOString(),
  });
  const summaryBackup = path.join(target, 'matrix-summary.previous.json');
  let previousStatus = previous.status;
  if (fs.existsSync(summaryBackup)) {
    try {
      const original = JSON.parse(fs.readFileSync(summaryBackup, 'utf8'));
      if (typeof original.status === 'string') previousStatus = original.status;
    } catch { /* retain the current value */ }
  }
  const reevaluated = { ...result, reevaluatedAt: new Date().toISOString(),
    previousStatus };
  for (const [source, backup] of [[evidenceFile, 'matrix-evidence.previous.json'],
    [path.join(target, 'matrix-summary.json'), 'matrix-summary.previous.json']]) {
    if (!fs.existsSync(path.join(target, backup))) fs.copyFileSync(source, path.join(target, backup));
  }
  fs.writeFileSync(path.join(target, 'matrix-summary.json'),
    `${JSON.stringify(reevaluated, null, 2)}\n`, { mode: 0o600 });
  fs.writeFileSync(evidenceFile,
    `${JSON.stringify({ ...reevaluated, evidence: previous.evidence }, null, 2)}\n`, { mode: 0o600 });
  fs.writeFileSync(path.join(target, 'SHA256SUMS'),
    `${checksums(target).join('\n')}\n`, { flag: 'w', mode: 0o600 });
  return reevaluated;
}

export async function runLifecycleMatrix({
  repeats = 3, concurrency = 1, forceRuns = 1, output, matrixId,
  experiment = runLifecycleExperiment, overlap = false, preassign = false,
} = {}) {
  if (process.platform !== 'win32') throw new Error('WINDOWS_REQUIRED');
  if (!Number.isSafeInteger(repeats) || repeats < 1 || repeats > MAX_RUNS)
    throw new Error('MATRIX_REPEATS_INVALID');
  if (!Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > repeats)
    throw new Error('MATRIX_CONCURRENCY_INVALID');
  if (!Number.isSafeInteger(forceRuns) || forceRuns < 0 || forceRuns > repeats - 1)
    throw new Error('MATRIX_FORCE_RUNS_INVALID');
  if (typeof overlap !== 'boolean') throw new Error('MATRIX_OVERLAP_INVALID');
  if (typeof preassign !== 'boolean') throw new Error('MATRIX_PREASSIGN_INVALID');
  if (overlap && concurrency < 2) throw new Error('MATRIX_OVERLAP_REQUIRES_CONCURRENCY_2');
  if (typeof output !== 'string' || output.length === 0) throw new Error('MATRIX_OUTPUT_REQUIRED');
  const target = inspectPath(path.resolve(output));
  if (fs.existsSync(target)) throw new Error('MATRIX_OUTPUT_EXISTS');
  if (typeof experiment !== 'function') throw new Error('MATRIX_EXPERIMENT_INVALID');
  const id = matrixId ?? `w20m-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`;
  if (!RUN_ID.test(id)) throw new Error('MATRIX_ID_INVALID');
  const startedAt = new Date().toISOString();
  const runs = new Array(repeats);
  const failures = [];
  let next = 0;
  let overlapReady = 0;
  let releaseOverlap;
  const overlapBarrier = overlap ? new Promise((resolve) => { releaseOverlap = resolve; }) : null;
  const overlapTimer = overlap ? setTimeout(() => releaseOverlap?.(), 1800000) : null;
  const overlapRoots = [];
  let overlapProof = null;
  const onReady = overlap ? async (info) => {
    overlapRoots.push(info.pid);
    overlapReady += 1;
    if (overlapReady >= 2) {
      try {
        const snapshot = captureWindowsProcessSnapshot();
        const roots = overlapRoots.map((pid) => {
          const observed = snapshot.processes.find((process) => process.pid === pid);
          return observed === undefined ? { pid, observed: false }
            : { pid, observed: true, name: observed.name, creationTime: observed.creationTime };
        });
        overlapProof = {
          capturedAt: snapshot.capturedAt,
          roots,
          bothObserved: roots.length >= 2 && roots.every((root) => root.observed),
        };
      } catch {
        overlapProof = { capturedAt: new Date().toISOString(), roots: [], bothObserved: false };
      } finally {
        releaseOverlap?.();
      }
    }
    await overlapBarrier;
  } : undefined;
  const worker = async () => {
    while (true) {
      const index = next;
      next += 1;
      if (index >= repeats) return;
      const runId = `${id}-r${index + 1}`;
      const parent = fs.mkdtempSync(path.join(
        fs.realpathSync.native(process.env.TEMP ?? process.env.TMP ?? '.'), 'aas-matrix-',
      ));
      const root = path.join(parent, runId);
      try {
        runs[index] = await experiment({
          runId, root,
          useJobObject: true,
          stopMode: index < repeats - forceRuns ? 'devtools' : 'force',
          matrixRun: true,
          preassign,
          ...(onReady === undefined ? {} : { onReady }),
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : '';
        failures.push({ index, runId, root,
          code: /^[A-Z0-9_]{1,120}$/u.test(message) ? message : 'MATRIX_EXPERIMENT_ERROR' });
        return;
      }
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));
  if (overlapTimer !== null) clearTimeout(overlapTimer);
  if (failures.length) {
    fs.mkdirSync(target, { mode: 0o700 });
    const failure = {
      schema: 'aas-w2-0-matrix-failure/1', matrixId: id,
      startedAt, completedAt: new Date().toISOString(), repeats, concurrency, failures,
    };
    fs.writeFileSync(path.join(target, 'matrix-failure.json'),
      `${JSON.stringify(failure, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
    throw new Error(`MATRIX_RUN_FAILED_${failures[0].code}`,
      { cause: new Error(failures[0].code) });
  }
  const result = buildMatrixResult({
    matrixId: id, runs, forceRuns, concurrency, overlap, overlapProof, preassign,
    startedAt, completedAt: new Date().toISOString(),
  });
  fs.mkdirSync(target, { mode: 0o700 });
  if (overlapProof) {
    fs.writeFileSync(path.join(target, 'overlap-proof.json'),
      `${JSON.stringify(overlapProof, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
  }
  fs.writeFileSync(path.join(target, 'matrix-summary.json'),
    `${JSON.stringify(result, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
  const copied = [];
  for (let index = 0; index < runs.length; index++) {
    const run = runs[index];
    const source = path.dirname(run.evidence.summary);
    const directory = path.join(target, `run-${index + 1}`);
    copyEvidence(source, directory);
    const manifest = path.join(path.dirname(source), 'reports', 'manifest.json');
    if (fs.existsSync(manifest))
      fs.copyFileSync(manifest, path.join(directory, 'build-manifest.json'),
        fs.constants.COPYFILE_EXCL);
    copied.push({ runId: run.runId, directory, summary: path.join(directory, 'lifecycle-summary.json') });
  }
  const withCopies = { ...result, evidence: copied };
  fs.writeFileSync(path.join(target, 'matrix-evidence.json'),
    `${JSON.stringify(withCopies, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
  fs.writeFileSync(path.join(target, 'SHA256SUMS'),
    `${checksums(target).join('\n')}\n`, { flag: 'wx', mode: 0o600 });
  return { ...withCopies, output: target };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const args = new Map(process.argv.slice(2).map((value) => {
    const [key, raw = ''] = value.replace(/^--/u, '').split('=', 2);
    return [key, raw];
  }));
  const numeric = (name, fallback) => {
    const raw = args.get(name);
    return raw === undefined ? fallback : Number(raw);
  };
  try {
    const result = await runLifecycleMatrix({
      repeats: numeric('repeats', 3),
      concurrency: numeric('concurrency', 1),
      forceRuns: numeric('force-runs', 1),
      output: args.get('output'),
      overlap: args.get('overlap') === '1' || args.get('overlap') === 'true',
      preassign: args.get('preassign') === '1' || args.get('preassign') === 'true',
    });
    process.stdout.write(`${JSON.stringify({
      matrixId: result.matrixId, status: result.status,
      repeats: result.repeats, forceRuns: result.forceRuns, overlap: result.overlap,
      preassign: result.preassign,
      output: result.output, runs: result.runs.map((run) => ({
        runId: run.runId, verdict: run.verdict, stop: run.actualStop,
        jobObject: run.jobObject, journal: run.journal,
      })),
    })}\n`);
    process.exitCode = result.status === 'PASS' ? 0 : 2;
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    const code = /^[A-Z0-9_]{1,100}$/u.test(message) ? message : 'MATRIX_ERROR';
    process.stderr.write(`W2_0_MATRIX_FAILED ${code}; retain run directories\n`);
    process.exitCode = 1;
  }
}