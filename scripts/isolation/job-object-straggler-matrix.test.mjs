import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { after, test } from 'node:test';
import { runStragglerMatrix } from './job-object-straggler-matrix.mjs';

const roots = [];
after(() => {
  for (const root of roots) fs.rmSync(root, { recursive: true, force: true });
});

test('straggler matrix terminates a descendant spawned after assignment', {
  skip: process.platform !== 'win32',
}, async () => {
  const root = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'aas-straggler-test-'));
  roots.push(root);
  const result = await runStragglerMatrix({
    repeats: 2, output: path.join(root, 'matrix'),
  });
  assert.equal(result.status, 'PASS');
  assert.equal(result.runs.length, 2);
  for (const run of result.runs) {
    roots.push(run.root);
    assert.equal(run.verdict, 'PASS');
    assert.equal(run.activeBefore >= 2, true, JSON.stringify(run));
    assert.equal(run.activeAfter, 0, JSON.stringify(run));
  }
  assert.equal(fs.existsSync(path.join(result.output, 'straggler-summary.json')), true);
  assert.equal(fs.existsSync(path.join(result.output, 'SHA256SUMS')), true);
});