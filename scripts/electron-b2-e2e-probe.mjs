/* global process, console, setTimeout, clearTimeout, setInterval, clearInterval */
/**
 * Real Electron probe for the B2 closure path:
 * built Renderer -> preload -> Main IPC -> ModelInvocationService -> provider.
 *
 * It uses a temporary profile, the production file-loading branch, and a real
 * local Ollama process. Two loopback mock servers cover cancellation/conflict
 * and a malformed provider body; a closed loopback port covers unavailable.
 * Output is limited to fixed booleans and counts, never prompts or provider
 * bodies.
 */
import { app, BrowserWindow } from 'electron';
import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const profile = process.env.AETHER_B2_E2E_PROFILE;
const marker = process.env.AETHER_B2_E2E_MARKER;
const secret = process.env.AETHER_B2_E2E_SECRET;
const resultPath = process.env.AETHER_B2_E2E_RESULT;
const ollamaModel = process.env.AETHER_TEST_MODEL ?? 'qwen2.5:3b';
if (!profile || !marker || !secret || !resultPath) {
  console.error('b2-e2e-probe: missing fixed test configuration');
  process.exit(1);
}

app.setPath('userData', profile);
app.setPath('sessionData', profile);
// Development harness only: exercise the production file branch without an
// installer. A packaged directory already reports isPackaged=true.
if (!app.isPackaged) {
  Object.defineProperty(app, 'isPackaged', { value: true });
}

let stage = 'startup';
let hangClosed = false;

function progress(value) {
  stage = value;
  try { writeFileSync(`${resultPath}.stage`, value, { encoding: 'utf8', mode: 0o600 }); }
  catch { /* Progress is diagnostic only. */ }
}

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

async function closedLoopbackPort() {
  const server = createServer();
  const port = await listen(server);
  await new Promise((resolve) => server.close(resolve));
  return port;
}

function startHangServer() {
  const server = createServer((request, response) => {
    if (request.url !== '/api/chat') {
      response.writeHead(404).end();
      return;
    }
    request.on('data', () => undefined);
    response.on('close', () => { hangClosed = true; });
    // Intentionally never write a response.
  });
  return listen(server).then((port) => ({ server, port }));
}

function startInvalidServer() {
  const server = createServer((request, response) => {
    if (request.url !== '/api/chat') {
      response.writeHead(404).end();
      return;
    }
    request.on('data', () => undefined);
    request.on('end', () => {
      response.writeHead(200, { 'Content-Type': 'text/plain' });
      response.end('SECRET_PROVIDER_BODY');
    });
  });
  return listen(server).then((port) => ({ server, port }));
}

function waitForMainWindow() {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + 20000;
    const timer = setInterval(() => {
      const window = BrowserWindow.getAllWindows()[0];
      if (window) {
        clearInterval(timer);
        resolve(window);
      } else if (Date.now() > deadline) {
        clearInterval(timer);
        reject(new Error('E2E_WINDOW_TIMEOUT'));
      }
    }, 50);
  });
}

function waitForLoad(contents) {
  if (!contents.isLoadingMainFrame()) return Promise.resolve();
  return new Promise((resolve, reject) => {
    contents.once('did-finish-load', resolve);
    contents.once('did-fail-load', (_event, code) => reject(new Error(`E2E_LOAD_${code}`)));
  });
}

async function run() {
  progress('main-import');
  const moduleDirectory = dirname(fileURLToPath(import.meta.url));
  const mainCandidates = [
    join(moduleDirectory, '../dist-electron/electron/main/main.js'),
    join(moduleDirectory, 'dist-electron/electron/main/main.js'),
  ];
  const mainEntry = mainCandidates.find(existsSync);
  if (!mainEntry) throw new Error('E2E_MAIN_MISSING');
  await import(pathToFileURL(mainEntry).href);
  progress('electron-ready');
  await app.whenReady();
  const window = await waitForMainWindow();
  const contents = window.webContents;
  await waitForLoad(contents);

  progress('servers');
  const hang = await startHangServer();
  const invalid = await startInvalidServer();
  const unavailablePort = await closedLoopbackPort();

  progress('renderer-e2e');
  const result = await contents.executeJavaScript(`(async () => {
    const successUrl = ${JSON.stringify('http://127.0.0.1:11434')};
    const hangUrl = ${JSON.stringify(`http://127.0.0.1:${hang.port}`)};
    const invalidUrl = ${JSON.stringify(`http://127.0.0.1:${invalid.port}`)};
    const unavailableUrl = ${JSON.stringify(`http://127.0.0.1:${unavailablePort}`)};
    const marker = ${JSON.stringify(marker)};
    const secret = ${JSON.stringify(secret)};
    const secretBody = 'SECRET_PROVIDER_BODY';
    const successName = 'B2 E2E Ollama';
    const hangName = 'B2 E2E Hang';
    const invalidName = 'B2 E2E Invalid';
    const unavailableName = 'B2 E2E Unavailable';
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const waitFor = async (read, label, timeout = 30000) => {
      const deadline = Date.now() + timeout;
      while (Date.now() < deadline) {
        const value = read();
        if (value) return value;
        await sleep(50);
      }
      throw new Error('E2E_WAIT_' + label);
    };
    const create = async (name, baseUrl, modelName) => {
      const response = await window.aether.createModel({
        name, providerType: 'ollama', baseUrl, modelName,
        capabilities: { streaming: false, toolCalling: false },
      });
      if (!response.ok) throw new Error('E2E_CREATE_' + name);
      return { id: response.data.id, version: response.data.version };
    };
    const created = {
      success: await create(successName, successUrl, ${JSON.stringify(ollamaModel)}),
      hang: await create(hangName, hangUrl, 'hang'),
      invalid: await create(invalidName, invalidUrl, 'invalid'),
      unavailable: await create(unavailableName, unavailableUrl, 'closed'),
    };
    const nav = [...document.querySelectorAll('button.nav-item')]
      .find((button) => button.textContent?.trim() === 'Models');
    if (!nav) throw new Error('E2E_NAV_MISSING');
    nav.click();
    await waitFor(() => document.querySelector('h1')?.textContent === 'Models', 'models-page');
    await waitFor(() => document.querySelectorAll('article.model-row').length === 4, 'model-rows');
    const rowFor = (name) => [...document.querySelectorAll('article.model-row')]
      .find((row) => row.querySelector('h2')?.textContent === name);
    const openPrompt = async (name) => {
      const row = await waitFor(() => rowFor(name), 'row-' + name);
      const button = row.querySelector('button[aria-label="Run prompt with ' + name + '"]');
      if (!button) throw new Error('E2E_PROMPT_BUTTON_' + name);
      button.click();
      return waitFor(() => document.querySelector('section[aria-label="Model prompt for ' + name + '"]'),
        'prompt-panel-' + name);
    };
    const setPrompt = async (panel, value) => {
      const area = panel.querySelector('#model-prompt');
      if (!area) throw new Error('E2E_PROMPT_TEXTAREA');
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
      setter.call(area, value);
      area.dispatchEvent(new Event('input', { bubbles: true }));
      await waitFor(() => area.value === value, 'prompt-value');
    };
    const runPrompt = async (panel) => {
      const button = await waitFor(() => [...panel.querySelectorAll('button')]
        .find((candidate) => candidate.textContent?.trim() === 'Run prompt'), 'run-button');
      await waitFor(() => !button.disabled, 'run-enabled');
      button.click();
    };
    const outcome = async (panel) => waitFor(() => {
      const response = panel.querySelector('pre[aria-label="Model response"]');
      if (response) return { kind: 'success', text: response.textContent ?? '' };
      const alert = panel.querySelector('[role="alert"]');
      if (alert) return { kind: 'error', text: alert.textContent ?? '' };
      return undefined;
    }, 'invocation-outcome', 180000);

    const successPanel = await openPrompt(successName);
    await setPrompt(successPanel, marker + ' Reply with exactly AETHER_OK and nothing else.');
    await runPrompt(successPanel);
    const success = await outcome(successPanel);
    const successTruncated = successPanel.textContent?.includes('truncated to the public limit') ?? false;

    const oversized = await window.aether.invokeModel({
      modelConfigId: created.success.id, prompt: 'x'.repeat(4097),
    });
    const extraField = await window.aether.invokeModel({
      modelConfigId: created.success.id, prompt: 'x', extra: true,
    });
    const invalidId = await window.aether.invokeModel({
      modelConfigId: 'not-a-uuid', prompt: 'x',
    });

    const first = window.aether.invokeModel({ modelConfigId: created.hang.id, prompt: 'cancel' });
    await sleep(500);
    const second = await window.aether.invokeModel({
      modelConfigId: created.hang.id, prompt: 'conflict',
    });
    const cancelled = await window.aether.cancelModelInvocation({ modelConfigId: created.hang.id });
    const firstResult = await first;
    await sleep(300);

    const unavailable = await window.aether.invokeModel({
      modelConfigId: created.unavailable.id, prompt: 'closed',
    });

    const invalidPanel = await openPrompt(invalidName);
    await setPrompt(invalidPanel, 'invalid');
    await runPrompt(invalidPanel);
    const invalidResult = await outcome(invalidPanel);
    const pageText = document.body.textContent ?? '';

    const saved = await window.aether.saveModelCredential({
      id: created.success.id,
      expectedVersion: created.success.version,
      secret,
    });
    const listed = await window.aether.listModels({ limit: 100 });
    const listedItem = listed.ok ? listed.data.items.find((item) => item.id === created.success.id) : undefined;
    const deleted = saved.ok
      ? await window.aether.deleteModelCredential({
        id: created.success.id, expectedVersion: saved.data.model.version,
      })
      : { ok: false };

    return {
      created: {
        success: created.success.id, hang: created.hang.id,
        invalid: created.invalid.id, unavailable: created.unavailable.id,
      },
      success: {
        kind: success.kind,
        matched: success.kind === 'success' && success.text.includes('AETHER_OK'),
        responseLength: success.kind === 'success' ? success.text.length : 0,
        truncated: successTruncated,
      },
      validation: {
        oversized: oversized.ok ? 'ok' : oversized.error.code,
        extraField: extraField.ok ? 'ok' : extraField.error.code,
        invalidId: invalidId.ok ? 'ok' : invalidId.error.code,
      },
      conflict: second.ok ? 'ok' : second.error.code,
      cancel: cancelled.ok && !firstResult.ok ? firstResult.error.code : 'failed',
      unavailable: unavailable.ok ? 'ok' : unavailable.error.code,
      invalidResponse: {
        kind: invalidResult.kind,
        text: invalidResult.kind === 'error' ? invalidResult.text : '',
        leaked: pageText.includes(secretBody),
      },
      credential: {
        saved: saved.ok,
        bound: saved.ok ? saved.data.credentialBound : false,
        secretLeaked: JSON.stringify(saved).includes(secret),
        referenceLeaked: !!listedItem && Object.prototype.hasOwnProperty.call(listedItem, 'credentialRef'),
        deleted: deleted.ok,
      },
    };
  })()`);

  progress('trusted-sender');
  const preloadCandidates = [
    join(moduleDirectory, '../dist-electron/electron/preload/preload.cjs'),
    join(moduleDirectory, 'dist-electron/electron/preload/preload.cjs'),
    join(process.cwd(), 'dist-electron/electron/preload/preload.cjs'),
  ];
  const preloadPath = preloadCandidates.find(existsSync);
  if (!preloadPath) throw new Error('E2E_PRELOAD_MISSING');
  const unregistered = new BrowserWindow({
    show: false,
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  await unregistered.loadURL(contents.getURL());
  const forbidden = await unregistered.webContents.executeJavaScript(
    `window.aether.invokeModel(${JSON.stringify({ modelConfigId: result.created.success, prompt: 'x' })})`,
  );
  unregistered.destroy();

  progress('assertions');
  assert.equal(result.success.kind, 'success');
  assert.equal(result.success.matched, true);
  assert.equal(result.success.truncated, false);
  assert.equal(result.validation.oversized, 'VALIDATION_ERROR');
  assert.equal(result.validation.extraField, 'VALIDATION_ERROR');
  assert.equal(result.validation.invalidId, 'VALIDATION_ERROR');
  assert.equal(result.conflict, 'CONFLICT');
  assert.equal(result.cancel, 'PROVIDER_CANCELLED');
  assert.equal(hangClosed, true, 'cancel must close the hanging provider socket');
  assert.equal(result.unavailable, 'PROVIDER_UNAVAILABLE');
  assert.equal(result.invalidResponse.kind, 'error');
  assert.equal(result.invalidResponse.text, 'The model provider returned an invalid response.');
  assert.equal(result.invalidResponse.leaked, false);
  assert.equal(result.credential.saved, true);
  assert.equal(result.credential.bound, true);
  assert.equal(result.credential.secretLeaked, false);
  assert.equal(result.credential.referenceLeaked, false);
  assert.equal(result.credential.deleted, true);
  assert.equal(forbidden.ok, false);
  assert.equal(forbidden.error.code, 'FORBIDDEN');

  writeFileSync(resultPath, JSON.stringify({
    ok: true,
    productionFileBranch: true,
    packagedRuntime: app.isPackaged,
    realOllama: true,
    uiResponseMatched: result.success.matched,
    responseChars: result.success.responseLength,
    responseTruncated: result.success.truncated,
    validationRejected: true,
    conflictRejected: true,
    cancelSettledAsCancelled: true,
    providerUnavailableMapped: true,
    malformedBodyRedacted: true,
    credentialBound: true,
    credentialPlaintextNotProjected: true,
    unregisteredSenderForbidden: true,
  }), { encoding: 'utf8', mode: 0o600 });
  console.log('B2 E2E probe completed');
  clearTimeout(hardTimeout);
  app.exit(0);
}

const hardTimeout = setTimeout(() => {
  console.error(`b2-e2e-probe: timed out at stage=${stage}`);
  app.exit(1);
}, 180000);

void run().catch(() => {
  console.error(`b2-e2e-probe: failed at stage=${stage}`);
  clearTimeout(hardTimeout);
  app.exit(1);
});