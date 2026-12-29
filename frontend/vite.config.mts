import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { asciiChunks, frontendManualChunk } from './viteChunks';

const packageRequire = createRequire(import.meta.url);
const testGuards = packageRequire('../scripts/testGuards.cjs');
const fontAssetDirectories = [
  '@fontsource/geist',
  '@fontsource/geist-mono',
  '@fontsource/ibm-plex-mono',
  '@fontsource/inter',
  '@fontsource/ibm-plex-sans',
  '@fontsource-variable/source-serif-4',
].map(name => dirname(packageRequire.resolve(`${name}/package.json`)));

function restrictedRuntimeBuildFlag(): string {
  return process.env.VITE_MICHI_RESTRICTED_RUNTIMES ?? '0';
}

// Answers which checkout this dev server serves, so e2e/playwright.config.ts reuses a running server only when
// it is its own (testGuards.devServerOwner). The answer is a hash of the checkout path, not the path.
const checkoutIdentity = (): Plugin => ({
  name: 'michi-checkout-identity',
  apply: 'serve',
  configureServer(server) {
    const id: string = testGuards.checkoutId();
    server.middlewares.use(testGuards.CHECKOUT_PATH, (req, res, next) => {
      if (req.method !== 'GET') return next();
      res.setHeader('content-type', 'text/plain');
      res.end(id);
    });
  },
});

export default defineConfig({
  plugins: [tailwindcss(), react(), checkoutIdentity(), asciiChunks()],
  base: './',
  define: {
    'import.meta.env.VITE_MICHI_RESTRICTED_RUNTIMES': JSON.stringify(restrictedRuntimeBuildFlag()),
  },
  resolve: {
    // This is a linked workspace package, not an immutable npm dependency.
    // Resolve its source directly so new exports cannot be hidden behind a
    // stale Vite optimized-dependency cache.
    alias: {
      'michi-shared': fileURLToPath(new URL('../shared/src/index.ts', import.meta.url)),
      // The browser-safe part of michi-review: the Review pane's diff logic.
      'michi-review/diff': fileURLToPath(new URL('../review/src/diff/index.ts', import.meta.url)),
    },
    // shared/src and zod-to-json-schema would otherwise bundle their own zod
    // installs next to frontend's; resolve every zod import from frontend.
    dedupe: ['zod'],
  },
  optimizeDeps: {
    exclude: ['michi-shared', 'michi-review'],
    // Pre-bundled so the first dev load doesn't trigger a re-optimise reload. rolldown-vite's scan
    // misses zod-to-json-schema, which shared/src imports (read through the alias above).
    include: ['motion/react', 'zod-to-json-schema'],
  },
  server: {
    port: 3001,
    strictPort: true,
    // The E2E dev server: Fast Refresh sends every module through Babel, and no spec edits a file. An edited file
    // is still served fresh on the next page load.
    ...(process.env.E2E_SERVER === '1' ? { hmr: false as const } : {}),
    // A worktree can link individual font packages to the primary checkout.
    fs: { allow: [fileURLToPath(new URL('..', import.meta.url)), ...fontAssetDirectories] },
  },
  build: {
    outDir: 'build',
    manifest: true,
    target: 'es2022',
    cssTarget: 'chrome120',
    sourcemap: false,
    emptyOutDir: true,
    reportCompressedSize: false,
    commonjsOptions: {
      include: [/node_modules/, /shared\/dist/],
    },
    rollupOptions: {
      output: {
        manualChunks: frontendManualChunk,
      },
    },
  },
});
