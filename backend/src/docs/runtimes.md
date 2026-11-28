# Choose and configure a runtime

Applies to: registered ordinary-chat runtimes on the selected backend. Source checked: 2026-11-12. Prerequisites are source/documentation reviewed; successful provider authentication must be checked on your installation.

Open Settings → Runtime & model for the backend you are using. Select a runtime, model and supported reasoning level. A new chat's composer also exposes runtime-specific choices. A model's availability depends on installed software, authentication, provider access and that backend's configuration.

## Choose a starting point

| Need | Starting point |
| --- | --- |
| Existing Kiro CLI workflow | Kiro, with its installed engine/version |
| Crew Memory and official Crew backend | Crew, after the complete App setup |
| Direct multi-provider API use without an agent CLI | Pi |
| Claude Code's native tools/session | Claude CLI integration |
| Codex's app-server session/sandbox | Codex integration |
| Google's Antigravity CLI (`agy`) | Antigravity, after opting in |

Use `runtime-capabilities` for the detailed comparison. Changing the Settings default Runtime affects new chats; existing chats keep their runtime. Native provider features may not all be exposed in Michi.

## Kiro CLI

Install and authenticate `kiro-cli`, or configure `KIRO_CLI_BIN`. Michi connects over ACP and starts the V3 engine by default; set `MICHI_KIRO_ENGINE=v2` before starting the backend to keep V2. Kiro engines have their own capabilities; do not assume a Crew session follows the selected Kiro CLI engine. The Kiro composer offers Ask / Approve for me / Trust on V3 and Ask / Trust on V2. See `permissions` for Approve for me.

Kiro preloads Michi's own tool schemas (V3 on kiro-cli 2.30+, V2 on 2.34+); external MCP tools remain deferred. Set `MICHI_KIRO_PRELOAD_TOOLS=false` to turn this off. Tool exposure is independent from approval policy. If a tool is missing, confirm the runtime and tool configuration before changing permissions.

An idle Kiro chat gives back its live session after 15 minutes (`MICHI_KIRO_SESSION_IDLE_TTL_MS`; `0` keeps them all), and the next message resumes it natively. It keeps the session while a turn, wake, compaction or approval is open, while a workflow it launched is running or paused, and when Native Resume is off. A workflow quiet for two hours, or open six hours after the chat's last use, is stopped first.

## Kiro Crew

Keep the official local Crew Gateway running and install/enable Michi Crew Runtime. Required setup includes Michi MCP and sessionApproval consent. Chats, model selection, approvals, Memory, resume and forks are used in Michi after setup. Read the `crew` document for the complete install and Sync procedure.

Kiro Crew 0.13 keeps App secrets in a sealed store, so Michi signs in as the local owner through the Gateway, registers the installed App and keeps the secret it gets back in memory only; Kiro Crew 0.12 and older still use the App folder's secret. An App enabled before 0.13 shows **Reconnect Crew** in the composer (or fails with "token exchange failed (HTTP 403): invalid secret"): choose it, or turn michi-crew-runtime off and on in Crew Apps, so Kiro Crew records the owner's enable again. Hosted (cloud) backends do not offer it.

The factory pins Crew's own engine independently of the Kiro CLI engine. Keep the default michi-crew template for the complete integration. Other templates may lack Michi instructions or MCP access.

Crew Memory modes are Read & learn, Read only and Off. The default applies to new Crew chats and is Read only until you choose another, since Michi Memory learns from Michi's chats; established chats keep their mode and forks inherit it. Crew App callers cannot perform same-turn steer: busy messages queue for the next turn. The adapter does not support image/audio attachments. These are integration limits, not claims that native Crew lacks those features.

## Pi

Pi calls provider APIs in-process and does not require a separate agent CLI. Configure the selected provider in Settings or through the supported environment variables.

API-key providers need credentials. Amazon Bedrock supports an AWS Profile, Bearer Token, Access Keys, or the SDK default credential chain, with a region and optional credential refresh command. Existing AWS credential environment variables take precedence over saved Bedrock configuration. Do not request secrets in chat; use the provider settings or local credential mechanism.

Pi's composer offers Ask / Trust. Unknown or external MCP tools require approval in Ask. Filesystem tools are provided by Michi.

Pi MCP servers: list them in `piMcpServers` in `config.json`, or in `MICHI_PI_MCP_SERVERS` (a JSON array, or comma-separated command shorthand). A stdio entry is `{"serverName", "command", "args", "env", "cwd"}`. A remote entry is `{"type": "http", "url": "https://host/mcp", "headers": {...}, "headersFromEnv": {"Authorization": "MY_TOKEN_VAR"}}`: Michi speaks streamable HTTP and falls back to legacy SSE for older servers. The URL must be https (http only for localhost) and carry no credentials. Put secrets in `headersFromEnv`, which names an environment variable read when the server connects, rather than in `config.json`. An entry with both `command` and `url` is ignored. OAuth and server prompts are not supported yet. Cloud mode refuses external MCP servers. Background runs treat a remote server's tools as read-only only when `backgroundToolOverrides` says so, not from the server's own hint.

## Claude

Install and authenticate `claude`, or configure `CLAUDE_CLI_BIN` and the relevant Anthropic, Bedrock or Vertex credentials. Without `CLAUDE_CLI_BIN`, Michi uses the first `claude` on PATH, then in the standard install folders, that answers `claude --version`, so a stale shim that fails is skipped. The CLI supplies native tools. Claude supports Ask / Trust / YOLO. YOLO uses the native bypass mode; approval policy and tool availability are separate controls.

Michi connects through the pinned Claude Agent SDK while retaining the installed
CLI's authentication and native history. Native AskUserQuestion uses Michi's
question card. `/status`, `/model`, `/context` and `/mcp` are host commands and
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
runs in it, and when Native Resume is off. Archiving or deleting a Claude or
Kiro chat, its thread or its workspace gives back its session at once, unless
something still runs in it or idle release is off.

A Claude chat can turn on **Ultracode** in the composer's model picker, under
the effort slider: Claude Code's multi-agent mode, which runs a workflow for
each substantive task and uses many more tokens. It is per chat and off for new
and branched chats; the switch says when the model or setup cannot run it.

Michi titles a new Claude thread beside its first turn, with a separate one-turn
CLI call on a small model (`MICHI_TITLE_MODEL_CLAUDE`, default `haiku`; `off`
turns these titles off). Unless the warm pool is off
(`MICHI_CLAUDE_POOL_DISABLED=1`), one such CLI is kept started for the next title.

## Codex

Install `@openai/codex` and run `codex login`, or configure `CODEX_CLI_BIN` and optionally `CODEX_HOME`. Michi uses app-server JSON-RPC. The documented minimum tested CLI version is 0.138.0; this is a tested baseline, not a claim that every newer version has been verified. 0.165.0 was verified live.

A provider that manages its own credentials, such as Amazon Bedrock, needs no `codex login`. When the Codex home has no `auth.json`, Michi asks app-server before the first conversation whether the configured provider still needs a login, and reports Codex unavailable only if it does.

The agent menu lists Codex's collaboration modes, Default and Plan. Plan explores without changing files and ends with a proposed plan, which appears in the answer. A chosen mode applies from the next message and stays until you choose another; a conversation resumed in Plan stays in Plan. Codex goals are off in Michi conversations: Codex would pursue a goal in turns it starts on its own, which Michi does not show.

Michi conversations do not run the MCP servers configured in your Codex `config.toml`: each Codex thread disables them by name and keeps only Michi's own server. If one still runs (for example a server a plugin adds), Michi logs a warning and the conversation continues. Pages upkeep and automatic memory sessions refuse such a session instead.

When an MCP server asks for a typed form in an ordinary Codex chat, the form appears on Michi's question card, headed with the server's name; skipping it cancels the request. URL and verification requests are declined, as is every request in Agent Runs and restricted sessions.

Codex supports Ask / Trust / YOLO. Ask uses a read-only sandbox with approvals; Trust permits workspace writes within the native sandbox; YOLO requests full native access.

By default, Codex has no fixed session-count limit. `MICHI_CODEX_MAX_CONCURRENT` can impose a positive limit. Unset or zero means unlimited. Idle chat sessions are released after five minutes, checked once per minute, and resume their persisted native thread on the next message. Active turns and Executor-owned Agent Runs are preserved. A chat whose background sub-agents are still running, or whose results have not been reported yet, is kept until they have been quiet for two hours, and at most six hours after the chat's last use.

## Antigravity

Antigravity is off by default. Set `MICHI_ENABLE_ANTIGRAVITY=1`, or list `antigravity` in `MICHI_ENABLED_RUNTIMES`, before starting the backend. Install Google's Antigravity CLI, run `agy` once in a terminal and sign in with Google. While it is signed out, a new chat fails with a sign-in message. Michi looks for `agy` on PATH, then in `~/.local/bin`; set `MICHI_ANTIGRAVITY_BIN` to an executable to override that (a bad value is reported, not skipped).

Michi launches `agy acp` and speaks standard ACP to it, with the engine pinned to V2 (one `agy` process per working directory) whatever `MICHI_KIRO_ENGINE` says. The model comes from the session's model option; reasoning offers low, medium and high. Michi's tools are reached over HTTP MCP. Its composer offers Ask / Trust; agy itself does not ask before reads inside the workspace or MCP tool calls.

Known limits: no same-turn steer (a busy message waits for the next turn); `/compact` answers that it is not supported, and agy compacts on its own; no plan or accept-edits modes; forks replay Michi's history; images are sent as links to their files; a subagent agy starts finishes as a tool call and its report arrives at the next turn. Antigravity runs no Agent Runs, Pages upkeep or automatic memory sessions.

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
