#!/usr/bin/env node
/* global process, console, setTimeout, clearTimeout */
/**
 * B2 closure smoke. It launches the real Electron Main entry in production
 * file mode with a temporary profile, drives the actual Models UI, and uses
 * the real local Ollama endpoint. No prompt, response, credential, URL or raw
 * provider body is printed; the probe returns fixed flags only.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { gatherPersistenceEvidence } from './b2-e2e-evidence.mjs';
import { requireLocalModel } from './b2-e2e-ollama.mjs';

const require = createRequire(import.meta.url);
const electron = require('electron');
const profile = await mkdtemp(join(process.cwd(), '.b2-e2e-'));
const marker = `B2E2E_${randomUUID()}`;
const secret = `b2-e2e-secret-${randomUUID()}`;
const resultPath = join(profile, 'b2-e2e-result.json');
const modelName = process.env.AETHER_TEST_MODEL ?? 'qwen2.5:3b';

function runProbe() {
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
    // Electron must not inherit the harness Node switch.
    delete childEnv.ELECTRON_RUN_AS_NODE;
    const child = spawn(electron, [
      '--no-sandbox',
      `--user-data-dir=${profile}`,
      'scripts/electron-b2-e2e-probe.mjs',
    ], {
      cwd: process.cwd(),
      env: childEnv,
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let stderr = '';
    let timer;
    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve(result);
    };
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', (error) => finish(error));
    timer = setTimeout(() => {
      execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], () => {});
      finish(new Error('B2 E2E probe timed out'));
    }, 180000);
    child.on('close', (code, signal) => {
      if (code !== 0) {
        const stage = /stage=([a-z-]+)/u.exec(stderr)?.[1] ?? 'unknown';
        finish(new Error(`B2 E2E probe failed code=${code} signal=${signal} stage=${stage}`));
        return;
      }
      // The probe writes its fixed result to a mode-0600 file so stdout cannot
      // race app exit or mix in Chromium diagnostics.
      finish(null, true);
    });
  });
}



try {
  await requireLocalModel(modelName);
  await runProbe();
  let result;
  try { result = JSON.parse(await readFile(resultPath, 'utf8')); }
  catch {
    let progress = 'unknown';
    try { progress = (await readFile(`${resultPath}.stage`, 'utf8')).trim(); } catch { /* fixed fallback */ }
    throw new Error(`B2 E2E probe did not write a valid result stage=${progress}`);
  }
  const evidence = await gatherPersistenceEvidence(profile, marker, secret);

  assert.equal(result.ok, true);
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
    promptMarkerPersisted: evidence.promptMarkerPersisted,
    responsePersisted: evidence.responsePersisted,
    plaintextCredentialPersisted: evidence.plaintextCredentialPersisted,
    temporaryProfile: true,
  }, null, 2));
} finally {
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}