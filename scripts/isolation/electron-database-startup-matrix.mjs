import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { execFileSync, spawn } from 'node:child_process';
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { inspectPath } from './infrastructure.mjs';

/**
 * Electron-startup database-corruption matrix. Each case gets a separate copy
 * of the current built app and its own userData/sessionData; Main is launched
 * with a corrupted database and must exit before opening a window. This is an
 * Electron-startup fail-closed probe, not the full isolated build/Job/journal
 * lifecycle and not a recovery/reconciliation proof.
 */

const REPO = process.cwd();
const ELECTRON = path.join(REPO, 'node_modules', 'electron', 'dist', 'electron.exe');
const MAIN_DIST = path.join(REPO, 'dist-electron', 'electron', 'main');
const SHARED_DIST = path.join(REPO, 'dist-electron', 'shared');
const PRELOAD_DIST = path.join(REPO, 'dist-electron', 'electron', 'preload', 'preload.cjs');
const RENDERER_DIST = path.join(REPO, 'dist', 'renderer');
const ZOD_DIST = path.join(REPO, 'node_modules', 'zod');
const MAX_REPEATS = 10;
const EXIT_TIMEOUT_MS = 30000;
const VARIANTS = ['text', 'zero', 'header', 'deterministic-random', 'truncated', 'directory'];

const hash = (value) => createHash('sha256').update(value).digest('hex');

function requireInputs() {
  for (const file of [ELECTRON, MAIN_DIST, SHARED_DIST, PRELOAD_DIST, RENDERER_DIST, ZOD_DIST]) {
    if (!fs.existsSync(file)) throw new Error('DB_LIFECYCLE_BUILD_REQUIRED');
  }
}

function buildRoot(parent, label) {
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
  return {
    root,
    config: {
      schema: 'aas-electron-isolation/1',
      runId: `db-lifecycle-${Date.now().toString(36)}-${label}`,
      repository: REPO,
      root,
      mainEntry: path.join(main, 'electron', 'main', 'main.js'),
      preloadEntry: path.join(root, 'preload', 'preload.cjs'),
      rendererEntry: path.join(root, 'renderer', 'index.html'),
      userData: path.join(root, 'userData'),
      sessionData: path.join(root, 'sessionData'),
    },
  };
}

function writeVariant(file, variant) {
  const data = path.dirname(file);
  fs.mkdirSync(data, { recursive: true, mode: 0o700 });
  if (variant === 'directory') {
    fs.mkdirSync(file);
    return { kind: 'directory', before: null };
  }
  let bytes;
  if (variant === 'text') {
    bytes = Buffer.from('not a sqlite database\n'.repeat(64));
  } else if (variant === 'zero') {
    bytes = Buffer.alloc(4096);
  } else if (variant === 'header') {
    bytes = Buffer.concat([Buffer.from('SQLite format 3\0'), Buffer.alloc(4096)]);
  } else if (variant === 'deterministic-random') {
    bytes = Buffer.from(Array.from({ length: 4096 }, (_, i) => (i * 37 + 11) % 256));
  } else if (variant === 'truncated') {
    const seed = path.join(data, 'valid-seed.sqlite');
    const database = new DatabaseSync(seed);
    try {
      database.exec('CREATE TABLE seed (id INTEGER PRIMARY KEY, value TEXT NOT NULL)');
      database.prepare('INSERT INTO seed (value) VALUES (?)').run('seed');
    } finally {
      database.close();
    }
    const original = fs.readFileSync(seed);
    bytes = original.subarray(0, Math.max(1, Math.floor(original.length / 2)));
    fs.rmSync(seed, { force: true });
  } else {
    throw new Error('DB_LIFECYCLE_UNKNOWN_VARIANT');
  }
  fs.writeFileSync(file, bytes);
  return { kind: 'file', before: hash(bytes) };
}

async function runCase(index, variant) {
  const parent = fs.mkdtempSync(path.join(
    fs.realpathSync.native(os.tmpdir()), `aas-db-lifecycle-${index + 1}-`,
  ));
  const built = buildRoot(parent, 'app');
  const file = path.join(built.config.userData, 'data', 'aether.sqlite');
  const fixture = writeVariant(file, variant);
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
  const exit = await Promise.race([
    new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal }))),
    sleep(EXIT_TIMEOUT_MS).then(() => null),
  ]);
  let forced = false;
  if (!exit) {
    forced = true;
    await new Promise((resolve) => {
      const killer = spawn(path.join(process.env.SystemRoot ?? 'C:/Windows', 'System32/taskkill.exe'),
        ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      killer.once('exit', resolve);
    });
  }
  const devtoolsPort = fs.existsSync(path.join(built.config.sessionData, 'DevToolsActivePort'));
  let after;
  let unchanged;
  if (fixture.kind === 'directory') {
    after = fs.statSync(file).isDirectory() ? 'directory' : 'other';
    unchanged = after === 'directory';
  } else {
    after = hash(fs.readFileSync(file));
    unchanged = after === fixture.before;
  }
  const alive = (() => {
    try { process.kill(child.pid, 0); return true; } catch { return false; }
  })();
  // DevToolsActivePort is created by Chromium's browser process even when Main
  // quits before createWindow; it is therefore not a window-created assertion.
  const failClosed = Boolean(exit) && !forced && !alive
    && stderr.includes('Database initialization failed: OPEN_FAILED');
  return {
    index,
    variant,
    root: built.root,
    pid: child.pid,
    exit,
    forced,
    devtoolsPort,
    windowState: 'NOT_ASSERTED_DEVTOOLS_PORT_IS_BROWSER_LEVEL',
    unchanged,
    after,
    stderr: stderr.slice(0, 4096),
    failClosed,
  };
}

export async function runDatabaseStartupMatrix({ repeats = 10, output } = {}) {
  if (process.platform !== 'win32') throw new Error('WINDOWS_REQUIRED');
  if (!Number.isSafeInteger(repeats) || repeats < 1 || repeats > MAX_REPEATS)
    throw new Error('DB_LIFECYCLE_REPEATS_INVALID');
  if (typeof output !== 'string' || output.length === 0)
    throw new Error('DB_LIFECYCLE_OUTPUT_REQUIRED');
  requireInputs();
  const target = inspectPath(path.resolve(output));
  if (fs.existsSync(target)) throw new Error('DB_LIFECYCLE_OUTPUT_EXISTS');
  const startedAt = new Date().toISOString();
  const runs = [];
  for (let index = 0; index < repeats; index++) {
    runs.push(await runCase(index, VARIANTS[index % VARIANTS.length]));
  }
  const status = runs.every((run) => run.failClosed) ? 'PASS' : 'FAIL';
  const result = {
    schema: 'aas-w2-0-database-startup-matrix/1',
    matrixId: `w20m-db-lifecycle-${Date.now().toString(36)}`,
    startedAt,
    completedAt: new Date().toISOString(),
    repeats,
    status,
    runs,
    limitations: [
      'prebuilt-artifact-copies-not-fresh-isolated-build',
      'no-job-object-or-isolation-journal-lifecycle',
      'no-recovery-or-manual-reconciliation',
      'no-ipc-or-ui-assertion-beyond-no-window',
      'devtools-port-is-browser-level-and-does-not-prove-window-absence',
      'administrator-no-sandbox-low-integrity-fixture',
      'not-a-c1-or-a3-acceptance',
    ],
  };
  fs.mkdirSync(target, { mode: 0o700 });
  const summary = path.join(target, 'database-startup-summary.json');
  fs.writeFileSync(summary, `${JSON.stringify(result, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
  fs.writeFileSync(path.join(target, 'SHA256SUMS'),
    `${hash(fs.readFileSync(summary))}  database-startup-summary.json\n`,
    { flag: 'wx', mode: 0o600 });
  return { ...result, output: target };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const args = new Map(process.argv.slice(2).map((value) => {
    const [key, raw = ''] = value.replace(/^--/u, '').split('=', 2);
    return [key, raw];
  }));
  try {
    const result = await runDatabaseStartupMatrix({
      repeats: args.has('repeats') ? Number(args.get('repeats')) : 10,
      output: args.get('output'),
    });
    process.stdout.write(`${JSON.stringify({
      matrixId: result.matrixId, status: result.status, repeats: result.repeats,
      runs: result.runs.map((run) => ({
        index: run.index, variant: run.variant, failClosed: run.failClosed,
        exit: run.exit, forced: run.forced, devtoolsPort: run.devtoolsPort,
        windowState: run.windowState, unchanged: run.unchanged, pid: run.pid,
      })),
      output: result.output,
    })}\n`);
    process.exitCode = result.status === 'PASS' ? 0 : 2;
  } catch (error) {
    process.stderr.write(`W2_0_DB_LIFECYCLE_FAILED ${error instanceof Error ? error.message : 'UNKNOWN'}\n`);
    process.exitCode = 1;
  }
}