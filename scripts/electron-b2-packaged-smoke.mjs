#!/usr/bin/env node
/* global process, console, setTimeout, clearTimeout */
/**
 * Packaged-directory B2 closure smoke. It assembles a portable Electron app
 * from the installed Electron distribution plus resources/app (renderer,
 * compiled Main/Preload, zod and the test-only probe), then runs the same real
 * Models UI + local Ollama path without forcing app.isPackaged.
 *
 * This is a packaged directory, not an installer, asar archive or signed
 * release artifact. The probe returns fixed flags only.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { gatherPersistenceEvidence } from './b2-e2e-evidence.mjs';
import { requireLocalModel } from './b2-e2e-ollama.mjs';

const require = createRequire(import.meta.url);
const electronExecutable = require('electron');
const electronDist = dirname(electronExecutable);
const root = await mkdtemp(join(process.cwd(), '.b2-packaged-e2e-'));
const packageRoot = join(root, 'electron');
const profile = join(root, 'profile');
const resultPath = join(profile, 'b2-e2e-result.json');
const marker = `B2PACKAGED_${randomUUID()}`;
const secret = `b2-packaged-secret-${randomUUID()}`;
const modelName = process.env.AETHER_TEST_MODEL ?? 'qwen2.5:3b';

function runPackaged() {
  return new Promise((resolve, reject) => {
    let settled = false;
    const childEnv = {
      ...process.env,
      AETHER_B2_E2E_PROFILE: profile,
      AETHER_B2_E2E_MARKER: marker,
      AETHER_B2_E2E_SECRET: secret,
      AETHER_B2_E2E_RESULT: resultPath,
      AETHER_TEST_MODEL: modelName,
    };
    delete childEnv.ELECTRON_RUN_AS_NODE;
    const child = spawn(join(packageRoot, 'electron.exe'), [
      '--no-sandbox',
      `--user-data-dir=${profile}`,
    ], {
      cwd: packageRoot,
      env: childEnv,
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let stderr = '';
    let timer;
    const finish = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve();
    };
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', finish);
    timer = setTimeout(() => {
      execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], () => {});
      finish(new Error('B2 packaged E2E probe timed out'));
    }, 180000);
    child.on('close', (code, signal) => {
      if (code !== 0) {
        const stage = /stage=([a-z-]+)/u.exec(stderr)?.[1] ?? 'unknown';
        finish(new Error(`B2 packaged E2E failed code=${code} signal=${signal} stage=${stage}`));
        return;
      }
      finish();
    });
  });
}

async function assemblePackagedApp() {
  await cp(electronDist, packageRoot, { recursive: true, force: true, maxRetries: 3 });
  const appDir = join(packageRoot, 'resources', 'app');
  await mkdir(join(appDir, 'node_modules'), { recursive: true });
  await mkdir(join(appDir, 'scripts'), { recursive: true });
  await cp(join(process.cwd(), 'dist'), join(appDir, 'dist'), { recursive: true });
  await cp(join(process.cwd(), 'dist-electron'), join(appDir, 'dist-electron'), { recursive: true });
  await cp(join(process.cwd(), 'node_modules', 'zod'), join(appDir, 'node_modules', 'zod'), { recursive: true });
  await cp(
    join(process.cwd(), 'scripts', 'electron-b2-e2e-probe.mjs'),
    join(appDir, 'scripts', 'e2e-probe.mjs'),
  );
  await writeFile(join(appDir, 'package.json'), JSON.stringify({
    name: 'aether-b2-packaged-e2e',
    version: '0.1.0',
    private: true,
    type: 'module',
    main: 'scripts/e2e-probe.mjs',
  }, null, 2), { encoding: 'utf8', mode: 0o600 });
}

try {
  await requireLocalModel(modelName);
  await assemblePackagedApp();
  await mkdir(profile, { recursive: true });
  await runPackaged();

  let result;
  try { result = JSON.parse(await readFile(resultPath, 'utf8')); }
  catch {
    let progress = 'unknown';
    try { progress = (await readFile(`${resultPath}.stage`, 'utf8')).trim(); } catch { /* fixed fallback */ }
    throw new Error(`B2 packaged probe did not write a valid result stage=${progress}`);
  }
  const evidence = await gatherPersistenceEvidence(profile, marker, secret);

  assert.equal(result.ok, true);
  assert.equal(result.packagedRuntime, true);
  assert.equal(result.productionFileBranch, true);
  assert.equal(result.realOllama, true);
  assert.equal(result.uiResponseMatched, true);
  assert.equal(Number.isSafeInteger(result.responseChars) && result.responseChars > 0, true);
  assert.equal(result.responseTruncated, false);
  assert.equal(result.validationRejected, true);
  assert.equal(result.conflictRejected, true);
  assert.equal(result.cancelSettledAsCancelled, true);
  assert.equal(result.providerUnavailableMapped, true);
  assert.equal(result.malformedBodyRedacted, true);
  assert.equal(result.credentialBound, true);
  assert.equal(result.credentialPlaintextNotProjected, true);
  assert.equal(result.unregisteredSenderForbidden, true);
  assert.equal(evidence.databaseExists, true);
  assert.equal(evidence.promptMarkerPersisted, false);
  assert.equal(evidence.responsePersisted, false);
  assert.equal(evidence.plaintextCredentialPersisted, false);

  console.log(JSON.stringify({
    ok: true,
    packagedRuntime: true,
    packagedDirectory: true,
    installer: false,
    asar: false,
    signed: false,
    productionFileBranch: true,
    realOllama: true,
    uiResponseMatched: true,
    responseChars: result.responseChars,
    responseTruncated: result.responseTruncated,
    validationRejected: true,
    conflictRejected: true,
    cancelSettledAsCancelled: true,
    providerUnavailableMapped: true,
    malformedBodyRedacted: true,
    credentialBound: true,
    credentialPlaintextNotProjected: true,
    unregisteredSenderForbidden: true,
    promptMarkerPersisted: false,
    responsePersisted: false,
    plaintextCredentialPersisted: false,
    temporaryProfile: true,
  }, null, 2));
} finally {
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}