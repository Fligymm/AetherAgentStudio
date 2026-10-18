export {};

declare global {
  interface Window {
    aether: { getAppInfo: () => Promise<{ name: string; version: string }> };
  }
}
