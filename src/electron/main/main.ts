import { app, BrowserWindow, ipcMain } from 'electron';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { APP_GET_INFO, appInfoRequestSchema, appInfoSchema } from '../../shared/ipc.js';
import { createRequestHandler } from './ipc/handle-request.js';
import { isTrustedSource, type IpcSource } from './ipc/trusted-source.js';
import { installPagePolicy } from './page-policy.js';
import { DatabaseManager } from './database/database-manager.js';
import { DatabaseError } from './database/database-errors.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

const isDevelopment = !app.isPackaged;
const rendererFile = join(__dirname, '../../../dist/renderer/index.html');
const trustedTarget = isDevelopment ? 'http://127.0.0.1:5173/' : pathToFileURL(rendererFile).href;
const managedWindows = new Set<BrowserWindow>();
let databaseManager: DatabaseManager | undefined;

function createWindow(): void {
  const window = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 960,
    minHeight: 640,
    backgroundColor: '#0b0f14',
    webPreferences: {
      preload: join(__dirname, '../preload/preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: false,
    },
  });
  managedWindows.add(window);
  installPagePolicy(window.webContents, trustedTarget);
  window.on('closed', () => managedWindows.delete(window));

  if (isDevelopment) {
    void window.loadURL(trustedTarget).catch(() => console.warn('Renderer load failed'));
  } else {
    void window.loadFile(rendererFile).catch(() => console.warn('Renderer load failed'));
  }
}

ipcMain.handle(APP_GET_INFO, createRequestHandler({
  isAllowed: (event: IpcSource) => isTrustedSource(event, managedWindows, trustedTarget),
  requestSchema: appInfoRequestSchema,
  responseSchema: appInfoSchema,
  execute: () => ({ name: 'Aether Agent Studio', version: app.getVersion() }),
  diagnose: (diagnostic) => console.warn('app:get-info failed', diagnostic),
}));

app.whenReady().then(async () => {
  databaseManager = new DatabaseManager(app.getPath('userData'));
  try {
    await databaseManager.initialize();
  } catch (error) {
    const reason = error instanceof DatabaseError ? error.reason : 'UNKNOWN';
    console.error(`Database initialization failed: ${reason}`);
    // There is no window to trigger the normal all-windows-closed path.
    // Explicitly enter Electron's normal quit lifecycle so the connection
    // cleanup handler still runs and the process cannot remain resident.
    app.quit();
    return;
  }
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('before-quit', () => databaseManager?.close());

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
