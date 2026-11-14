import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { inspectPath } from './infrastructure.mjs';
import { captureWindowsProcessSnapshot } from './electron-windows-process-observer.mjs';

/**
 * Bounded overlap probe: two Electron processes start from separate copies of
 * the current built artifacts, each with its own userData/sessionData. It
 * proves two roots can be alive at the same time; it is not the full isolated
 * lifecycle matrix, Job Object/journal experiment, or C1/A3 acceptance.
 */

const REPO = process.cwd();
const ELECTRON = path.join(REPO, 'node_modules', 'electron', 'dist', 'electron.exe');
const MAIN_DIST = path.join(REPO, 'dist-electron', 'electron', 'main');
const SHARED_DIST = path.join(REPO, 'dist-electron', 'shared');
const PRELOAD_DIST = path.join(REPO, 'dist-electron', 'electron', 'preload', 'preload.cjs');
const RENDERER_DIST = path.join(REPO, 'dist', 'renderer');
const ZOD_DIST = path.join(REPO, 'node_modules', 'zod');
const MAX_REPEATS = 10;
const WINDOW_TIMEOUT_MS = 30000;
const EXIT_TIMEOUT_MS = 15000;

const hash = (value) => createHash('sha256').update(value).digest('hex');

function requireInputs() {
  for (const file of [ELECTRON, MAIN_DIST, SHARED_DIST, PRELOAD_DIST, RENDERER_DIST, ZOD_DIST]) {
    if (!fs.existsSync(file)) throw new Error('OVERLAP_BUILD_REQUIRED');
  }
}

function buildOneRoot(parent, label) {
  const root = path.join(parent, label);
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  const main = path.join(root, 'main');
  fs.cpSync(MAIN_DIST, path.join(main, 'electron', 'main'), { recursive: true });
  fs.cpSync(SHARED_DIST, path.join(main, 'shared'), { recursive: true });
  fs.mkdirSync(path.join(root, 'preload'), { recursive: true, mode: 0o700 });
  fs.copyFileSync(PRELOAD_DIST, path.join(root, 'preload', 'preload.cjs'));
  fs.cpSync(RENDERER_DIST, path.join(root, 'renderer'), { recursive: true });
  fs.mkdirSync(path.join(root, 'node_modules'), { recursive: true, mode: 0o700 });
  fs.cpSync(ZOD_DIST, path.join(root, 'node_modules', 'zod'), { recursive: true });
  for (const name of ['userData', 'sessionData']) {
    fs.mkdirSync(path.join(root, name), { recursive: true, mode: 0o700 });
  }
  const icacls = path.join(process.env.SystemRoot ?? 'C:/Windows', 'System32/icacls.exe');
  execFileSync(icacls, [root, '/setintegritylevel', '(OI)(CI)Low', '/T', '/C', '/Q'],
    { encoding: 'utf8', windowsHide: true, timeout: 60000, maxBuffer: 1024 * 1024 });
  const config = {
    schema: 'aas-electron-isolation/1',
    runId: `overlap-${Date.now().toString(36)}-${label}`,
    repository: REPO,
    root,
    mainEntry: path.join(main, 'electron', 'main', 'main.js'),
    preloadEntry: path.join(root, 'preload', 'preload.cjs'),
    rendererEntry: path.join(root, 'renderer', 'index.html'),
    userData: path.join(root, 'userData'),
    sessionData: path.join(root, 'sessionData'),
  };
  return { root, config };
}

async function waitForDevTools(userData) {
  const file = path.join(userData, 'DevToolsActivePort');
  const deadline = Date.now() + WINDOW_TIMEOUT_MS;
  while (Date.now() < deadline) {
    try {
      const [line] = fs.readFileSync(file, 'utf8').split(/\r?\n/u);
      const port = Number(line);
      if (Number.isSafeInteger(port) && port > 0 && port <= 65535)
        return { ready: true, port };
    } catch { /* not ready */ }
    await sleep(200);
  }
  return { ready: false, port: null };
}

async function waitForDatabase(userData) {
  const file = path.join(userData, 'data', 'aether.sqlite');
  const deadline = Date.now() + WINDOW_TIMEOUT_MS;
  while (Date.now() < deadline) {
    try {
      const stat = fs.statSync(file);
      if (stat.isFile() && stat.size > 0) return { ready: true, size: stat.size };
    } catch { /* not ready */ }
    await sleep(200);
  }
  return { ready: false, size: null };
}

async function closeViaDevTools(port) {
  const endpoint = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    try {
      const listed = await globalThis.fetch(`${endpoint}/json/list`,
        { signal: globalThis.AbortSignal.timeout(2000) });
      if (!listed.ok) { await sleep(200); continue; }
      const targets = await listed.json();
      const page = targets.find((target) => target.type === 'page'
        && typeof target.id === 'string' && /^[A-Za-z0-9]{1,64}$/u.test(target.id)
        && typeof target.url === 'string' && /^file:/u.test(target.url));
      if (!page) { await sleep(200); continue; }
      const closed = await globalThis.fetch(`${endpoint}/json/close/${page.id}`,
        { signal: globalThis.AbortSignal.timeout(2000) });
      return { requested: closed.ok, status: closed.status };
    } catch { await sleep(200); }
  }
  return { requested: false, status: null };
}

async function runInstance(parent, label, index) {
  const built = buildOneRoot(parent, label);
  const env = { ...process.env, AAS_ELECTRON_ISOLATION: JSON.stringify(built.config) };
  delete env.ELECTRON_RUN_AS_NODE;
  env.TEMP = built.config.userData;
  env.TMP = built.config.userData;
  const child = spawn(ELECTRON, [
    '--no-sandbox', '--remote-debugging-port=0', built.config.mainEntry,
  ], { cwd: built.root, env, shell: false, windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', (chunk) => {
    if (stderr.length < 8192) stderr += chunk.toString('utf8');
  });
  child.stdout.on('data', () => {});
  const exit = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
  const devtools = await waitForDevTools(built.config.sessionData);
  const database = devtools.ready ? await waitForDatabase(built.config.userData) : { ready: false, size: null };
  return { index, label, child, root: built.root, devtools, database, exit, stderr };
}

function snapshotPids(pids) {
  const snapshot = captureWindowsProcessSnapshot();
  const found = pids.map((pid) => snapshot.processes.find((entry) => entry.pid === pid) ?? null);
  return { capturedAt: snapshot.capturedAt, found, allAlive: found.every(Boolean) };
}

function terminate(pid) {
  return new Promise((resolve) => {
    const child = spawn(path.join(process.env.SystemRoot ?? 'C:/Windows', 'System32/taskkill.exe'),
      ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    child.once('exit', (code) => resolve(code));
  });
}

export async function runOverlapProbe({ repeats = 3, output } = {}) {
  if (process.platform !== 'win32') throw new Error('WINDOWS_REQUIRED');
  if (!Number.isSafeInteger(repeats) || repeats < 1 || repeats > MAX_REPEATS)
    throw new Error('OVERLAP_REPEATS_INVALID');
  if (typeof output !== 'string' || output.length === 0) throw new Error('OVERLAP_OUTPUT_REQUIRED');
  requireInputs();
  const target = inspectPath(path.resolve(output));
  if (fs.existsSync(target)) throw new Error('OVERLAP_OUTPUT_EXISTS');
  const startedAt = new Date().toISOString();
  const runs = [];
  for (let index = 0; index < repeats; index++) {
    const parent = fs.mkdtempSync(path.join(
      fs.realpathSync.native(os.tmpdir()), `aas-overlap-${index + 1}-`,
    ));
    const pair = await Promise.all([
      runInstance(parent, 'instance-a', index),
      runInstance(parent, 'instance-b', index),
    ]);
    const ready = pair.every((entry) => entry.devtools.ready && entry.database.ready);
    const live = ready ? snapshotPids(pair.map((entry) => entry.child.pid)) : {
      capturedAt: null, found: [], allAlive: false,
    };
    const overlap = ready && live.allAlive;
    const closeResults = ready
      ? await Promise.all(pair.map((entry) => closeViaDevTools(entry.devtools.port)))
      : [{ requested: false, status: null }, { requested: false, status: null }];
    const exits = await Promise.all(pair.map(async (entry) => {
      const result = await Promise.race([
        entry.exit, sleep(EXIT_TIMEOUT_MS).then(() => ({ code: null, signal: 'TIMEOUT' })),
      ]);
      if (result.signal === 'TIMEOUT') await terminate(entry.child.pid);
      return result;
    }));
    const after = ready ? snapshotPids(pair.map((entry) => entry.child.pid)) : {
      capturedAt: null, found: [], allAlive: false,
    };
    runs.push({
      index,
      pair: pair.map((entry, pairIndex) => ({
        label: entry.label,
        pid: entry.child.pid,
        root: entry.root,
        devtoolsPort: entry.devtools.port,
        databaseSize: entry.database.size,
        stderr: entry.stderr.slice(0, 4096),
        exit: exits[pairIndex],
        close: closeResults[pairIndex],
      })),
      overlap,
      overlapSnapshotAt: live.capturedAt,
      bothAliveInSameSnapshot: live.allAlive,
      closed: !after.allAlive,
    });
    // The retained roots are evidence; do not remove them.
  }
  const status = runs.every((run) => run.overlap && run.bothAliveInSameSnapshot
    && run.closed) ? 'PASS' : 'FAIL';
  const result = {
    schema: 'aas-w2-0-electron-overlap-probe/1',
    matrixId: `w20m-overlap-${Date.now().toString(36)}`,
    startedAt,
    completedAt: new Date().toISOString(),
    repeats,
    status,
    runs,
    limitations: [
      'prebuilt-artifact-copies-not-fresh-isolated-build',
      'two-electron-roots-not-main-composition-root',
      'no-job-object-or-journal-stop-classification',
      'devtools-close-only',
      'same-admin-environment',
      'not-a-c1-or-a3-acceptance',
    ],
  };
  fs.mkdirSync(target, { mode: 0o700 });
  fs.writeFileSync(path.join(target, 'overlap-summary.json'),
    `${JSON.stringify(result, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
  const checksums = ['overlap-summary.json'].map((name) =>
    `${hash(fs.readFileSync(path.join(target, name)))}  ${name}`);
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
    const result = await runOverlapProbe({
      repeats: args.has('repeats') ? Number(args.get('repeats')) : 3,
      output: args.get('output'),
    });
    process.stdout.write(`${JSON.stringify({
      matrixId: result.matrixId, status: result.status, repeats: result.repeats,
      runs: result.runs.map((run) => ({
        index: run.index, overlap: run.overlap,
        bothAliveInSameSnapshot: run.bothAliveInSameSnapshot, closed: run.closed,
        pair: run.pair.map((entry) => ({ pid: entry.pid, databaseSize: entry.databaseSize,
          exit: entry.exit, close: entry.close })),
      })),
      output: result.output,
    })}\n`);
    process.exitCode = result.status === 'PASS' ? 0 : 2;
  } catch (error) {
    process.stderr.write(`W2_0_OVERLAP_FAILED ${error instanceof Error ? error.message : 'UNKNOWN'}\n`);
    process.exitCode = 1;
  }
}