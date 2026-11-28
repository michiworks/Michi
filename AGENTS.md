# AGENTS.md

Project-specific guidance for Michi. Use current source and package scripts to
resolve discrepancies. README.md documents architecture and setup; read relevant
sections when needed, not the whole document before every edit.
Keep this file in version control so new checkouts and worktrees receive the same
project guidance. Keep personal preferences and machine-specific notes separate.
Each line names a check that fails, points to a skill or doc, or says when it
retires; a change that adds lines here removes or merges as many.

## Working copy

The main checkout stays on dev and holds no work in progress. Several sessions
share it, and an Agent Run's worktree starts from its uncommitted changes unless
its rule sets `worktreeBase: "head"` or its request sets `base: "head"`.
Use `baseRef` to start clean at a named branch, tag or commit.
Make changes in your own worktree (`git worktree add <path> -b <branch> dev`,
then `node scripts/worktree-setup.mjs <path>`), commit there, and bring validated
commits to dev from the main checkout with `git cherry-pick` or `git merge --ff-only`.

## Working practices

- Scale: one user, two or three machines, one data.db. Offer "keep as is" or
  the smallest change first. A new mechanism, setting or option names the risk
  it removes at this scale and when it would be worth adding, or stays out.
  Check usage (data.db counts, logs) before extending a feature.
- Reuse first: before new UI or a new mechanism, find the existing one
  (`DESIGN.md`, `frontend/src/components/ui`, ComposerShell, `shared/src`,
  `runtime/src/core`) and name it in the plan. Extend it when both share the
  invariant, lifecycle and failure handling; never join look-alikes with a mode
  flag. A bug fix covers its whole class (`agent-skills/fix-the-class/SKILL.md`).
- Evidence: claims about cause or completion cite a file:line, command output,
  log line or commit. Report which checks passed, failed or were incomplete,
  and where a fix was verified (build; mock or real backend; local or remote;
  Chromium or iPhone), or write "passed in X, not verified in Y".
- Decisions: the user's decisions are the `已定（owner <date>）` lines in
  `docs/design/ux-guidelines.md` and those in Michi Memory. Check them before
  implementing, compare the result with the approved mock or spec, and when a
  new design conflicts with one, say so and ask instead of overriding it.
- Scope: one kind of change per commit; structure and behavior in separate
  commits. Stage only this task's files; leave other sessions' uncommitted
  files alone. A yes covers only what the question named. Before ending, list
  each branch, worktree and mock you created as merged to local dev, waiting
  for the user, or discarded.

## Commands

Install with `npm install` from the root. The npm workspaces are `frontend/`,
`backend/`, `shared/`, `review/` (`michi-review`, the review engine) and
`runtime/` (`michi-runtime`, the agent runtime layer; the repo uses its
TypeScript source unbuilt, and its `build` and `pack:check` scripts serve only
the published package), plus the Electron wrapper in `electron/`. Node.js 22.19+ is required (`engines.node` in
package.json): the backend uses built-in SQLite, and the Pi packages need 22.19.

- `npm run dev`: builds shared code, then starts the backend esbuild watcher
  and Vite frontend. Default ports are backend 3000 and frontend 3001.
- `npm run backend:dev` / `npm run frontend:dev`: starts one side after building
  shared code. Backend development defaults MICHI_DATA_DIR, and MICHI_CONFIG_DIR
  unless set, to ~/.michi-dev; use an isolated directory for disposable data.
- `npm run build`: builds frontend with Vite, then backend with TypeScript
  checking and esbuild. Workspace build scripts build shared code first.
- `npm start`: runs the bundled backend with --experimental-sqlite. It also
  serves frontend/build when present.
- `npm run typecheck -w frontend`: builds shared code and checks frontend
  TypeScript including tests. It reuses the same worktree-local cache as
  `tsc --noEmit` in `frontend/`. Vite build does not perform this check.
  `npm run lint -w frontend` runs ESLint.
- `npm test -w frontend`: runs the full isolated Vitest suite (Node logic tests
  plus jsdom component/browser tests). Shared imports resolve to source, so
  frontend test/watch commands do not need `shared:build`; builds, typechecks,
  backend tests and E2E still do.
  Filter with `npm test -w frontend -- src/state/chatStreamRunner.test.ts`.
- `npm test -w backend`: builds shared code, runs `typecheck:tests`, then
  node --test through transpile-only ts-node on backend/test/*.test.ts, with a
  per-test timeout.
- `npm run test:file -w backend -- test/<name>.test.ts`: runs explicit backend
  test files up to four at a time through transpile-only ts-node. It needs
  current shared build output. `npm run typecheck:tests -w backend` builds
  shared and runs the incremental type check covering both backend src and
  test files. For a standalone `test:file` run, use `npm run shared:build`
  first if that output is missing or stale.
- `npm test -w michi-runtime`: builds shared code and runs node --test
  through ts-node on runtime/test/*.test.ts: the tests that need only the
  package, adapter tests included. Tests that use Michi's host, backend code
  or crew-app packaging stay in backend/test: crewLauncher and
  crewLauncherStdio exercise the Crew App as Michi installs it (crew-app/ and
  backend/dist), and crewLauncherStdio also needs backend's express.
  `npm run test:runtime` runs it plus the runtime boundary ratchet
  (backend/test/runtimeBoundary.test.ts).
  `npm run typecheck -w michi-runtime` builds shared code, then checks src
  and tests.
- `npm test -w michi-review` (`npm run test:review`): builds shared code and runs node --test
  through ts-node on review/test/*.test.ts, the review engine package (`michi-review`: review service reads
  and Send's write client, local git sources, Michi's read of a change; README in review/). Michi is its
  host (backend/src/services/review/host.ts); tests that need Michi's database, routes or server stay in
  backend/test. `npm run typecheck -w michi-review` checks src and tests.
- `npm test -w michi-shared`: runs node --test through ts-node on
  shared/test/*.test.ts against shared source; no shared:build needed. Parity
  and integration tests of shared code stay with their consumers.
- `npm run preflight`: fails if `workspace` resolves outside this checkout or
  NODE_ENV=production; warns when installs differ from package-lock.json.
- `node scripts/worktree-setup.mjs <worktree>`: links a worktree's node_modules
  to the main checkout's; never install there. Tests: `npm run test:worktree`.
- `npm run test:e2e`: builds shared code and runs Playwright against the web UI.
  The mock API fixture intercepts backend requests; this suite does not require
  a real backend, SQLite, credentials or an agent CLI. Preserve that isolation.
  Use `npm run test:e2e -- e2e/specs/chat-stream.spec.ts` for a focused spec,
  or `npm run test:e2e:ui` for UI mode. Set E2E_PORT to an unused port to
  isolate a checkout; this disables reuse of an existing server.
- `npm run check`: runs `test:contracts` (builds shared code and the Electron
  main process, then runs the root scripts/*.test.mjs files it lists), the
  shared tests, `check:knip`, `check:deps` and `test:copy`
  (frontend/src/vagueCopy.test.js: UX-CT-02 button names and failure words,
  UX-CT-05 aria-label case; PENDING only shrinks). Every root scripts/*.test.mjs
  belongs in test:contracts or in a narrower test:* script (test:worktree,
  test:dev-port, test:perf and others). check:knip (scripts/knip-baseline.mjs)
  and check:deps (backend/scripts/dependencyRules.cjs: agents/** -> services/db
  or chatHub, routes/** -> services/db, frontend state/** -> components/**)
  compare findings with scripts/knip-baseline.json and
  backend/test/fixtures/dependencyRules/edges.txt. The baselines only shrink:
  new findings fail, and so do entries that no longer occur. After removing
  code, run the script with `--prune`, which drops stale entries and never adds.
  Do not add entries to pass; fix knip.config.ts for a false positive. Only for an
  unavoidable entry, run it with `--accept-new "<reason>"` and put the reason in
  the commit body. `--write` is a deprecated alias of `--prune`.
  scripts/doc-freshness.test.mjs checks living docs' paths, links, npm scripts.
- `npm run check:unused` (scripts/check-unused.mjs): reports unused locals and
  imports through the check-only tsconfig.unused.json of backend, runtime,
  shared and electron (noUnusedLocals, noFallthroughCasesInSwitch), then
  frontend's own check:unused. Builds never read those files; do not move the
  flags into a tsconfig a build reads. Report-only: `npm run check` does not run it yet.

predev and preelectron:dev run scripts/kill-stale-dev.mjs. Development launchers
and packaging are not side-effect-free test commands.

## Testing workflow

Default to the smallest validation set that covers this task's changed behavior
and affected consumers. Before running checks, briefly state the selected checks
and the risks they cover. Once those checks pass and no concrete risk remains
unresolved, stop validation. Explain the additional risk before expanding the
scope; "just in case", preparing a commit, or a routine local merge is not a reason
to add or repeat full suites. Honor explicitly requested validation and the
full-suite criteria below.

Run commands from the repository root. Paths after `-w frontend --` are relative
to `frontend/`, not the repository root. `npm exec -w backend` runs in `backend/`.

Choose validation by the behavior and dependencies affected:

- Documentation-only changes: review commands, links and the diff; no builds or
  runtime tests. For small copy/style changes, run relevant existing tests or a
  focused visual check. Add tests when they protect meaningful behavior.
- Local frontend/backend changes: run the affected test files and nearby behavior
  tests. For TypeScript changes, run the affected workspace's typecheck once after
  the final relevant edits.
- Streaming, queues, cancellation, hydration or persistence changes: cover the
  affected transitions and failure paths; add the relevant isolated E2E spec when
  browser interaction is involved. Trace protocol changes across both workspaces.
- Broad refactors, shared infrastructure or dependency/test configuration changes,
  release preparation, or unresolved cross-module risks: run the affected full
  suites. A shared module's consumers determine the scope; a small diff alone does
  not establish low risk.
- Merging an already validated branch: inspect the merge result and test conflict
  resolutions and interactions with newer changes. Repeat passed checks only when
  the resulting code, environment or evidence gives a reason to do so. A routine
  local merge does not require another full suite.
- Merging into dev makes a release candidate: only the user pushes dev, and a
  push triggers the remote install. Finish validation before merging, not after.

During edits, use explicit test files, `test:related` with this task's source files,
or a focused watch loop. When several independent test files are already selected,
pass them together in one invocation per workspace so the runner can schedule them
concurrently. In a shared dirty checkout, prefer these over
`test:changed`, which can include unrelated work. Include affected dependencies
and consumers when selecting tests; file ownership alone does not define impact.
`test:related` and `test:changed` print the selected files and fail when there are
none. In a symlinked worktree, where related selection has come back empty, list
the test files explicitly.
Reuse passing results unless later code, dependency, configuration or environment
changes could invalidate them. Run builds when needed to validate bundling,
resource paths, packaging or generated artifacts; do not automatically append a
build to successful tests and typechecking.

The commands below are alternatives chosen by scope, not a checklist to run in
sequence.

```bash
# During edits: choose explicit files, related tests, or a warm watch loop.
npm test -w frontend -- src/components/terminal/MessageBlock.test.tsx src/components/terminal/AgentLineBlocks.test.tsx
npm run test:related -w frontend -- src/components/ui/DrawerShell.tsx
npm run test:watch -w frontend -- src/state/chatStreamRunner.test.ts

# Use changed-test selection when the checkout's changes match the task scope.
npm run test:changed -w frontend

# Select an environment when appropriate.
npm run test:node -w frontend
npm run test:dom -w frontend

# test:file's isolateUserDirs preload keeps tests out of ~/.michi (data.db, config, logs).
npm run typecheck:tests -w backend
npm run test:file -w backend -- test/pagesRepository.test.ts test/pageDatabaseWrites.test.ts
```

- `test:changed` includes staged, unstaged and untracked changes. Common modules
  may select most tests. For committed branch changes, use an appropriate comparison
  ref (for example `npm test -w frontend -- --changed=dev --passWithNoTests=false`
  on a feature branch; test:changed rejects a second --changed) or explicit test
  files. Check what was selected; zero tests is not
  validation. Dependency selection can miss indirect/runtime relationships.
- Keep file isolation enabled. Frontend Vitest has a worker cap of four; use
  `npm test -w frontend -- --maxWorkers=2` to reduce load. Backend Node tests use
  `--test-concurrency`, not Vitest's `--maxWorkers`. For focused browser checks on
  a busy machine, use an unused E2E_PORT and Playwright `--workers=4`.
- Avoid concurrent full suites across checkouts on the same machine. On resource
  exhaustion, hangs or timeouts, inspect the failing test/worker before rerunning;
  stop only processes started for the current task. Lower concurrency or rerun
  the affected file when appropriate, rather than launching another full suite.
- Do not pipe test output through `tail`: it hides progress and can mask failure.
  A successful focused rerun does not make an earlier failed full run a
  full-suite pass.
- A new regression test counts once it has failed with the fix reverted; the
  commit body says how.
- `frontend/vitest.config.mts` owns Node globs and DOM exceptions. Some `.ts`
  files render hooks or use window-backed storage; keep those in the DOM project.
- On Linux, Codex Agent Runs that write run commands behind Codex's network
  proxy with a loopback of their own (CODEX_NETWORK_PROXY_ACTIVE).
  scripts/loopbackNoProxy.cjs, loaded by the backend and runtime test preloads,
  frontend/vitest.config.mts and e2e/playwright.config.ts, sends tests' loopback
  requests direct; a new test entry point that starts local servers loads it too.
- Golden write switches (e.g. MICHI_UPDATE_MCP_GOLDEN=1) take effect only with
  MICHI_GOLDEN_WRITE_CONFIRM=1; the test preloads drop inherited ones otherwise.
- Cleanup branches: `npm run test:integrity -- dev` reports added
  .only/.skip/.todo/fixme, raised timeouts, new retries, golden or snapshot
  edits (approve with a `Golden-Change: approved <reason>` commit line) and new
  baseline entries, and lists changed test files; `--strict` exits 1.
  Only a new test may skip on a platform or env condition.
- Use stable array/Set/Map props in hook tests and fake timers for long waits.
  The DOM setup fails fast on React effect loops; fix the loop, not the guard.

## Backend and streaming

- backend/src/server.ts opens databases, configures auth/CORS and routes, and
  registers enabled factories from backend/src/agents/runtimeFactories.ts.
  Do not assume CORS is globally open.
- Runtime adapters live in runtime/src/adapters/ (package michi-runtime);
  Pi stays in backend/src/agents/pi/. Kiro uses kiro-cli over ACP, Pi uses
  provider APIs in-process, Claude uses the pinned Agent SDK with the installed
  Claude CLI, and Codex uses app-server JSON-RPC. Crew reuses AcpAgentRuntime with a
  bundled ACP adapter connected to the official Kiro Crew Gateway; its preset
  (createCrewRuntime) pins the v2 engine independently of MICHI_KIRO_ENGINE.
  Preserve Crew's own capabilities and approval/setup requirements; see
  runtime/src/adapters/crew/README.md and runtime/src/adapters/crew/crewRuntime.ts.
  The public Antigravity factory keeps its existing backend adapter. The
  runtime package also provides a separate `createAntigravityRuntime` preset
  for `agy acp`; it is not the registered public backend adapter.
  CLI requirements depend on the selected runtime.
- Give agent processes agentSpawnEnv() (backend/src/agents/agentSpawnEnv.ts; cloud mode: cloudSubprocessEnv()), not process.env.
- backend/src/agents/chatHub.ts owns durable turns and subscriber replay;
  sessionRegistry.ts tracks live sessions. services/chatManager.ts is a binding
  helper (primary-agent bindings, parent-session restore, idle and maintenance
  session release), not the owner of a global ACP pool.
  Kiro pooling lives under runtime/src/adapters/kiro/, including
  runtime/src/adapters/kiro/acpClient.ts, which extends the generic ACP client
  core in runtime/src/adapters/acp/.
- shared/src/ owns shared protocol types and turn projection. Transport uses
  SSE payloads via fetchStream/ReadableStream, multiplexed over one WebSocket per
  gateway/window after capability negotiation. Old gateways fall back to HTTP
  SSE. Keep persistent feeds off native fetch/EventSource on upgraded gateways.
  backend/src/services/streamTransport.ts reuses guarded HTTP routes; preserve
  its one-use tickets, route allowlist, cancellation and resource bounds.
  `npm run test:stream-transport` tests concurrent streams alongside ordinary
  requests in isolated Chromium without SQLite, real agents or user data.
- For event changes, trace the affected runtime adapter, normalized types in
  runtime/src/contract/events.ts, backend/src/routes/chatStreamEvents.ts,
  shared/frontend event schemas, frontend/src/services/api/stream.ts and api.ts,
  frontend/src/state/chatStreamRunner.ts, and relevant reducers/projection.
  Update affected tests and SSE mocks. Do not assume chatStore handles every hop.
- Explicit cancellation and renderer disconnection are different. A disconnected
  renderer can leave a durable turn running for reconnection. Use res.on("close"),
  not req.on("close"), for SSE subscriber cleanup; do not cancel every disconnected
  turn. Intentional cancellation is not a user-facing error.
- Visible response completion, durable turn completion and runtime cleanup are
  separate boundaries. A completed visible answer can leave runtime ownership
  active; preserve both chatHub.isActive() and isOwnerTurnActive() guards.
  Only a confirmed HTTP 409 with code `turn_active` permits silent retry of the
  same serialized request and turn ID. Keep normal cleanup invisible; do not show
  receipt/withdrawal/wait notices or ask the user to retry or create a branch.
  Do not resend a message after ambiguous network failures or other conflicts;
  reconnecting to an existing durable turn is a separate recovery path.
  Cancelling a send rejected as busy must not cancel the previous turn. Late
  events from an older turn must not consume a newer turn's queue, invalidate its
  session binding or overwrite its foreground state.
- Branch on status and error codes, never on error.message, statusDetail or
  titles; a new turn error code goes into TURN_ERROR_CODES (`shared/src/turnErrors.ts`).
- Preserve turn/assistant IDs and sequence watermarks across live streams,
  replay and hydration.
- Kiro MCP HTTP entries require headers: [] even when empty; see
  runtime/src/adapters/kiro/kiroProtocol.ts. Preserve ACP queue draining and
  previous in-flight prompt handling so cancelled chunks cannot leak into
  the next prompt.
- Runtime package boundary: `backend/test/runtimeBoundary.test.ts` and
  `npm run build` ratchet imports from runtime-layer files into app code,
  `process.env` reads in those files, and runtime-id literal comparisons outside
  adapter directories. Do not add new entries; inject the dependency through a
  runtime port or option instead. If an entry is unavoidable, run
  `node backend/scripts/runtimeBoundary.cjs --accept-new "<reason>"` and put the
  reason in the commit body. Entries that no longer occur fail the test and the
  script's check, never the build (every remote install runs it); drop them with
  `--prune`.

## Persistence and frontend

- SQLite data.db is the durable source of truth for workspaces, messages, turns,
  runtime bindings, artifacts and related state. See backend/src/services/dbRepository.ts
  and backend/src/db/migrations/.
- After adding a migration, regenerate the schema snapshot with `MICHI_UPDATE_SCHEMA_GOLDEN=1 MICHI_GOLDEN_WRITE_CONFIRM=1 npm run test:file -w backend -- test/schemaSnapshot.test.ts`; its diff must contain only that migration's objects.
- frontend/src/state/workspacePersistence.ts handles backend hydration and
  persistence; chatHydration.ts maps stored data. Preserve the hydration barrier:
  an unavailable backend is not an empty workspace that may overwrite saved data.
- LocalStorage supports legacy migration/cache/fallback and small scoped UI state,
  not authoritative chat storage. Successful backend hydration clears the durable
  localStorage mirror. Do not restore unconditional whole-state localStorage writes
  or assume all runtime sessions are lost on reload.
- Recovery uses persisted runtime bindings where supported and history-based
  reconstruction otherwise. Preserve owner/workspace isolation in persistence,
  resume, search, export and runtime lookups.
- The live UI is a page-routed terminal shell.
  frontend/src/components/terminal/TerminalShell.tsx owns shell routing and
  keyboard handling; frontend/src/components/terminal/pages/Dashboard.tsx
  displays resizable panes, and pages/Map.tsx in the same directory is graph
  navigation, not a replacement editor. Preserve the pane-oriented workflow.
- TPane.tsx composes chat rendering and its composer. The chat composers share
  frontend/src/components/terminal/ComposerShell.tsx and the TipTap editor
  frontend/src/components/MentionEditor.tsx: TPane (the Companion panel's
  CompanionChatTab.tsx embeds one), ManageComposer.tsx (Home, Digest,
  WorkspaceManage) and NewChatSheet.tsx.
- frontend/src/state/chatStore.tsx coordinates domain reducers and helpers.
  nodesRef updates synchronously with dispatch so node creation followed immediately
  by sending works before the next React render; do not move this into an effect.
- A workspace is a forest. Use activeTreeRootNodeId(project) and findTreeIdForNode,
  not project.chatIds[0], for tree ownership. Preserve archive read-only behavior
  and cross-tree validation. Tree traversal must not cascade deletion across
  merge/link or digest-source relationships.
- frontend/src/state/paneState.ts keys pane state by workspace and tree, with an
  explicit workspace slot. Open/focused pane maps and pane items use sessionStorage.
  Do not collapse keys to workspace-only or describe this state as never persisted.
  Background stream events must not steal focus or switch the active tree.
- Reusable material uses artifacts and mention resolution. Take budgets from
  frontend/src/state/contextBudget.ts, not older constants.
- Use theme tokens from frontend/src/index.css and Tailwind's @theme mapping
  (bg-app, bg-surface, text-fg, border-line, etc.), not hardcoded surface/text hex
  colors. Workspace badge palette colors are an intentional decorative exception.
- Frontend design rules are binding for UI work: DESIGN.md (core rules and a
  self-check list) and docs/design/ (tokens, motion, transitions, states, with
  sources). Read them before changing UI.

## Electron and production

- `npm run electron:dev` uses scripts/electron-dev.mjs to build shared code,
  start backend/Vite and launch Electron. It selects an available renderer port
  unless MICHI_RENDERER_PORT is set and passes MICHI_RENDERER_URL to the shell.
- `npm run electron:build` builds frontend/backend/main, rebuilds native modules,
  and invokes electron-builder. On macOS the default is an unsigned arm64 DMG
  in dist-electron/; Windows defaults to x64.
  **On macOS its npm postbuild hook quits Michi and replaces ~/Applications/michi.app.**
  Do not use it as routine verification unless installation/replacement is requested.
- scripts/electron-build.mjs sets VITE_API_URL=/api. Production normally forks
  the bundled backend, waits for health, and loads its HTTP-served UI.
  electron/main.ts retains a file:// fallback when no backend port exists;
  that is not the normal production topology.
- frontend/vite.config.mts sets base: './' and outDir: 'build'. Frontend env vars
  use VITE_*. frontend/tsconfig.json includes tests and Vitest globals.
- electron/preload.ts exposes folder/file, notification and other native operations.
  Feature-detect via frontend/src/lib/electronBridge.ts; it is absent in browsers.
- Root package.json owns packaging. Frontend assets, bundled backend and compiled
  Electron main/preload ship together. Do not mirror bundled backend dependencies
  into root dependencies as a packaging allowlist. Native Electron modules such
  as node-pty require the existing rebuild/unpack setup.
- Scripts that launch Electron clear NODE_OPTIONS, because flags Node accepts in
  a shell may be rejected by Electron: scripts/electron-dev-wait.mjs,
  run-electron-smoke.mjs, pages-electron-sandbox-acceptance.mjs and
  bench-startup.sh. A new launcher must do the same.

## Docs

README.md describes current architecture, runtime setup, persistence and packaging.
The removed canvas is on archive/canvas-view-2026-04-29, not in the live frontend.
Read historical documents only when relevant to the task.
Removed, do not restore: the React Flow canvas (last present in 3a2fcb33^),
CRA/Jest/react-scripts (b2460bcc), and Project.contexts state with the
save_context tool (04cebeb1); artifacts still use the legacy `contexts` table
and wire key and AgentToolBridge.saveContext.
