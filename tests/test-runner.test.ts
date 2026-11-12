import { globSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import config from '../vitest.config';

describe('test runner boundaries', () => {
  it('discovers application tests without collecting Node isolation tests', () => {
    const files = [...globSync(config.test?.include ?? [])]
      .map((file) => file.replaceAll('\\', '/'));
    expect(files).toContain('tests/test-runner.test.ts');
    expect(files).toContain('tests/renderer.test.tsx');
    expect(files.every((file) => file.startsWith('tests/'))).toBe(true);
    expect(files.some((file) => file.startsWith('scripts/isolation/'))).toBe(false);
  });

  it('keeps the isolation runner bounded and part of the aggregate command', () => {
    const { scripts } = JSON.parse(readFileSync(
      new URL('../package.json', import.meta.url), 'utf8',
    )) as { scripts: Record<string, string> };
    expect(scripts.test).toBe('npm run test:unit && npm run test:isolation');
    expect(scripts['test:unit']).toBe('vitest run');
    expect(scripts['test:isolation']).toBe(
      'node --test --test-timeout=600000 scripts/isolation/*.test.mjs',
    );
  });
});
