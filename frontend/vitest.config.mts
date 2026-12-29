import { createRequire } from 'node:module';
import { availableParallelism } from 'node:os';
import { configDefaults, defineConfig, mergeConfig } from 'vitest/config';
import type { Plugin } from 'vitest/config';
import viteConfig from './vite.config.mts';
// Behind Codex's network proxy (an Agent Run on Linux), requests to the tests' own loopback servers go direct.
import '../scripts/loopbackNoProxy.cjs';

// Stops the run with the fix when this checkout's dependencies are another checkout's (a worktree without
// scripts/worktree-setup.mjs): the tests would otherwise exercise that checkout's packages. Loaded through
// require because Vite bundles what this file imports, and the module uses Node's own require.
createRequire(import.meta.url)('../scripts/testGuards.cjs').guardTests();

// Vitest keeps an inherited NODE_ENV, and agent shells here inherit
// production from the Michi backend: React then loads its production build,
// which has no React.act. Vite reads NODE_ENV after loading this file.
process.env.NODE_ENV = 'test';

// These .ts tests still exercise React hooks or window.localStorage.
// Everything outside the audited logic directories stays in jsdom by default.
const domStateTests = [
  'chatReducers.digest',
  'digestOrchestration',
  'manageRoute',
  'navHistory',
  'perWindowActiveProject',
  'usePanePresenceIntegration',
  'usePanePresenceReporter',
  'workspacePersistence.scoped',
];
const nodeTests = [
  `src/state/!(${domStateTests.join('|')}).test.ts`,
  'src/lib/!(download|threadRowContextMenu|touchContextMenu).test.ts',
  'src/services/api/backup.test.ts',
  'viteChunks.test.ts',
  'importCycles.test.ts',
];
// No CI runs these, so a stray .only must fail the run instead of narrowing it.
const commonTest = { globals: true, css: false, isolate: true, allowOnly: false };

/**
 * Leaves a module that globs out of fsModuleCache: its transform lists the files the glob matched, and the
 * cache key holds only its own text, so after a file is added or removed it kept the old list. Vitest skips
 * these itself, but only when they spell it `import.meta.glob(`, not `import.meta.glob<string>(`.
 */
const globsAreNotCached: Plugin = {
  name: 'michi-globs-are-not-cached',
  configureVitest({ experimental_defineCacheKeyGenerator }) {
    experimental_defineCacheKeyGenerator(({ sourceCode }) => (sourceCode.includes('import.meta.glob') ? false : undefined));
  },
};

export default mergeConfig(viteConfig, defineConfig({
  test: {
    ...commonTest,
    // Keep this limit only at the root so --maxWorkers can override it.
    maxWorkers: Math.min(8, availableParallelism()),
    // Transformed modules persist in <repo>/node_modules/.experimental-vitest-cache between runs, so a
    // run of one or a few files skips most of the transform. `vitest --clearCache` empties it.
    experimental: { fsModuleCache: true },
    forceRerunTriggers: [...configDefaults.forceRerunTriggers, '**/src/setupTests.ts'],
    projects: [
      {
        extends: './vite.config.mts',
        plugins: [globsAreNotCached],
        test: {
          ...commonTest,
          name: 'node',
          include: nodeTests,
          environment: 'node',
          pool: 'threads',
        },
      },
      {
        extends: './vite.config.mts',
        plugins: [globsAreNotCached],
        test: {
          ...commonTest,
          name: 'dom',
          exclude: [...configDefaults.exclude, ...nodeTests],
          environment: 'jsdom',
          pool: 'forks',
          setupFiles: ['./src/setupTests.ts'],
        },
      },
    ],
  },
}));
