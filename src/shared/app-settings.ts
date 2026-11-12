import { z } from 'zod';
import {
  configurationVersionSchema, configurationExpectedVersionSchema, configurationTimestampSchema,
} from './configuration-fields.js';

export const appSettingsDraftSchema = z.strictObject({
  navigationDensity: z.enum(['comfortable', 'compact']),
  reduceMotion: z.boolean(),
  appearance: z.literal('dark'),
});

export const appSettingsSchema = appSettingsDraftSchema.extend({
  version: configurationVersionSchema,
  updatedAt: configurationTimestampSchema,
});

export const appSettingsUpdateRequestSchema = z.strictObject({
  expectedVersion: configurationExpectedVersionSchema,
  draft: appSettingsDraftSchema,
});

export type AppSettingsDraft = z.infer<typeof appSettingsDraftSchema>;
export type AppSettings = z.infer<typeof appSettingsSchema>;
export type AppSettingsUpdateRequest = z.infer<typeof appSettingsUpdateRequestSchema>;

export function defaultAppSettings(): AppSettingsDraft {
  return { navigationDensity: 'comfortable', reduceMotion: false, appearance: 'dark' };
}
