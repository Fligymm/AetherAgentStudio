import { z } from 'zod';

export const appInfoSchema = z.object({
  name: z.string().min(1).max(100),
  version: z.string().min(1).max(30),
});

export type AppInfo = z.infer<typeof appInfoSchema>;

export interface AetherAPI {
  getAppInfo: () => Promise<AppInfo>;
}
