/* global process, console, setTimeout, clearTimeout */
import { app, BrowserWindow } from 'electron';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, URL } from 'node:url';

const profile = mkdtempSync(join(tmpdir(), 'aether-ipc-smoke-'));
app.setPath('userData', profile);
app.setPath('sessionData', profile);

// Test harness only: select the real production loadFile branch without packaging.
const fileMode = process.argv.includes('--file');
if (fileMode) Object.defineProperty(app, 'isPackaged', { value: true });

const preloadErrors = [];
app.on('web-contents-created', (_event, contents) => {
  contents.on('preload-error', (_event, _path, error) => preloadErrors.push(error.message));
});
const timeout = setTimeout(() => {
  console.error('FAIL: Electron smoke test timed out');
  app.exit(1);
}, 20000);

async function waitForMainWindow() {
  const deadline = Date.now() + 5000;
  while (BrowserWindow.getAllWindows().length === 0 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return BrowserWindow.getAllWindows()[0];
}

async function checkExternalNavigation(contents, expectedResponse) {
  const trustedURL = contents.getURL();
  const destination = 'https://example.invalid/aether-navigation-smoke';
  const committedURLs = [];
  let observedAttempt = false;
  let attemptTimer;
  let onAttempt;
  const onCommit = (_event, url) => committedURLs.push(url);
  const attempt = new Promise((resolve, reject) => {
    attemptTimer = setTimeout(() => reject(new Error('External navigation event was not observed')), 3000);
    onAttempt = (event) => {
      if (event.isMainFrame && event.url === destination) {
        observedAttempt = true;
        // Wait until every listener has processed the real Electron event.
        setTimeout(resolve, 0);
      }
    };
  });
  contents.on('will-frame-navigate', onAttempt);
  contents.on('did-navigate', onCommit);
  try {
    // Renderer navigation exercises the policy; Main loadURL bypasses will-navigate.
    await Promise.all([
      attempt,
      contents.executeJavaScript(`location.assign(${JSON.stringify(destination)}); void 0`),
    ]);
    clearTimeout(attemptTimer);
    // Observe beyond event dispatch so a committed navigation cannot count as denial.
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.equal(observedAttempt, true);
    assert.deepEqual(committedURLs, [], 'Denied navigation must not commit a new document');
    assert.equal(contents.getURL(), trustedURL, 'Main window must remain at its exact trusted URL');
    assert.equal(contents.isLoadingMainFrame(), false);
    const after = await contents.executeJavaScript(`(async () => {
      document.querySelector('button.nav-item').click();
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const heading = document.querySelector('h1');
      return {
        url: location.href,
        heading: heading?.textContent,
        visible: !!heading && heading.getBoundingClientRect().width > 0
          && heading.getBoundingClientRect().height > 0
          && getComputedStyle(heading).visibility === 'visible',
        activePage: document.querySelector('[aria-current="page"]')?.textContent,
        assetsLoaded: [...document.images].every(image => image.complete && image.naturalWidth > 0),
        stylesLoaded: document.styleSheets.length > 0,
        response: await window.aether.getAppInfo()
      };
    })()`);
    assert.equal(after.url, trustedURL);
    assert.equal(after.heading, 'Aether Agent Studio');
    assert.equal(after.visible, true, 'Application heading must still have visible layout');
    assert.equal(after.activePage, 'Overview', 'React navigation must still work');
    assert.equal(after.assetsLoaded, true);
    assert.equal(after.stylesLoaded, true);
    assert.deepEqual(after.response, expectedResponse, 'Legitimate IPC must still succeed after denial');
    assert.equal(contents.getURL(), trustedURL);
    assert.deepEqual(committedURLs, []);
    return { destination, observedAttempt, committedURLs, after };
  } finally {
    clearTimeout(attemptTimer);
    contents.removeListener('will-frame-navigate', onAttempt);
    contents.removeListener('did-navigate', onCommit);
  }
}

async function run() {
try {
  await import('../dist-electron/electron/main/main.js');
  await app.whenReady();
  const window = await waitForMainWindow();
  assert.ok(window, 'Actual main entry must create a BrowserWindow');
  const contents = window.webContents;
  if (contents.isLoadingMainFrame()) {
    await new Promise((resolve, reject) => {
      contents.once('did-finish-load', resolve);
      contents.once('did-fail-load', (_event, code, description) => reject(new Error(`${code}: ${description}`)));
    });
  }
  assert.deepEqual(preloadErrors, []);
  const preferences = contents.getLastWebPreferences();
  assert.equal(preferences.contextIsolation, true);
  assert.equal(preferences.nodeIntegration, false);
  assert.equal(preferences.sandbox, true);
  assert.equal(preferences.webviewTag, false);
  for (const name of ['will-navigate', 'will-frame-navigate', 'will-redirect', 'will-attach-webview']) {
    assert.ok(contents.listenerCount(name) > 0, `${name} policy must be installed`);
  }
  const result = await contents.executeJavaScript(`(async () => {
    const response = await window.aether.getAppInfo();
    return {
      response, keys: Object.keys(window.aether),
      requireType: typeof window.require, processType: typeof window.process,
      heading: document.querySelector('h1')?.textContent,
      assetsLoaded: [...document.images].every(image => image.complete && image.naturalWidth > 0),
      stylesLoaded: document.styleSheets.length > 0,
      csp: document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.content,
      url: location.href
    };
  })()`);
  assert.deepEqual(result.response, { ok: true, data: { name: 'Aether Agent Studio', version: app.getVersion() } });
  assert.deepEqual(result.keys, ['getAppInfo']);
  assert.equal(result.requireType, 'undefined');
  assert.equal(result.processType, 'undefined');
  assert.equal(result.heading, 'Aether Agent Studio');
  assert.equal(result.assetsLoaded, true);
  assert.equal(result.stylesLoaded, true);
  assert.ok(result.csp.includes("frame-src 'none'"));
  assert.ok(result.csp.includes("object-src 'none'"));
  assert.ok(!result.csp.includes('unsafe-'));
  assert.ok(result.csp.includes(fileMode ? "connect-src 'none'" : 'ws://127.0.0.1:5173'));
  assert.ok(result.url.startsWith(fileMode ? 'file:' : 'http://127.0.0.1:5173/'));
  await contents.executeJavaScript("location.hash = 'main-content'");
  assert.ok(contents.getURL().endsWith('#main-content'));
  await new Promise((resolve, reject) => {
    contents.once('did-finish-load', resolve);
    contents.once('did-fail-load', (_event, code, description) => reject(new Error(`${code}: ${description}`)));
    contents.reload();
  });
  assert.deepEqual(await contents.executeJavaScript('window.aether.getAppInfo()'), result.response);
  await contents.executeJavaScript(`document.querySelector('button.nav-item:nth-child(2)').click()`);
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(await contents.executeJavaScript("document.querySelector('[aria-current=\"page\"]').textContent"), 'Agents');
  const externalNavigation = await checkExternalNavigation(contents, result.response);
  // This window is deliberately absent from Main's managed window set.
  const unregistered = new BrowserWindow({
    show: false,
    webPreferences: {
      preload: fileURLToPath(new URL('../dist-electron/electron/preload/preload.cjs', import.meta.url)),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  await unregistered.loadURL(result.url);
  const unregisteredResponse = await unregistered.webContents.executeJavaScript('window.aether.getAppInfo()');
  assert.deepEqual(unregisteredResponse, {
    ok: false, error: { code: 'FORBIDDEN', message: 'The request is not allowed.' },
  });
  unregistered.destroy();
  assert.deepEqual(preloadErrors, []);
  console.log(JSON.stringify({ mode: fileMode ? 'production-file-branch' : 'development', result, preloadErrors, security: {
    contextIsolation: preferences.contextIsolation, nodeIntegration: preferences.nodeIntegration, sandbox: preferences.sandbox,
  }, externalNavigation, unregisteredResponse }, null, 2));
  clearTimeout(timeout);
  app.exit(0);
} catch (error) {
  clearTimeout(timeout);
  console.error('FAIL:', error);
  app.exit(1);
}
}
void run();
