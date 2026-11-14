import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { createHash } from 'node:crypto';
import { setTimeout, clearTimeout } from 'node:timers';
import { pathToFileURL } from 'node:url';
import { inspectPath } from './infrastructure.mjs';
import { captureWindowsProcessSnapshot } from './electron-windows-process-observer.mjs';
import { runLifecycleExperiment } from './electron-lifecycle-run.mjs';

/**
 * Full isolated lifecycle overlap: two independent isolated builds, each with
 * its own Job Object, journal, workspace digest and database, are launched
 * concurrently. Both are held alive after DevTools is ready until one shared
 * snapshot proves both root PIDs exist, then both are stopped normally.
 *
 * This is a small overlap matrix, not a C1/A3 acceptance and not a general
 * multi-instance production proof.
 */

const MAX_REPEATS = 3;
// Two isolated builds are serialized and can each take several minutes on a
// cold host; the barrier must cover both builds plus the second Electron start.
const GATE_TIMEOUT_MS = 1200000;

function sha256(file) {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function createGate(expected) {
  const arrivals = [];
  let resolve;
  let reject;
  let settled = false;
  const wait = new Promise((res, rej) => { resolve = res; reject = rej; });
  const timer = setTimeout(() => {
    if (settled) return;
    settled = true;
    reject(new Error('OVERLAP_GATE_TIMEOUT'));
  }, GATE_TIMEOUT_MS);
  timer.unref?.();
  return {
    onReady(info) {
      if (settled) return;
      arrivals.push(info);
      if (arrivals.length < expected) return;
      const snapshot = captureWindowsProcessSnapshot();
      const pids = arrivals.map((entry) => entry.pid);
      const found = pids.map((pid) => snapshot.processes.find((entry) => entry.pid === pid) ?? null);
      const allAlive = found.every(Boolean);
      this.snapshot = { capturedAt: snapshot.capturedAt, pids, found, allAlive };
      settled = true;
      clearTimeout(timer);
      if (allAlive) resolve();
      else reject(new Error('OVERLAP_NOT_SIMULTANEOUS'));
    },
    holdOpen() {
      return wait;
    },
    fail(error) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error instanceof Error ? error : new Error('OVERLAP_GATE_FAILED'));
    },
    snapshot: null,
  };
}

function expectedStop(result) {
  return result.summary.stop?.classification === 'STOPPED'
    && result.summary.workspace?.status === 'MATCHED'
    && result.journal?.status === 'COMPLETE';
}

export async function runLifecycleOverlap({ repeats = 1, output } = {}) {
  if (process.platform !== 'win32') throw new Error('WINDOWS_REQUIRED');
  if (!Number.isSafeInteger(repeats) || repeats < 1 || repeats > MAX_REPEATS)
    throw new Error('OVERLAP_REPEATS_INVALID');
  if (typeof output !== 'string' || output.length === 0) throw new Error('OVERLAP_OUTPUT_REQUIRED');
  const target = inspectPath(path.resolve(output));
  if (fs.existsSync(target)) throw new Error('OVERLAP_OUTPUT_EXISTS');
  const startedAt = new Date().toISOString();
  const pairs = [];
  for (let index = 0; index < repeats; index++) {
    const pairId = `w20m-ol-${Date.now().toString(36)}-${index + 1}`;
    const gate = createGate(2);
    const run = (suffix) => {
      const runId = `${pairId}-${suffix}`;
      const promise = runLifecycleExperiment({
        runId, useJobObject: false, stopMode: 'devtools', matrixRun: true,
        onReady: (info) => gate.onReady(info),
        holdOpen: () => gate.holdOpen(),
      });
      promise.catch((error) => gate.fail(error));
      return promise;
    };
    const settled = await Promise.allSettled([run('a'), run('b')]);
    const results = settled.map((entry) => entry.status === 'fulfilled' ? entry.value : null);
    const failures = settled.filter((entry) => entry.status === 'rejected')
      .map((entry) => entry.reason instanceof Error ? entry.reason.message : 'UNKNOWN');
    const summary = {
      index,
      pairId,
      overlapSnapshot: gate.snapshot,
      runs: results.map((result) => result ? {
        runId: result.runId,
        root: result.root,
        stop: result.summary.stop.classification,
        workspace: result.summary.workspace.status,
        jobObject: result.summary.jobObject.verdict,
        database: result.summary.database.present,
        journal: result.journal.status,
        evidence: result.evidence,
      } : null),
      failures,
      pass: failures.length === 0 && Boolean(gate.snapshot?.allAlive)
        && results.every((result) => result && expectedStop(result)),
    };
    pairs.push(summary);
  }
  const status = pairs.every((pair) => pair.pass) ? 'PASS' : 'FAIL';
  const result = {
    schema: 'aas-w2-0-lifecycle-overlap/1',
    matrixId: `w20m-overlap-lifecycle-${Date.now().toString(36)}`,
    startedAt,
    completedAt: new Date().toISOString(),
    repeats,
    status,
    pairs,
    limitations: [
      'two-isolated-builds-are-serialized-by-build-queue',
      'job-object-not-used-in-this-overlap-probe',
      'single-shared-process-snapshot-not-atomic',
      'devtools-close-only-both-runs',
      'matrix-does-not-prove-production-multi-instance-safety',
      'administrator-no-sandbox-low-integrity-fixture',
      'not-a-c1-or-a3-acceptance',
    ],
  };
  fs.mkdirSync(target, { mode: 0o700 });
  const summaryFile = path.join(target, 'overlap-lifecycle-summary.json');
  fs.writeFileSync(summaryFile, `${JSON.stringify(result, null, 2)}\n`,
    { flag: 'wx', mode: 0o600 });
  const checksums = ['overlap-lifecycle-summary.json']
    .map((name) => `${sha256(path.join(target, name))}  ${name}`);
  fs.writeFileSync(path.join(target, 'SHA256SUMS'), `${checksums.join('\n')}\n`,
    { flag: 'wx', mode: 0o600 });
  return { ...result, output: target };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const args = new Map(process.argv.slice(2).map((value) => {
    const [key, raw = ''] = value.replace(/^--/u, '').split('=', 2);
    return [key, raw];
  }));
  try {
    const result = await runLifecycleOverlap({
      repeats: args.has('repeats') ? Number(args.get('repeats')) : 1,
      output: args.get('output'),
    });
    process.stdout.write(`${JSON.stringify({
      matrixId: result.matrixId, status: result.status, repeats: result.repeats,
      pairs: result.pairs.map((pair) => ({
        index: pair.index, pass: pair.pass,
        overlapSnapshot: pair.overlapSnapshot && {
          capturedAt: pair.overlapSnapshot.capturedAt,
          pids: pair.overlapSnapshot.pids,
          allAlive: pair.overlapSnapshot.allAlive,
        },
        runs: pair.runs.map((run) => run && {
          runId: run.runId, stop: run.stop, workspace: run.workspace,
          jobObject: run.jobObject, database: run.database, journal: run.journal,
        }),
        failures: pair.failures,
      })),
      output: result.output,
    })}\n`);
    process.exitCode = result.status === 'PASS' ? 0 : 2;
  } catch (error) {
    process.stderr.write(`W2_0_LIFECYCLE_OVERLAP_FAILED ${error instanceof Error ? error.message : 'UNKNOWN'}\n`);
    process.exitCode = 1;
  }
}