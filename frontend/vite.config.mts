import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { frontendManualChunk } from './viteChunks';

const packageRequire = createRequire(import.meta.url);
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

export default defineConfig({
  plugins: [tailwindcss(), react()],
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
    // Pre-bundle motion so the first dev load doesn't trigger a re-optimise reload.
    include: ['motion/react'],
  },
  server: {
    port: 3001,
    strictPort: true,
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
    modulePreload: {
      resolveDependencies(_filename, deps) {
        return deps.filter((dep) => !dep.includes('markdown-streamdown') && !dep.includes('markdown-code'));
      },
    },
    rollupOptions: {
      output: {
        manualChunks: frontendManualChunk,
      },
    },
  },
});
