#!/usr/bin/env node
/* global fetch, setTimeout, clearTimeout */
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

/**
 * P1-1 standard-user/ACL probe.
 *
 * This file is intentionally self-contained and must run *inside* the
 * temporary standard-user logon session. It does not create or delete accounts
 * and does not change ACLs; the PowerShell wrapper owns those host-level steps.
 * It starts the prebuilt app copy with an explicit userData/sessionData root,
 * observes the window/DB, checks ACLs and the absence of broad grants, and
 * writes bounded JSON evidence.
 */

const SID_ADMIN = 'S-1-5-32-544';
const SID_USERS = 'S-1-5-32-545';
const MAX_TEXT = 12 * 1024;
const DEFAULT_STARTUP_TIMEOUT_MS = 45_000;
const MAX_STARTUP_TIMEOUT_MS = 120_000;
const CLOSE_TIMEOUT_MS = 15_000;
const EXIT_TIMEOUT_MS = 15_000;

function bounded(text, limit = MAX_TEXT) {
  const value = String(text ?? '');
  return value.length <= limit ? value : value.slice(value.length - limit);
}

function execText(file, args) {
  return execFileSync(file, args, {
    encoding: 'utf8', windowsHide: true, timeout: 30_000, maxBuffer: 2 * 1024 * 1024,
  });
}

export function parseWhoAmI(userText, groupText) {
  const account = /"([^"]+)"/u.exec(userText)?.[1] ?? null;
  const userSid = /S-1-5-21-[0-9-]+/u.exec(userText)?.[0] ?? null;
  const groups = String(groupText ?? '');
  return {
    account,
    userSid,
    admin: groups.includes(SID_ADMIN),
    highIntegrity: groups.includes('S-1-16-12288'),
    mediumIntegrity: groups.includes('S-1-16-8192'),
    usersGroup: groups.includes(SID_USERS),
  };
}

export function aclLinesFor(sidText, sid) {
  const needle = String(sid).toLowerCase();
  return String(sidText ?? '').split(/\r?\n/u)
    .filter((line) => line.toLowerCase().includes(needle));
}

export function aclHasPermission(sidText, sid, permissions) {
  return aclLinesFor(sidText, sid).some((line) =>
    permissions.some((permission) => line.includes(`(${permission})`)));
}

export function hasBroadAcl(sidText) {
  const broad = ['S-1-1-0', 'Everyone'];
  return broad.some((marker) => aclLinesFor(sidText, marker).some((line) =>
    line.includes('(F)') || line.includes('(M)')));
}

function readAcl(target) {
  // This Windows version rejects /sid; capture the readable ACL instead.
  // The localized success line is OEM-encoded and not useful evidence.
  const named = execText('icacls', [target]).split(/\r?\n/u)
    .filter((line) => line.trim() && !line.includes('\uFFFD'))
    .join('\n');
  return { named: bounded(named) };
}

function profileEntries(directory) {
  try {
    return fs.readdirSync(directory, { withFileTypes: true })
      .slice(0, 50)
      .map((entry) => ({ name: entry.name, directory: entry.isDirectory() }));
  } catch {
    return [];
  }
}

function inspectDatabase(file) {
  let stat;
  try {
    stat = fs.statSync(file);
  } catch {
    return { present: false, reason: 'MISSING' };
  }
  if (!stat.isFile()) return { present: false, reason: 'NOT_A_FILE' };
  let database;
  try {
    database = new DatabaseSync(file);
    const rows = database.prepare('PRAGMA integrity_check').all();
    const integrity = String(rows[0]?.integrity_check ?? 'UNKNOWN');
    const table = `p11_acl_probe_${randomUUID().replaceAll('-', '')}`;
    database.exec(`CREATE TABLE "${table}" (id INTEGER PRIMARY KEY, value TEXT NOT NULL)`);
    database.exec(`INSERT INTO "${table}" (value) VALUES ('probe')`);
    database.exec(`DROP TABLE "${table}"`);
    return { present: true, size: stat.size, integrity, writable: true };
  } catch (error) {
    return { present: true, size: stat.size, writable: false,
      error: bounded(error?.message ?? 'DATABASE_ERROR', 2048) };
  } finally {
    try { database?.close(); } catch { /* best effort */ }
  }
}

function readDevToolsPort(directories) {
  for (const directory of directories) {
    try {
      const raw = fs.readFileSync(path.join(directory, 'DevToolsActivePort'), 'utf8');
      const port = Number(raw.split(/\r?\n/u)[0]);
      if (Number.isSafeInteger(port) && port > 0 && port <= 65_535) return port;
    } catch { /* not written yet */ }
  }
  return undefined;
}

async function waitForDevToolsPort(directories, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const port = readDevToolsPort(directories);
    if (port) return port;
    await sleep(250);
  }
  return undefined;
}

async function closeViaDevTools(port) {
  const endpoint = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + CLOSE_TIMEOUT_MS;
  let pageSeen = false;
  while (Date.now() < deadline) {
    try {
      const listed = await fetch(`${endpoint}/json/list`, {
        signal: globalThis.AbortSignal.timeout(2000),
      });
      if (listed.ok) {
        const targets = await listed.json();
        const page = targets.find((target) => target.type === 'page'
          && typeof target.id === 'string' && /^[A-Za-z0-9]{1,64}$/u.test(target.id)
          && typeof target.url === 'string' && target.url.startsWith('file:'));
        if (page) {
          pageSeen = true;
          const closed = await fetch(`${endpoint}/json/close/${page.id}`, {
            signal: globalThis.AbortSignal.timeout(2000),
          });
          return { pageSeen, requested: closed.ok, reason: `DEVTOOLS_CLOSE_${closed.status}` };
        }
      }
    } catch { /* retry until deadline */ }
    await sleep(250);
  }
  return { pageSeen, requested: false, reason: 'DEVTOOLS_CLOSE_TIMEOUT' };
}

function waitForExit(child, timeoutMs) {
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

function forceKill(pid) {
  try {
    execFileSync(path.join(process.env.SystemRoot ?? 'C:/Windows', 'System32/taskkill.exe'),
      ['/PID', String(pid), '/T', '/F'], {
        encoding: 'utf8', windowsHide: true, timeout: 15_000, maxBuffer: 1024 * 1024,
      });
    return true;
  } catch {
    return false;
  }
}

function parseArgs(argv) {
  const options = {
    root: undefined, electron: undefined, output: undefined, repository: process.cwd(),
    startupTimeoutMs: DEFAULT_STARTUP_TIMEOUT_MS, noSandbox: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--no-sandbox') { options.noSandbox = true; continue; }
    const value = argv[index + 1];
    if (argument === '--root') { options.root = value; index += 1; continue; }
    if (argument === '--electron') { options.electron = value; index += 1; continue; }
    if (argument === '--output') { options.output = value; index += 1; continue; }
    if (argument === '--repo') { options.repository = value; index += 1; continue; }
    if (argument === '--startup-timeout-ms') {
      const parsed = Number(value);
      if (Number.isSafeInteger(parsed) && parsed > 0)
        options.startupTimeoutMs = Math.min(parsed, MAX_STARTUP_TIMEOUT_MS);
      index += 1;
      continue;
    }
    throw new Error(`UNKNOWN_ARGUMENT:${argument}`);
  }
  if (!options.root || !options.electron || !options.output)
    throw new Error('ROOT_ELECTRON_OUTPUT_REQUIRED');
  return options;
}

function writeEvidence(file, evidence) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(evidence, null, 2)}\n`,
    { encoding: 'utf8', mode: 0o600 });
}

async function run(options) {
  const who = parseWhoAmI(
    execText('whoami', ['/user', '/fo', 'csv', '/nh']),
    execText('whoami', ['/groups', '/fo', 'csv', '/nh']),
  );
  const nonAdmin = !who.admin && !who.highIntegrity && Boolean(who.userSid);
  if (!nonAdmin) {
    return {
      schema: 'aas-p1-1-standard-user-acl/1', generatedAt: new Date().toISOString(),
      result: 'FAIL_CLOSED', reason: 'NOT_A_STANDARD_USER',
      account: who, limitations: ['must run as a non-admin, non-high-integrity user'],
    };
  }

  const root = path.resolve(options.root);
  const userData = path.join(root, 'userData');
  const sessionData = path.join(root, 'sessionData');
  const databaseFile = path.join(userData, 'data', 'aether.sqlite');
  const config = {
    schema: 'aas-electron-isolation/1',
    runId: `p11-${randomUUID().slice(0, 8)}`,
    repository: path.resolve(options.repository),
    root,
    mainEntry: path.join(root, 'main', 'electron', 'main', 'main.js'),
    rendererEntry: path.join(root, 'renderer', 'index.html'),
    preloadEntry: path.join(root, 'preload', 'preload.cjs'),
    userData,
    sessionData,
  };

  const appAcl = readAcl(root);
  const electronAcl = readAcl(path.dirname(options.electron));
  const userDataAcl = readAcl(userData);
  const sessionDataAcl = readAcl(sessionData);
  const credentialsPath = path.join(userData, 'credentials.json');
  const credentialsPresent = fs.existsSync(credentialsPath);
  const credentialsAcl = credentialsPresent ? readAcl(credentialsPath) : undefined;

  const checks = {
    standardUser: nonAdmin,
    appReadOnly: aclHasPermission(appAcl.named, who.account, ['RX'])
      && !aclHasPermission(appAcl.named, who.account, ['M', 'F', 'W']),
    electronReadOnly: aclHasPermission(electronAcl.named, who.account, ['RX'])
      && !aclHasPermission(electronAcl.named, who.account, ['M', 'F', 'W']),
    userDataWritable: aclHasPermission(userDataAcl.named, who.account, ['M', 'F']),
    sessionDataWritable: aclHasPermission(sessionDataAcl.named, who.account, ['M', 'F']),
    noBroadAcl: !hasBroadAcl(appAcl.named) && !hasBroadAcl(electronAcl.named)
      && !hasBroadAcl(userDataAcl.named) && !hasBroadAcl(sessionDataAcl.named),
    databasePresent: fs.existsSync(databaseFile),
  };

  let child;
  let stderr = '';
  let stdout = '';
  let startup = { portObserved: false, pageSeen: false, reason: 'NOT_STARTED' };
  let database;
  let databaseAfterClose;
  let aclAfterClose;
  let forced = false;
  try {
    const args = [];
    if (options.noSandbox) args.push('--no-sandbox');
    args.push('--remote-debugging-port=0', config.mainEntry);
    const env = {
      ...process.env,
      AAS_ELECTRON_ISOLATION: JSON.stringify(config),
      TEMP: userData,
      TMP: userData,
    };
    delete env.ELECTRON_RUN_AS_NODE;
    child = spawn(options.electron, args, {
      cwd: root, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout.on('data', (chunk) => { stdout = bounded(stdout + chunk.toString('utf8')); });
    child.stderr.on('data', (chunk) => { stderr = bounded(stderr + chunk.toString('utf8')); });

    const port = await waitForDevToolsPort([sessionData, userData], options.startupTimeoutMs);
    startup = port
      ? { portObserved: true, pageSeen: false, reason: 'DEVTOOLS_PORT_OBSERVED' }
      : { portObserved: false, pageSeen: false, reason: 'DEVTOOLS_PORT_TIMEOUT' };
    if (port) {
      const close = await closeViaDevTools(port);
      startup = { ...startup, pageSeen: close.pageSeen, reason: close.reason };
      if (!(await waitForExit(child, EXIT_TIMEOUT_MS))) {
        forced = true;
        forceKill(child.pid);
        await waitForExit(child, 5000);
      }
    } else {
      forced = true;
      forceKill(child.pid);
      await waitForExit(child, 5000);
    }
    await sleep(500);
    database = inspectDatabase(databaseFile);
    const databaseAcl = fs.existsSync(databaseFile) ? readAcl(databaseFile) : undefined;
    databaseAfterClose = inspectDatabase(databaseFile);
    checks.databasePresent = database.present;
    checks.databaseWritable = database.writable === true;
    checks.databaseAclWritable = Boolean(databaseAcl
      && aclHasPermission(databaseAcl.named, who.account, ['M', 'F']));
    checks.databaseAclNoBroad = Boolean(databaseAcl && !hasBroadAcl(databaseAcl.named));
    checks.pageSeen = startup.pageSeen;
    checks.cleanExit = !forced && child.exitCode === 0;
    aclAfterClose = { database: databaseAcl };
  } catch (error) {
    if (child && child.exitCode === null) {
      forceKill(child.pid);
    }
    return {
      schema: 'aas-p1-1-standard-user-acl/1', generatedAt: new Date().toISOString(),
      result: 'FAIL_CLOSED', reason: 'PROBE_ERROR',
      error: bounded(error?.message ?? 'PROBE_ERROR', 2048),
      account: who, checks, startup, database,
      acl: { app: appAcl, userData: userDataAcl, sessionData: sessionDataAcl },
      limitations: ['isolated app copy; not an installer or Program Files ACL proof'],
    };
  }

  const result = Object.values(checks).every(Boolean) ? 'PASS' : 'FAIL_CLOSED';
  return {
    schema: 'aas-p1-1-standard-user-acl/1',
    generatedAt: new Date().toISOString(),
    result,
    reason: result === 'PASS' ? 'STANDARD_USER_STARTUP_AND_ACL_OBSERVED'
      : 'STANDARD_USER_STARTUP_OR_ACL_CHECK_FAILED',
    account: who,
    root,
    config: { runId: config.runId, root, userData, sessionData, database: databaseFile },
    checks,
    startup: { ...startup, forced, exitCode: child?.exitCode ?? null,
      signal: child?.signalCode ?? null },
    database,
    databaseAfterClose,
    acl: {
      app: appAcl, electron: electronAcl, userData: userDataAcl, sessionData: sessionDataAcl,
      database: aclAfterClose?.database, credentials: credentialsAcl,
    },
    credentials: { path: 'userData/credentials.json', present: credentialsPresent,
      contentRead: false },
    profile: { entries: profileEntries(userData), logDirectoryPresent:
      fs.existsSync(path.join(userData, 'logs')) },
    stderrTail: bounded(stderr, 4096),
    stdoutTail: bounded(stdout, 4096),
    limitations: [
      'isolated prebuilt app copy; not an installer, Program Files or signed-release ACL proof',
      'temporary standard local user; not a real user profile or real user data',
      'no credential save/login was exercised; absence of credentials.json is expected',
      '--no-sandbox disables Chromium OS sandbox in this probe',
      'single launch, not a crash/reboot or lifecycle matrix',
    ],
  };
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  try {
    const evidence = await run(options);
    writeEvidence(options.output, evidence);
    process.exitCode = evidence.result === 'PASS' ? 0 : 3;
  } catch (error) {
    writeEvidence(options.output, {
      schema: 'aas-p1-1-standard-user-acl/1', generatedAt: new Date().toISOString(),
      result: 'FAIL_CLOSED', reason: 'PROBE_FATAL',
      error: bounded(error?.message ?? 'PROBE_FATAL', 2048),
    });
    process.exitCode = 3;
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  void main();
}