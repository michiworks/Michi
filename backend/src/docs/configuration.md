# Configure Michi, credentials and updates

Applies to: installed desktop/web, source checkouts and remote backends. Shell examples use macOS/Linux syntax unless stated otherwise. Source checked: 2026-12-13. Configuration is backend-specific; some credential/Electron paths do not honor every directory override.

## Find a setting

Settings lists its pages in three groups: **Agent** (Runtime & model, Michi, Memory, Agents, Skills, Scheduled jobs), **App** (Machines, Links, Appearance, Notifications, Keyboard shortcuts, Update, Account, Experimental) and **Data** (Trash, Archived, Backup & restore, Time). The Michi page carries your agent's name if you renamed it. Some pages show only where they apply: Links in the desktop app, Keyboard shortcuts in a window (not on a phone), Update in a browser, Account for a signed-in user. Search in Settings, or type a setting's name in ⌘K, to open Settings at that row. A setting that depends on another stays in place, dimmed, with its reason (Ask before multi-step work says **Needs Use agents**).

## Check-ins and Pages upkeep settings

**Settings › Michi › Model › Check-ins and Pages upkeep** chooses what Michi's check-ins, Pages upkeep, automatic memory extraction, email review and Review's reading of a change run on: **Same as conversations** or **Custom**, which adds Runtime (Claude, Pi, Codex or Kiro; never Crew or Antigravity), Provider, Model and Reasoning rows. A speed tier the model offers shows as a switch of its own. Review's reading of a change needs Claude, Codex or Pi there. The **Conversations** row above it opens Settings › Runtime & model: your conversation with Michi in the ⌘J panel starts on the runtime and model new chats use (or, when that runtime can't host it, as with Crew or Antigravity, the first one that can) until you pick a runtime, model or reasoning in its composer; that conversation then keeps its pick. Without a reasoning pick it runs at the level new chats use, at most High. A check-in runs on Check-ins and Pages upkeep, at its Custom reasoning when set, else at that same level (see `concepts-and-context`). Ordinary workspace conversations retain their own settings. Pages and Pages upkeep support the local backend only. See `pages-maintenance` for workspace enablement, page-tree exclusions and runtime checks.

**Layout preferences** is a separate per-page document under Page actions/Page settings. It is not a global appearance setting or runtime profile, and saving it does not invoke a model. See `pages-and-components` and `page-component-design`.

## Know which installation you are configuring

| Location | Default purpose |
| --- | --- |
| `~/Michi` | Public source installer checkout |
| `~/.michi` | Default production state/config root |
| `~/Applications/michi.app` | Installed macOS desktop application |
| Your project directory | Workspace files; independent of installation |
| `~/.michi-dev` | Default data directory for root development launchers |
| Remote server paths | Runtime processes, workspace files and state belonging to that remote backend |

Custom installations and data directories may differ. Do not substitute a developer's absolute checkout path into end-user instructions. A standalone desktop bundle's state folder is not necessarily a built installation checkout.

## Configuration sources and precedence

| Source | Used for | Precedence/limitations |
| --- | --- | --- |
| Backend process environment | Runtime launch, deployment and overrides | Takes precedence over `backend/.env` |
| `backend/.env` | Backend environment for repository runs | Does not override existing process values |
| `~/.michi/.env` | Packaged Electron startup environment | Loaded before the desktop backend starts; the macOS background service reads it itself. Existing process values win, except that Michi always sets the port, log directory and loopback-only binding |
| `<installation>/.env` | `michi` launcher configuration, including web `PORT` | Sourced by that launcher; not a universal configuration loader |
| `config.json` under `MICHI_CONFIG_DIR` | Runtime/model/UI preferences in supporting modules | Default `~/.michi`; provider credentials and Electron settings still use `~/.michi/config.json`, and saved remote-connection records use `config.json` under `MICHI_DATA_DIR`. UI preferences kept there (such as Trash retention and notifications) win over each browser's copy, so every browser, the phone and the app share them; per-device ones (such as Window glass and Reduce motion) stay in each browser or app |
| `skills/` and `skills-state.json` under `MICHI_CONFIG_DIR` | The Michi skill library and which of its skills are off | Default `~/.michi`; managed in Settings › Skills or by hand; see `skills` |
| `workflows/` under `MICHI_CONFIG_DIR` | Your personal workflow templates (`<name>.js`); Settings › Skills › Workflows also lists a workspace's `.michi/workflows/` (Repo) and Built-in ones | Default `~/.michi`; a template runs without its plan card only after **Review and trust**, and a changed file needs trusting again. Saved workflow presets appear here as untrusted scripts |
| Frontend `.env.local` / Vite mode files | Renderer build-time `VITE_*` values | Not a live backend runtime-setting mechanism |

With **Sync settings** on for a machine in Settings › Machines (turning it on asks **Use this machine’s settings** or **Use <name>’s settings**), the backend holding that connection exchanges the shared preferences with it: appearance, notifications, Explore further, dictation language and Your instructions. It does so on connect, a second after a change and every two minutes while connected; the newer change wins. Machine-local ones stay on each machine: pane widths, sounds, Trash retention, Agent Runs, Workflows and the Claude rows.

Restart the owning process after changing startup environment. A helper command does not necessarily load the desktop `.env`; Crew custom preparation requires its environment to be passed explicitly as described in `crew`.

## Change settings in a conversation

In an ordinary chat or your conversation with Michi, ask for the current setting or a change. `read_settings` searches live values on the backend serving that chat, including its defaults and the conversation’s saved runtime and model, and says how each one can change. Device-only settings show where they are managed. `update_settings` changes a setting only in a turn you sent, by its tier:

- Directly: appearance and text sizes, notifications and sounds, follow-ups, Home recommendations, dictation language, the default runtime, model, provider and effort (new chats), memory and learning from conversations, and this conversation’s memory, model and effort. A model or effort change for the conversation applies from its next turn, within its current runtime; a choice you make in the model picker wins.
- After a single-use card: Trash retention, Agent Runs, review auto-read, and Claude’s prompt cache and subagent settings.
- Only in Settings: Workflows and Claude Code mode. Your instructions change in Settings or with `update_user_instructions` (below).

A turn that read content from outside the conversation (web pages, files, tool output) asks with a card for the direct settings too. An open window connected to that backend shows the new value. On a multi-user hosted backend, the tools read the caller’s runtime settings and can change their defaults; the installation’s shared UI preferences are unavailable there.

A chat can also replace its workspace’s Instructions (`update_workspace_instructions`) or Your instructions (`update_user_instructions`) when you ask. Each change waits for you to approve a card that shows the current and the new text; nothing is saved if you cancel, or if the text changed while the card was open. Every open window shows the new text; the workspace’s chats get workspace Instructions with their next message, and new chat sessions get Your instructions. `edit_skill` creates, replaces or deletes a skill in your library, or turns a built-in skill on or off, on the same kind of card with the whole SKILL.md; a skill with bundled files is deleted in Skills.

`manage_threads` renames, pins, archives or restores threads of the chat’s workspace, or renames and pins the workspace, through the Michi window showing that chat, with the same actions (and Undo) as its menus. Moving a thread to Trash asks on a card. It cannot archive or trash its own thread, and nothing changes when no window shows the chat within 30 seconds.

While Settings › Agents › Use agents is on, `edit_custom_agent` lists the Custom Agent definitions the chat’s workspace can use (its own and global ones) and creates, updates, enables, disables or deletes one on the same kind of card. A new definition may read, search, browse and save artifacts. A change that would let a definition’s Runs write files, run shell commands or take external actions without asking is refused: the agent can set those to ask or deny. See `custom-agents`.

While Settings › Experimental › Bots is on, `edit_bot` lists your Bots and creates, changes, archives or restores one. A Bot’s name, face, color and model change at once; what it looks after, where it works, a new Bot, archiving and restoring each wait for your card, and after outside content every change does. A Bot’s own conversation has it too, with `read_settings` and `update_settings`, and can pause or change its scheduled routines (`change_routine`) and stop its tasks or let them go on (`stop_task`); only pausing a routine and stopping or resuming a task skip the card. A Bot’s permissions stay manual.

Agent Runs, Pages upkeep and Michi’s own conversation do not have these tools, and archived workspaces and workspaces in Trash are refused. Permission modes (Ask, Trust, YOLO) stay manual.

## Which settings affect an existing chat?

| Setting | Scope and timing |
| --- | --- |
| **New chats** in Settings › Runtime & model › Model: runtime, provider, model and reasoning, in one chip that opens the composer's model picker (Home's composer saves the same defaults) | New chats; an existing chat keeps its own, changed with its composer's chip. Verify the next response's effective choice |
| Explore further (Settings › Runtime & model › Chats: 0, 1, 2 or 3) | 0 stops asking for follow-ups from the next turn; 1–3 is how many each chat shows. On a phone they start folded under **Explore further** unless **Expand on phone** is on |
| Your instructions (Settings › Runtime & model › Chats) | New chats on every runtime; open chats keep the ones they started with. Saving writes this machine's copy and each connected machine's |
| Dictation language (Settings › Runtime & model › Chats) | The next dictation in any composer |
| Global permissions | Ordinary chats on that backend, scoped by owner when hosted; applies from the next turn |
| Per-chat permissions | Used when global control is off; individual choices are preserved while global control is on |
| Native Resume | Per runtime; changes future cold restoration, not already-live sessions |
| Native Fork | Per runtime; changes future child creation, independently of Native Resume |
| Claude subagent defaults (Model, Effort) | Claude CLI subagents and workflow agents that name no model or effort of their own; Claude processes started after the change (new chats), not live ones. Default: the chat's model and effort |
| Crew Memory default | New Crew chats; existing chats keep their mode, forks inherit it |
| Agents: Custom Agents, Agent Runs and workflows | Settings › Agents › Use agents (server pref `enableAgentRuns`, off by default); only the Michi app changes it; no restart. Turning it off prevents new Runs and workflows. The saved value of the former Workflows switch is not read |
| Plan approval | Settings › Agents › Ask before multi-step work (server pref `workflowsNeedApproval`, off by default): every workflow except a trusted recipe waits for Start |
| Claude Code Mode | Settings › Experimental › Claude Code Mode (off by default): new Claude chats; a chat keeps the mode it started in |
| Steps for longer work | Settings › Experimental › Steps for longer work (server pref `enableSteps`, off by default): in new chats the agent lists the steps of longer work and the reply shows them as one card; open a step to see what was done for it. Turning it off shows those replies as ordinary ones again. Not in Crew chats |

A disabled or absent control may mean the current runtime does not expose that capability. Changing a default does not migrate all existing sessions.

## CLI works in Terminal but not in Michi

1. Confirm the CLI is on the backend machine. Installing it on the desktop does not install it on a remote server.
2. In a terminal on that machine, locate the executable and check its version. macOS/Linux examples: `command -v kiro-cli`, `command -v claude`, `command -v codex`. On Windows use `where kiro-cli`, `where claude` or `where codex`.
3. Desktop applications and remote backends started over a non-login SSH shell do not necessarily inherit interactive shell startup files or version-manager PATH. Michi adds the usual user install folders that exist (`~/.local/bin`, `~/.toolbox/bin`, `~/.npm-global/bin`, and on macOS/Linux `/usr/local/bin` and `/opt/homebrew/bin`) to the PATH of every agent process it starts, and also looks for a bare MCP server command in `~/.mcp-broker/bin`. For anything else, configure an absolute executable override.
4. Authenticate/configure that runtime using its supported local mechanism under the same user/home the backend runs as.
5. Restart Michi after environment changes and test a small request.

Supported launch variables include `KIRO_CLI_BIN`, `CLAUDE_CLI_BIN`, `CODEX_CLI_BIN`, optionally `CODEX_HOME`, and `MICHI_ANTIGRAVITY_BIN` for the opt-in Antigravity runtime (otherwise `agy` is searched on PATH, then `~/.local/bin`). Of these, the macOS background service passes through only `KIRO_CLI_BIN`; see below. Do not paste credentials into a prompt or into a shared diagnostic transcript. See `runtimes` for provider details.

## Pi provider credentials

Pick the provider and model with Settings › Runtime & model › Model › **New chats**: its chip opens the model picker, which lists every provider the bundled Pi SDK registers (**Search providers** filters a long list; one with **No chat models** can't be chosen). An API-key provider then shows its **<provider> API key** row with **Verify**. **OpenAI-compatible** connects your own Chat Completions endpoint: **Base URL**, **Model ID** and **Endpoint API key**, then **Save endpoint**; its models come from the endpoint's `/models` list or the ID you typed. On a local or desktop backend `OPENAI_COMPATIBLE_BASE_URL` and `OPENAI_COMPATIBLE_API_KEY` set them instead. Amazon Bedrock supports an AWS Profile, Bearer Token, Access Keys or the SDK default credential chain, plus region and optional credential refresh command.

On a local or desktop backend, existing environment variables take precedence over saved settings: AWS variables over saved Bedrock configuration, and a provider's API-key variable (for example `ANTHROPIC_API_KEY`) over a key saved in Settings. Hosted per-user keys come only from the user's encrypted vault. If Michi uses an unexpected account/region, inspect which credential source is active without printing secrets. Credential presence is not proof of valid access to a chosen model.

Local credentials are stored in `~/.michi/config.json`; hosted per-user keys use a separate encrypted vault. Use `privacy-and-data` for storage boundaries.

## Pi web search

Local and desktop backends, including one reached by remote or browser access, offer web search; hosted multi-user deployments other than Railway do not. In Settings › Runtime & model › Web search, set Search provider to Jina Search or Tavily and save its API key. The key stays on the backend with the other provider keys. On a local or desktop backend `JINA_API_KEY` / `TAVILY_API_KEY` take precedence; a hosted (Railway) deployment keeps each user's key in its encrypted vault and ignores those variables. Settings only shows whether a key is saved. New Pi chats then receive `web_search` and `fetch_content`; choose Disabled to remove them. Queries go to the chosen provider, and `fetch_content` fetches public pages from the backend machine. `MICHI_WEB_SEARCH_ENABLED=0` hides the feature on any backend.

## Dictation

**Dictate** in every composer turns speech into text through Kiro's voice service, whatever runtime the chat uses. A Michi backend relays the audio with the kiro-cli sign-in of the machine it runs on: the desktop app uses its own backend and this computer's sign-in, even for a remote workspace, and falls back to the workspace's backend when this computer has no usable sign-in; a browser or phone uses the workspace's backend. While it listens the composer says **Listening…**; it stops after 2 minutes or 30 seconds of silence. By default you hold right ⌥; Settings › Keyboard shortcuts › Composer › **Dictate** records another key and switches **Hold** / **Toggle**, and **Reset** restores it. Settings › Runtime & model › Chats › **Dictation language** is **Automatic** (detects Mandarin, English, Japanese, Korean and Spanish) or one language, which is faster. On macOS the app asks once for microphone access. A notice names a problem: **Kiro sign-in expired · Run kiro-cli login**, **Dictation isn’t enabled for this account**, **Microphone is blocked** (with **Open settings**), **Kiro is busy. Try again in a moment**, **Dictation stopped at 2 minutes**.

## Update an installed checkout

Preserve local source edits, pull the public `main` branch, run `npm install`, and rebuild the relevant target from the installation checkout. Follow the repository README for the platform you use. A local development commit is available to others only after publication.

On macOS, updating quits/replaces the app. On Linux it restarts a launcher-managed web server if it was running; on a Linux remote backend (a data directory with `remote.env`) it builds the new release beside the running one, then switches to it, interrupting running chats and restoring the old build if the new one fails to start. It keeps that old build for rollback and removes older releases (see `remote-backend`). On Windows it rebuilds the desktop installation. Preserve installation-source modifications first: macOS/Linux guard tracked local changes unless forced, but the Windows updater/bootstrap paths can reset them without the same protection. Forced update is not a routine recovery step.

In a browser, **Settings › Update** shows the build the serving machine runs. **Check for updates** looks for newer commits on its branch and offers **Update now**, which, once you confirm, runs `michi update` there and reloads into the new version.

Crew updates have a second step: `michi update`, then Sync the existing Michi Crew Runtime App in Crew. On a Linux remote backend, an App prepared from `~/.local/share/michi/devdesktop/current` follows updates without this Sync until the App files change (see `crew`). Approve a changed MCP launch and restart the Gateway when required by the Crew guide. Do not uninstall the App or create a second one as an update shortcut.

## Desktop windows and the menu bar

Every notification Michi raises comes from its backend: approvals and questions in your conversations, finished conversations, Agent Runs, scheduled jobs (a run that waits for approval, or one that finished with **Notify** on), and your agent's own: what needs you in Today, its posts, and a conversation it started that finished. **Settings › Notifications › Notify me** is one level for all of them: **All**; **Only when something needs me** (approvals, questions, what needs you in Today, and a task of yours that failed); or **Off**. You can also ask your agent in its conversation to change it. Michi stays quiet about what you are looking at. While Michi's windows are open they show notifications; while none is, the desktop app does, and a click opens what it is about. An approval notice is titled with the thread's name and reads **Approve: <tool>**; a finished conversation's shows the first line of the answer (at most 80 characters), or **Done**.

In the desktop app, **Settings › Notifications › Menu bar** (**Notification area** on Windows) decides what stays once the windows are closed. **Keep Michi in the menu bar** (macOS; **Keep Michi in the notification area** on Windows), on by default, keeps Michi running after the last window closes, with your agent's status and what needs you in its menu, so check-ins and notifications go on; quit with **Quit Michi** in that menu. On macOS, **Hide the Dock icon when no windows are open** requires it; the installed Windows app also offers **Open Michi at login**. Browsers and phones do not offer these.

In the macOS app, **Settings › Appearance › Advanced › Window glass** turns window vibrancy off in every window, as launching with `MICHI_NO_VIBRANCY=1` does; turn it off if drawers or ⌘K flicker. The choice stays with that Mac.

The desktop app keeps the computer from sleeping only while its backend has work in progress: a chat turn (scheduled runs and check-ins included), an active Agent Run, a running workflow, or background subagents and commands. The display can still sleep. `"preventSleep": true` in `~/.michi/config.json` keeps it awake whenever the app runs, and `false` never does; Settings has no row for it.

## Keep the backend running on macOS

In the installed macOS app, **Settings › Machines › Local › Keep Michi running after you quit** (Settings › Scheduled jobs links to it, and the Scheduled page offers **Run in background** while it is off and jobs exist) runs the bundled backend as a per-user launchd LaunchAgent (`com.michi.backend`, `~/Library/LaunchAgents/com.michi.backend.plist`; state in `~/.michi/service.json`). It keeps running after you quit the app, starts when you log in, and the app attaches to it on the same loopback port. Other platforms, development runs and browsers do not offer it. If the service does not start, the app uses its own backend for that session; see `service.err.log` in the log directory (default `~/.michi/logs`).

The service always binds to 127.0.0.1 with remote access off. It does not inherit the app's environment: it receives `PATH`, `HOME`, `USER`, `LOGNAME`, `SHELL`, `LANG`, `LC_ALL`, `LC_CTYPE`, `TMPDIR`, `MICHI_DATA_DIR`, `MICHI_CONFIG_DIR`, `MICHI_DEFAULT_RUNTIME`, `MICHI_ENABLED_RUNTIMES` and `KIRO_CLI_BIN` when set, and reads `~/.michi/.env` itself (existing values win). Put other variables, such as `CLAUDE_CLI_BIN`, `CODEX_CLI_BIN`, `CODEX_HOME`, `MICHI_ENABLE_ANTIGRAVITY` or provider API-key variables, in `~/.michi/.env`. Quitting and reopening the app leaves the service running; turn the setting off and on to apply a changed `~/.michi/.env`. A new app build restarts it at the next launch.

## Directory and deployment overrides

`MICHI_DATA_DIR`, `MICHI_CONFIG_DIR` and `MICHI_LOG_DIR` choose state/config/log locations in supporting modules. The skill library follows `MICHI_CONFIG_DIR`; the skill mounts Michi generates for runtimes follow `MICHI_DATA_DIR`. `MICHI_ENABLED_RUNTIMES` (comma-separated ids) limits registration to the listed runtimes. Use `none` to start the web UI without the default runtimes; a set list must include `acp-registry` for ACP Registry agents. `MICHI_DISABLE_COMPANION=1` keeps your agent's watcher and check-ins from starting (you can still talk to it); it also does not start when scheduled jobs are off (`MICHI_SCHEDULED_JOBS=0`). Node.js 22.19+ is the source/remote baseline. The backend's default repository port and installed web launcher's port differ; use the actual printed address.

Development launchers, updates and Electron packaging can stop processes or replace the app. They are not read-only diagnostic commands. For remote deployment use `remote-backend` rather than a local desktop launch recipe.

Success check: the intended backend reports the expected runtime/model, a small request works, and the chosen settings survive reopening the relevant UI. If not, retain the error and inspect that backend's effective configuration source.

Related documents: `runtimes`, `permissions`, `crew`, `remote-backend`, `troubleshooting`.
