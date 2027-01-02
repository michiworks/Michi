# Custom Agents, Runs and watches (experimental)

Applies to: backends with Settings › Agents › Use agents turned on. Disabled by default. Source checked: 2026-12-13 against the feature gate, Agents settings, Run UI, retention and recovery code. This is a source-reviewed experimental guide, not a new live-provider certification.

## Can I create an agent in Settings?

No. **Settings › Agents** decides whether chats use agents and where each kind of task goes; no page creates or edits Custom Agent definitions. Ask a chat instead: `edit_custom_agent` lists, creates, updates, enables, disables and deletes them, each change on a card you approve. It refuses a change that would let the definition's Runs write files, run shell commands or take external actions without asking; those can be set to ask or deny. Saved definitions stay on their backend: a new chat's agent switcher offers the enabled ones, and `spawn_agent` can name one by `agentId`. To shape the workers a chat starts, use the routes in **Settings › Agents**, or let the agent pass an ephemeral definition for one Run.

Agent Runs and workflows are off until you turn on **Settings › Agents › Use agents**. While off, definitions, delegation policies, Runs and the Agent Run tools are unavailable to chats on every runtime, and Settings › Agents shows only its two switches; existing definitions and Run history stay in the database. The switch is a server pref of the backend you are connected to (local and remote backends are separate) and takes effect without a restart. Turning it off starts no new Runs; Runs already going finish. While it is off the backend refuses Run requests, Stop included: to stop a Run, turn Use agents back on and use **Stop** in its Background work detail. Old `customAgents.enabled` config values and the former `MICHI_CUSTOM_AGENTS` variable are ignored.

## Settings › Agents

**Applies to** picks the scope: **Your defaults**, **This workspace** or **This chat**. A scope without its own policy shows the one it follows, with **Customize** (start from a copy) and **Ask agent**. **Routes** lists each route with its runtime, model and access tier and its runs in the last 7 days. **Add route** adds one; a route opens with three steps: **When** (which tasks it takes), **Runs on** (runtime, model, effort and speed, picked in the composer's model picker) and **Access**. Below the routes are **Built-in subagents** (**Allowed**: agents may still use their runtime's own subagents; **Use routes**: Claude Code's own subagents are stopped, and Codex and Kiro are told to use the routes), **Limits** (Agents at once per chat, Time per run, Attempts per run and Tokens per run, each a preset or **No limit**) and **Notes for the agent**. **Create with agent** and **Change with agent** hand the request to a chat's agent; its proposal card saves the policy with **Save rules** or drops it with **Discard**.

From a chat, `propose_delegation_policy` proposes one rule change at a time: `change: {upsert: {taskClass, profile, access, when?, writable?, worktreeBase?}}` or `change: {remove: taskClass}`. Other rules, unused profiles and layer settings stay. A profile is an existing name in the target layer or an inline `{runtimeId, modelId, reasoning?, serviceTier?}`; identical profiles are reused. Use runtime and model ids from `list_ready_models`. Scope defaults to the layer this chat’s policy comes from (workspace when none applies). The result reports inherited rules a narrower layer would hide. The `review` taskClass also routes conversations Today opens to review a CR, so “from now on use model X for reviews” means upserting `review`. Built-in subagent mode and limits are Settings-only; to remove the last rule, turn delegation off there. End the turn after proposing so the user can confirm the card.

In Ask, a headless `spawn_agent` call that the chat's confirmed policy settles (a task-class route, or a profile with that route's access) starts without a card of its own. A scheduled job's turn delegates only as **Settings › Scheduled jobs › Agents in scheduled runs** allows (**Off** by default; see `common-workflows`).

## Can I turn delegation off without deleting the policy?

For one workspace or chat, yes: pick it under **Applies to** in Settings › Agents and turn off **Use these routes**; it saves at once. For everything, turn off **Use agents**. (Your defaults show **Use these routes** only when they were turned off before 2027-01-02, to turn them on again.) While it is off the routes are kept, but the policy applies as none: agents are not told the routes, built-in subagents are allowed, and headless Runs and branch chats cannot use its task classes. An off policy still stands in for the scopes above it, so a chat whose own policy is off does not delegate under its workspace's. Turning off a policy a scope only follows saves an off copy at that scope; delete that copy to follow the other scope again. A rule proposal preserves whether the target layer is on or off; turn it on or off in Settings › Agents.

## Branch, subagent, definition or Run?

| Object | Purpose | State/authority |
| --- | --- | --- |
| Conversation branch | Another conversational direction | Michi tree context; no automatic file isolation |
| Runtime-native subagent | Child work managed by the selected engine | Visibility/control depends on runtime integration |
| Custom Agent definition | Reusable instructions, profile, context/capability and permission limits | Workspace/global scope on its backend |
| Agent Run | One durable execution using a definition snapshot or ephemeral configuration | Own attempts, interactions, results and effective policy |
| Run watch | Follow selected Runs for a completion condition | Application completion subscription; not a Crew cron job |

Definitions describe method and allowed capabilities. A Run supplies a concrete task. Editing a definition does not rewrite a running Run's saved snapshot.

A `remote:…` `workspaceId` starts the Run on that connected machine once its user allows it, under that machine's own policy (see `remote-backend`). `spawn_agent {surface: "thread"}` opens branch chats: up to five `topics`, each with a title, a prompt and an optional `taskClass` or `profile`. Chats that cannot branch, and Agent Runs, offer only the default `headless`. `spawn_branches` is the deprecated name. `title` (3–6 words) names a headless Run's subagent line or a branch. `baseRef` (a branch, tag or commit) starts a worktree Run clean at that commit; a route's `worktreeBase: "head"` starts at HEAD instead of the checkout's uncommitted state. Use `send_to_thread` to message a branch and `check_agent` or `wait_agent` to follow its Run. `send_agent_input`, `watch_agent_runs`, `update_agent_watch` and `cancel_agent` return `accepted: false` with `unsupported.code` set to `unsupported_for_thread_runs` for a thread Run. Open the chat to stop its turn.

## Permissions and environments

Research allows read, search, browse and Artifact write and denies the rest. Build allows every category except external action and spawn agent, which ask. Custom lets you choose allow, ask or deny for each category (read, search, browse, artifact write, filesystem write, shell exec, external action, spawn agent); unset categories are denied.

A route sets the highest access its Runs may use. Settings › Agents lists the tiers lowest first; `spawn_agent` names them `read`, `worktree`, `folder` and `full`:

- **Read-only** (`read`): reads the workspace folder and changes nothing.
- **Git worktree** (`worktree`): edits a copy, without ignored files, in a Git worktree of its own; its changes come back as a commit to review. Where the workspace is not Git it is greyed with "Needs a Git repository.", and a saved route's Runs stay read-only there.
- **Workspace folder** (`folder`): edits in place, ignored files such as `mocks/` too. Changes land at once.
- **Full access** (`full`): edits in place and may also write your home folder and temp files. Michi's own folders stay read-only.

**Limit to folders** (Git worktree and Workspace folder only), or `writable` in a spawn, narrows writing to the listed folders. With no access named, a Run uses the lowest tier that writes here: a Git worktree, or the workspace folder without Git. A worktree ceiling without Git gives read-only access instead. To write in place in a Git workspace, ask for folder; to write the home or temp folders too, ask for full. Older write, scoped_write and git_worktree values load as Workspace folder and keep the default placement; scoped_write keeps its folders. A Run's detail footer names the tier it ran on; its line in the conversation marks only Workspace folder and Full access, whose changes land at once.

Only one in-place Run may write per folder at a time. Every tier keeps credential stores (such as `~/.ssh` and `~/.aws`) and Michi's own data (`~/.michi`) closed. Sending, pushing, publishing and deleting still ask on every tier. A read-only Run is refused every Michi tool that writes, starts other work or leaves the machine, `send_to_thread` included; it may still search and fetch the web and save Artifacts. A Run can read through your external MCP servers (`external_list_tools`, `external_call_tool`; tools marked read-only run without asking) and run an `aws` command that only reads, with one `--profile` that is in `~/.aws/config` and whose STS identity is an assumed role of that account with ReadOnly in its name; hosted backends allow none. Network access is set apart from the tier; see `permissions`.

A definition is a ceiling: parent restrictions can reduce it. Ordinary chat Trust does not bypass a Run's independent effective policy or capability allowlist. Execution environment and tool policy are distinct; inspect the Run's environment before relying on file isolation.

Limits include delegation depth, Agents at once, time, attempts and tokens per Run. Increasing a number does not provide an unavailable model, tool, credential or native capability.

## Run, inspect and respond

Ask the parent agent to delegate a specific task with the context the worker needs. While Runs work, one card under the reply lists them, each named by its title with what it does now; background commands stand in the same card. Open a row for its latest steps or its result, and **View details** there for the drawer. Once all are done the card gives way to a count in the reply's last line. On the desktop Dashboard each pane's caption also has a badge for that conversation's background work (◆ N while it runs, ⏸ N · Needs you while something waits for you, · 🔒 N when a delegated Run was refused); on a phone, with tabs, and on the Map the top-bar Background work button opens the drawer. The drawer lists **Needs you** first (a question, an approval, a failure or changes to apply, each answered on its card), then **Running**, then what is done behind one line. Click an item for a page of its own: an agent's task, steps, what it does now and its result, or a workflow's stages with their agents; **All** goes back to the list. Its **This chat** / **Whole thread** menu picks what it lists. Runs that a Run, a Compare branch or a workflow step started are indented under it.

| State | What to inspect |
| --- | --- |
| Queued / preparing | Capacity, environment preparation and selected capabilities |
| Running | Timeline, current attempt and tool output |
| Waiting | Approval, user-input or recovery reason |
| Recovering | Classified error and attempt/fallback information |
| Completed | Result bundle, changed files and unresolved issues |
| Failed / cancelled | Last error and actual effects before repeating |

A Run's row gives its state in a word (Queued, Preparing, Running, Waiting, Recovering, Done, Failed or Stopped, with · Restricted after a refused call); a waiting Run's row says what it waits for, such as "Has a question for you", "Asks for context" or "Waiting on the parent agent". Opened, a running Run shows its three newest steps with **N earlier** below them; a waiting one shows its request; an error shows its first 3 lines and a result its first 8, each expandable; **Changes**, **Steps** and **Task** are folds. The footer names the tier, runtime and model and speed, with **Stop** while the Run runs and **Open as chat** while it runs or after it ends. Enter alone never stops active work.

A delegated Run takes a snapshot of the spawning chat's Ask / Trust / YOLO mode, grants and turn restrictions, and refuses at once any tool call that needs another approval: nobody is asked. The Run can try another way; the refused operation and its reason reach the parent in the handoff and show in the drawer under **Restricted**. A task question still goes to the parent agent or to you, and its request shows **Needs you** (or **Waiting on parent**). A Run that does wait for your approval shows the request with **Deny** and **Allow once**.

## Retry, fallback and completion

Configured fallback profiles are considered after classified failures and within attempt limits. Recovery may wait when a side effect cannot be safely replayed. Do not force repeated external actions just because an attempt failed.

Watches notify or wake a parent when their condition is met: all, any or a quorum of the watched Runs finished (a failed or cancelled Run settles all/quorum early), or a deadline timestamp has passed. A deadline is checked only when an Agent Run changes, a wait runs, or the backend starts; there is no timer. Wake needs a parent target; a parent chat that has meanwhile been archived or put in the trash, or whose workspace has, is not woken. A watch is a one-shot subscription over Runs, not recurring or time-based scheduling, and it does not subscribe to native Crew background jobs.

A Run the parent waits for that is still going when the parent's turn ends becomes a wake Run: the parent is woken with its result. Durable records survive a UI disconnect, and a Run left waiting by a backend restart resumes. Backend restart may trigger recovery, which is not a promise of uninterrupted execution or exactly-once external actions. Inspect attempts and resources after recovery.

## Use the result

**Open as chat** opens the Run’s task and activity as a conversation under its original parent, or a new thread when the parent is gone. Opening it again returns to the same conversation. While the Run works, messages and Stop reach that Run. After it ends, the next message continues a normal conversation with its recorded history. The Run still returns its result to its original parent. Opening a chat does not apply its code changes. If the Run’s activity has already expired from storage, the chat shows its task and saved result and says that earlier activity is no longer retained.

A completed delegated worktree Run with changes gives its parent a Git commit for review through `check_agent`, `wait_agent` or a completion wake. The commit contains the Run’s edits relative to its starting snapshot. The parent reviews the diff, validates it and incorporates it using the project’s Git workflow. A read-only Run returns its findings directly. The result also records any permission refusal. The Run can ask you for a task decision.

A worktree Run with no changes gives its worktree back at once. Otherwise its folder stays for a day after the Run ends. Then Michi removes it and keeps the Run's commit, so Changes, Apply and the parent still read the result. A Run with a partial result, or whose folder was edited after its commit was made, keeps its folder.

A delegated Run expires 14 days after it is started unless its definition or `runTtlMs` sets another time. At expiry Michi removes what the Run left behind and archives the Run; its record stays. A worktree Run whose changes were neither applied nor discarded is not archived until they are. Back up needed Run records separately. See `data-and-backups`.

## Script workflows (experimental)

**Settings › Agents › Use agents** also gives chats `list_workflows`, `propose_workflow` and `run_workflow`: a workflow is a script whose steps are Agent Runs and branch chats. A proposed script starts at once unless approval is required. A waiting plan shows numbered steps, a model button for each role, **View script**, **Cancel** and **Start**. **Ask before multi-step work** is off by default; turning it on restores plan approval except for trusted recipes. Turning the switch off starts no new workflows.

**Settings › Skills › Workflows** lists the templates: **Repo** (`.michi/workflows/<name>.js` in the workspace), **Personal** (`workflows/` in the configuration directory, `~/.michi/workflows` by default) and **Built-in** (`review-loop`, `fanout-review`, `triage-then-fix` and `compare`). **Review and trust**, or **Review changes** for a file that changed, shows the script; **Trust this version** trusts it and **Revoke** takes the trust back. Run a template with `/name` in the composer (the / menu labels it **Workflow**), or let an agent run it with `run_workflow`. Scripts, Built-in and Personal templates start directly by default. Untrusted or changed Repo templates wait for Start, including nested Repo templates; dynamic or missing nested names also wait. Every workflow waits in Ask mode, after outside content was read, when the turn was not user initiated, or when a model is unavailable. A recipe run asking for more access, roles or limits than saved also waits. With **Ask before multi-step work** on, only trusted recipes whose nested templates are trusted can start directly.

A step can wait for a CR, a pipeline or a time (**Check now**, **Stop waiting**, and **Refresh Auth** while an expired Auth sign-in pauses it). A run whose steps changed files in worktrees ends with **Apply to this checkout**, **Review diff** and **Discard…**. A finished run of a script that is not a template yet offers **Save as** /name, for **This repo** or **Just me**; saving trusts that version. The run's result wakes the chat that started it, and a step that needs you raises a notification.

Related documents: `permissions`, `common-workflows`, `runtime-capabilities`, `sessions-and-recovery`, `data-and-backups`.
