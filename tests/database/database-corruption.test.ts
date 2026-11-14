import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DatabaseManager } from '../../src/electron/main/database/database-manager';
import { DatabaseError } from '../../src/electron/main/database/database-errors';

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
});