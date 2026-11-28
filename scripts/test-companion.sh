#!/usr/bin/env bash
# Run the Companion contracts, backend tests, UI tests and browser scenarios.
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)
cd "$repo"
npm run shared:build
(
  cd shared
  node --require ts-node/register --test test/*[Cc]ompanion*.test.ts
)
(
  cd backend
  npm run test:file -- test/*[Cc]ompanion*.test.ts
)
npm test -w frontend -- companion Companion
port=${E2E_PORT:-$(node scripts/find-open-port.mjs 4937)}
E2E_PORT="$port" ./node_modules/.bin/playwright test \
  --config e2e/playwright.config.ts --workers=1 e2e/specs/companion-*.spec.ts
