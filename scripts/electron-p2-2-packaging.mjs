#!/usr/bin/env node
/* global fetch, WebSocket, setTimeout, clearTimeout */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import process from 'node:process';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { createPackage, extractFile, listPackage } from '@electron/asar';
import { DatabaseSync } from 'node:sqlite';

/**
 * P2-2 portable ASAR packaging and data-behaviour probe.
 *
 * This creates a portable Electron directory with resources/app.asar, then
 * exercises a clean profile, a package-version upgrade using the same profile,
 * app-file removal, reinstall and a fresh profile. It never installs into
 * Program Files, writes uninstall registry keys, signs, publishes or uploads.
 */

const REPO = process.cwd();
const ELECTRON_DIST = path.join(REPO, 'node_modules', 'electron', 'dist');
const ELECTRON_EXE = path.join(ELECTRON_DIST, 'electron.exe');
const DIST = path.join(REPO, 'dist');
const DIST_ELECTRON = path.join(REPO, 'dist-electron');
const ZOD = path.join(REPO, 'node_modules', 'zod');
const PACKAGE_VERSION = JSON.parse(fs.readFileSync(path.join(REPO, 'package.json'), 'utf8')).version;
const MAX_STDERR = 8 * 1024;
const PORT_TIMEOUT_MS = 30_000;
const EXIT_TIMEOUT_MS = 15_000;

function bounded(value, limit = MAX_STDERR) {
  const text = String(value ?? '');
  return text.length <= limit ? text : text.slice(text.length - limit);
}

function hashFile(file) {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function assertInputs() {
  for (const item of [ELECTRON_EXE, DIST, DIST_ELECTRON, ZOD]) {
    if (!fs.existsSync(item)) throw new Error(`P2_2_BUILD_REQUIRED:${item}`);
  }
}

export function forbiddenAsarPath(value) {
  const file = String(value).replaceAll('\\', '/');
  if (/(^|\/)(PAGE_SECURITY\.diff|\.env(?:\.[^/]*)?|credentials\.json|tests?|docs?|scripts?)(\/|$)/iu
    .test(file)) return true;
  if (/\.(pem|pfx|p12|key)$/iu.test(file)) return true;
  if (file.startsWith('node_modules/') && file !== 'node_modules/zod'
    && !file.startsWith('node_modules/zod/')) return true;
  return false;
}

export function packageManifest(version) {
  return {
    name: 'aether-agent-studio',
    version,
    private: true,
    type: 'module',
    main: 'dist-electron/electron/main/main.js',
  };
}

function prepareAppDirectory(root, version) {
  const appDir = path.join(root, `app-${version}`);
  fs.mkdirSync(path.join(appDir, 'node_modules'), { recursive: true });
  fs.cpSync(DIST, path.join(appDir, 'dist'), { recursive: true });
  fs.cpSync(DIST_ELECTRON, path.join(appDir, 'dist-electron'), { recursive: true });
  fs.cpSync(ZOD, path.join(appDir, 'node_modules', 'zod'), { recursive: true });
  fs.rmSync(path.join(appDir, 'node_modules', 'zod', 'src'), { recursive: true, force: true });
  fs.writeFileSync(path.join(appDir, 'package.json'),
    `${JSON.stringify(packageManifest(version), null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  return appDir;
}

async function createAsar(root, version) {
  const appDir = prepareAppDirectory(root, version);
  const asarPath = path.join(root, `aether-agent-studio-${version}.asar`);
  await createPackage(appDir, asarPath);
  const entries = listPackage(asarPath)
    .map((entry) => entry.replaceAll('\\', '/').replace(/^\/+/u, ''));
  const manifest = JSON.parse(extractFile(asarPath, 'package.json').toString('utf8'));
  const forbidden = entries.filter(forbiddenAsarPath);
  return {
    version,
    appDir,
    asarPath,
    size: fs.statSync(asarPath).size,
    sha256: hashFile(asarPath),
    manifest,
    entries,
    forbidden,
    hasRenderer: entries.includes('dist/renderer/index.html'),
    hasMain: entries.includes('dist-electron/electron/main/main.js'),
    hasPreload: entries.includes('dist-electron/electron/preload/preload.cjs'),
    hasZod: entries.some((entry) => entry.startsWith('node_modules/zod/')),
  };
}

function createPortableRoot(root, label, asarPath) {
  const portable = path.join(root, `portable-${label}`);
  fs.cpSync(ELECTRON_DIST, portable, { recursive: true });
  fs.rmSync(path.join(portable, 'resources', 'default_app.asar'), { force: true });
  fs.copyFileSync(asarPath, path.join(portable, 'resources', 'app.asar'));
  // Electron's default-app detection follows the executable name; a renamed
  // executable is the normal packaged layout and makes app.isPackaged true.
  const executable = path.join(portable, 'AetherAgentStudio.exe');
  fs.renameSync(path.join(portable, 'electron.exe'), executable);
  return { root: portable, executable };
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

async function listTargets(port) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/json/list`, {
      signal: globalThis.AbortSignal.timeout(2000),
    });
    return response.ok ? response.json() : [];
  } catch { return []; }
}

async function waitPage(port) {
  const deadline = Date.now() + PORT_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const targets = await listTargets(port);
    const page = targets.find((target) => target.type === 'page'
      && typeof target.webSocketDebuggerUrl === 'string'
      && typeof target.url === 'string' && target.url.startsWith('file:'));
    if (page) return page;
    await sleep(250);
  }
  return undefined;
}

async function cdpEvaluate(page, expression) {
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  try {
    const id = 1;
    socket.send(JSON.stringify({ id, method: 'Runtime.evaluate',
      params: { expression, awaitPromise: true, returnByValue: true } }));
    const response = await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('P2_2_CDP_TIMEOUT')), 5000);
      socket.addEventListener('message', (event) => {
        try {
          const message = JSON.parse(String(event.data));
          if (message.id !== id) return;
          clearTimeout(timeout);
          resolve(message);
        } catch { /* ignore unrelated frame */ }
      });
    });
    if (response.result?.exceptionDetails) throw new Error('P2_2_CDP_EXCEPTION');
    return response.result?.result?.value;
  } finally {
    socket.close();
  }
}

async function readAppInfo(port) {
  const page = await waitPage(port);
  if (!page) return { pageSeen: false, appInfo: undefined };
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    try {
      const appInfo = await cdpEvaluate(page, 'window.aether.getAppInfo()');
      if (appInfo && typeof appInfo === 'object') return { pageSeen: true, appInfo };
    } catch { /* renderer may not be ready */ }
    await sleep(250);
  }
  return { pageSeen: true, appInfo: undefined };
}

async function closeViaDevTools(port) {
  const page = await waitPage(port);
  if (!page) return { requested: false, reason: 'PAGE_NOT_SEEN' };
  try {
    const response = await fetch(`http://127.0.0.1:${port}/json/close/${page.id}`, {
      signal: globalThis.AbortSignal.timeout(2000),
    });
    return { requested: response.ok, reason: `DEVTOOLS_CLOSE_${response.status}` };
  } catch { return { requested: false, reason: 'DEVTOOLS_CLOSE_FAILED' }; }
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

function inspectDatabase(file) {
  try {
    const database = new DatabaseSync(file);
    try {
      const integrity = database.prepare('PRAGMA integrity_check').all();
      const version = database.prepare('PRAGMA user_version').all();
      const markerTable = database.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'p2_2_marker'").all();
      const marker = markerTable.length
        ? database.prepare("SELECT value FROM p2_2_marker WHERE id = 'p2-2'").all()
        : [];
      return { present: true, size: fs.statSync(file).size,
        integrity: String(integrity[0]?.integrity_check ?? 'UNKNOWN'),
        userVersion: Number(version[0]?.user_version ?? -1),
        markerPresent: markerTable.length === 1,
        marker: marker[0]?.value ?? null };
    } finally { database.close(); }
  } catch (error) {
    return { present: fs.existsSync(file), reason: bounded(error?.message ?? 'DATABASE_ERROR', 1024) };
  }
}

function markDatabase(file) {
  const database = new DatabaseSync(file);
  try {
    database.exec("CREATE TABLE IF NOT EXISTS p2_2_marker (id TEXT PRIMARY KEY, value TEXT NOT NULL)");
    database.prepare("INSERT OR REPLACE INTO p2_2_marker (id, value) VALUES ('p2-2', ?)")
      .run('retained-across-upgrade-uninstall-reinstall');
  } finally { database.close(); }
}

async function launchAndProbe(root, portable, profile, label) {
  fs.mkdirSync(profile, { recursive: true });
  // A reused profile retains DevToolsActivePort; never treat it as this launch's port.
  fs.rmSync(path.join(profile, 'DevToolsActivePort'), { force: true });
  const env = { ...process.env, TEMP: profile, TMP: profile };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(portable.executable, [
    '--no-sandbox', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
  ], {
    cwd: portable.root,
    env,
    windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr = bounded(stderr + chunk.toString('utf8')); });
  child.stdout.on('data', (chunk) => { stderr = bounded(stderr + chunk.toString('utf8')); });
  let forced = false;
  try {
    const port = await waitPort([profile]);
    const info = port ? await readAppInfo(port) : { pageSeen: false, appInfo: undefined };
    const close = port ? await closeViaDevTools(port) : { requested: false, reason: 'PORT_NOT_SEEN' };
    if (!(await waitExit(child, EXIT_TIMEOUT_MS))) {
      forced = true;
      forceKill(child.pid);
      await waitExit(child, 5000);
    }
    await sleep(300);
    const database = path.join(profile, 'data', 'aether.sqlite');
    return {
      label, profile, port: port ?? null, pageSeen: info.pageSeen,
      appInfo: info.appInfo, close, forced, exitCode: child.exitCode,
      database,
      databaseState: inspectDatabase(database),
      stderrTail: bounded(stderr, 4096),
    };
  } finally {
    if (child.exitCode === null) {
      forceKill(child.pid);
      await waitExit(child, 5000);
    }
  }
}

async function main() {
  assertInputs();
  const root = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'aas-p2-2-'));
  let passed = false;
  try {
    const v1 = await createAsar(root, PACKAGE_VERSION);
    const v2 = await createAsar(root, `${PACKAGE_VERSION}-upgrade`);
    const portable = createPortableRoot(root, 'v1', v1.asarPath);
    const cleanProfile = path.join(root, 'profile-clean');
    const clean = await launchAndProbe(root, portable, cleanProfile, 'clean-install');
    const cleanDb = clean.databaseState;
    if (!cleanDb.present || cleanDb.integrity !== 'ok') throw new Error('P2_2_CLEAN_DB_FAILED');
    markDatabase(clean.database);
    const marked = inspectDatabase(clean.database);

    const upgradePortable = createPortableRoot(root, 'v2', v2.asarPath);
    const upgrade = await launchAndProbe(root, upgradePortable, cleanProfile, 'upgrade');
    const upgradeDb = upgrade.databaseState;

    fs.rmSync(portable.root, { recursive: true, force: true });
    const uninstall = {
      appRootRemoved: !fs.existsSync(portable.root),
      profileRemains: fs.existsSync(cleanProfile),
      databaseState: inspectDatabase(clean.database),
    };

    const reinstallPortable = createPortableRoot(root, 'reinstall', v2.asarPath);
    const reinstall = await launchAndProbe(root, reinstallPortable, cleanProfile, 'reinstall');
    const reinstallDb = reinstall.databaseState;

    const freshProfile = path.join(root, 'profile-fresh');
    const cleanReinstall = await launchAndProbe(root, reinstallPortable, freshProfile, 'fresh-reinstall');
    const freshDb = cleanReinstall.databaseState;

    const expectedVersion = PACKAGE_VERSION;
    const upgradeVersion = `${PACKAGE_VERSION}-upgrade`;
    passed = v1.hasRenderer && v1.hasMain && v1.hasPreload && v1.hasZod
      && v1.forbidden.length === 0 && v2.forbidden.length === 0
      && clean.pageSeen && clean.appInfo?.ok === true && clean.appInfo?.data?.version === expectedVersion
      && cleanDb.present && cleanDb.integrity === 'ok'
      && marked.markerPresent === true
      && upgrade.pageSeen && upgrade.appInfo?.ok === true
      && upgrade.appInfo?.data?.version === upgradeVersion
      && upgradeDb.markerPresent === true && upgradeDb.marker === 'retained-across-upgrade-uninstall-reinstall'
      && uninstall.appRootRemoved && uninstall.profileRemains
      && uninstall.databaseState.markerPresent === true
      && reinstall.pageSeen && reinstall.appInfo?.ok === true
      && reinstall.appInfo?.data?.version === upgradeVersion
      && reinstallDb.marker === 'retained-across-upgrade-uninstall-reinstall'
      && cleanReinstall.pageSeen && cleanReinstall.appInfo?.ok === true
      && freshDb.present && freshDb.integrity === 'ok' && freshDb.markerPresent === false;

    const evidence = {
      schema: 'aas-p2-2-portable-asar/1',
      generatedAt: new Date().toISOString(),
      result: passed ? 'PASS_PORTABLE_ASAR_DATA_BEHAVIOUR' : 'FAIL',
      packageVersion: PACKAGE_VERSION,
      upgradeVersion,
      electronVersion: JSON.parse(fs.readFileSync(path.join(REPO, 'node_modules', 'electron', 'package.json'), 'utf8')).version,
      win32: process.platform === 'win32',
      artifacts: {
        asarV1: { path: v1.asarPath, size: v1.size, sha256: v1.sha256,
          manifest: v1.manifest },
        asarV2: { path: v2.asarPath, size: v2.size, sha256: v2.sha256,
          manifest: v2.manifest },
        portableRoot: portable.root,
        executable: portable.executable,
        installer: false,
        signed: false,
        systemInstall: false,
        systemRegistry: false,
        uninstaller: false,
      },
      asar: {
        v1Entries: v1.entries.length,
        v2Entries: v2.entries.length,
        v1Forbidden: v1.forbidden,
        v2Forbidden: v2.forbidden,
        v1HasRenderer: v1.hasRenderer,
        v1HasMain: v1.hasMain,
        v1HasPreload: v1.hasPreload,
        v1HasZod: v1.hasZod,
        manifestMinimal: Object.keys(v1.manifest).sort().join(',') === 'main,name,private,type,version'
          && !('scripts' in v1.manifest) && !('dependencies' in v1.manifest),
      },
      clean,
      markedDatabase: marked,
      upgrade,
      uninstall,
      reinstall,
      cleanReinstall,
      freshDatabase: freshDb,
      limitations: [
        'portable resources/app.asar directory, not an NSIS/MSI installer',
        'no Program Files, registry, Start Menu, service or system uninstaller',
        'unsigned; signing and publishing were not approved or attempted',
        'app root removal simulates uninstall; userData profile is outside the app root',
        'upgrade changes the packaged version, not a new DB schema migration',
        'one version pair and a single run per phase',
        'real user profile/credentials and code signing are not used',
      ],
    };
    const output = process.env.AAS_P2_2_EVIDENCE
      ?? path.join(REPO, 'docs', 'evidence', 'p2-2', 'p22-asar-20261115a', 'evidence.json');
    fs.mkdirSync(path.dirname(output), { recursive: true });
    fs.writeFileSync(output, `${JSON.stringify(evidence, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
    process.stdout.write(`${output}\n${evidence.result}\n`);
    process.exitCode = passed ? 0 : 3;
  } catch (error) {
    process.stderr.write(`P2_2_PACKAGING_FATAL:${bounded(error?.message ?? error, 2048)}\n`);
    process.stderr.write(`P2_2_RETAINED_SCENE:${root}\n`);
    process.exitCode = 3;
  } finally {
    if (passed) {
      try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* evidence remains */ }
    }
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  void main();
}