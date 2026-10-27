/* global process, console, setTimeout */
import { app, BrowserWindow } from 'electron';
import { statSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';

const profile = process.env.AETHER_SMOKE_USER_DATA;
if (!profile) throw new Error('AETHER_SMOKE_USER_DATA is required');
app.setPath('userData', profile);
app.setPath('sessionData', profile);

const report = (stage, details = {}) => {
  console.error(JSON.stringify({ stage, ...details }));
};
app.on('ready', () => report('ready-event-observed'));
app.on('before-quit', () => report('before-quit-observed'));
app.on('will-quit', () => report('will-quit-observed'));
process.on('uncaughtException', (error) => report('uncaught-exception', { message: error.message }));
process.on('unhandledRejection', (error) => report('unhandled-rejection', { message: error?.message }));

async function runProbe() {
 try {
  report('importing-main');
  await import('../dist-electron/electron/main/main.js');
  report('waiting-for-ready');
  await app.whenReady();
  report('ready');
  const deadline = Date.now() + 5000;
  while (BrowserWindow.getAllWindows().length === 0 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  const window = BrowserWindow.getAllWindows()[0];
  if (!window) throw new Error('Database initialization unexpectedly created no window');
  report('window-created');
  const databasePath = join(profile, 'data', 'aether.sqlite');
  const stat = statSync(databasePath);
  const database = new DatabaseSync(databasePath);
  const migrations = database.prepare(
    'SELECT version, name FROM schema_migrations ORDER BY version',
  ).all();
  database.close();
  console.log(JSON.stringify({
    node: process.versions.node,
    sqlite: typeof DatabaseSync === 'function',
    databasePath,
    size: stat.size,
    migrations,
  }));
  for (const openWindow of BrowserWindow.getAllWindows()) openWindow.destroy();
  report('quitting');
  app.quit();
  setTimeout(() => process.exit(0), 1000).unref();
 } catch (error) {
  report('failed');
  console.error(error);
  app.quit();
  setTimeout(() => process.exit(1), 1000).unref();
 }
}

void runProbe();
