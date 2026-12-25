# AGENTS.md

Guidance for Michi that no check can carry. Where this file and the code
disagree, the code wins. Commands are the scripts in each package.json.
A rule that can fail belongs in a test or lint rule, not here
(`scripts/agent-rules-*.test.mjs`, `scripts/testGuards.cjs`,
`frontend/eslint.config.mjs`, `frontend/src/designScans.*.test.js`);
`scripts/doc-freshness.test.mjs` caps this file's length.

## Working copy

- The main checkout stays on dev and holds no work in progress. Other sessions
  share it: leave their uncommitted files alone.
- Work in your own worktree: `git worktree add <path> -b <branch> dev`, then
  `node scripts/worktree-setup.mjs <path>`. Never `npm install` there. Commit
  there, except as an Agent Run, whose Git is Michi's; validated commits reach
  dev from the main checkout by `git cherry-pick` or `git merge --ff-only`.
- Merging into dev makes a release candidate and only the user pushes dev:
  finish validation before merging.

## Working practices

- Scale: one user, two or three machines, one data.db. Offer "keep as is" or
  the smallest change first. A new mechanism, setting or option names the risk
  it removes at this scale and when it would be worth adding, or stays out.
  Check usage (data.db counts, logs) before extending a feature.
- Reuse first: before new UI or a new mechanism, find the existing one
  (`frontend/src/components/ui`, ComposerShell, `shared/src`,
  `runtime/src/core`) and name it in the plan. Extend it when both share the
  invariant, lifecycle and failure handling; never join look-alikes with a
  mode flag. A bug fix covers its whole class.
- Evidence: claims about cause or completion cite a file:line, command output,
  log line or commit. Report which checks passed, failed or were incomplete,
  and where a fix was verified, or write "passed in X, not verified in Y".
- Decisions: the owner's decisions are the `已定（owner <date>）` lines in
  `docs/design/ux-guidelines.md` and those in Michi Memory. Check them before
  implementing, compare the result with the approved mock or spec, and when a
  new design conflicts with one, say so and ask instead of overriding it.
- Scope: one kind of change per commit; structure and behavior in separate
  commits. Stage only this task's files. A yes covers only what the question
  named. Before ending, list each branch, worktree and mock you created as
  merged to local dev, waiting for the user, or discarded.

## Validation

- Run the smallest set of checks that covers the changed behavior and its
  consumers. Say which checks and which risks first; stop when they pass.
  Name the added risk before widening; a commit or a routine merge is not one.
  Reuse passing results until a later change could invalidate them.
- Full suites only for broad refactors, shared infrastructure, dependency or
  test configuration, release preparation, or an open cross-module risk. A
  shared module's consumers set the scope, not the size of the diff.
- Streaming, queues, cancellation, hydration, persistence: cover the
  transitions and the failure paths, plus the isolated E2E spec when the
  browser is involved.
- CSS selectors, hover or pointer state: `frontend/src/designScans.css.test.js`
  plus `e2e/specs/hover-restyle-budget.spec.ts`.
- Run from the repository root; paths after `-w frontend --` are relative to
  `frontend/`. Pass independent test files in one invocation per workspace. In
  a shared dirty checkout name files instead of using `test:changed`. Zero
  selected tests is not validation.
- One full suite at a time on this machine. On a hang or timeout inspect the
  failing test first, stop only your own processes, then lower concurrency or
  rerun that file. Do not pipe test output through `tail`. A focused rerun
  does not turn a failed full run into a pass.
- A new regression test counts once it has failed with the fix reverted; the
  commit body says how.
- Do not add a baseline or golden entry to make a check pass. For an
  unavoidable one, the script's `--accept-new "<reason>"` or a
  `Golden-Change: approved <reason>` commit line carries the reason.
- Dev launchers and packaging are not test commands. `npm run electron:build`
  replaces the installed macOS app; run it only when asked to install.
- Screenshots: wait for content, layout and animations to settle, and for
  `document.fonts.ready` when fonts matter. For flicker, streaming, long-press
  and motion keep the observation window and frame cadence.

## Backend and streaming

- A renderer disconnect is not a cancel: the durable turn keeps running for
  reconnection, and only an explicit cancel stops it. An intentional cancel is
  not a user-facing error.
- Visible response completion, durable turn completion and runtime cleanup are
  separate boundaries. A completed visible answer can leave runtime ownership
  active: ask `chatHub.holdsSession()` or `isBusy()`, not `isActive()` alone.
- Keep normal cleanup invisible: no receipt, withdrawal or wait notices, and
  no request to retry or branch.
- Late events from an older turn must not consume a newer turn's queue,
  invalidate its session binding or overwrite its foreground state.
- Preserve turn and assistant IDs and sequence watermarks across live streams,
  replay and hydration.
- An event change touches every hop: the runtime adapter,
  `runtime/src/contract/events.ts`, `backend/src/routes/chatStreamEvents.ts`,
  the shared and frontend event schemas, `frontend/src/services/api/stream.ts`,
  `frontend/src/state/chatStreamRunner.ts`, the reducers and the SSE mocks.
- Crew keeps its own capabilities, approvals and setup gate.

## Persistence and frontend

- Preserve owner and workspace isolation in persistence, resume, search,
  export and runtime lookups.
- Preserve archive read-only behavior and cross-tree validation. Deleting a
  tree must not cascade across merge/link or digest-source relationships.
- When a mentioned chat or page notes go inline: `frontend/src/state/contextBudget.ts`.
