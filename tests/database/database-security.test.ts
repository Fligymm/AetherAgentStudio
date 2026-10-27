import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { DatabaseManager } from '../../src/electron/main/database/database-manager';

describe('database boundaries', () => {
  it('keeps the database manager in Main-side modules', async () => {
    expect(typeof DatabaseManager).toBe('function');
    expect((await readFile('src/electron/preload/preload.ts', 'utf8'))).not.toContain('node:sqlite');
  });
});
