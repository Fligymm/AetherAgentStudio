import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { inspectPath } from './infrastructure.mjs';

/**
 * Ten independent database-corruption starts against the compiled production
 * DatabaseManager. Each case runs in its own Node process and temporary root.
 * This is database-layer evidence only: it does not start Electron and is not
 * a C1/A3 acceptance.
 */

const MAX_RUNS = 10;
const COMPILED_MANAGER = path.resolve(
  'dist-electron/electron/main/database/database-manager.js',
);
const VARIANTS = ['text', 'zero', 'header', 'deterministic-random', 'truncated', 'directory'];
const CASES = Array.from({ length: MAX_RUNS }, (_, index) => ({
  index, variant: VARIANTS[index % VARIANTS.length],
}));
const MATRIX_ID = /^[A-Za-z0-9-]{1,80}$/u;

const CHILD_CODE = `
  import fs from 'node:fs';
  import path from 'node:path';
  import { pathToFileURL } from 'node:url';
  import { createHash } from 'node:crypto';

  const [root, variant, managerPath] = process.argv.slice(1);
  const data = path.join(root, 'data');
  const file = path.join(data, 'aether.sqlite');
  fs.mkdirSync(data, { recursive: true });
  let before = null;
  if (variant === 'directory') {
    fs.mkdirSync(file);
  } else {
    let bytes;
    if (variant === 'truncated') {
      const { DatabaseManager } = await import(pathToFileURL(managerPath).href);
      const seed = new DatabaseManager(root);
      await seed.initialize();
      seed.close();
      const original = fs.readFileSync(file);
      bytes = original.subarray(0, Math.max(1, Math.floor(original.length / 2)));
    } else if (variant === 'text') {
      bytes = Buffer.from('not a sqlite database\\n'.repeat(64));
    } else if (variant === 'zero') {
      bytes = Buffer.alloc(4096);
    } else if (variant === 'header') {
      bytes = Buffer.concat([Buffer.from('SQLite format 3\\0'), Buffer.alloc(4096)]);
    } else if (variant === 'deterministic-random') {
      bytes = Buffer.from(Array.from({ length: 4096 }, (_, i) => (i * 37 + 11) % 256));
    } else {
      throw new Error('UNKNOWN_VARIANT');
    }
    fs.writeFileSync(file, bytes);
    before = createHash('sha256').update(bytes).digest('hex');
  }

  const { DatabaseManager } = await import(pathToFileURL(managerPath).href);
  const manager = new DatabaseManager(root);
  let error = null;
  let state;
  try {
    await manager.initialize();
  } catch (caught) {
    error = {
      name: caught instanceof Error ? caught.name : 'UNKNOWN',
      reason: caught && typeof caught === 'object' && 'reason' in caught
        ? String(caught.reason) : null,
    };
  } finally {
    state = manager.currentState;
    manager.close();
  }

  let unchanged;
  let kind;
  if (variant === 'directory') {
    kind = fs.statSync(file).isDirectory() ? 'directory' : 'other';
    unchanged = kind === 'directory';
  } else {
    const after = createHash('sha256').update(fs.readFileSync(file)).digest('hex');
    kind = 'file';
    unchanged = before === after;
  }

  process.stdout.write('RESULT:' + JSON.stringify({
    variant,
    failClosed: error !== null,
    unchanged,
    kind,
    state,
    error,
  }) + '\\n');
`;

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

function runCase(entry) {
  const root = fs.mkdtempSync(path.join(
    fs.realpathSync.native(os.tmpdir()), `aas-db-matrix-${entry.index + 1}-`,
  ));
  const child = spawnSync(process.execPath, [
    '--input-type=module', '-e', CHILD_CODE, root, entry.variant,
    COMPILED_MANAGER,
  ], { encoding: 'utf8', timeout: 30000, windowsHide: true });
  if (child.status !== 0) {
    throw new Error(`DATABASE_MATRIX_CHILD_FAILED status=${String(child.status)} stdout=${child.stdout} stderr=${child.stderr}`);
  }
  const line = child.stdout.split(/\r?\n/u).find((value) => value.startsWith('RESULT:'));
  if (!line) throw new Error('DATABASE_MATRIX_RESULT_MISSING');
  const result = JSON.parse(line.slice('RESULT:'.length));
  return { ...result, index: entry.index, root };
}

export function runDatabaseCorruptionMatrix({ repeats = 10, output } = {}) {
  if (!Number.isSafeInteger(repeats) || repeats < 1 || repeats > MAX_RUNS)
    throw new Error('DATABASE_MATRIX_REPEATS_INVALID');
  if (typeof output !== 'string' || output.length === 0)
    throw new Error('DATABASE_MATRIX_OUTPUT_REQUIRED');
  if (!fs.existsSync(COMPILED_MANAGER)) throw new Error('DATABASE_MATRIX_BUILD_REQUIRED');
  const target = inspectPath(path.resolve(output));
  if (fs.existsSync(target)) throw new Error('DATABASE_MATRIX_OUTPUT_EXISTS');
  const startedAt = new Date().toISOString();
  const runs = CASES.slice(0, repeats).map(runCase);
  const status = runs.every((run) => run.failClosed && run.unchanged
    && run.state === 'failed' && run.error?.name === 'DatabaseError') ? 'PASS' : 'FAIL';
  const matrixId = `w20m-db-${Date.now().toString(36)}`;
  if (!MATRIX_ID.test(matrixId)) throw new Error('DATABASE_MATRIX_ID_INVALID');
  const result = {
    schema: 'aas-w2-0-database-corruption-matrix/1',
    matrixId,
    startedAt,
    completedAt: new Date().toISOString(),
    repeats,
    status,
    runs,
    limitations: [
      'compiled-database-manager-only',
      'not-electron-startup',
      'not-a-c1-or-a3-acceptance',
      'same-user-environment',
      'corruption-patterns-limited',
      'does-not-prove-recovery',
    ],
  };
  fs.mkdirSync(target, { mode: 0o700 });
  fs.writeFileSync(path.join(target, 'database-corruption-summary.json'),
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
    const result = runDatabaseCorruptionMatrix({
      repeats: args.has('repeats') ? Number(args.get('repeats')) : 10,
      output: args.get('output'),
    });
    process.stdout.write(`${JSON.stringify({
      matrixId: result.matrixId,
      status: result.status,
      repeats: result.repeats,
      runs: result.runs.map((run) => ({
        index: run.index, variant: run.variant, failClosed: run.failClosed,
        unchanged: run.unchanged, state: run.state, error: run.error,
      })),
      output: result.output,
    })}\n`);
    process.exitCode = result.status === 'PASS' ? 0 : 2;
  } catch (error) {
    process.stderr.write(`W2_0_DATABASE_MATRIX_FAILED ${error instanceof Error ? error.message : 'UNKNOWN'}\n`);
    process.exitCode = 1;
  }
}