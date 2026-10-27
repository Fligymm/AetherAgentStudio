/* global process, console, setTimeout, clearTimeout */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath, URL } from 'node:url';
import electron from 'electron';

const args = process.argv.slice(2);
assert.ok(args.every((arg) => arg === '--file'), 'Only --file is supported');
const workspace = fileURLToPath(new URL('../', import.meta.url));
const profile = await mkdtemp(join(tmpdir(), 'aether-page-security-'));
let exitCode = 1;
let timer;
try {
  const child = spawn(electron, [
    join(workspace, 'scripts/electron-page-security.mjs'), ...args, `--profile=${profile}`,
  ], { cwd: workspace, stdio: 'inherit', windowsHide: true });
  timer = setTimeout(() => {
    console.error('FAIL: Electron runner exceeded 75s');
    child.kill();
  }, 75000);
  exitCode = await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (code) => resolve(code ?? 1));
  });
} catch (error) {
  console.error('FAIL runner:', error);
} finally {
  clearTimeout(timer);
  try {
    const actual = await realpath(profile);
    const parent = await realpath(tmpdir());
    assert.equal(dirname(actual), parent);
    assert.ok(relative(parent, actual).startsWith('aether-page-security-'));
    await rm(actual, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
    console.log('CLEANUP: temporary Electron profile removed after process exit');
  } catch (error) {
    console.error('FAIL profile cleanup:', error);
    exitCode = 1;
  }
}
process.exitCode = exitCode;
