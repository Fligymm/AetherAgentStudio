import { defineConfig } from 'vite';

export default defineConfig({
  build: {
    outDir: 'dist-electron/electron/preload',
    emptyOutDir: true,
    target: 'es2022',
    minify: false,
    lib: {
      entry: 'src/electron/preload/preload.ts',
      formats: ['cjs'],
      fileName: () => 'preload.cjs',
    },
    // Sandboxed preload can require Electron, but not arbitrary local modules.
    rolldownOptions: { external: ['electron'] },
  },
});
