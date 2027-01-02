# Troubleshoot Michi

Applies to: desktop/web and local/remote backends. Source checked: 2026-12-13. The entries are diagnostic paths, not proof of the cause on your machine. Use actual runtime, backend, timestamp and first failing error.

## Find your symptom

| Symptom / search phrase | Section below | Related reference |
| --- | --- | --- |
| App exits, cannot start, exit 143, port busy, "Michi's backend did not start", "Can’t reach Michi", Terminals need node-pty | Startup: app/backend will not start or exits | `configuration` |
| Runtime unavailable, executable missing, ENOENT, workspace folder does not exist | CLI or authentication fails | `runtimes` |
| Logged in but unauthorized, expired token, 401/403, Auth expired, Codex is not signed in, Kiro sign-in expired | CLI or authentication fails | `configuration` |
| Empty models, model not found, 429, 5xx, Throttled, Usage limit reached, Switched to another model, a red line under a reply | Empty models, provider errors or a failed turn | `runtimes`, `sessions-and-recovery` |
| Stuck, slow, always thinking, no output | Slow, stuck or always thinking | `performance-and-usage` |
| Disconnected, stream 410, 409 turn_active | Stream 410, disconnected chat or busy 409 | `sessions-and-recovery` |
| No approval card, Trust still refused | Ask does not show a card, or Trust is still refused | `permissions` |
| Missing Michi tools, docs tool missing | Missing Michi tools or michi_docs | `crew`, `custom-agents` |
| Wrong folder, file missing, broken attachment | Wrong files, broken attachment or forgotten context | `files-and-artifacts` |
| Forgot a detail, @ did not read everything | Wrong files, broken attachment or forgotten context | `concepts-and-context` |
| Chats disappeared, empty workspace, Couldn’t save changes to a workspace | Missing history or unexpected restore behavior | `data-and-backups` |
| Crew setup required, Sync, command changed | Crew setup, Sync or missing caller identity | `crew` |
| Remote unreachable, machine offline, SSH / token error | Remote backend or SSH cannot connect | `remote-backend` |
| No page creates agents, Run waiting/failed | Agents missing or Run waiting/failed | `custom-agents` |
| Page not updating, Pages upkeep stopped, preference conflict, component mismatch, remote workspace offline in Pages | Pages, maintenance and generated components | `pages-and-components`, `pages-maintenance`, `page-component-design` |

## Startup: app/backend will not start or exits

For standard macOS installation open `~/Applications/michi.app`; the public source installer checkout is normally `~/Michi`. The installed Linux web launcher normally prints port 4649; repository backend development defaults to 3000. Use the actual address, not an assumed port.

When the desktop app's backend exits while starting, the window says **Michi's backend did not start.** with the log folder and the reason the backend recorded (when its database could not be opened or migrated, the same reason is in `startup-error.json` in the data directory and in the backend log), else **It stopped while starting.** A `data.db` older than schema v11 is refused with a message naming the older Michi release to open it with once; a failed pre-migration snapshot (usually a full disk) also stops the start (see `data-and-backups`). If the window loads but the backend does not answer, it shows **Can’t reach Michi** with **Retry** and **Details**; a slow load shows **Still loading…** with **Retry**.

Read the first failing log before a later shutdown. Exit 143/SIGTERM records termination and alone does not identify why. Check whether a parent launcher, application exit, update or dev process requested shutdown. Keep the surrounding timestamps.

For address-in-use errors, identify which process owns the port before deciding to stop it. Do not kill unrelated processes. For source/remote Node errors, check Node.js 22.19+ and missing native/build artifacts. A failed build and a missing agent CLI are separate problems. A terminal pane that says it needs node-pty (in a browser, on a phone or for a remote workspace) means the native module did not build: install Python 3.8 or newer, run `npm run remote:install` in the folder the message names, then restart Michi. On Linux, agent processes run with a higher OOM score than the backend, so under memory pressure the kernel is more likely to end an agent than Michi itself.

Updates, dev launchers and Electron packaging can stop services or replace the app. They are not read-only diagnosis commands. Do not delete databases/credentials, force-update or reinstall as an unexplained first fix.

Success check: the intended backend remains healthy at its printed URL and the app loads its existing data.

## CLI or authentication fails

Confirm which machine/user runs the backend. Desktop PATH can differ from your interactive shell. Check the installed executable/version and configure `KIRO_CLI_BIN`, `CLAUDE_CLI_BIN` or `CODEX_CLI_BIN` when necessary. Crew normally uses its bundled ACP adapter (see `crew`); `MICHI_CREW_ACP_BIN` overrides it. Antigravity is registered only when `MICHI_ENABLE_ANTIGRAVITY=1` or `MICHI_ENABLED_RUNTIMES` lists `antigravity`; it runs `agy acp` from `MICHI_ANTIGRAVITY_BIN` when set, else `agy` on PATH or in `~/.local/bin`. Pi needs no CLI. Michi also adds the usual user install folders (`~/.local/bin`, `~/.toolbox/bin`, `~/.npm-global/bin`, and on macOS/Linux `/usr/local/bin` and `/opt/homebrew/bin`) to agent processes' PATH; see **CLI works in Terminal but not in Michi** in `configuration`. **Workspace folder does not exist or is not accessible** means the workspace's folder moved or is unmounted: select an existing folder for that workspace.

Use the runtime's supported login/configuration mechanism under that backend user. For Pi, check the selected provider, credential source and region. AWS environment credentials take precedence over saved Bedrock choices. Never paste secret values to prove a key exists.

An unavailable runtime is not repaired by Trust/YOLO. A `401` usually concerns authentication; a `403` can concern permissions/governance. Inspect the actual response and endpoint rather than assuming every authorization error is an expired login.

Success check: a small new request using the intended model succeeds under the backend's actual environment.

## Empty models, provider errors or a failed turn

For an empty model list, check runtime availability/authentication and whether backend configuration permits that runtime/provider. Do not invent a model ID to bypass an empty catalog.

For model-not-found or unsupported reasoning, select an advertised accessible model/effort. Installed native versions and account entitlements matter.

A failed turn ends in one line under the reply: what failed and where (for example **Cannot reach <runtime> · auto-retry failed**, **<runtime> is overloaded · this turn**, **Turn interrupted · Michi restarted**), one action (**Resume**, **Retry**, **Check original turn** or **Open plan**), its ▾ for the other ways (**Retry on <model>**, **Switch model…**, **Run again…**, **Test connection**) and **Details** for the raw error. **Test connection** checks the runtime again and reports **Connection to <runtime> not confirmed** when it still fails. The composer's send button stays Send.

For `429`, inspect the provider's rate/capacity/quota error and any retry guidance. Repeated sends can worsen throttling. While Claude retries a request itself, the activity line says so (`Rate limited · retrying 2/10`). A turn that still fails waits quietly, not in red: **Throttled · retrying in 3:42** (after 1, 2, 4, 8 and 16 minutes) or **Usage limit reached · resumes at 14:05**, when Settings › Michi › **Auto-continue your chats** is on or Michi started the conversation; see **When Michi continues a turn by itself** in `sessions-and-recovery`. A warning **Switched to <model> because <model> is not available** means Claude or Kiro moved the turn to its fallback model. For `5xx`, retain the provider request/error information and retry only when it is safe to repeat the operation. A provider failure after tool execution can leave actual file/external changes.

Success check: the same intended operation works without duplicate side effects, and the source of the error is identified.

## Slow, stuck or always thinking

Check whether the model is reasoning, a tool is executing, an approval/question is waiting, input is queued or the view is disconnected. A spinner is insufficient evidence.

Compare a small fresh task at a lower supported reasoning level if appropriate. Long history, repeated instructions, Memory retrieval, tool/network latency and capacity can all contribute. Keep original-task evidence. Moving a long prompt to a system template alone does not guarantee lower latency.

Crew's default template already carries fixed instructions. Crew busy input queues for the next turn; it does not steer the current turn. See `performance-and-usage`.

## Stream 410, disconnected chat or busy 409

Reopen the original chat and restore its backend connection first. Renderer disconnection can leave the durable turn running. A reopened chat replays the reply from memory or from the stream record in `data.db`, kept a day after the turn ends; a stream `410` means neither holds it, and Michi then reads the turn's saved record. It alone does not establish a failed runtime or deleted history.

A confirmed `409` with code `turn_active` means the turn is busy; Michi handles the supported same-request retry. Other conflicts/network failures are not a reason to manually resend copies. Check original task status and effects before continuing. After a restart, an update or expired credentials, the corner notice lists interrupted tasks with **Resume**, which carries a turn on rather than resending it; a turn a restart cut short is also carried on by Michi itself. See **Interrupted tasks notice** in `sessions-and-recovery`.

If activity is unclear, collect adjacent logs and IDs instead of deleting the chat. A visible answer and runtime cleanup are separate boundaries; brief normal cleanup does not require a new branch.

## Ask does not show a card, or Trust is still refused

Confirm effective global/per-chat permissions and that an actual tool request occurred. Read-only operations can be automatic. An upstream allowlist/global YOLO may already approve a request, leaving no pending request for Michi to display.

In Crew, missing sessionApproval is incomplete setup and blocks new turns. Follow `crew`, including enabled App, required consent and approved Stub / Routed command.

A turn your agent sent (for example a follow-up it sent into the chat, or a conversation it started that you have not written in) is started by Michi. In a chat in Ask, a dangerous call there, such as a push, a deploy, a code review comment or an email, asks on a card with only Deny and Allow once whatever the chat's grants, and so does starting an Agent Run or a branch; everything else runs without asking. In Trust and YOLO nothing there asks. A turn you sent follows the chat's mode, whatever it read. See **What asks in turns started by Michi** in `permissions`.

Trust does not install tools, supply credentials or override an upstream denial/sandbox. Consult `permissions` for grant lifetimes and revocation. An Ask User question is a separate interaction and still needs an answer.

## Missing Michi tools or michi_docs

Check runtime/template, backend connection and selected capabilities. The ordinary tool name can have a runtime namespace prefix. Tool exposure and permission mode are different controls.

Crew uses `michi_list_tools` to discover current schemas and `michi_call_tool` to invoke one. An outdated App, broker launch approval or missing caller identity requires the `crew` setup procedure. Never substitute another session ID or unrelated MCP endpoint.

Agent Runs expose only selected capabilities: include `michi_docs` in the definition when needed. An unavailable experimental feature or a denied allowlist is not repaired by guessing hidden tool names.

If the docs tool itself is missing, open the installation's `docs/user-guide.md` (normally `~/.michi/docs/user-guide.md`). The canonical Markdown is under `backend/src/docs/` (built backends: `backend/dist/docs/`), and the guide links Crew's and remote setup's own source files. Do not depend exclusively on the failed tool for repair.

## Wrong files, broken attachment or forgotten context

Confirm backend, workspace folder and exact path. A remote backend cannot read an arbitrary laptop path unless you upload or otherwise make the file available. Wait for attachment upload completion.

An Artifact/reference may point to a moved external file. Restore/relink the target; registering a link does not store all its bytes. A visible image thumbnail does not prove the selected Runtime received image input; Crew's adapter does not support image/audio attachments.

A node @ reference can provide a summary rather than full history. Ask for the original transcript/Artifact section and verify the resulting source citation. Favorites do not auto-inject every document. See `concepts-and-context`.

## Missing history or unexpected restore behavior

Check account/backend, workspace/tree, archived items, Trash and completed hydration. Connection failure is not an empty database. **Couldn’t save changes to <workspace>.** means the backend refused this window's changes: **It changed elsewhere.** or **The server can’t find it.** offers **Reload** first (another window, an agent or another machine changed it); **The server refused them.** offers **Retry** first. **Discard changes** drops this window's changes and cannot be undone; **Details** has the backend's words. Restore soft-deleted items through Trash before retention expiry.

Markdown export is not portable JSON import; neither replaces a complete project-file backup. Imported JSON clears native bindings and can require folder relinking/authentication. Do not overwrite the current database to investigate missing history. See `data-and-backups`.

## Crew setup, Sync or missing caller identity

Use the canonical `crew` guide's exact one-time steps. Use the `crew-app` folder in your built installation checkout; standalone bundles and custom/old generated sources use the guide's preparation procedure.

A Linux remote backend can prepare its App with `crew-setup.cjs` from `~/.local/share/michi/devdesktop/current`.

After updating your installation, Sync the existing Crew App. Reload MCP Management and approve the current launch if it says `command changed`; saved Stub opt-in alone is not launch approval. Restart the Gateway when required, after finishing/stopping active work. Do not uninstall the App to update it.

Check Gateway running, App enabled, required sessionApproval, approved Stub / Routed and shared binding directory. A source-only local commit does not update an installed desktop app. Do not infer cross-platform acceptance from the macOS verification record.

## Remote backend or SSH cannot connect

Open Settings › Machines (the sidebar's *offline* chip opens it). A machine Michi cannot reach says so in its row, with **Retry**, **Edit** and **Show log**; **Edit** (also in a reachable machine's ⋯ menu) opens its form with **Test connection**. Check the remote service status, host/port and token without exposing the token. The path belongs to the server. For SSH, complete a normal `ssh HOST` connection once so authentication/known-host setup works.

A tunnel and the remote service have different lifetimes. For a saved SSH connection, a failed request makes Michi check the existing tunnel first. If the service is down, Michi starts the existing remote build over SSH, reusing its saved data directory, port and token. It does not install, upgrade or accept changed credentials. A missing installation needs **Connect remote**, then **Install and connect**. Direct-URL connections cannot be started this way. Follow `remote-backend` for lifecycle and secure network setup. Avoid switching to a public bind as a generic workaround.

## Agents missing or Run waiting/failed

Custom Agents are off until Settings › Agents › Use agents is on, for the backend you are connected to. Existing definitions remain stored while disabled.

For a Run, inspect its capability snapshot, effective permissions, environment, pending interactions and attempt error. Recovery/fallback is bounded and may wait after uncertain side effects. See `custom-agents`; do not bypass a worker's allowlist or repeat external actions blindly.

## Pages, maintenance and generated components

- **Remote workspace offline in Pages:** a remote connection's pages, workspace homes, databases and tasks are read from that connection. When the machine has been unreachable for a few minutes, its workspaces show dimmed under its name with *Offline* and its home says the machine is offline; nothing from the last read is shown. They come back on their own once the connection recovers (see the remote recovery notice); there is no need to reset the connection or database. A remote home that is still empty is written by that machine's own Pages upkeep, not this computer's. Your agent's ⌘J panel cannot read a remote page even while the machine is online; that is a current limit, not a connection fault.
- **Page not updated:** check workspace maintenance enablement, page-tree exclusion, backend/scheduler availability, Settings › Michi › Pages and Model › Check-ins and Pages upkeep (the Settings page named after your agent), and whether the input was an eligible new completion. Inspect Needs attention, the suggestions waiting for review and View automatic maintenance; Up to date can include explicit no-change decisions or unaccepted proposals. See `pages-maintenance`.
- **Pages upkeep stopped:** the alert gives the reason with **Retry** and **Change runtime**. **Conversation data in <workspace> is out of step** comes with **Retrying won’t help. Michi tries again after its next restart.**: the cause is in that workspace's stored data, not the runtime.
- **Preferences did not rearrange content:** they apply on the next relevant update. They are per-page and do not override section limits. On a revision conflict, Use latest discards the draft; Keep my draft retains it against the new base and still requires Save preferences.
- **Per-item Sources missing:** old or uncited content has no inferred mapping, and complex Markdown may use whole-block Sources. Text edits remove stale mappings. Never manufacture message IDs to make the control appear.
- **Component saved but absent:** a new library component needs attachment to a Page block/custom database view. Check enabled state, pinned/active version, host access and error UI. Already attached unpinned hosts can update on save; saving is not draft-only.
- **Component looks different or loses input focus:** the sandbox inherits colors/font family and basic controls, not React/Mantine or the complete native size/tooltip system. Its tree renderer does not promise input-state preservation. Use native blocks where appropriate and see `page-component-design`; do not weaken isolation as a workaround.
- **Replacement failed:** an open host can retain the last successful frame with Retry update. This does not roll back the saved library version, and read-only/disabled/deleted hosts still stop executable rendering.

## Logs and a useful problem report

Production logs default under `~/.michi/logs/` (`MICHI_LOG_DIR` overrides); Linux launcher output can also be in `<installation>/michi.log`. `GET /api/diagnostics` on the backend returns the log folder, the backend and kiro-cli log paths, the process id, the Node.js version and counts of native events Michi did not recognise. Native CLIs have their own diagnostics. Development data/config/log overrides can differ.

Remote runtime logs are on the remote backend. Service output is in `<data dir>/remote.log` (default `~/.michi/remote.log`), or in the journal for a systemd `michi-remote` service; `michi logs` on the remote shows whichever applies. Recovery attempts append to `<data dir>/remote-recovery.log`. The remote backend's own logs are in its `MICHI_LOG_DIR`, else `~/.michi/logs`; a detached launch started from the desktop sets `<data dir>/logs`. Local connection diagnostics are saved under `<MICHI_LOG_DIR or ~/.michi/logs>/remote-connections/`.

Share this small redacted report:

```text
Michi version/build and desktop/web:
OS and local/remote backend:
Runtime, engine/CLI/Gateway version, model:
Operation and minimal reproduction:
Expected result / actual result:
Timestamp with timezone:
First relevant error and adjacent redacted lines:
Chat/turn/request ID if available:
Whether a tool/action already took effect:
Checks already performed:
```

Do not attach raw config/environment files, databases, tokens or entire private transcripts. State what remains unverified. A documented capability, a mock test and a real-provider result are different evidence.

Related documents: `help`, `configuration`, `sessions-and-recovery`, `permissions`, `crew`, `remote-backend`.
