/* global process, console, setTimeout, clearTimeout */
import { app, BrowserWindow, webContents } from 'electron';
import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath, URL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { installPagePolicy } from '../dist-electron/electron/main/page-policy.js';
import { pageCsp } from '../dist-electron/shared/page-csp.js';

const workspace = fileURLToPath(new URL('../', import.meta.url));
const fileMode = process.argv.includes('--file');
const profile = process.argv.find((arg) => arg.startsWith('--profile='))?.slice('--profile='.length);
assert.ok(profile, 'Run with node scripts/run-page-security.mjs so profile cleanup occurs after Electron exits');
app.setPath('userData', profile);
app.setPath('sessionData', profile);
if (fileMode) Object.defineProperty(app, 'isPackaged', { value: true });

const report = { mode: fileMode ? 'file' : 'development', cases: {}, failures: [], cleanup: {} };
const temporaryCopies = [];
const socketEvidence = { connections: [], handshakes: [], messages: [] };
let debugContents;
let server;
let mainWindow;
let cleaning = false;
let exitCode = 0;

// Observe Chromium's real WebSocket connection without logging its authentication query.
app.once('web-contents-created', (_event, contents) => {
  debugContents = contents;
  contents.debugger.attach('1.3');
  contents.debugger.on('message', (_event, method, params) => {
    if (method === 'Network.webSocketCreated') {
      const url = new URL(params.url);
      socketEvidence.connections.push({ id: params.requestId, url: `${url.origin}${url.pathname}` });
    }
    if (method === 'Network.webSocketHandshakeResponseReceived') {
      socketEvidence.handshakes.push({ id: params.requestId, status: params.response.status });
    }
    if (method === 'Network.webSocketFrameReceived') {
      try {
        const message = JSON.parse(params.response.payloadData);
        if (['connected', 'update'].includes(message.type)) socketEvidence.messages.push({ type: message.type });
      } catch {
        // Only structured Vite messages are relevant; never dump raw socket payloads.
      }
    }
  });
  void contents.debugger.sendCommand('Network.enable').catch((error) => {
    report.failures.push({ networkObservation: error.message });
    exitCode = 1;
  });
});
// Main's window-all-closed handler may call quit before asynchronous cleanup completes.
app.on('before-quit', (event) => event.preventDefault());

async function bounded(promise, label, ms = 7000) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`${label}: timeout after ${ms}ms`)), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function until(read, accept, label, ms = 7000) {
  const end = Date.now() + ms;
  let last;
  do {
    last = await bounded(read(), `${label}: observation`, ms);
    if (accept(last)) return last;
    await delay(50);
  } while (Date.now() < end);
  throw new Error(`${label}: condition not met; last=${JSON.stringify(last)}`);
}

function observe(contents) {
  const log = { navigations: [], redirects: [], commits: [], failures: [] };
  const listeners = [];
  const listen = (name, handler) => {
    contents.on(name, handler);
    listeners.push([name, handler]);
  };
  for (const [name, key] of [['will-frame-navigate', 'navigations'], ['will-redirect', 'redirects']]) {
    listen(name, (event) => {
      const record = { url: event.url, main: event.isMainFrame, canceled: event.defaultPrevented };
      log[key].push(record);
      // Read after the synchronous policy listeners have all run.
      setTimeout(() => { record.canceled = event.defaultPrevented; }, 0);
    });
  }
  listen('did-frame-navigate', (_event, url, _code, _text, main) => log.commits.push({ url, main }));
  listen('did-fail-load', (_event, code, description, url, main) => {
    log.failures.push({ code, description, url, main });
  });
  return { log, dispose: () => listeners.forEach(([name, handler]) => contents.removeListener(name, handler)) };
}

async function checkApplication() {
  const state = await bounded(mainWindow.webContents.executeJavaScript(`(async () => {
    const heading = document.querySelector('h1');
    return {
      url: location.href,
      heading: heading?.textContent,
      visible: !!heading && heading.getBoundingClientRect().width > 0
        && heading.getBoundingClientRect().height > 0
        && getComputedStyle(heading).visibility === 'visible',
      images: [...document.images].every(image => image.complete && image.naturalWidth > 0),
      styles: document.styleSheets.length > 0,
      ipc: await window.aether.getAppInfo()
    };
  })()`), 'application health');
  assert.equal(state.heading, 'Aether Agent Studio');
  assert.equal(state.visible, true);
  assert.equal(state.images, true);
  assert.equal(state.styles, true);
  assert.deepEqual(state.ipc, {
    ok: true, data: { name: 'Aether Agent Studio', version: app.getVersion() },
  });
  return state;
}

async function fixtureWindow(url) {
  const window = new BrowserWindow({
    show: false,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false },
  });
  installPagePolicy(window.webContents, url);
  await bounded(window.loadURL(url), `fixture load ${url}`);
  return window;
}

async function redirectCase(base, requests, redirectState) {
  const target = `${base}/entry`;
  const destination = `${base}/redirect-destination`;
  const window = await fixtureWindow(target);
  const contents = window.webContents;
  const observer = observe(contents);
  const evidence = { target, destination, events: observer.log };
  report.cases.redirect = evidence;
  try {
    redirectState.active = true;
    await bounded(contents.executeJavaScript('setTimeout(() => location.reload(), 0); void 0'), 'trigger redirect');
    await until(async () => observer.log.redirects, (events) => events.some((event) =>
      event.url === destination && event.main && event.canceled), 'real canceled redirect');
    await delay(500);
    assert.equal(contents.getURL(), target);
    assert.equal(observer.log.commits.some((event) => event.url === destination), false);
    assert.equal(requests.includes('/redirect-destination'), false);
    assert.equal(observer.log.failures.every((failure) => failure.code === -3), true,
      `Only explicit ERR_ABORTED is expected: ${JSON.stringify(observer.log.failures)}`);
    evidence.afterDenialURL = contents.getURL();
    redirectState.active = false;
    await bounded(contents.loadURL(target), 'restore trusted fixture');
    evidence.recoveredHeading = await bounded(contents.executeJavaScript("document.querySelector('h1').textContent"), 'fixture recovery');
    assert.equal(evidence.recoveredHeading, 'Local security fixture');
    evidence.status = 'passed';
  } finally {
    redirectState.active = false;
    observer.dispose();
    window.destroy();
  }
}

async function iframeCase(base, requests, withCsp) {
  const target = `${base}/${withCsp ? 'csp' : 'plain'}`;
  const destination = `${base}/frame-${withCsp ? 'csp' : 'policy'}`;
  const window = await fixtureWindow(target);
  const contents = window.webContents;
  const observer = observe(contents);
  const evidence = { target, destination, cspEnabled: withCsp, events: observer.log };
  report.cases[withCsp ? 'iframeCsp' : 'iframeNavigation'] = evidence;
  try {
    await bounded(contents.executeJavaScript(`(() => {
      window.fixtureViolations = [];
      document.addEventListener('securitypolicyviolation', event => window.fixtureViolations.push({
        directive: event.effectiveDirective, blockedURI: event.blockedURI
      }));
      const frame = document.createElement('iframe');
      frame.src = ${JSON.stringify(destination)};
      document.body.append(frame);
    })()`), 'create test iframe');
    if (withCsp) {
      evidence.violations = await until(
        () => contents.executeJavaScript('window.fixtureViolations'),
        (events) => events.some((event) => event.directive === 'frame-src' && event.blockedURI === destination),
        'CSP frame-src violation',
      );
      evidence.navigationLayerVerdict = 'not exercised independently in CSP window';
    } else {
      await until(async () => observer.log.navigations, (events) => events.some((event) =>
        event.url === destination && !event.main && event.canceled), 'real canceled child navigation');
      evidence.navigationLayerVerdict = 'passed without CSP in isolated fixture';
    }
    await delay(500);
    evidence.finalURL = contents.getURL();
    assert.equal(evidence.finalURL, target);
    assert.equal(observer.log.commits.some((event) => event.url === destination), false);
    assert.equal(requests.includes(new URL(destination).pathname), false);
    assert.ok(observer.log.failures.every((failure) => withCsp
      && failure.code === -30 && !failure.main && failure.url === destination),
    `Unexpected frame loading failure: ${JSON.stringify(observer.log.failures)}`);
    assert.equal(await bounded(contents.executeJavaScript("document.querySelector('h1').textContent"), 'parent health'),
      'Local security fixture');
    evidence.status = 'passed';
  } finally {
    observer.dispose();
    window.destroy();
  }
}

async function popupCase(base) {
  const contents = mainWindow.webContents;
  const beforeURL = contents.getURL();
  const beforeWindows = BrowserWindow.getAllWindows().map((window) => window.id).sort();
  const beforeContents = webContents.getAllWebContents().map((item) => item.id).sort();
  const created = { windows: [], contents: [], children: [] };
  const onWindow = (_event, window) => created.windows.push(window.id);
  const onContents = (_event, item) => created.contents.push(item.id);
  const onChild = (window) => created.children.push(window.id);
  app.on('browser-window-created', onWindow);
  app.on('web-contents-created', onContents);
  contents.on('did-create-window', onChild);
  const evidence = { created };
  report.cases.popup = evidence;
  try {
    evidence.returnedNull = await bounded(contents.executeJavaScript(
      `window.open(${JSON.stringify(`${base}/popup`)}, '_blank') === null`, true,
    ), 'Renderer window.open');
    await delay(500);
    assert.equal(evidence.returnedNull, true);
    assert.deepEqual(created, { windows: [], contents: [], children: [] });
    assert.deepEqual(BrowserWindow.getAllWindows().map((window) => window.id).sort(), beforeWindows);
    evidence.newContentsAfterAttempt = webContents.getAllWebContents()
      .map((item) => item.id).filter((id) => !beforeContents.includes(id));
    assert.deepEqual(evidence.newContentsAfterAttempt, [],
      'No new WebContents may appear; unrelated destroyed fixtures may disappear');
    assert.equal(contents.getURL(), beforeURL);
    evidence.health = await checkApplication();
    evidence.status = 'passed';
  } finally {
    app.removeListener('browser-window-created', onWindow);
    app.removeListener('web-contents-created', onContents);
    contents.removeListener('did-create-window', onChild);
  }
}

async function hmrCase() {
  if (fileMode) {
    report.cases.hmr = { status: 'not applicable', reason: 'HMR is development-only; covered in development run' };
    return;
  }
  const copy = await mkdtemp(join(workspace, 'aether-page-hmr-'));
  temporaryCopies.push(copy);
  await cp(join(workspace, 'scripts/fixtures/page-security'), copy, { recursive: true });
  const moduleURL = `/${relative(workspace, copy).split(sep).join('/')}/mount.tsx`;
  const contents = mainWindow.webContents;
  const commits = [];
  const onCommit = (_event, url) => commits.push(url);
  contents.on('did-navigate', onCommit);
  const evidence = { commits };
  report.cases.hmr = evidence;
  let mounted = false;
  try {
    await bounded(contents.executeJavaScript(`(async () => {
      window.fixtureViolations = [];
      document.addEventListener('securitypolicyviolation', event => window.fixtureViolations.push({
        directive: event.effectiveDirective, blockedURI: event.blockedURI
      }));
      window.fixtureMount = await import(${JSON.stringify(moduleURL)});
    })()`), 'mount temporary React fixture');
    mounted = true;
    await until(() => contents.executeJavaScript("document.querySelector('#hmr-probe [data-marker]')?.textContent"),
      (text) => text === 'before-update', 'initial fixture render');
    await bounded(contents.executeJavaScript("document.querySelector('#hmr-probe button').click()"), 'fixture state');
    await until(() => contents.executeJavaScript("document.querySelector('#hmr-probe button')?.textContent"),
      (text) => text === 'Count 1', 'initial fixture interaction');
    evidence.initialStyle = await bounded(contents.executeJavaScript(
      "getComputedStyle(document.querySelector('#hmr-probe')).color"), 'initial dynamic style');
    assert.equal(evidence.initialStyle, 'rgb(20, 120, 60)');
    // Test-only probe verifies actual CSP enforcement, not merely meta contents.
    evidence.csp = await bounded(contents.executeJavaScript(`(async () => {
      window.fixtureInlineRan = false;
      const script = document.createElement('script');
      script.textContent = 'window.fixtureInlineRan = true';
      document.body.append(script);
      script.remove();
      await new Promise(resolve => setTimeout(resolve, 50));
      return { ran: window.fixtureInlineRan, violations: window.fixtureViolations };
    })()`), 'CSP inline script check');
    assert.equal(evidence.csp.ran, false);
    assert.ok(evidence.csp.violations.some((event) => event.directive === 'script-src-elem' && event.blockedURI === 'inline'));
    const source = join(copy, 'Probe.tsx');
    await writeFile(source, (await readFile(source, 'utf8')).replace('before-update', 'after-update'));
    await writeFile(join(copy, 'probe.css'), '#hmr-probe { color: rgb(160, 30, 70); }\n');
    evidence.updated = await until(() => contents.executeJavaScript(`(() => {
      const probe = document.querySelector('#hmr-probe');
      return {
        marker: probe?.querySelector('[data-marker]')?.textContent,
        counter: probe?.querySelector('button')?.textContent,
        color: probe ? getComputedStyle(probe).color : null
      };
    })()`), (state) => state.marker === 'after-update' && state.color === 'rgb(160, 30, 70)', 'React and CSS hot update');
    assert.equal(evidence.updated.counter, 'Count 1', 'React state must survive actual hot update');
    assert.deepEqual(commits, [], 'HMR must not reload the document');
    evidence.websocket = socketEvidence;
    assert.ok(socketEvidence.connections.some((connection) => connection.url.startsWith('ws://127.0.0.1:5173/')));
    assert.ok(socketEvidence.handshakes.some((handshake) => handshake.status === 101));
    assert.ok(socketEvidence.messages.some((message) => message.type === 'connected'));
    assert.ok(socketEvidence.messages.some((message) => message.type === 'update'));
    evidence.health = await checkApplication();
    evidence.violations = await bounded(contents.executeJavaScript('window.fixtureViolations'), 'CSP observations');
    assert.equal(evidence.violations.some((event) => !event.directive.startsWith('script-src')
      || event.blockedURI !== 'inline'), false, 'No unexpected CSP violations during normal loading/HMR');
    evidence.status = 'passed';
  } finally {
    contents.removeListener('did-navigate', onCommit);
    if (mounted && !contents.isDestroyed()) {
      await bounded(contents.executeJavaScript('window.fixtureMount.dispose(); delete window.fixtureMount'), 'unmount fixture');
    }
  }
}

async function removeOwnedDirectory(path, parent, prefix) {
  const actual = await realpath(path);
  const actualParent = await realpath(parent);
  assert.equal(dirname(actual), actualParent);
  assert.ok(relative(actualParent, actual).startsWith(prefix));
  await rm(actual, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

async function cleanup() {
  if (cleaning) return;
  cleaning = true;
  if (debugContents && !debugContents.isDestroyed() && debugContents.debugger.isAttached()) debugContents.debugger.detach();
  for (const window of BrowserWindow.getAllWindows()) if (!window.isDestroyed()) window.destroy();
  report.cleanup.windowsClosed = BrowserWindow.getAllWindows().length === 0;
  if (server?.listening) {
    await bounded(new Promise((done, reject) => {
      server.close((error) => error ? reject(error) : done());
      server.closeAllConnections();
    }), 'close HTTP server');
  }
  report.cleanup.httpClosed = !server?.listening;
  for (const copy of temporaryCopies) await removeOwnedDirectory(copy, workspace, 'aether-page-hmr-');
  report.cleanup.temporaryCopiesRemoved = true;
  report.cleanup.profileRemoval = 'owned by Node runner; remove after Electron exit';
}

const watchdog = setTimeout(() => {
  console.error('FAIL: page-security harness exceeded 60s');
  void cleanup().finally(() => {
    console.log(JSON.stringify(report, null, 2));
    app.exit(1);
  });
}, 60000);

async function run() {
try {
  console.log('SETUP: importing actual Main entry');
  await import('../dist-electron/electron/main/main.js');
  await app.whenReady();
  const windowDeadline = Date.now() + 5000;
  while (BrowserWindow.getAllWindows().length === 0 && Date.now() < windowDeadline) {
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  mainWindow = BrowserWindow.getAllWindows()[0];
  assert.ok(mainWindow, 'Actual application Main must create its window');
  await until(() => Promise.resolve(mainWindow.webContents.isLoadingMainFrame()), (loading) => !loading, 'application load');
  report.initialApplication = await checkApplication();
  const requests = [];
  const redirectState = { active: false };
  server = createServer((request, response) => {
    const path = new URL(request.url, 'http://127.0.0.1').pathname;
    requests.push(path);
    response.setHeader('Cache-Control', 'no-store');
    if (path === '/entry' && redirectState.active) {
      response.writeHead(302, { Location: '/redirect-destination' });
      response.end();
      return;
    }
    if (path === '/csp') response.setHeader('Content-Security-Policy', pageCsp());
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    response.end('<!doctype html><html><head><title>Local security fixture</title></head><body><h1>Local security fixture</h1></body></html>');
  });
  await bounded(new Promise((done, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', done);
  }), 'HTTP fixture listen');
  const base = `http://127.0.0.1:${server.address().port}`;
  report.fixtureServer = { host: '127.0.0.1', port: server.address().port, requests };
  // Run cases separately so one failure remains visible without hiding other evidence.
  for (const [name, run] of [
    ['redirect', () => redirectCase(base, requests, redirectState)],
    ['iframeCsp', () => iframeCase(base, requests, true)],
    ['iframeNavigation', () => iframeCase(base, requests, false)],
    ['popup', () => popupCase(base)],
    ['hmr', () => hmrCase()],
  ]) {
    try {
      console.log(`RUN: ${name}`);
      await bounded(run(), `${name} case`, 15000);
    } catch (error) {
      report.cases[name] = { ...report.cases[name], status: 'failed', error: error.stack };
      report.failures.push(name);
      exitCode = 1;
      console.error(`FAIL ${name}:`, error);
    }
  }
} catch (error) {
  report.failures.push({ setup: error.stack });
  exitCode = 1;
  console.error('FAIL setup:', error);
} finally {
  try {
    await cleanup();
  } catch (error) {
    exitCode = 1;
    report.failures.push({ cleanup: error.stack });
    console.error('FAIL cleanup:', error);
  }
  clearTimeout(watchdog);
  console.log(JSON.stringify(report, null, 2));
  app.exit(exitCode);
}
}
void run();
