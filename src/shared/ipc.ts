import { z } from 'zod';
import { resultSchema, type Result } from './result.js';

export const APP_GET_INFO = 'app:get-info';
export const appInfoRequestSchema = z.tuple([]);

export const appInfoSchema = z.strictObject({
  name: z.string().min(1).max(100),
  version: z.string().min(1).max(30),
});

export type AppInfo = z.infer<typeof appInfoSchema>;
export const appInfoResultSchema = resultSchema(appInfoSchema);

export interface AetherAPI {
  getAppInfo: () => Promise<Result<AppInfo>>;
}
