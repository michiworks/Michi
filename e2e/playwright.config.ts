import { defineConfig, devices } from '@playwright/test';
// Behind Codex's network proxy (an Agent Run on Linux), the browser and the web server check reach localhost directly.
import '../scripts/loopbackNoProxy.cjs';
// In a linked worktree, throws unless E2E_PORT is set: port 3001 belongs to the main checkout's dev server.
import '../scripts/requireE2ePort.cjs';

const e2ePort = Number(process.env.E2E_PORT ?? process.env.MICHI_E2E_PORT ?? 3001);
const e2eBaseUrl = `http://127.0.0.1:${e2ePort}`;
const production = process.env.E2E_PRODUCTION === '1';
// Keep performance builds separate from frontend/build, which a live backend
// may already be serving. The same mock API isolation applies in both modes.
const performanceBuild = 'node_modules/.cache/pane-performance-build';

// A dev server already answering on the port is reused only when it serves this checkout: one left running by
// `npm run e2e:serve` saves its start and its module transforms on every run. The main process checks once;
// workers load this config again and skip it.
const { devServerOwner }: { devServerOwner(baseUrl: string): 'none' | 'own' | 'other' } = require('../scripts/testGuards.cjs');
const checksServer = !production && !process.env.CI && process.env.TEST_WORKER_INDEX === undefined;
const owner = checksServer ? devServerOwner(e2eBaseUrl) : 'none';
if (owner === 'other') {
  throw new Error(`${e2eBaseUrl} is served by another checkout, or by a dev server started before it could say which checkout it serves.\n`
    + 'Fix: set an unused port, e.g. E2E_PORT=3101 npm run test:e2e -- e2e/specs/<name>.spec.ts. If it is this checkout\'s own dev server, restart it so it can answer.');
}
if (checksServer && owner === 'none') {
  console.error(`[e2e] Starting a dev server for this run. Later runs reuse one kept running with \`E2E_PORT=${e2ePort} npm run e2e:serve\`; stop it when done.`);
}

// Web-only e2e for the React/Vite frontend. The backend is NEVER reached —
// every /api/** call is intercepted by fixtures/mockApi.ts. That keeps tests
// hermetic (no kiro-cli binary, no external auth, no sqlite).
//
// Run from repo root:
//   npm run test:e2e               # headless, all specs
//   npm run test:e2e -- --ui       # interactive UI
//   npm run test:e2e -- --debug    # step debugger
export default defineConfig({
  testDir: './specs',
  // Fixtures import michi-shared from shared/dist.
  globalSetup: './globalSetup.ts',
  fullyParallel: true,
  // No CI runs these, so a stray .only must fail the run instead of narrowing it.
  forbidOnly: true,
  retries: process.env.CI ? 1 : 0,
  workers: process.env.CI ? 2 : undefined,
  reporter: process.env.CI ? [['github'], ['list']] : 'list',

  use: {
    baseURL: e2eBaseUrl,
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
    // Keep videos off by default — they bloat traces. Enable per-spec when debugging.
    video: 'off',
  },

  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        ...(process.env.MICHI_E2E_SYSTEM_CHROME === '1' ? { channel: 'chrome' as const } : {}),
      },
    },
  ],

  // Reuse this checkout's dev server if one is already up. Otherwise boot vite
  // from the frontend workspace. We do NOT start the backend — the mockApi
  // fixture intercepts every /api/** call.
  webServer: {
    command: production
      ? `npm run shared:build && npm --prefix frontend run build:raw -- --outDir ${performanceBuild} && npm --prefix frontend run preview -- --outDir ${performanceBuild} --host 127.0.0.1 --port ${e2ePort} --strictPort`
      : `npm --prefix frontend run dev:raw -- --host 127.0.0.1 --port ${e2ePort}`,
    cwd: '..',
    // Shells here can inherit NODE_ENV=production, which turns off Vite's dev
    // mode (import.meta.env.DEV) for the dev server. E2E_SERVER turns hot updates off (frontend/vite.config.mts).
    env: { NODE_ENV: production ? 'production' : 'development', E2E_SERVER: '1' },
    url: e2eBaseUrl,
    reuseExistingServer: owner === 'own',
    timeout: production ? 120_000 : 60_000,
    stdout: 'pipe',
    stderr: 'pipe',
  },
});
