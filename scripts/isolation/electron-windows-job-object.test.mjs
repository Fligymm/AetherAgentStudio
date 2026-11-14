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