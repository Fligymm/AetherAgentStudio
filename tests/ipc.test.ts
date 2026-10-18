import { describe, expect, it } from 'vitest';
import { appInfoSchema } from '../src/shared/ipc';

describe('app info contract', () => {
  it('accepts a bounded app info payload', () => {
    expect(appInfoSchema.parse({ name: 'Aether Agent Studio', version: '0.1.0' })).toEqual({ name: 'Aether Agent Studio', version: '0.1.0' });
  });

  it('rejects malformed payloads', () => {
    expect(() => appInfoSchema.parse({ name: '', version: 1 })).toThrow();
  });
});
