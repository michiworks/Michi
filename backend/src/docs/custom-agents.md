# Custom Agents, Runs and watches (experimental)

Applies to: backends with Settings › Experimental › Agent Runs turned on. Disabled by default. Source checked: 2026-11-25 against the feature gate, Run UI and recovery code. This is a source-reviewed experimental guide, not a new live-provider certification.

## Is there an Agents page?

No. Michi has no page for creating or editing Custom Agent definitions; the Agent Library was removed on 2026-11-25. Definitions saved before then stay on their backend: a new chat's agent switcher still offers the enabled ones, and `spawn_agent` can still name one by `agentId`. To shape the workers a chat starts, use **Settings › Delegation** (task classes and runtime profiles), or let the agent pass an ephemeral definition for one Run.

Agent Runs are off until you turn on **Settings › Experimental › Agent Runs**. While off, definitions, delegation policies, Runs and the Agent Run tools are unavailable to chats on every runtime; existing definitions and Run history stay in the database. The switch is a server pref of the backend you are connected to (local and remote backends are separate) and takes effect without a restart. Turning it off starts no new Runs; Runs already going finish, or you can cancel them from their pane. Old `customAgents.enabled` config values and the former `MICHI_CUSTOM_AGENTS` variable are ignored.

## Can I turn delegation off without deleting the policy?

Yes. **Settings › Delegation › Delegate tasks** turns the selected scope's policy (your defaults, a workspace or a chat) off and on, and saves at once. While it is off the routes are kept, but the policy applies as none: agents are not told the routes, built-in subagents are allowed, and headless Runs and branch chats cannot use its task classes. An off policy still stands in for the scopes above it, so a chat whose own policy is off does not delegate under its workspace's. Turning off a policy a scope only follows saves an off copy at that scope; delete that copy to follow the other scope again. Confirming an agent's proposal for a scope turns its policy back on.

## Branch, subagent, definition or Run?

| Object | Purpose | State/authority |
| --- | --- | --- |
| Conversation branch | Another conversational direction | Michi tree context; no automatic file isolation |
| Runtime-native subagent | Child work managed by the selected engine | Visibility/control depends on runtime integration |
| Custom Agent definition | Reusable instructions, profile, context/capability and permission limits | Workspace/global scope on its backend |
| Agent Run | One durable execution using a definition snapshot or ephemeral configuration | Own attempts, interactions, results and effective policy |
| Run watch | Follow selected Runs for a completion condition | Application completion subscription; not a Crew cron job |

Definitions describe method and allowed capabilities. A Run supplies a concrete task. Editing a definition does not rewrite a running Run's saved snapshot.

`spawn_agent {surface: "thread"}` opens branch chats. `spawn_branches` is the deprecated name. Use `send_to_thread` to message a branch and `check_agent` or `wait_agent` to follow its Run. `send_agent_input`, `watch_agent_runs`, `update_agent_watch` and `cancel_agent` return `accepted: false` with `unsupported.code` set to `unsupported_for_thread_runs` for a thread Run. Open the chat to stop its turn.

## Permissions and environments

Research allows read, search, browse and Artifact write and denies the rest. Build allows every category except external action and spawn agent, which ask; by default a write-capable Run gets its own Git worktree. Without a Git repository it writes in the workspace folder itself, one such Run per folder at a time, and it is never let into credential stores (such as `~/.ssh` and `~/.aws`) or Michi's own data (`~/.michi`). Custom lets you choose allow, ask or deny for each category (read, search, browse, artifact write, filesystem write, shell exec, external action, spawn agent); unset categories are denied.

A definition is a ceiling: parent restrictions can reduce it. Ordinary chat Trust does not bypass a Run's independent effective policy or capability allowlist. Execution environment and tool policy are distinct; inspect the Run's environment before relying on file isolation.

Limits include delegation depth, concurrent Runs, wall time and attempts. Increasing a number does not provide an unavailable model, tool, credential or native capability.

## Run, inspect and respond

Ask the parent agent to delegate a specific task with the context the worker needs. Open **Background work** at the top right of the conversation to see Run names and live status. Select a Run to inspect its activity or answer a task question. Its line in the conversation opens the same detail.

| State | What to inspect |
| --- | --- |
| Queued / preparing | Capacity, environment preparation and selected capabilities |
| Running | Timeline, current attempt and tool output |
| Waiting | Approval, user-input or recovery reason |
| Recovering | Classified error and attempt/fallback information |
| Completed | Result bundle, changed files and unresolved issues |
| Failed / cancelled | Last error and actual effects before repeating |

The status chip says these in a word: what a waiting Run needs (Needs you, Needs permission, Needs context, or Waiting on parent), Done for a completed Run and Stopped for a cancelled one.

Queue input sends additional guidance without cancelling active work. Stop & redirect requests interruption and redirects according to the Run's action path. Stop Run asks the Run to stop. Enter alone never stops active work. A delegated Run refuses tools that need additional permission immediately. Open **Background work** to see the denied operation and its reason. A Run that asks a task question still shows **Needs you**.

## Retry, fallback and completion

Configured fallback profiles are considered after classified failures and within attempt limits. Recovery may wait when a side effect cannot be safely replayed. Do not force repeated external actions just because an attempt failed.

Watches notify or wake a parent when their condition is met: all, any or a quorum of the watched Runs finished (a failed or cancelled Run settles all/quorum early), or a deadline timestamp has passed. A deadline is checked only when an Agent Run changes, a wait runs, or the backend starts; there is no timer. Wake needs a parent target; a parent chat that has meanwhile been archived or put in the trash, or whose workspace has, is not woken. A watch is a one-shot subscription over Runs, not recurring or time-based scheduling, and it does not subscribe to native Crew background jobs.

Durable records survive a UI disconnect. Backend restart may trigger recovery, which is not a promise of uninterrupted execution or exactly-once external actions. Inspect attempts and resources after recovery.

## Use the result

Terminal Runs expose Continue as Branch with task/result/transcript selection. If the original parent is unavailable, the UI can offer Continue as new thread. This imports conversation material; it does not merge code changes.

A completed delegated worktree Run with changes gives its parent a Git commit for review through `check_agent`, `wait_agent` or a completion wake. The commit contains the Run’s edits relative to its starting snapshot. The parent reviews the diff, validates it and incorporates it using the project’s Git workflow. A read-only Run returns its findings directly. The result also records any permission refusal. The Run can ask you for a task decision.

Retention is indefinite unless a bounded default is selected. Back up needed Run records and actual worktree files separately. See `data-and-backups`.

Related documents: `permissions`, `common-workflows`, `runtime-capabilities`, `sessions-and-recovery`, `data-and-backups`.
