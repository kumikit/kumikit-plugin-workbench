import { resolve } from 'node:path';
import { defineConfig } from 'vite';

// Until @kumikit/ui-sdk is published to npm, point KUMIKIT_UI_SDK at the web/sdk folder
// of a Kumikit checkout (defaults to ../../kumikit/web/sdk).
const sdk = resolve(process.env.KUMIKIT_UI_SDK ?? resolve(import.meta.dirname, '../../kumikit/web/sdk'));

export default defineConfig({
  resolve: {
    alias: {
      '@kumikit/ui-sdk': resolve(sdk, 'src/index.ts'),
    },
  },
  build: {
    lib: {
      entry: resolve(import.meta.dirname, 'src/index.ts'),
      formats: ['es'],
      fileName: () => 'index.js',
    },
    outDir: 'package/dist',
    emptyOutDir: true,
    target: 'es2022',
    reportCompressedSize: false,
  },
});
