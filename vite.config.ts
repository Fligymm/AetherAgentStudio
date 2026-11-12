import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { randomBytes } from 'node:crypto';
import { pageCsp } from './src/shared/page-csp';

export default defineConfig(({ command }) => {
  const nonce = command === 'serve' ? randomBytes(24).toString('base64') : undefined;
  return {
    base: './',
    html: { cspNonce: nonce },
    plugins: [react(), {
      name: 'aether-page-csp',
      transformIndexHtml: {
        order: 'pre',
        handler: (html) => html.replace('__AETHER_CSP__', pageCsp(nonce)),
      },
    }],
    build: { outDir: 'dist/renderer', emptyOutDir: true, assetsInlineLimit: 0 },
    server: { host: '127.0.0.1', port: 5173, strictPort: true },
  };
});
