import { contextBridge, ipcRenderer } from 'electron';
import { APP_GET_INFO, appInfoRequestSchema, appInfoResultSchema, type AetherAPI } from '../../shared/ipc.js';
import { failure } from '../../shared/result.js';

contextBridge.exposeInMainWorld('aether', {
  getAppInfo: async (...args: unknown[]) => {
    if (!appInfoRequestSchema.safeParse(args).success) return failure('VALIDATION_ERROR');
    let payload: unknown;
    try {
      payload = await ipcRenderer.invoke(APP_GET_INFO);
    } catch {
      return failure('IPC_UNAVAILABLE');
    }
    const result = appInfoResultSchema.safeParse(payload);
    return result.success ? result.data : failure('INVALID_RESPONSE');
  },
} satisfies AetherAPI);
