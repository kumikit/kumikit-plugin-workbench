import { resolve } from 'node:path';
import { defineConfig } from 'vite';

// Until @kumikit/ui-sdk is published to npm, point KUMIKIT_UI_SDK at the web/sdk folder
// of a Kumikit checkout (defaults to ../../kumikit/web/sdk).
const sdk = resolve(process.env.KUMIKIT_UI_SDK ?? resolve(import.meta.dirname, '../../kumikit/web/sdk'));

export default defineConfig({
  resolve: {
    alias: {
      '@kumikit/ui-sdk/panel': resolve(sdk, 'src/panel.ts'),
    },
  },
  build: {
    rollupOptions: {
      input: resolve(import.meta.dirname, 'src/panel.ts'),
      output: {
        format: 'es',
        entryFileNames: 'panel.js',
        chunkFileNames: 'chunks/[name]-[hash].js',
      },
    },
    outDir: 'package/dist',
    emptyOutDir: true,
    target: 'es2022',
    reportCompressedSize: false,
  },
});
