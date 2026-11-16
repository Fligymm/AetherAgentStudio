import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { after, test } from 'node:test';
import { setTimeout } from 'node:timers';
import {
  createJobObjectSupervisor, parseJobObjectReply,
} from './electron-windows-job-object.mjs';

const roots = [];
const tempRoot = () => {
  const root = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'aas-job-object-'));
  roots.push(root);
  return root;
};
after(() => {
  for (const root of roots) fs.rmSync(root, { recursive: true, force: true });
});

test('job object replies are bounded and fixed', () => {
  assert.deepEqual(parseJobObjectReply('{"id":1,"op":"query","ok":true,"active":3}'),
    { id: 1, op: 'query', ok: true, active: 3, error: null });
  assert.equal(parseJobObjectReply('{"id":1,"op":"query","ok":true,"active":-1}'), null);
  assert.equal(parseJobObjectReply('{"id":1,"op":"query","ok":true}'), null);
  assert.equal(parseJobObjectReply('not json'), null);
  assert.equal(parseJobObjectReply('{"id":1,"op":"ready","ok":true,"active":0,"error":"bad value"}')
    ?.error, 'JOB_ERROR');
});

test('job object supervisor holds, queries and terminates an assigned process', {
  skip: process.platform !== 'win32',
}, async () => {
  const root = tempRoot();
  const supervisor = await createJobObjectSupervisor({ directory: root, timeoutMs: 15000 });
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
    stdio: 'ignore', windowsHide: true,
  });
  try {
    assert.ok(Number.isSafeInteger(child.pid));
    const assigned = await supervisor.assign(child.pid);
    assert.equal(assigned.active >= 1, true, JSON.stringify(assigned));
    assert.equal((await supervisor.query()).active >= 1, true);
    await supervisor.terminate();
    await Promise.race([once(child, 'exit'), new Promise((resolve) => setTimeout(resolve, 5000))]);
    const after = await supervisor.query();
    assert.equal(after.active, 0, JSON.stringify(after));
    assert.equal(supervisor.evidence().assigned, true);
  } finally {
    if (child.exitCode === null) child.kill();
    await supervisor.close();
  }
});

test('job object launches a suspended process and assigns before resume', {
  skip: process.platform !== 'win32',
}, async () => {
  const root = tempRoot();
  const supervisor = await createJobObjectSupervisor({ directory: root, timeoutMs: 15000 });
  let pid = null;
  try {
    const launched = await supervisor.launch({
      executable: process.execPath,
      args: ['-e', 'setInterval(() => {}, 1000)'],
      cwd: root,
    });
    pid = launched.pid;
    assert.ok(Number.isSafeInteger(pid) && pid > 0, JSON.stringify(launched));
    assert.equal(launched.active >= 1, true, JSON.stringify(launched));
    assert.equal((await supervisor.query()).active >= 1, true);
    assert.equal((await supervisor.status(pid)).running, true);
    await supervisor.terminate();
    const after = await supervisor.query();
    assert.equal(after.active, 0, JSON.stringify(after));
    assert.equal((await supervisor.status(pid)).running, false);
    assert.equal(supervisor.evidence().assigned, true);
  } finally {
    if (pid !== null) {
      try { process.kill(pid); } catch { /* already terminated by job */ }
    }
    await supervisor.close();
  }
});

test('job object termination covers a descendant spawned after assignment', {
  skip: process.platform !== 'win32',
}, async () => {
  const root = tempRoot();
  const supervisor = await createJobObjectSupervisor({ directory: root, timeoutMs: 15000 });
  const parentCode = `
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
  const parent = spawn(process.execPath, ['-e', parentCode], {
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'], windowsHide: true,
  });
  let grandchildPid = null;
  try {
    await once(parent, 'message');
    assert.ok(Number.isSafeInteger(parent.pid));
    await supervisor.assign(parent.pid);
    parent.send('spawn');
    const [message] = await once(parent, 'message');
    grandchildPid = message.grandchild;
    assert.ok(Number.isSafeInteger(grandchildPid) && grandchildPid > 0,
      JSON.stringify(message));
    const before = await supervisor.query();
    assert.equal(before.active >= 2, true, JSON.stringify(before));
    await supervisor.terminate();
    await Promise.race([once(parent, 'exit'), new Promise((resolve) => setTimeout(resolve, 5000))]);
    const after = await supervisor.query();
    assert.equal(after.active, 0, JSON.stringify(after));
  } finally {
    if (grandchildPid !== null) {
      try { process.kill(grandchildPid); } catch { /* job termination owns it */ }
    }
    if (parent.exitCode === null) parent.kill();
    await supervisor.close();
  }
});