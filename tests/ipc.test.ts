import { describe, expect, expectTypeOf, it } from 'vitest';
import { appInfoRequestSchema, appInfoResultSchema, appInfoSchema, type AppInfo } from '../src/shared/ipc';
import { errorCodeSchema, failure, type Result } from '../src/shared/result';

describe('app info contract', () => {
  it('accepts a bounded app info payload', () => {
    expect(appInfoSchema.parse({ name: 'Aether Agent Studio', version: '0.1.0' })).toEqual({ name: 'Aether Agent Studio', version: '0.1.0' });
  });

  it('rejects malformed payloads', () => {
    expect(() => appInfoSchema.parse({ name: '', version: 1 })).toThrow();
  });

  it.each([
    {},
    { name: 'Aether' },
    { name: 'Aether', version: 1 },
    { name: '', version: '0.1.0' },
    { name: 'x'.repeat(101), version: '0.1.0' },
    { name: 'Aether', version: 'x'.repeat(31) },
    { name: 'Aether', version: '0.1.0', secret: 'not-allowed' },
  ])('rejects invalid or unrecognized app info fields: %j', (input) => {
    expect(appInfoSchema.safeParse(input).success).toBe(false);
  });

  it('requires exactly zero request arguments', () => {
    expect(appInfoRequestSchema.parse([])).toEqual([]);
    for (const args of [[undefined], [null], [{}], ['arbitrary-channel'], [{ sql: 'SELECT 1' }]]) {
      expect(appInfoRequestSchema.safeParse(args).success).toBe(false);
    }
  });

  it('uses ok to discriminate success and failure at compile time', () => {
    const result: Result<AppInfo> = appInfoResultSchema.parse({
      ok: true, data: { name: 'Aether', version: '0.1.0' },
    });
    if (result.ok) expectTypeOf(result.data).toEqualTypeOf<AppInfo>();
    else expectTypeOf(result.error.code).toEqualTypeOf<ReturnType<typeof failure>['error']['code']>();
  });

  it.each(errorCodeSchema.options)('accepts the fixed public message for %s', (code) => {
    expect(appInfoResultSchema.parse(failure(code))).toEqual(failure(code));
  });

  it.each([
    { name: 'Aether', version: '0.1.0' },
    { ok: 'true', data: { name: 'Aether', version: '0.1.0' } },
    { ok: true },
    { ok: false, error: { code: 'UNKNOWN', message: 'unknown' } },
    { ok: false, error: { code: 'INTERNAL_ERROR', message: 'C:\\private\\secret-key' } },
    { ...failure('FORBIDDEN'), data: null },
    { ok: false, error: { ...failure('FORBIDDEN').error, stack: 'private-stack' } },
  ])('rejects invalid result envelopes and untrusted error details: %j', (input) => {
    expect(appInfoResultSchema.safeParse(input).success).toBe(false);
  });
});
