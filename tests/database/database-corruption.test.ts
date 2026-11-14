import { lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DatabaseManager } from '../../src/electron/main/database/database-manager';
import { DatabaseError } from '../../src/electron/main/database/database-errors';

const tenCorruptionCases = [
  'text', 'zero', 'header', 'deterministic-random', 'truncated', 'directory',
  'text', 'zero', 'header', 'deterministic-random',
] as const;

function corruptBytes(variant: (typeof tenCorruptionCases)[number]): Buffer {
  if (variant === 'text') return Buffer.from('not a sqlite database\n'.repeat(64));
  if (variant === 'zero') return Buffer.alloc(4096);
  if (variant === 'header') {
    return Buffer.concat([Buffer.from('SQLite format 3\0'), Buffer.alloc(4096)]);
  }
  if (variant === 'deterministic-random') {
    return Buffer.from(Array.from({ length: 4096 }, (_, i) => (i * 37 + 11) % 256));
  }
  throw new Error('TEST_VARIANT_INVALID');
}

describe('database corruption fail-closed behavior', () => {
  let directory: string;
  beforeEach(async () => { directory = await mkdtemp(join(tmpdir(), 'aether-corrupt-db-')); });
  afterEach(async () => { await rm(directory, { recursive: true, force: true }); });

  it('refuses to initialize over a corrupt database without rewriting it', async () => {
    const dataDirectory = join(directory, 'data');
    await mkdir(dataDirectory, { recursive: true });
    const file = join(dataDirectory, 'aether.sqlite');
    const corrupt = Buffer.from('not a sqlite database\n');
    await writeFile(file, corrupt);
    const manager = new DatabaseManager(directory);
    try {
      await expect(manager.initialize()).rejects.toBeInstanceOf(DatabaseError);
      expect(manager.currentState).toBe('failed');
      await expect(readFile(file)).resolves.toEqual(corrupt);
    } finally { manager.close(); }
  });

  it('rejects ten corruption cases across six modes without rewriting the database', async () => {
    for (const [index, variant] of tenCorruptionCases.entries()) {
      const root = join(directory, `case-${index}`);
      const dataDirectory = join(root, 'data');
      await mkdir(dataDirectory, { recursive: true });
      const file = join(dataDirectory, 'aether.sqlite');
      let before: Buffer | null = null;
      if (variant === 'directory') {
        await mkdir(file);
      } else if (variant === 'truncated') {
        const seed = new DatabaseManager(root);
        await seed.initialize();
        seed.close();
        const original = await readFile(file);
        before = original.subarray(0, Math.max(1, Math.floor(original.length / 2)));
        await writeFile(file, before);
      } else {
        before = corruptBytes(variant);
        await writeFile(file, before);
      }
      const manager = new DatabaseManager(root);
      try {
        await expect(manager.initialize(), variant).rejects.toBeInstanceOf(DatabaseError);
        expect(manager.currentState, variant).toBe('failed');
        if (variant === 'directory') {
          expect((await lstat(file)).isDirectory(), variant).toBe(true);
        } else {
          await expect(readFile(file), variant).resolves.toEqual(before);
        }
      } finally { manager.close(); }
    }
  });
});