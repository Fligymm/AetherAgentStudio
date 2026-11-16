import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import process from 'node:process';
import { Buffer } from 'node:buffer';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { clearTimeout, setTimeout } from 'node:timers';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import {
  canonical, inspectPath, workspaceSnapshot,
} from './infrastructure.mjs';
import { prepareIsolationBuild, executeIsolationBuild } from './build-entry.mjs';
import { bindElectronOutputs, prepareElectronLaunch } from './electron-launch-preparation.mjs';
import { bindElectronExecutable, prepareElectronProcess } from './electron-process-preparation.mjs';
import { observeElectronProcess } from './electron-process-observer.mjs';
import {
  captureWindowsProcessSnapshot, evaluateStopEvidence,
} from './electron-windows-process-observer.mjs';
import { evaluateWorkspaceProtection } from './electron-workspace-protection.mjs';
import { createJobObjectSupervisor } from './electron-windows-job-object.mjs';
import { adaptLaunchedProcess } from './electron-launched-process.mjs';
import {
  appendJournalEvent, createJournal, recoverJournal,
} from './lifecycle-journal.mjs';

const digest = (value) => createHash('sha256').update(canonical(value)).digest('hex');
// Per-process queues: the matrix worker pool invokes this module concurrently.
let jobObjectStartup = Promise.resolve();
let buildQueue = Promise.resolve();
const trace = process.env.AAS_W20_TRACE
  ? (message) => {
    const line = `[w20 ${new Date().toISOString()}] ${message}\n`;
    process.stderr.write(line);
    try { fs.appendFileSync(path.join(os.tmpdir(), 'aas-w20-trace.log'), line); } catch { /* trace only */ }
  }
  : () => {};
const protectedFiles = ['PAGE_SECURITY.diff'];
const WINDOW_TIMEOUT_MS = 30000;
const EXIT_TIMEOUT_MS = 20000;
const TERMINATION_TIMEOUT_MS = 15000;

async function waitForDevTools(userData) {
  const file = path.join(userData, 'DevToolsActivePort');
  const deadline = Date.now() + WINDOW_TIMEOUT_MS;
  while (Date.now() < deadline) {
    try {
      const [portLine] = fs.readFileSync(file, 'utf8').split(/\r?\n/u);
      const port = Number(portLine);
      if (Number.isSafeInteger(port) && port > 0 && port <= 65535)
        return { ready: true, port, reason: 'DEVTOOLS_PORT_OBSERVED' };
    } catch { /* not written yet */ }
    await sleep(250);
  }
  return { ready: false, reason: 'DEVTOOLS_PORT_TIMEOUT' };
}

async function closeViaDevTools(port) {
  const fetch = globalThis.fetch;
  if (typeof fetch !== 'function') return { requested: false, reason: 'FETCH_UNAVAILABLE' };
  const endpoint = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    try {
      const listed = await fetch(`${endpoint}/json/list`,
        { signal: globalThis.AbortSignal.timeout(2000) });
      if (!listed.ok) { await sleep(250); continue; }
      const targets = await listed.json();
      const page = targets.find((target) => target.type === 'page'
        && typeof target.id === 'string' && /^[A-Za-z0-9]{1,64}$/u.test(target.id)
        && typeof target.url === 'string' && /^file:/u.test(target.url));
      if (!page) { await sleep(250); continue; }
      const closed = await fetch(`${endpoint}/json/close/${page.id}`,
        { signal: globalThis.AbortSignal.timeout(2000) });
      return { requested: closed.ok, reason: `DEVTOOLS_CLOSE_${closed.status}`,
        targetType: page.type };
    } catch { await sleep(250); }
  }
  return { requested: false, reason: 'DEVTOOLS_CLOSE_TIMEOUT' };
}

function snapshotOrFailure() {
  try {
    return { ...captureWindowsProcessSnapshot(), queryFailed: false };
  } catch {
    return { schema: 'aas-windows-processes/1', capturedAt: new Date().toISOString(),
      processes: [], queryFailed: true, reason: 'PROCESS_QUERY_FAILED' };
  }
}

function terminateTree(pid) {
  const executable = path.join(process.env.SystemRoot ?? 'C:/Windows', 'System32/taskkill.exe');
  return new Promise((resolve) => {
    const child = spawn(executable, ['/PID', String(pid), '/T', '/F'], {
      windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout.on('data', (chunk) => { if (output.length < 4096) output += chunk; });
    const timer = setTimeout(() => child.kill(), TERMINATION_TIMEOUT_MS);
    child.once('close', (code) => { clearTimeout(timer); resolve({ code, output: output.trim() }); });
  });
}

function dbEvidence(userData) {
  const file = path.join(userData, 'data', 'aether.sqlite');
  try {
    inspectPath(file);
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.size > 64 * 1024 * 1024)
      return { present: false, reason: 'NOT_A_BOUNDED_FILE' };
    const data = fs.readFileSync(file);
    return { present: true, size: stat.size,
      sha256: createHash('sha256').update(data).digest('hex'), reason: 'FILE_OBSERVED' };
  } catch (error) {
    return { present: false, reason: error.code === 'ENOENT' ? 'MISSING' : 'UNREADABLE_OR_UNSAFE' };
  }
}

function provisionMainModules(root, repository) {
  const source = path.join(repository, 'node_modules', 'zod');
  const target = path.join(root, 'node_modules', 'zod');
  inspectPath(source);
  if (fs.existsSync(target)) throw new Error('MODULE_TARGET_EXISTS');
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.cpSync(source, target, { recursive: true, dereference: true, errorOnExist: true, force: false });
  let files = 0, bytes = 0;
  const walk = (directory) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const file = path.join(directory, entry.name);
      const stat = fs.lstatSync(file);
      if (stat.isSymbolicLink()) throw new Error('MODULE_SYMLINK_DENIED');
      if (stat.isDirectory()) walk(file);
      else if (stat.isFile()) { files++; bytes += stat.size; }
      else throw new Error('MODULE_ENTRY_UNSUPPORTED');
    }
  };
  walk(target);
  const manifest = fs.readFileSync(path.join(target, 'package.json'));
  const version = JSON.parse(manifest).version;
  if (typeof version !== 'string') throw new Error('MODULE_VERSION_MISSING');
  return { package: 'zod', version, files, bytes,
    packageJsonSha256: createHash('sha256').update(manifest).digest('hex'),
    source: 'repository-node-modules-copy', packageManagerResolved: false };
}

function lowerIntegrity(root) {
  const executable = path.join(process.env.SystemRoot ?? 'C:/Windows', 'System32/icacls.exe');
  const result = execFileSync(executable,
    [root, '/setintegritylevel', '(OI)(CI)Low', '/T', '/C', '/Q'],
    { encoding: 'utf8', windowsHide: true, timeout: 60000, maxBuffer: 1024 * 1024 });
  const match = /Successfully processed ([0-9]+) files/u.exec(result);
  return { applied: true, files: match ? Number(match[1]) : null,
    level: 'Low', scope: root,
    limitation: 'test-root-only-integrity-lowering' };
}

function writeEvidence(directory, name, value) {
  const file = path.join(directory, name);
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
  return file;
}

const jobFailure = (error) => {
  const message = error instanceof Error ? error.message : '';
  return /^JOB_[A-Z0-9_]{1,80}$/u.test(message) ? message : 'JOB_OBJECT_FAILED';
};

export async function runLifecycleExperiment(options = {}) {
  if (process.platform !== 'win32') throw new Error('WINDOWS_REQUIRED');
  if (options === null || typeof options !== 'object' || Array.isArray(options))
    throw new Error('LIFECYCLE_OPTIONS_INVALID');
  const allowed = new Set(['runId', 'root', 'useJobObject', 'preassign', 'stopMode', 'matrixRun',
    'prepareFixture', 'onReady', 'holdOpen']);
  if (Object.keys(options).some((key) => !allowed.has(key)))
    throw new Error('LIFECYCLE_OPTION_UNKNOWN');
  const useJobObject = options.useJobObject ?? true;
  const preassign = options.preassign ?? false;
  const stopMode = options.stopMode ?? 'devtools';
  const matrixRun = options.matrixRun ?? false;
  if (preassign && !useJobObject) throw new Error('LIFECYCLE_PREASSIGN_REQUIRES_JOB');
  if (typeof useJobObject !== 'boolean' || typeof preassign !== 'boolean'
    || !['devtools', 'force'].includes(stopMode) || typeof matrixRun !== 'boolean')
    throw new Error('LIFECYCLE_OPTION_INVALID');
  for (const key of ['prepareFixture', 'onReady', 'holdOpen']) {
    if (options[key] !== undefined && typeof options[key] !== 'function')
      throw new Error('LIFECYCLE_OPTION_INVALID');
  }
  const repository = process.cwd();
  const runId = options.runId ?? `w20-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`;
  if (typeof runId !== 'string' || !/^[A-Za-z0-9-]{1,80}$/u.test(runId))
    throw new Error('LIFECYCLE_RUN_ID_INVALID');
  const root = options.root ?? path.join(fs.realpathSync.native(os.tmpdir()), `aas-${runId}`);
  const baseline = workspaceSnapshot(repository, protectedFiles);
  trace('workspace-baseline');
  const baselineDigest = digest(baseline);
  const protectedBaselineDigest = digest(baseline.protected);
  // Preparation also loads Vite configuration. Serialize preparation *and*
  // execution: two concurrent createBuilder calls can contend on the same
  // config loader even when the isolated roots differ. Electron runs are
  // independent once their builds complete.
  const buildRun = buildQueue.then(async () => {
    const prepared = await prepareIsolationBuild({
      schema: 'aas-isolated-build/1', mode: 'production', root, runId,
      exclusiveParent: true, baseline,
    });
    trace('build-prepared');
    // The matrix is a repeatability/repetition test, not a compiler benchmark.
    const build = await executeIsolationBuild(prepared);
    trace('build-executed');
    return { prepared, build };
  });
  buildQueue = buildRun.then(() => undefined, () => undefined);
  const { prepared, build } = await buildRun;
  if (options.prepareFixture) {
    await options.prepareFixture({
      root: prepared.layout.root,
      userData: prepared.layout.directories.userData,
      sessionData: prepared.layout.directories.sessionData,
    });
    trace('fixture-prepared');
  }
  const outputBinding = bindElectronOutputs(prepared);
  trace('outputs-bound');
  const executableFile = path.join(repository, 'node_modules', 'electron', 'dist', 'electron.exe');
  const executableBinding = bindElectronExecutable(executableFile);
  trace('executable-bound');
  const modules = provisionMainModules(prepared.layout.root, repository);
  trace('modules-provisioned');
  const processPlan = prepareElectronProcess(prepared, outputBinding, executableBinding, {
    cwd: prepared.layout.root, environment: { ...process.env }, platform: 'win32',
  });
  trace('process-prepared');
  prepareElectronLaunch(prepared, outputBinding);
  const integrity = lowerIntegrity(prepared.layout.root);
  trace('integrity-lowered');
  // The administrator host refuses the Chromium sandbox before Main starts.
  // This is a lifecycle fixture switch, not a production launch authorization.
  const launchArgs = ['--no-sandbox', '--remote-debugging-port=0', ...processPlan.args];
  const journal = createJournal(
    path.join(prepared.layout.directories.rawEvidence, 'lifecycle-journal'), { runId });
  trace('journal-created');
  let job = null;
  if (useJobObject) {
    try {
      // Serialize helper startup so concurrent Add-Type compilations do not
      // contend for the compiler cache. Electron runs remain independently
      // scheduled; this is a test-runner queue, not a security boundary.
      const startup = jobObjectStartup.then(
        () => createJobObjectSupervisor({
          directory: prepared.layout.directories.rawEvidence, timeoutMs: 180000,
        }),
        () => createJobObjectSupervisor({
          directory: prepared.layout.directories.rawEvidence, timeoutMs: 180000,
        }),
      );
      jobObjectStartup = startup.then(() => undefined, () => undefined);
      job = await startup;
    } catch (error) {
      throw new Error(jobFailure(error), { cause: error });
    }
    trace('job-object-ready');
  }

  let child;
  let cleanupPid = null;
  let preassigned = false;
  try {
    appendJournalEvent(journal.directory, {
      phase: 'effect-intent', key: 'spawn',
      data: { executable: path.basename(processPlan.executable), argc: launchArgs.length,
        preassign },
    });
    try {
      if (job && preassign) {
        const launched = await job.launch({
          executable: processPlan.executable,
          args: launchArgs,
          ...(processPlan.options.cwd === undefined ? {} : { cwd: processPlan.options.cwd }),
          ...(processPlan.options.env === undefined ? {} : { env: processPlan.options.env }),
        });
        child = adaptLaunchedProcess({ job, pid: launched.pid });
        preassigned = true;
        cleanupPid = launched.pid;
      } else {
        child = spawn(processPlan.executable, launchArgs, processPlan.options);
      }
      if (Number.isSafeInteger(child.pid) && child.pid > 0) cleanupPid = child.pid;
      appendJournalEvent(journal.directory, {
        phase: 'effect-committed', key: 'spawn',
        data: { pid: child.pid ?? null, preassigned },
      });
      trace(`spawned pid=${child.pid} preassigned=${preassigned}`);
    } catch (error) {
      try {
        appendJournalEvent(journal.directory, {
          phase: 'effect-failed', key: 'spawn', data: { reason: 'SPAWN_FAILED' },
        });
      } catch { /* retain the open intent if the journal cannot append */ }
      throw error;
    }
  const observer = observeElectronProcess(child, { runId });
  let stderrTail = '';
  child.stderr?.on('data', (chunk) => {
    if (stderrTail.length < 2048) stderrTail += chunk.toString('utf8');
  });
  const diagnosticLogs = {};
  for (const name of ['stdout', 'stderr']) {
    if (!child[name]) continue;
    const file = path.join(prepared.layout.directories.rawEvidence, `runtime-${name}.log`);
    diagnosticLogs[name] = file;
    let written = 0;
    child[name].on('data', (chunk) => {
      if (written >= 65536) return;
      const data = Buffer.from(chunk).subarray(0, 65536 - written);
      if (data.length) fs.appendFileSync(file, data, { mode: 0o600 });
      written += data.length;
    });
  }
  const exitPromise = new Promise((resolve) =>
    child.once('exit', (code, signal) => resolve({ code, signal })));
  const spawned = await Promise.race([
    once(child, 'spawn').then(() => true),
    once(child, 'error').then(() => false),
    sleep(15000).then(() => false),
  ]);
  if (!spawned) throw new Error('PROCESS_NOT_SPAWNED');
  const pid = child.pid;
  if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error('INVALID_CHILD_PID');
  cleanupPid = pid;

  let jobAssignment = { status: useJobObject ? 'NOT_ASSIGNED' : 'NOT_REQUESTED',
    active: null, reason: null };
  if (job) {
    if (preassigned) {
      appendJournalEvent(journal.directory, {
        phase: 'effect-intent', key: 'job-assign',
        data: { mode: 'create-suspended-then-resume' },
      });
      jobAssignment = { status: 'ASSIGNED_BEFORE_RESUME', active: job.active, reason: null };
      appendJournalEvent(journal.directory, {
        phase: 'effect-committed', key: 'job-assign',
        data: { active: job.active, mode: 'create-suspended-then-resume' },
      });
      trace(`job-preassigned active=${job.active}`);
    } else {
      appendJournalEvent(journal.directory, {
        phase: 'effect-intent', key: 'job-assign', data: { pid },
      });
      try {
        const assigned = await job.assign(pid);
        jobAssignment = { status: 'ASSIGNED', active: assigned.active, reason: null };
        appendJournalEvent(journal.directory, {
          phase: 'effect-committed', key: 'job-assign',
          data: { active: assigned.active },
        });
        trace(`job-assigned active=${assigned.active}`);
      } catch (error) {
        const reason = jobFailure(error);
        jobAssignment = { status: 'ASSIGN_FAILED', active: null, reason };
        appendJournalEvent(journal.directory, {
          phase: 'effect-failed', key: 'job-assign', data: { reason },
        });
        trace(`job-assign-failed reason=${reason}`);
      }
    }
  }

  const jobAssigned = jobAssignment.status === 'ASSIGNED'
    || jobAssignment.status === 'ASSIGNED_BEFORE_RESUME';
  const earlyExit = await Promise.race([exitPromise, sleep(3000).then(() => null)]);
  trace(`early-exit=${JSON.stringify(earlyExit)}`);
  // Overlap callers need the shared barrier before the expensive WMI snapshot.
  // Otherwise one run can block indefinitely in process enumeration while the
  // other holds the gate, even though both DevTools ports are already ready.
  let overlapDevtools = { ready: false, reason: 'NOT_REQUESTED' };
  let overlapHeld = false;
  if (!earlyExit && stopMode === 'devtools' && (options.onReady || options.holdOpen)) {
    overlapDevtools = await waitForDevTools(prepared.layout.directories.sessionData);
    if (overlapDevtools.ready) {
      overlapHeld = true;
      if (options.onReady) {
        await options.onReady({ runId, pid, devtoolsPort: overlapDevtools.port, before: null,
          jobBefore: null });
      }
      if (options.holdOpen) await options.holdOpen({ runId, pid });
    }
  }
  let initial = { schema: 'aas-windows-processes/1', capturedAt: new Date().toISOString(),
    processes: [], queryFailed: false };
  if (!earlyExit) initial = snapshotOrFailure();
  let before = initial;
  let devtools = { ready: false, reason: 'EARLY_EXIT' };
  let close = { requested: false, reason: 'EARLY_EXIT' };
  let exit = earlyExit;
  let terminationRequested = false;
  let termination = null;
  let jobBefore = null;
  let jobAfter = null;
  if (!earlyExit) {
    if (stopMode === 'force') {
      devtools = { ready: false, reason: 'FORCED_TERMINATION' };
      close = { requested: false, reason: 'FORCED_TERMINATION' };
      before = snapshotOrFailure();
      jobBefore = job ? await job.query().catch((error) => ({
        failed: true, reason: jobFailure(error),
      })) : null;
      terminationRequested = true;
      appendJournalEvent(journal.directory, {
        phase: 'effect-intent', key: 'terminate', data: { target: 'job-or-root-tree' },
      });
      termination = jobAssigned
        ? await job.terminate().then((result) => ({
          method: 'job-object', active: result.active,
        })).catch((error) => ({ method: 'job-object', failed: true,
          reason: jobFailure(error) }))
        : { method: 'taskkill-tree', ...(await terminateTree(pid)) };
      appendJournalEvent(journal.directory, {
        phase: 'effect-committed', key: 'terminate',
        data: { method: termination.method, failed: termination.failed === true },
      });
      exit = await Promise.race([exitPromise, sleep(TERMINATION_TIMEOUT_MS).then(() => null)]);
    } else {
      devtools = overlapDevtools.ready
        ? overlapDevtools : await waitForDevTools(prepared.layout.directories.sessionData);
      trace(`devtools=${JSON.stringify(devtools)}`);
      await sleep(1000);
      before = snapshotOrFailure();
      jobBefore = job ? await job.query().catch((error) => ({
        failed: true, reason: jobFailure(error),
      })) : null;
      if (devtools.ready && !overlapHeld) {
        if (options.onReady) {
          await options.onReady({ runId, pid, devtoolsPort: devtools.port, before,
            jobBefore });
        }
        if (options.holdOpen) await options.holdOpen({ runId, pid });
      }
      if (devtools.ready) {
        appendJournalEvent(journal.directory, {
          phase: 'effect-intent', key: 'stop', data: { method: 'devtools-target-close' },
        });
        try {
          close = await closeViaDevTools(devtools.port);
          appendJournalEvent(journal.directory, {
            phase: 'effect-committed', key: 'stop',
            data: { requested: close.requested, reason: close.reason },
          });
        } catch (error) {
          try {
            appendJournalEvent(journal.directory, {
              phase: 'effect-failed', key: 'stop', data: { reason: 'DEVTOOLS_CLOSE_FAILED' },
            });
          } catch { /* retain the open intent */ }
          throw error;
        }
      } else close = { requested: false, reason: 'DEVTOOLS_UNAVAILABLE' };
      trace(`close=${JSON.stringify(close)}`);
      exit = close.requested
        ? await Promise.race([exitPromise, sleep(EXIT_TIMEOUT_MS).then(() => null)])
        : await Promise.race([exitPromise, sleep(0).then(() => null)]);
      if (!exit) {
        terminationRequested = true;
        appendJournalEvent(journal.directory, {
          phase: 'effect-intent', key: 'terminate', data: { target: 'job-or-root-tree' },
        });
        termination = jobAssigned
          ? await job.terminate().then((result) => ({
            method: 'job-object', active: result.active,
          })).catch((error) => ({ method: 'job-object', failed: true,
            reason: jobFailure(error) }))
          : { method: 'taskkill-tree', ...(await terminateTree(pid)) };
        appendJournalEvent(journal.directory, {
          phase: 'effect-committed', key: 'terminate',
          data: { method: termination.method, failed: termination.failed === true },
        });
        exit = await Promise.race([exitPromise, sleep(TERMINATION_TIMEOUT_MS).then(() => null)]);
      }
    }
  }
  await sleep(2000);
  if (job) {
    jobAfter = await job.query().catch((error) => ({
      failed: true, reason: jobFailure(error),
    }));
  }
  const after = snapshotOrFailure();
  const rootObserved = before.processes.some((item) => item.pid === pid);
  const stop = before.queryFailed || after.queryFailed
    ? { classification: 'UNKNOWN', rootPresent: false, root: null, descendants: [],
      remaining: [], reason: 'PROCESS_QUERY_FAILED', terminationRequested,
      rootExitObserved: Boolean(exit) }
    : rootObserved ? evaluateStopEvidence({
      before: before.processes, after: after.processes, rootPid: pid,
      terminationRequested, rootExitObserved: Boolean(exit),
    }) : {
      classification: 'ROOT_NOT_OBSERVED_BEFORE_STOP', rootPresent: false,
      root: null, descendants: [], remaining: [],
      reason: 'PROCESS_EXITED_OR_QUERY_MISSED_ROOT',
      terminationRequested, rootExitObserved: Boolean(exit),
    };
  const observerEvidence = observer.snapshot();
  observer.dispose();

  const current = workspaceSnapshot(repository, protectedFiles);
  const currentDigest = digest(current);
  const protectedCurrentDigest = digest(current.protected);
  const workspace = evaluateWorkspaceProtection({
    baselineDigest, currentDigest, protectedBaselineDigest, protectedCurrentDigest,
    projectChanged: baselineDigest !== currentDigest,
    protectedChanged: protectedBaselineDigest !== protectedCurrentDigest,
  });
  const database = dbEvidence(prepared.layout.directories.userData);
  const jobObject = job ? {
    status: jobAssignment.status,
    assigned: jobAssigned,
    beforeStop: jobBefore,
    afterStop: jobAfter,
    verdict: !jobAssigned ? 'ASSIGN_FAILED'
      : jobAfter?.failed ? 'QUERY_FAILED'
        : jobAfter?.active === 0 ? 'EMPTY_AFTER_STOP' : 'ACTIVE_PROCESS_REMAINS',
    evidence: job.evidence(),
  } : { status: 'NOT_REQUESTED', assigned: false, verdict: 'NOT_REQUESTED',
    beforeStop: null, afterStop: null, evidence: null };
  const limitations = [
    matrixRun ? 'part-of-matrix-not-a-c1-or-a3-acceptance' : 'single-run-not-a-matrix',
    'process-snapshot-not-atomic',
    'wmi-creation-time-resolution',
    jobObject.verdict === 'EMPTY_AFTER_STOP'
      ? preassigned ? 'job-object-assigned-before-resume-active-zero'
        : 'job-object-active-count-is-zero-but-assignment-was-after-spawn'
      : 'job-object-not-empty-or-unavailable',
    'job-object-cannot-prove-a-breakaway-child-did-not-escape',
    'natural-close-requested-via-devtools-target-close',
    'no-sandbox-required-on-administrator-host',
    'test-root-lowered-to-low-integrity-for-electron-writes',
    'workspace-digest-covers-tracked-and-selected-untracked-files',
  ];
  const summary = {
    schema: 'aas-w2-0-lifecycle/1', runId, rootPid: pid,
    createdAt: new Date().toISOString(),
    build: { manifestPath: build.manifestPath, status: build.status,
      manifestDigest: prepared.manifest.integrity.digest },
    launch: { executableSha256: executableBinding.payload.sha256,
      executableSize: executableBinding.payload.size, preassigned,
      outputBindingDigest: outputBinding.integrity.digest,
      status: 'LAUNCHED_FIXTURE', preparationStatus: processPlan.status,
      args: launchArgs, noSandbox: true, remoteDebugging: 'ephemeral' },
    modules, integrity,
    devtools, close, exit, earlyExit, terminationRequested, termination, stopMode,
    stop, observer: observerEvidence,
    jobObject,
    database, workspace,
    journal: { directory: journal.directory, runId,
      eventsBeforeCompletion: recoverJournal(journal.directory).events.length },
    diagnostics: { stderrTail: stderrTail.slice(0, 2048), logs: diagnosticLogs },
    limitations,
  };
  const directory = prepared.layout.directories.rawEvidence;
  const files = {
    before: writeEvidence(directory, 'windows-before.json', before),
    after: writeEvidence(directory, 'windows-after.json', after),
    observer: writeEvidence(directory, 'observer.json', observerEvidence),
    workspace: writeEvidence(directory, 'workspace-protection.json', workspace),
    database: writeEvidence(directory, 'database.json', database),
    summary: writeEvidence(directory, 'lifecycle-summary.json', summary),
  };
  appendJournalEvent(journal.directory, {
    phase: 'completed', data: {
      stop: stop.classification, workspace: workspace.status, database: database.present,
    },
  });
  const journalFinal = recoverJournal(journal.directory);
  return { root, runId, summary, journal: journalFinal, evidence: files };
  } finally {
    // A failed observation must never leave an owned Electron tree resident.
    if (cleanupPid !== null && child.exitCode === null && child.signalCode === null) {
      if (job) await job.terminate().catch(() => undefined);
      await terminateTree(cleanupPid);
    }
    if (job) await job.close().catch(() => undefined);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const result = await runLifecycleExperiment();
    process.stdout.write(`${JSON.stringify({
      runId: result.runId, root: result.root,
      verdict: result.summary.stop.classification,
      workspace: result.summary.workspace.status,
      database: result.summary.database.present,
      jobObject: result.summary.jobObject.verdict,
      jobActiveAfter: result.summary.jobObject.afterStop?.active ?? null,
      journal: result.journal.status,
      evidence: result.evidence,
    })}\n`);
    process.exitCode = result.summary.stop.classification === 'STOPPED'
      && result.summary.workspace.status === 'MATCHED'
      && result.summary.jobObject.verdict === 'EMPTY_AFTER_STOP' ? 0 : 2;
  } catch {
    process.stderr.write('W2_0_LIFECYCLE_REFUSED_OR_FAILED; retain run directory\n');
    process.exitCode = 1;
  }
}