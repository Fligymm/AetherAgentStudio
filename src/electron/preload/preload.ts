import { contextBridge, ipcRenderer } from 'electron';
import { appInfoSchema, type AetherAPI } from '../../shared/ipc.js';

contextBridge.exposeInMainWorld('aether', {
  getAppInfo: async () => appInfoSchema.parse(await ipcRenderer.invoke('app:get-info')),
} satisfies AetherAPI);
