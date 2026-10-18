import { contextBridge, ipcRenderer } from 'electron';
import { appInfoSchema, type AppInfo } from '../../shared/ipc.js';

contextBridge.exposeInMainWorld('aether', {
  getAppInfo: async (): Promise<AppInfo> => appInfoSchema.parse(await ipcRenderer.invoke('app:get-info')),
});
