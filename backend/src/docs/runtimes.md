# Choose and configure a runtime

Applies to: registered ordinary-chat runtimes on the selected backend. Source checked: 2026-12-13. Prerequisites are source/documentation reviewed; successful provider authentication must be checked on your installation.

Open Settings › Runtime & model for the backend you are using. Its **New chats** row holds a runtime and model chip (**Pick a runtime** when none is set). The chip opens the composer's model picker: pick a runtime, a model and, where the model has one, the **Thinking effort**. These are the defaults new chats start from, the same ones Home's composer saves. A new chat's composer also exposes runtime-specific choices. A model's availability depends on installed software, authentication, provider access and that backend's configuration.

## Choose a starting point

| Need | Starting point |
| --- | --- |
| Existing Kiro CLI workflow | Kiro, with its installed engine/version |
| Crew Memory and official Crew backend | Crew, after the complete App setup |
| Direct multi-provider API use without an agent CLI | Pi |
| Claude Code's native tools/session | Claude CLI integration |
| Codex's app-server session/sandbox | Codex integration |
| Google's Antigravity CLI (`agy`) | Antigravity, after opting in |
| A third-party ACP agent | ACP Registry agent (no Settings screen) |

Use `runtime-capabilities` for the detailed comparison. Changing **New chats** affects new chats only; existing chats keep their runtime. Native provider features may not all be exposed in Michi.

## Kiro CLI

Install and authenticate `kiro-cli`, or configure `KIRO_CLI_BIN`. Michi connects over ACP and starts the V3 engine by default; set `MICHI_KIRO_ENGINE=v2` before starting the backend to keep V2. Kiro engines have their own capabilities; do not assume a Crew session follows the selected Kiro CLI engine. The Kiro composer offers Ask / Approve for me / Trust on V3 and Ask / Trust on V2. See `permissions` for Approve for me. Kiro V3's own workflows stay off until you turn on **Workflows (Kiro)** in Settings › Runtime & model (shown while Kiro is the default runtime); it applies to new chats. When Kiro moves a throttled or refused turn to its fallback model, the chat shows a warning such as "Switched to <model> because <model> is not available" and the turn carries on.

Kiro preloads Michi's own tool schemas (V3 on kiro-cli 2.30+, V2 on 2.34+); external MCP tools remain deferred. Set `MICHI_KIRO_PRELOAD_TOOLS=false` to turn this off. Tool exposure is independent from approval policy. If a tool is missing, confirm the runtime and tool configuration before changing permissions.

An idle Kiro chat gives back its live session after 15 minutes (`MICHI_KIRO_SESSION_IDLE_TTL_MS`; `0` keeps them all), and the next message resumes it natively. It keeps the session while a turn, wake, compaction or approval is open, while a workflow it launched is running or paused, and when Native Resume is off. A workflow quiet for two hours, or open six hours after the chat's last use, is stopped first.

## Kiro Crew

Keep the official local Crew Gateway running and install/enable Michi Crew Runtime. Required setup includes Michi MCP and sessionApproval consent. Chats, model selection, approvals, Memory, resume and forks are used in Michi after setup. Read the `crew` document for the complete install and Sync procedure.

Kiro Crew 0.13 keeps App secrets in a sealed store, so Michi signs in as the local owner through the Gateway, registers the installed App and keeps the secret it gets back in memory only; Kiro Crew 0.12 and older still use the App folder's secret. An App enabled before 0.13 shows **Reconnect Crew** in the composer (or fails with "token exchange failed (HTTP 403): invalid secret"): choose it, or turn michi-crew-runtime off and on in Crew Apps, so Kiro Crew records the owner's enable again. Hosted (cloud) backends do not offer it.

The factory pins Crew's own engine independently of the Kiro CLI engine. Keep the default michi-crew template for the complete integration. Other templates may lack Michi instructions or MCP access.

Crew Memory modes are Read & learn, Read only and Off. The default applies to new Crew chats and is Read only until you choose another, since Michi Memory learns from Michi's chats; established chats keep their mode and forks inherit it. Crew App callers cannot perform same-turn steer: busy messages queue for the next turn. Image attachments reach the agent as file paths, which it opens with `fs_read`; audio is not supported. A Gateway error fails the turn with its message. These are integration limits, not claims that native Crew lacks those features.

## Pi

Pi calls provider APIs in-process and does not require a separate agent CLI. Configure the selected provider in Settings or through the supported environment variables. The picker lists every provider the bundled Pi SDK registers; one with no chat models shows **No chat models** and cannot be chosen for new chats, and with more than seven providers it offers **Search providers**. Pi caches live model catalogs for one hour and falls back to its last successful lookup if a refresh fails.

API-key providers need credentials. Amazon Bedrock supports an AWS Profile, Bearer Token, Access Keys, or the SDK default credential chain, with a region and optional credential refresh command. Existing AWS credential environment variables take precedence over saved Bedrock configuration. Do not request secrets in chat; use the provider settings or local credential mechanism.

For a custom Chat Completions endpoint, choose **Pi → OpenAI-compatible** under **New chats** and close the picker. Enter the **Base URL** (with the API prefix, such as `/v1`), a **Model ID** and the **Endpoint API key**, then choose **Save endpoint**. You can leave the model ID blank, save, and pick a model from the endpoint's `/models` catalog under **New chats**; a typed ID works when the service has no catalog. On a personal backend `OPENAI_COMPATIBLE_BASE_URL` and `OPENAI_COMPATIBLE_API_KEY` set the endpoint instead.

Pi's composer offers Ask / Approve for me / Trust. Approve for me runs Pi's own `write` and `edit` of ordinary files inside the workspace without a card; every shell command, other tool and Michi or MCP tool still asks, and it stays off for the rest of a session once outside content (a web page, an MCP result) entered it. See `permissions`. Unknown or external MCP tools require approval in Ask. Filesystem tools are provided by Michi.

The agent menu offers Default and Plan. Plan refuses writes and commands that change anything; Pi ends planning with `exit_plan_mode`, which shows the plan with **Keep planning** and **Approve plan**: Approve plan returns the chat to Default, while Keep planning, a timeout or Stop keeps it in Plan. Agent Runs use Default only. Michi titles a new Pi chat with a separate request, without tools, on the chat's own provider and model; `MICHI_TITLE_MODEL_PI` names another model (one every provider you use serves) or `off`.

Pi MCP servers: list them in `piMcpServers` in `config.json`, or in `MICHI_PI_MCP_SERVERS` (a JSON array, or comma-separated command shorthand). A stdio entry is `{"serverName", "command", "args", "env", "cwd"}`; a bare command name is looked up on PATH, then in the usual install folders (such as `~/.toolbox/bin` and `~/.local/bin`) and `~/.mcp-broker/bin`. A remote entry is `{"type": "http", "url": "https://host/mcp", "headers": {...}, "headersFromEnv": {"Authorization": "MY_TOKEN_VAR"}}`: Michi speaks streamable HTTP and falls back to legacy SSE for older servers. The URL must be https (http only for localhost) and carry no credentials. Put secrets in `headersFromEnv`, which names an environment variable read when the server connects, rather than in `config.json`. An entry with both `command` and `url` is ignored. OAuth and server prompts are not supported yet. Cloud mode refuses external MCP servers. Background runs treat a remote server's tools as read-only only when `backgroundToolOverrides` says so, not from the server's own hint.

## Claude

Install and authenticate `claude`, or configure `CLAUDE_CLI_BIN` and the relevant Anthropic, Bedrock or Vertex credentials. Without `CLAUDE_CLI_BIN`, Michi uses the first `claude` on PATH, then in the standard install folders, that answers `claude --version`, so a stale shim that fails is skipped. With `CLAUDE_CODE_USE_BEDROCK=1` the AWS default credential chain is enough; `AWS_PROFILE` or access keys need not be set. Michi looks the CLI up again when the file it found is gone, for example after an update moved it. The CLI supplies native tools. Claude supports Ask / Trust / YOLO. YOLO uses the native bypass mode; approval policy and tool availability are separate controls.

Michi connects through the pinned Claude Agent SDK while retaining the installed
CLI's authentication and native history; the pinned SDK needs Claude CLI 2.1.326
or newer. Native AskUserQuestion uses Michi's question card, and so does a typed
form a user MCP server asks for in an ordinary chat, headed with the server's
name; URL requests, and every request in Agent Runs and restricted sessions, are
declined. A failed turn shows the CLI's own error text, and user MCP servers
that failed or need sign-in are reported in the chat. When Claude falls back to
another model, the chat shows a warning such as "Switched to <model> because
<model> is not available"; API retries show as retry activity on the running
turn, not as errors. `/status`, `/model`, `/context` and `/mcp` are host commands and
can initialize or restore a cold chat without sending a model prompt. Agent Run
restrictions continue to apply before tool execution, including when native
settings would automatically approve a tool.

A Claude chat asks for a 1-hour prompt cache, so a reply after a break of up
to an hour does not process the whole conversation again; Settings › Runtime
& model › Prompt cache switches it to 5 minutes, the CLI's own on Bedrock,
from the next time a chat's Claude process starts. Agent Runs, check-ins and
Pages upkeep keep the CLI's TTL. An idle Claude chat
gives back its CLI after 60 minutes, matching that cache
(`MICHI_CLAUDE_SESSION_IDLE_TTL_MS`; `0` keeps them all), and the next message
resumes it natively. It keeps the CLI while a turn, question, approval or
queued steer is open, while a background agent, workflow, shell or Monitor
runs in it, and when Native Resume is off. Archiving or deleting a Claude,
Codex or Kiro chat, its thread or its workspace gives back its session at once, unless
something still runs in it or idle release is off.

A Claude chat can turn on **Ultracode** in the composer's model picker, above
the effort slider: Claude Code's multi-agent mode, which runs a workflow for
each substantive task and uses many more tokens. It is per chat and off for new
and branched chats; the switch says when the model or setup cannot run it.

Settings › Experimental › **Claude Code Mode** (off by default, kept on this
computer, and only the Michi app can change it) starts new Claude chats in
Claude Code's experimental Code Mode (CLI 2.1.333 or newer): the model writes a
short JavaScript script that makes several tool calls in one step. Each script
shows as a "Ran a script" line before the calls it made; expand it to read the
code, with **Copy script**. A chat keeps the mode it started in, also when it is
resumed or branched; to use Code Mode in an existing chat, start a new one.
Changing the switch replaces Claude's pre-started processes, so the next new
chat follows it. Only Opus 5.5, Sonnet 5.5 and Haiku 5.5 run it; other models
answer as usual.

Michi titles a new Claude thread beside its first turn, with a separate one-turn
CLI call on a small model (`MICHI_TITLE_MODEL_CLAUDE`, default `haiku`; `off`
turns these titles off). Unless the warm pool is off
(`MICHI_CLAUDE_POOL_DISABLED=1`), one such CLI is kept started for the next title.

## Codex

Install `@openai/codex` and run `codex login`, or configure `CODEX_CLI_BIN` and optionally `CODEX_HOME`. Michi uses app-server JSON-RPC. The documented minimum tested CLI version is 0.138.0; this is a tested baseline, not a claim that every newer version has been verified. 0.165.0 was verified live.

A provider that manages its own credentials, such as Amazon Bedrock, needs no `codex login`. When the Codex home has no `auth.json`, Michi asks app-server before the first conversation whether the configured provider still needs a login, and reports Codex unavailable only if it does; a missing login says to run `codex login`. After the Codex CLI at that path is updated, Michi restarts the app-server once it is idle, and chats resume their native threads on the new one.

The agent menu lists Codex's collaboration modes, Default and Plan. Plan explores without changing files and ends with a proposed plan, which appears in the answer. A chosen mode applies from the next message and stays until you choose another; a conversation resumed in Plan stays in Plan. Codex goals are off in Michi conversations: Codex would pursue a goal in turns it starts on its own, which Michi does not show.

An ordinary Codex chat in a workspace runs the MCP servers configured in your Codex `config.toml` beside Michi's own; a workspace's list in `codexWorkspaceMcpServers` (`config.json`, keyed by workspace id) keeps only the named ones. Agent Runs, read-only workflow steps, Pages upkeep and automatic memory sessions open each thread with those servers disabled by name and keep only Michi's server. If one still runs (for example a server a plugin adds), an ordinary chat logs a warning and continues; those sessions are refused instead.

When an MCP server asks for a typed form in an ordinary Codex chat, the form appears on Michi's question card, headed with the server's name; skipping it cancels the request. URL and verification requests are declined, as is every request in Agent Runs and restricted sessions. A Codex sub-agent's command approval, question or form is asked in the parent turn, its title ending "(subagent <name>)", and Stop also stops working sub-agents. Images Codex generates are copied into the workspace's `.attachments/codex-images/` and shown in the chat.

Codex supports Ask / Trust / YOLO. Ask uses a read-only sandbox with approvals; Trust permits workspace writes within the native sandbox; YOLO requests full native access.

By default, Codex has no fixed session-count limit. `MICHI_CODEX_MAX_CONCURRENT` can impose a positive limit. Unset or zero means unlimited. Idle chat sessions are released after five minutes, checked once per minute, and resume their persisted native thread on the next message; a chat keeps its session while its turn is still open or Native Resume is off. Executor-owned Agent Runs are preserved. A chat whose background sub-agents are still running, or whose results have not been reported yet, is kept until they have been quiet for two hours, and at most six hours after the chat's last use.

## Antigravity

Antigravity is off by default. Set `MICHI_ENABLE_ANTIGRAVITY=1`, or list `antigravity` in `MICHI_ENABLED_RUNTIMES`, before starting the backend. Install Google's Antigravity CLI, run `agy` once in a terminal and sign in with Google. While it is signed out, a new chat fails with a sign-in message. Michi looks for `agy` on PATH, then in `~/.local/bin`; set `MICHI_ANTIGRAVITY_BIN` to an executable to override that (a bad value is reported, not skipped).

Michi launches `agy acp` and speaks standard ACP to it, with the engine pinned to V2 (one `agy` process per working directory) whatever `MICHI_KIRO_ENGINE` says. The model comes from the session's model option; reasoning offers low, medium and high. Michi's tools are reached over HTTP MCP. Its composer offers Ask / Trust; agy itself does not ask before reads inside the workspace or MCP tool calls.

Known limits: no same-turn steer (a busy message waits for the next turn); the / menu offers no `/compact` (typed, it answers "This chat’s runtime cannot compact right now."), and agy compacts on its own; no plan or accept-edits modes; forks replay Michi's history; images are sent as links to their files; a subagent agy starts finishes as a tool call and its report arrives at the next turn. Antigravity runs no Agent Runs, Pages upkeep or automatic memory sessions.

## ACP Registry agents

Third-party agents from the ACP Registry (`https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json`) install as runtimes named `acp-<registry id>`. There is no Settings screen for them: the backend lists, installs, updates and removes them through its `/api/acp-registry` routes. An agent is installable when the registry has a build for this platform with a sha256, or an npx package pinned to the registry's exact version; uvx agents, builds without a sha256 and platforms without a build are listed with the reason. Kiro, Antigravity, Claude, Codex and Pi are not listed: Michi has its own runtimes for them.

Nothing installs, updates or is removed unless you ask. A first install needs your confirmation, because the agent sends your code and prompts to its own model provider; an update needs it again when the download host or the distribution kind changes. Opening the registry checks for updates at most once a day and only marks them. An update does not touch a running turn: that chat's next turn starts the new version. Agents install into `acp-agents/` in the Michi data directory of the backend that runs the chat (the remote host for a remote workspace), and are registered again when the backend starts. A removed agent's chats stay readable; continuing one answers that the agent is not installed (`runtime_not_installed`).

Michi reads an agent's capabilities from its ACP initialize answer. Approvals come from the agent's ACP permission requests, so its composer offers Ask / Trust, and a YOLO default runs as Trust. If it answers that you are not signed in, sign in with the agent's own tool. No steer, `/compact`, modes, Agent Runs, Pages upkeep or automatic memory sessions.

Registry agents are on unless `MICHI_ENABLED_RUNTIMES` is set: a set list must include `acp-registry` for this backend to list, install or run them (individual `acp-<id>` names are not accepted there). Cloud mode (`MICHI_CLOUD=1`) never runs them.

## Local and remote requirements

The Electron package does not bundle agent CLIs. Install/configure the runtime on the backend machine, including a remote host when using a remote workspace. `MICHI_ENABLED_RUNTIMES` can restrict which runtimes a backend registers.

Node.js 22.19+ is the documented baseline for source installations, builds and remote launchers. Native runtime behavior, model context limits and provider authentication can differ; use the actual error and settings to diagnose a failure.

## Confirm the selection works

1. Check backend and executable/provider configuration on that machine.
2. Select an available model rather than guessing an unsupported model ID.
3. Send a short prompt in a new chat and inspect the effective runtime/model and tool result.
4. If it fails, preserve the first error and use `troubleshooting` to distinguish auth, model access, rate limit and launch issues.

Terminal login does not prove a desktop app uses the same PATH/home/configuration. See `configuration` for absolute CLI overrides and credential precedence. Do not share secret values while collecting diagnostics.

Related documents: `runtime-capabilities`, `configuration`, `permissions`, `sessions-and-recovery`, `crew`.
