#!/usr/bin/env node
/* global process, console, setTimeout, clearTimeout */
/**
 * Packaged-directory Stage 1 Main-module smoke.
 *
 * Runs compiled database/grant/tool modules from a minimal assembled app with a
 * temporary profile. It is not an Electron/UI/installer or human acceptance.
 */
import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { spawn } from 'node:child_process';

const root = await mkdtemp(join(process.cwd(), '.b4-stage1-packaged-'));
const appDir = join(root, 'app');
const profile = join(root, 'profile');
const resultPath = join(profile, 'stage1-result.json');

async function assemble() {
  await mkdir(appDir, { recursive: true });
  await cp(join(process.cwd(), 'dist-electron'), join(appDir, 'dist-electron'),
    { recursive: true, force: true });
  await mkdir(join(appDir, 'node_modules'), { recursive: true });
  await cp(join(process.cwd(), 'node_modules', 'zod'), join(appDir, 'node_modules', 'zod'),
    { recursive: true, force: true });
  await mkdir(join(appDir, 'scripts'), { recursive: true });
  await cp(join(process.cwd(), 'scripts', 'b4-stage1-probe.mjs'),
    join(appDir, 'scripts', 'probe.mjs'));
  await writeFile(join(appDir, 'package.json'), JSON.stringify({
    name: 'aether-b4-stage1-smoke', version: '0.1.0', private: true,
    type: 'module', main: 'scripts/probe.mjs',
  }, null, 2));
}

function run() {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [join(appDir, 'scripts', 'probe.mjs')], {
      cwd: appDir,
      env: { ...process.env, AETHER_B4_STAGE1_RESULT: resultPath,
        AETHER_B4_STAGE1_PROFILE: profile },
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let stderr = '';
    const timer = setTimeout(() => reject(new Error('Stage1 packaged probe timed out')), 60000);
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', (error) => { clearTimeout(timer); reject(error); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) reject(new Error(`Stage1 packaged probe failed code=${code}\n${stderr}`));
      else resolve();
    });
  });
}

try {
  await assemble();
  await mkdir(profile, { recursive: true });
  await run();
  const result = JSON.parse(await readFile(resultPath, 'utf8'));
  assert.equal(result.ok, true);
  assert.equal(result.packagedRuntime, true);
  assert.equal(result.stage, 1);
  assert.equal(result.granted, true);
  assert.equal(result.deniedWithoutGrant, true);
  assert.equal(result.deniedAfterRevoke, true);
  assert.equal(result.secretAbsent, true);
  assert.equal(result.listCount, 1);
  assert.equal(result.statSize > 0, true);
  const evidence = { ...result, generatedAt: new Date().toISOString(),
    host: process.platform,
    scope: 'packaged-directory Main module smoke; not Electron UI/installer/human acceptance' };
  console.log(JSON.stringify(evidence, null, 2));
  await writeFile(join(process.cwd(), 'docs', 'B4_STAGE1_PACKAGED_SMOKE_EVIDENCE.json'),
    `${JSON.stringify(evidence, null, 2)}\n`);
} finally {
  await rm(root, { recursive: true, force: true }).catch(() => undefined);
}