/* global process, console, setTimeout, clearTimeout */
import assert from 'node:assert/strict';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, execFile } from 'node:child_process';

const require = createRequire(import.meta.url);
const electron = require('electron');
const profile = await mkdtemp(join(tmpdir(), 'aether-database-smoke-'));

function runProbe() {
  return new Promise((resolve, reject) => {
    let settled = false;
    const child = spawn(electron, [
      '--no-sandbox',
      `--user-data-dir=${profile}`,
      'scripts/electron-database-probe.mjs',
    ], {
      cwd: process.cwd(),
      env: { ...process.env, AETHER_SMOKE_USER_DATA: profile },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    let timer;
    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve(result);
    };
    child.on('error', (error) => finish(error));
    timer = setTimeout(() => {
      const diagnostic = `Electron probe timed out. pid=${child.pid} killed=${child.killed} stdout=${stdout} stderr=${stderr}`;
      execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], () => {});
      finish(new Error(diagnostic));
    }, 15000);
    child.on('exit', (code, signal) => {
      child.exitCode = code;
      child.exitSignal = signal;
    });
    child.on('close', (code, signal) => {
      if (code !== 0) finish(new Error(
        `Electron probe exited code=${code} signal=${signal} stdout=${stdout} stderr=${stderr}`,
      ));
      else {
        try {
          finish(null, JSON.parse(stdout.trim().split('\n').at(-1)));
        } catch (error) {
          finish(new Error(`Electron probe returned invalid JSON: ${error.message}; stdout=${stdout} stderr=${stderr}`));
        }
      }
    });
  });
}

try {
  const first = await runProbe();
  const firstStat = await stat(first.databasePath);
  const second = await runProbe();
  const secondStat = await stat(second.databasePath);
  assert.equal(first.sqlite, true);
  assert.equal(second.sqlite, true);
  assert.deepEqual(first.migrations, [
    { version: 1, name: 'initial-schema' },
    { version: 2, name: 'trusted-approvals-and-audit' },
    { version: 3, name: 'approval-lifecycle-audit' },
    { version: 4, name: 'model-configurations-and-settings' },
    { version: 5, name: 'agent-definitions-and-history' },
  ]);
  assert.deepEqual(second.migrations, first.migrations);
  assert.equal(secondStat.size, firstStat.size);
  console.log(JSON.stringify({ first, second, reusedDatabase: true }, null, 2));
} finally {
  await rm(profile, { recursive: true, force: true });
}
