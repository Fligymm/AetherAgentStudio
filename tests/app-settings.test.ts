import { describe, expect, it } from 'vitest';
import {
  appSettingsDraftSchema, appSettingsSchema,
  appSettingsUpdateRequestSchema, defaultAppSettings,
} from '../src/shared/app-settings';

describe('application settings contract', () => {
  it('matches the current interface and returns independent defaults', () => {
    const first = defaultAppSettings();
    expect(appSettingsDraftSchema.parse(first)).toEqual({
      navigationDensity: 'comfortable', reduceMotion: false, appearance: 'dark',
    });
    first.reduceMotion = true;
    expect(defaultAppSettings().reduceMotion).toBe(false);
    expect(appSettingsDraftSchema.parse({
      navigationDensity: 'compact', reduceMotion: true, appearance: 'dark',
    }).reduceMotion).toBe(true);
  });

  it.each([
    { navigationDensity: 'other' }, { reduceMotion: 'false' }, { appearance: 'light' },
    { permissions: ['all'] }, { allowShell: true }, { skipApproval: true },
    { allowCloud: true }, { apiKey: 'private' }, { databasePath: '../outside' },
    { version: 1 }, { updatedAt: '2026-11-12T00:00:00.000Z' },
  ])('rejects invalid preferences and security overrides (%#)', (patch) => {
    expect(appSettingsDraftSchema.safeParse({ ...defaultAppSettings(), ...patch }).success)
      .toBe(false);
  });

  it.each(Object.keys(defaultAppSettings()))('requires explicit preference %s', (key) => {
    const draft: Record<string, unknown> = defaultAppSettings();
    delete draft[key];
    expect(appSettingsDraftSchema.safeParse(draft).success).toBe(false);
  });

  it('validates persisted version and timestamp without accepting extra fields', () => {
    const record = { ...defaultAppSettings(), version: 1, updatedAt: '2026-11-12T00:00:00.000Z' };
    expect(appSettingsSchema.parse(record)).toEqual(record);
    for (const patch of [
      { version: 0 }, { version: 1.5 }, { version: 2147483648 },
      { updatedAt: '2026-02-30T00:00:00.000Z' }, { updatedAt: 'now' },
      { permissions: [] },
    ]) expect(appSettingsSchema.safeParse({ ...record, ...patch }).success).toBe(false);
  });

  it('requires optimistic update metadata without claiming to persist it', () => {
    const request = { expectedVersion: 1, draft: defaultAppSettings() };
    expect(appSettingsUpdateRequestSchema.parse(request)).toEqual(request);
    for (const expectedVersion of [undefined, 0, 1.5, 2147483647])
      expect(appSettingsUpdateRequestSchema.safeParse({ ...request, expectedVersion }).success)
        .toBe(false);
    expect(appSettingsUpdateRequestSchema.safeParse({ ...request, approved: true }).success)
      .toBe(false);
  });
});
