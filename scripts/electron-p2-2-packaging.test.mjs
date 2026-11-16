import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { forbiddenAsarPath, packageManifest } from './electron-p2-2-packaging.mjs';

describe('P2-2 ASAR packaging helpers', () => {
  it('rejects developer, test, secret and non-zod dependency paths', () => {
    for (const file of [
      'PAGE_SECURITY.diff', 'tests/tool.test.ts', 'docs/report.md', 'scripts/probe.mjs',
      '.env.local', 'credentials.json', 'certs/release.pfx', 'certs/release.pem',
      'node_modules/electron/package.json', 'node_modules/@electron/asar/package.json',
    ]) assert.equal(forbiddenAsarPath(file), true, file);
  });

  it('allows runtime renderer/main/preload and zod files', () => {
    for (const file of [
      'dist/renderer/index.html', 'dist-electron/electron/main/main.js',
      'dist-electron/electron/preload/preload.cjs', 'node_modules/zod',
      'node_modules/zod/index.js', 'node_modules/zod/v4/classic/external.js',
    ]) assert.equal(forbiddenAsarPath(file), false, file);
  });

  it('emits only the minimal package manifest', () => {
    assert.deepEqual(packageManifest('0.1.0'), {
      name: 'aether-agent-studio', version: '0.1.0', private: true,
      type: 'module', main: 'dist-electron/electron/main/main.js',
    });
  });
});