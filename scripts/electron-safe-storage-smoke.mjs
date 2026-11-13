/* global process, console, setTimeout, clearTimeout */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { spawn, execFile } from 'node:child_process';

const require = createRequire(import.meta.url);
const electron = require('electron');
const profile = await mkdtemp(join(process.cwd(), '.safe-storage-smoke-'));
const ref = `credential:${randomUUID()}`;
const secret = `aether-safe-storage-smoke-${randomUUID()}`;
const credentialFile = join(profile, 'credentials.json');

function runProbe(mode, extraEnv = {}) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const childEnv = {
      ...process.env,
      AETHER_SAFE_STORAGE_PROFILE: profile,
      AETHER_SAFE_STORAGE_REF: ref,
      AETHER_SAFE_STORAGE_SECRET: secret,
      ...extraEnv,
    };
    // The harness may set this to run Node; Electron must not inherit it or it
    // will reject Chromium switches and never initialize safeStorage.
    delete childEnv.ELECTRON_RUN_AS_NODE;
    const child = spawn(electron, [
      '--no-sandbox',
      `--user-data-dir=${profile}`,
      'scripts/electron-safe-storage-probe.mjs',
      mode,
    ], {
      cwd: process.cwd(),
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let timer;
    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve(result);
    };
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', (error) => finish(error));
    timer = setTimeout(() => {
      execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], () => {});
      finish(new Error(`safeStorage probe timed out in ${mode}`));
    }, 20000);
    child.on('close', (code, signal) => {
      if (code !== 0) {
        let detail = '';
        try {
          const last = stdout.trim().split('\n').at(-1);
          if (last) detail = ` report=${last}`;
        } catch {
          // Never include raw process output in diagnostics.
        }
        const match = /safe-storage-probe: operation failed at ([a-z-]+) code=([A-Z_]+)/u.exec(stderr);
        if (match) detail += ` stage=${match[1]} reason=${match[2]}`;
        finish(new Error(
          `safeStorage probe failed in ${mode} code=${code} signal=${signal}${detail}`,
        ));
        return;
      }
      try {
        finish(null, JSON.parse(stdout.trim().split('\n').at(-1)));
      } catch {
        finish(new Error(`safeStorage probe returned invalid JSON in ${mode}`));
      }
    });
  });
}

try {
  const write = await runProbe('write');
  assert.equal(write.ok, true);
  assert.equal(write.available, true);
  assert.equal(write.encryptedAtRest, true);
  assert.equal(typeof write.modelId, 'string');
  assert.equal(Number.isSafeInteger(write.expectedVersion), true);
  const written = await readFile(credentialFile, 'utf8');
  assert.equal(written.includes(secret), false, 'ciphertext file must not contain the test secret');

  const reopened = await runProbe('reopen-delete', {
    AETHER_SAFE_STORAGE_MODEL_ID: write.modelId,
    AETHER_SAFE_STORAGE_EXPECTED_VERSION: String(write.expectedVersion),
  });
  assert.equal(reopened.ok, true);
  assert.equal(reopened.available, true);
  assert.equal(reopened.reopened, true);
  assert.equal(reopened.unbound, true);
  assert.equal(reopened.idempotentUnbind, true);
  assert.equal(reopened.absentAfterReopen, true);
  const afterDelete = await readFile(credentialFile, 'utf8');
  assert.equal(afterDelete.includes(secret), false, 'deleted ciphertext file must not contain the test secret');
  assert.equal(afterDelete.includes(ref), false, 'deleted ciphertext file must not contain the reference');

  console.log(JSON.stringify({
    ok: true,
    available: true,
    encryptedAtRest: true,
    reopenedInNewProcess: true,
    unbound: true,
    idempotentUnbind: true,
    absentAfterReopen: true,
    sameProfile: true,
  }, null, 2));
} finally {
  await rm(profile, { recursive: true, force: true });
}