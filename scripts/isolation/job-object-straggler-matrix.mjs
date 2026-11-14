import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { clearTimeout, setTimeout } from 'node:timers';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { inspectPath } from './infrastructure.mjs';
import { createJobObjectSupervisor } from './electron-windows-job-object.mjs';

/**
 * Bounded straggler-injection matrix for the Windows Job Object supervisor.
 * Each iteration deliberately creates a grandchild AFTER the parent was assigned;
 * termination must return ActiveProcesses to zero. This is isolation evidence,
 * not a C1/A3 acceptance and not an Electron lifecycle run.
 */

const RUN_ID = /^[A-Za-z0-9-]{1,80}$/u;
const MAX_RUNS = 10;
const PARENT_CODE = `
  const { spawn } = require('node:child_process');
  process.send({ ready: true });
  process.on('message', (message) => {
    if (message !== 'spawn') return;
    const grandchild = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'],
      { stdio: 'ignore', windowsHide: true });
    process.send({ grandchild: grandchild.pid });
  });
  setInterval(() => {}, 1000);
`;

async function waitForMessage(child, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (value, error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.off('message', onMessage);
      child.off('exit', onExit);
      child.off('error', onError);
      if (error) reject(error);
      else resolve(value);
    };
    const onMessage = (message) => finish([message], null);
    const onExit = () => finish(null, new Error('STRAGGLER_PARENT_EXITED'));
    const onError = () => finish(null, new Error('STRAGGLER_PARENT_ERROR'));
    const timer = setTimeout(() => finish(null, new Error('STRAGGLER_MESSAGE_TIMEOUT')), timeoutMs);
    child.on('message', onMessage);
    child.on('exit', onExit);
    child.on('error', onError);
  });
}

function checksums(directory) {
  const root = inspectPath(directory);
  const lines = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!entry.isFile() || entry.name === 'SHA256SUMS') continue;
    const file = path.join(root, entry.name);
    lines.push(`${createHash('sha256').update(fs.readFileSync(file)).digest('hex')}  ${entry.name}`);
  }
  return lines.sort();
}

async function runOnce(index, root) {
  const supervisor = await createJobObjectSupervisor({ directory: root, timeoutMs: 60000 });
  const parent = spawn(process.execPath, ['-e', PARENT_CODE], {
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'], windowsHide: true,
  });
  let grandchildPid = null;
  try {
    await waitForMessage(parent);
    if (!Number.isSafeInteger(parent.pid)) throw new Error('STRAGGLER_PARENT_PID_INVALID');
    const assignment = await supervisor.assign(parent.pid);
    parent.send('spawn');
    const [message] = await waitForMessage(parent);
    grandchildPid = message?.grandchild;
    if (!Number.isSafeInteger(grandchildPid) || grandchildPid <= 0)
      throw new Error('STRAGGLER_GRANDCHILD_PID_INVALID');
    const before = await supervisor.query();
    await supervisor.terminate();
    await Promise.race([
      once(parent, 'exit'), sleep(5000).then(() => { throw new Error('STRAGGLER_PARENT_EXIT_TIMEOUT'); }),
    ]);
    const after = await supervisor.query();
    return {
      index,
      root,
      parentPid: parent.pid,
      grandchildPid,
      assignmentActive: assignment.active,
      activeBefore: before.active,
      activeAfter: after.active,
      verdict: before.active >= 2 && after.active === 0 ? 'PASS' : 'FAIL',
    };
  } finally {
    if (grandchildPid !== null) {
      try { process.kill(grandchildPid); } catch { /* the job owns it */ }
    }
    if (parent.exitCode === null) parent.kill();
    await supervisor.close();
  }
}

export async function runStragglerMatrix({ repeats = 10, output } = {}) {
  if (process.platform !== 'win32') throw new Error('WINDOWS_REQUIRED');
  if (!Number.isSafeInteger(repeats) || repeats < 1 || repeats > MAX_RUNS)
    throw new Error('STRAGGLER_REPEATS_INVALID');
  if (typeof output !== 'string' || output.length === 0) throw new Error('STRAGGLER_OUTPUT_REQUIRED');
  const target = inspectPath(path.resolve(output));
  if (fs.existsSync(target)) throw new Error('STRAGGLER_OUTPUT_EXISTS');
  const matrixId = `w20m-straggler-${Date.now().toString(36)}`;
  if (!RUN_ID.test(matrixId)) throw new Error('STRAGGLER_ID_INVALID');
  const startedAt = new Date().toISOString();
  const runs = [];
  for (let index = 0; index < repeats; index++) {
    const root = fs.mkdtempSync(path.join(
      fs.realpathSync.native(os.tmpdir()), `aas-straggler-${index + 1}-`,
    ));
    runs.push(await runOnce(index, root));
  }
  const result = {
    schema: 'aas-w2-0-straggler-matrix/1',
    matrixId,
    startedAt,
    completedAt: new Date().toISOString(),
    repeats,
    status: runs.every((run) => run.verdict === 'PASS') ? 'PASS' : 'FAIL',
    runs,
    limitations: [
      'isolation-job-object-only',
      'not-electron-lifecycle',
      'not-a-c1-or-a3-acceptance',
      'same-admin-environment',
      'descendant-spawned-after-assignment-not-before',
    ],
  };
  fs.mkdirSync(target, { mode: 0o700 });
  fs.writeFileSync(path.join(target, 'straggler-summary.json'),
    `${JSON.stringify(result, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
  fs.writeFileSync(path.join(target, 'SHA256SUMS'),
    `${checksums(target).join('\n')}\n`, { flag: 'wx', mode: 0o600 });
  return { ...result, output: target };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const args = new Map(process.argv.slice(2).map((value) => {
    const [key, raw = ''] = value.replace(/^--/u, '').split('=', 2);
    return [key, raw];
  }));
  try {
    const result = await runStragglerMatrix({
      repeats: args.has('repeats') ? Number(args.get('repeats')) : 10,
      output: args.get('output'),
    });
    process.stdout.write(`${JSON.stringify({
      matrixId: result.matrixId, status: result.status, repeats: result.repeats,
      runs: result.runs, output: result.output,
    })}\n`);
    process.exitCode = result.status === 'PASS' ? 0 : 2;
  } catch (error) {
    process.stderr.write(`W2_0_STRAGGLER_FAILED ${error instanceof Error ? error.message : 'UNKNOWN'}\n`);
    process.exitCode = 1;
  }
}