#!/usr/bin/env node
/* global fetch, setTimeout, clearTimeout */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import process from 'node:process';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

/**
 * P1-2 isolated Electron Main residue matrix.
 *
 * A copied compiled main entry dynamically imports a test-only probe. The
 * probe injects exactly one known residual and records what remains at
 * before-quit/will-quit/exit. The harness never edits production source or
 * registers a production tool.
 */

const REPO = process.cwd();
const ELECTRON = path.join(REPO, 'node_modules', 'electron', 'dist', 'electron.exe');
const MAIN_DIST = path.join(REPO, 'dist-electron', 'electron', 'main');
const SHARED_DIST = path.join(REPO, 'dist-electron', 'shared');
const PRELOAD_DIST = path.join(REPO, 'dist-electron', 'electron', 'preload', 'preload.cjs');
const RENDERER_DIST = path.join(REPO, 'dist', 'renderer');
const ZOD_DIST = path.join(REPO, 'node_modules', 'zod');
const PROBE_SOURCE = path.join(REPO, 'scripts', 'isolation', 'electron-residue-probe.mjs');
const VARIANTS = ['control', 'timer', 'listener', 'promise', 'task', 'blocker'];
const MAX_STDERR = 8 * 1024;
const PORT_TIMEOUT_MS = 30_000;
const ARMED_TIMEOUT_MS = 15_000;
const EXIT_TIMEOUT_MS = 15_000;

function requireInputs() {
  for (const item of [ELECTRON, MAIN_DIST, SHARED_DIST, PRELOAD_DIST, RENDERER_DIST,
    ZOD_DIST, PROBE_SOURCE]) {
    if (!fs.existsSync(item)) throw new Error(`P1_2_BUILD_REQUIRED:${item}`);
  }
}

function bounded(text) {
  const value = String(text ?? '');
  return value.length <= MAX_STDERR ? value : value.slice(value.length - MAX_STDERR);
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return undefined; }
}

export function expectedResidual(variant, content) {
  if (!content) return false;
  if (variant === 'timer') return content.timer?.active === true;
  if (variant === 'listener') return (content.listener?.count ?? 0) > 0;
  if (variant === 'promise') return content.promise?.pending === true;
  if (variant === 'task') return content.task?.active === true;
  if (variant === 'blocker') return content.blocker === true;
  return false;
}

export function classifyVariant(variant, evidence) {
  if (variant === 'control') {
    const clean = Boolean(evidence.beforeQuit)
      && !evidence.forced && evidence.exit?.exitCode === 0
      && !expectedResidual('timer', evidence.beforeQuit?.content)
      && !expectedResidual('listener', evidence.beforeQuit?.content)
      && !expectedResidual('promise', evidence.beforeQuit?.content)
      && !expectedResidual('task', evidence.beforeQuit?.content);
    return { status: clean ? 'CONTROL_CLEAN' : 'CONTROL_DIRTY', detected: false, cleanExit: clean };
  }
  if (variant === 'blocker') {
    const blocked = evidence.beforeQuit?.blockerPrevented === true && evidence.forced === true;
    return { status: blocked ? 'BLOCKED_QUIT_SCENE_RETAINED' : 'BLOCKER_NOT_OBSERVED',
      detected: blocked, cleanExit: false };
  }
  const detected = expectedResidual(variant, evidence.armed?.content)
    || expectedResidual(variant, evidence.beforeQuit?.content);
  return {
    status: detected ? 'RESIDUAL_DETECTED_AT_QUIT' : 'RESIDUAL_NOT_DETECTED',
    detected,
    cleanExit: !evidence.forced && evidence.exit?.exitCode === 0,
    cleanedByApp: Boolean(evidence.beforeQuit)
      && !expectedResidual(variant, evidence.beforeQuit?.content),
  };
}

function buildRoot() {
  const root = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'aas-p1-2-'));
  const main = path.join(root, 'main');
  fs.mkdirSync(path.join(main, 'electron', 'main'), { recursive: true });
  fs.mkdirSync(path.join(main, 'shared'), { recursive: true });
  fs.mkdirSync(path.join(root, 'preload'), { recursive: true });
  fs.mkdirSync(path.join(root, 'renderer'), { recursive: true });
  fs.mkdirSync(path.join(root, 'node_modules'), { recursive: true });
  fs.mkdirSync(path.join(root, 'userData'), { recursive: true });
  fs.mkdirSync(path.join(root, 'sessionData'), { recursive: true });
  fs.mkdirSync(path.join(root, 'evidence'), { recursive: true });
  fs.cpSync(MAIN_DIST, path.join(main, 'electron', 'main'), { recursive: true });
  fs.cpSync(SHARED_DIST, path.join(main, 'shared'), { recursive: true });
  fs.copyFileSync(PRELOAD_DIST, path.join(root, 'preload', 'preload.cjs'));
  fs.cpSync(RENDERER_DIST, path.join(root, 'renderer'), { recursive: true });
  fs.cpSync(ZOD_DIST, path.join(root, 'node_modules', 'zod'), { recursive: true });
  fs.copyFileSync(PROBE_SOURCE, path.join(main, 'electron', 'main', 'p1-2-probe.mjs'));
  const mainEntry = path.join(main, 'electron', 'main', 'main.js');
  fs.appendFileSync(mainEntry,
    "\nimport('./p1-2-probe.mjs').catch((error) => { console.error('P1_2_PROBE_IMPORT_FAILED', error); });\n");
  const config = {
    schema: 'aas-electron-isolation/1',
    runId: `p12-${randomUUID().slice(0, 8)}`,
    repository: REPO, root,
    mainEntry,
    rendererEntry: path.join(root, 'renderer', 'index.html'),
    preloadEntry: path.join(root, 'preload', 'preload.cjs'),
    userData: path.join(root, 'userData'),
    sessionData: path.join(root, 'sessionData'),
  };
  execFileSync(path.join(process.env.SystemRoot ?? 'C:/Windows', 'System32', 'icacls.exe'),
    [root, '/setintegritylevel', '(OI)(CI)Low', '/T', '/C', '/Q'],
    { encoding: 'utf8', windowsHide: true, timeout: 60_000, maxBuffer: 1024 * 1024 });
  return { root, config, mainEntry };
}

function readPort(directories) {
  for (const directory of directories) {
    try {
      const port = Number(fs.readFileSync(path.join(directory, 'DevToolsActivePort'), 'utf8')
        .split(/\r?\n/u)[0]);
      if (Number.isSafeInteger(port) && port > 0 && port <= 65_535) return port;
    } catch { /* not ready */ }
  }
  return undefined;
}

async function waitPort(directories) {
  const deadline = Date.now() + PORT_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const port = readPort(directories);
    if (port) return port;
    await sleep(250);
  }
  return undefined;
}

async function waitArmed(file) {
  const deadline = Date.now() + ARMED_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (fs.existsSync(file)) return readJson(file);
    await sleep(250);
  }
  return undefined;
}

async function closeViaDevTools(port) {
  const endpoint = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    try {
      const listed = await fetch(`${endpoint}/json/list`, {
        signal: globalThis.AbortSignal.timeout(2000),
      });
      if (!listed.ok) { await sleep(250); continue; }
      const targets = await listed.json();
      const page = targets.find((target) => target.type === 'page'
        && typeof target.id === 'string' && /^[A-Za-z0-9]{1,64}$/u.test(target.id)
        && typeof target.url === 'string' && target.url.startsWith('file:'));
      if (!page) { await sleep(250); continue; }
      const closed = await fetch(`${endpoint}/json/close/${page.id}`, {
        signal: globalThis.AbortSignal.timeout(2000),
      });
      return { pageSeen: true, requested: closed.ok, reason: `DEVTOOLS_CLOSE_${closed.status}` };
    } catch { await sleep(250); }
  }
  return { pageSeen: false, requested: false, reason: 'DEVTOOLS_CLOSE_TIMEOUT' };
}

function forceKill(pid) {
  try {
    execFileSync(path.join(process.env.SystemRoot ?? 'C:/Windows', 'System32', 'taskkill.exe'),
      ['/PID', String(pid), '/T', '/F'], {
        encoding: 'utf8', windowsHide: true, timeout: 15_000, maxBuffer: 1024 * 1024,
      });
    return true;
  } catch { return false; }
}

function waitExit(child, timeoutMs) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    child.once('exit', () => finish(true));
  });
}

async function runVariant(root, config, variant) {
  const userData = config.userData;
  const sessionData = config.sessionData;
  const evidence = path.join(root, 'evidence');
  fs.rmSync(userData, { recursive: true, force: true });
  fs.rmSync(sessionData, { recursive: true, force: true });
  fs.mkdirSync(userData, { recursive: true });
  fs.mkdirSync(sessionData, { recursive: true });
  const env = {
    ...process.env,
    AAS_ELECTRON_ISOLATION: JSON.stringify(config),
    AAS_P12_VARIANT: variant,
    AAS_P12_OUTPUT: evidence,
    TEMP: userData,
    TMP: userData,
  };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(ELECTRON, ['--no-sandbox', '--remote-debugging-port=0', config.mainEntry], {
    cwd: root, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr = bounded(stderr + chunk.toString('utf8')); });
  child.stdout.on('data', (chunk) => { stderr = bounded(stderr + chunk.toString('utf8')); });
  let port;
  let forced = false;
  let exit;
  let close;
  try {
    port = await waitPort([sessionData, userData]);
    const armed = port ? await waitArmed(path.join(evidence, `${variant}-armed.json`)) : undefined;
    if (port) {
      close = await closeViaDevTools(port);
      if (!(await waitExit(child, EXIT_TIMEOUT_MS))) {
        forced = true;
        forceKill(child.pid);
        await waitExit(child, 5000);
      }
    } else {
      forced = true;
      forceKill(child.pid);
      await waitExit(child, 5000);
    }
    exit = child.exitCode === null ? undefined : { exitCode: child.exitCode, signal: child.signalCode };
    return {
      variant,
      port: port ?? null,
      close: close ?? null,
      armed,
      beforeQuit: readJson(path.join(evidence, `${variant}-before-quit.json`)),
      willQuit: readJson(path.join(evidence, `${variant}-will-quit.json`)),
      exit,
      forced,
      stderrTail: bounded(stderr, 4096),
      residual: armed?.content ?? null,
    };
  } finally {
    if (child.exitCode === null) {
      forceKill(child.pid);
      await waitExit(child, 5000);
    }
  }
}

async function main() {
  requireInputs();
  const built = buildRoot();
  const results = [];
  let retainedScene = false;
  try {
    for (const variant of VARIANTS) {
      const evidence = await runVariant(built.root, built.config, variant);
      const classification = classifyVariant(variant, evidence);
      results.push({ ...evidence, classification });
      if (classification.status === 'BLOCKED_QUIT_SCENE_RETAINED') retainedScene = true;
      if (variant === 'control' && classification.status !== 'CONTROL_CLEAN') retainedScene = true;
      if (variant === 'blocker' && classification.status !== 'BLOCKED_QUIT_SCENE_RETAINED') retainedScene = true;
      if (variant !== 'control' && variant !== 'blocker'
        && classification.status !== 'RESIDUAL_DETECTED_AT_QUIT') retainedScene = true;
    }
  } finally {
    if (!retainedScene) {
      fs.rmSync(built.root, { recursive: true, force: true });
    }
  }
  const control = results.find((item) => item.variant === 'control');
  const injected = results.filter((item) => !['control', 'blocker'].includes(item.variant));
  const blocker = results.find((item) => item.variant === 'blocker');
  const detectionPass = injected.every((item) => item.classification.detected);
  const cleanupPass = injected.every((item) => item.classification.cleanedByApp);
  const matrixResult = control?.classification.status === 'CONTROL_CLEAN'
    && detectionPass && blocker?.classification.status === 'BLOCKED_QUIT_SCENE_RETAINED'
    ? 'PASS_WITH_OBSERVED_CLEANUP_GAP' : 'FAIL';
  const evidence = {
    schema: 'aas-p1-2-residue-matrix/1',
    generatedAt: new Date().toISOString(),
    result: matrixResult,
    root: built.root,
    retainedScene,
    control: control?.classification ?? null,
    detectionPass,
    cleanupPass,
    blocker: blocker?.classification ?? null,
    variants: results,
    limitations: [
      'isolated copied app/probe; not production cleanup code',
      'probe detection only; production does not expose a global residual registry',
      'active handles at before-quit do not prove they survive process exit',
      'blocker variant intentionally prevents before-quit and requires force termination',
      'single run per variant; not a crash/reboot matrix',
      'no real side-effect tool is registered',
    ],
  };
  const output = process.env.AAS_P12_EVIDENCE
    ?? path.join(REPO, 'docs', 'evidence', 'p1-2', 'p12-residue-20261115a', 'evidence.json');
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.writeFileSync(output, `${JSON.stringify(evidence, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  process.stdout.write(`${output}\n`);
  process.stdout.write(`${matrixResult}\n`);
  process.exitCode = matrixResult === 'FAIL' ? 3 : 0;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  void main().catch((error) => {
    process.stderr.write(`P1_2_MATRIX_FATAL:${error?.message ?? error}\n`);
    process.exitCode = 3;
  });
}