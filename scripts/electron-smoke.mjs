/* global process, console, setTimeout, clearTimeout */
import { app, BrowserWindow } from 'electron';
import assert from 'node:assert/strict';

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

async function run() {
try {
  await import('../dist-electron/electron/main/main.js');
  await app.whenReady();
  const window = BrowserWindow.getAllWindows()[0];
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
  const result = await contents.executeJavaScript(`(async () => {
    const info = await window.aether.getAppInfo();
    return {
      info, keys: Object.keys(window.aether),
      requireType: typeof window.require, processType: typeof window.process,
      heading: document.querySelector('h1')?.textContent,
      assetsLoaded: [...document.images].every(image => image.complete && image.naturalWidth > 0),
      stylesLoaded: document.styleSheets.length > 0,
      url: location.href
    };
  })()`);
  assert.deepEqual(result.info, { name: 'Aether Agent Studio', version: app.getVersion() });
  assert.deepEqual(result.keys, ['getAppInfo']);
  assert.equal(result.requireType, 'undefined');
  assert.equal(result.processType, 'undefined');
  assert.equal(result.heading, 'Aether Agent Studio');
  assert.equal(result.assetsLoaded, true);
  assert.equal(result.stylesLoaded, true);
  assert.ok(result.url.startsWith(fileMode ? 'file:' : 'http://127.0.0.1:5173/'));
  console.log(JSON.stringify({ mode: fileMode ? 'production-file-branch' : 'development', result, preloadErrors, security: {
    contextIsolation: preferences.contextIsolation, nodeIntegration: preferences.nodeIntegration, sandbox: preferences.sandbox,
  } }, null, 2));
  clearTimeout(timeout);
  app.exit(0);
} catch (error) {
  clearTimeout(timeout);
  console.error('FAIL:', error);
  app.exit(1);
}
}
void run();
