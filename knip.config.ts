import type { KnipConfig } from 'knip';

// Michi's block renderers that started as a copy of Agent Desk's, under Desk's paths (see its
// README.md). They still carry Desk's export surface: modules export more than Michi imports, and
// the shims export what the Desk modules they stood in for exported (shared/i18n.ts has LANGS,
// lang and setLang). An unused file there is reported like any other.
const VENDOR_BLOCKS = 'frontend/src/components/terminal/content/page/vendor-blocks';

const config: KnipConfig = {
  workspaces: {
    frontend: {
      entry: [
        'src/index.tsx!',
        'src/**/*.test.{ts,tsx}',
        'src/setupTests.ts',
      ],
      project: [
        'src/**/*.{ts,tsx}!',
        // Knip's Tailwind plugin reads @import and @plugin in CSS files of the project, which is
        // how index.css uses tailwindcss and @tailwindcss/typography.
        'src/**/*.css',
        // Stubs and fixtures that only tests import.
        '!src/test/**!',
        '!src/**/*TestData.ts!',
        '!src/**/*Fixtures.ts!',
        '!src/**/*TestUtils.ts!',
      ],
      ignoreDependencies: [
        // fonts.css loads their files by url('../../node_modules/…'), and vite.config.mts
        // resolves their directories by computed name. Knip reads neither.
        '@fontsource/geist',
        '@fontsource/geist-mono',
        '@fontsource/ibm-plex-mono',
        '@fontsource/ibm-plex-sans',
        '@fontsource/inter',
        '@fontsource-variable/source-serif-4',
        // Nothing imports it: it is declared so that npm installs this dependency of better-auth,
        // which Linux installs skipped, failing the Vite build (26ceae19).
        '@better-auth/core',
      ],
    },
    backend: {
      entry: [
        'src/server.ts!',
        'src/services/dbWorkerThread.ts!',
        'src/services/metaAgentMetricsWorker.ts!',
        'src/services/backgroundReadWorker.ts!',
        'src/services/searchWorker.ts!',
        'src/services/backupArchiveWorker.ts!',
        // The script workflow sandbox, a worker thread loaded by name (services/workflows/runner/vmPool.ts).
        'src/services/workflows/runner/worker.ts!',
        'src/agents/pi/piSdkBundle.ts!',
        'test/**/*.test.ts',
        'scripts/**/*.{ts,mjs,cjs}',
      ],
      project: ['src/**/*.ts!'],
    },
    shared: {
      entry: ['src/index.ts!'],
      project: ['src/**/*.ts!'],
    },
    review: {
      entry: [
        'src/index.ts!',
        'src/diff/index.ts!',
        'test/**/*.test.ts',
      ],
      project: ['src/**/*.ts!'],
    },
    runtime: {
      entry: [
        'src/index.ts!',
        'src/adapters/crew/acp/main.ts!',
        'src/adapters/crew/crewMcpMain.ts!',
        'test/**/*.test.ts',
        'scripts/**/*.mjs',
      ],
      project: ['src/**/*.ts!'],
    },
    '.': {
      entry: [
        'electron/main.ts!',
        'electron/preload.ts!',
        'e2e/**/*.spec.ts',
        'e2e/playwright.config.ts',
        // playwright.config.ts names it as a string (globalSetup).
        'e2e/globalSetup.ts',
        'scripts/**/*.test.mjs',
        // scripts/run-electron-smoke.mjs starts electron-<name>-smoke.cjs by name.
        'scripts/electron-*-smoke.cjs',
        // Pages acceptance runs, started by hand; the .mjs starts its .cjs under Electron.
        'scripts/pages-*-acceptance.{mjs,cjs}',
        'scripts/pages-real-runtime-inventory.mjs',
        'scripts/pi-baseline-run.mjs',
        'scripts/verify-claude-sdk-sidecar.mjs',
        'scripts/verification/*.mjs',
      ],
      project: ['electron/**/*.ts!', 'e2e/**/*.ts', 'scripts/**/*.{mjs,cjs}'],
      ignoreDependencies: [
        // scripts/electron-build.mjs runs it with `npm exec -- electron-builder`.
        'electron-builder',
        // Electron's built-in fs without the asar shim (electron/main.ts currentServiceBuild).
        'original-fs',
      ],
      ignoreUnresolved: [
        // test:electron first changes cwd to backend, which owns ts-node.
        'ts-node/register',
        // A Vite dev-server URL that pages-real-ui-acceptance.mjs imports inside page.evaluate().
        '/src/state/pages/pageHelperDraft.ts',
      ],
    },
  },
  ignore: ['.claude/**', '**/dist/**', '**/build/**'],
  ignoreIssues: {
    [`${VENDOR_BLOCKS}/**`]: ['exports', 'types'],
    // The Agent Run event vocabulary is a wire format: the backend writes some
    // types as string literals (agentRunsRepository.ts 'recovery_started') and
    // parseAgentRunEventV1 checks every type through Object.values(AgentRunEventType),
    // which knip does not count as a use of each member.
    'shared/src/agentRuns.ts': ['enumMembers'],
    // Their only callers are optional integrations this repository does not carry.
    'backend/src/agents/runtimeSwitches.ts': ['exports'],
    'backend/src/services/companion/itemVersion.ts': ['exports'],
  },
  ignoreExportsUsedInFile: true,
  includeEntryExports: false,
  tags: ['-testonly'],
};

export default config;
