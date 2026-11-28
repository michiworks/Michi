# Configure Michi, credentials and updates

Applies to: installed desktop/web, source checkouts and remote backends. Shell examples use macOS/Linux syntax unless stated otherwise. Source checked: 2026-11-12. Configuration is backend-specific; some credential/Electron paths do not honor every directory override.

## Pages and Pages upkeep settings

**Settings → Michi → Model → Background work** (the Settings page is named after your agent: Michi unless you renamed it) chooses the runtime/provider/model for background maintenance and automatic memory extraction: **Same as conversations** or **Custom** (Claude, Pi, Codex or Kiro; Pages upkeep can't use Kiro Crew or Antigravity). The Pages Assistant does not use it. An Assistant conversation runs on the global runtime and model from Settings → Runtime & model (or, when that runtime can't host the Assistant, as with Crew or Antigravity, the first one that can) until you pick a runtime, model or reasoning in its composer; that conversation then keeps its pick. Without a reasoning pick it uses **Settings → Michi → Model → Reasoning** (default: the global level, at most High); your agent's check-ins run on that conversation's runtime and model at that reasoning (see `concepts-and-context`). Ordinary workspace conversations retain their own settings. Pages and Pages upkeep support the local backend only. See `pages-maintenance` for workspace enablement, page-tree exclusions and runtime checks.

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
| `config.json` under `MICHI_CONFIG_DIR` | Runtime/model/UI preferences in supporting modules | Default `~/.michi`; provider credentials and Electron settings still use `~/.michi/config.json`, and saved remote-connection records use `config.json` under `MICHI_DATA_DIR`. UI preferences kept there (such as Trash retention, notifications and Digest) win over each browser's copy, so every browser, the phone and the app share them; per-device ones (such as Window glass and Reduce motion) stay in each browser or app |
| `skills/` and `skills-state.json` under `MICHI_CONFIG_DIR` | The Michi skill library and which of its skills are off | Default `~/.michi`; managed in Settings › Skills or by hand; see `skills` |
| Frontend `.env.local` / Vite mode files | Renderer build-time `VITE_*` values | Not a live backend runtime-setting mechanism |

Restart the owning process after changing startup environment. A helper command does not necessarily load the desktop `.env`; Crew custom preparation requires its environment to be passed explicitly as described in `crew`.

## Change settings in a conversation

In an ordinary chat or your conversation with Michi, ask for the current setting or a change. `read_settings` searches live values on the backend serving that chat, including its defaults and the conversation’s saved runtime and model. Device-only settings show where they are managed. `update_settings` can change desktop/web message text size, notification level and the default runtime. An open window connected to that backend takes the new size and notification level. A runtime change affects new chats. On a multi-user hosted backend, the tools read the caller’s runtime settings and can change their default runtime. The installation’s shared UI preferences are unavailable there.

## Which settings affect an existing chat?

| Setting | Scope and timing |
| --- | --- |
| Runtime in Settings → Runtime & model (shown when more than one runtime is available) | New chats; existing chats keep their runtime |
| Provider/model/reasoning | Depends on runtime and the current chat's controls; verify the next response's effective choice |
| Follow-up questions (Settings → Runtime & model → Chats: 0, 1, 2 or 3) | 0 stops asking for them from the next turn; 1–3 is how many each chat shows. On a phone they start folded under **Explore further** unless **Expand on phone** is on |
| Global permissions | Ordinary chats on that backend, scoped by owner when hosted; applies from the next turn |
| Per-chat permissions | Used when global control is off; individual choices are preserved while global control is on |
| Native Resume | Per runtime; changes future cold restoration, not already-live sessions |
| Native Fork | Per runtime; changes future child creation, independently of Native Resume |
| Claude subagent defaults (Model, Effort) | Claude CLI subagents and workflow agents that name no model or effort of their own; Claude processes started after the change (new chats), not live ones. Default: the chat's model and effort |
| Crew Memory default | New Crew chats; existing chats keep their mode, forks inherit it |
| Custom Agents / Agent Runs | Settings › Experimental › Agent Runs (server pref `enableAgentRuns`); no restart |

A disabled or absent control may mean the current runtime does not expose that capability. Changing a default does not migrate all existing sessions.

## CLI works in Terminal but not in Michi

1. Confirm the CLI is on the backend machine. Installing it on the desktop does not install it on a remote server.
2. In a terminal on that machine, locate the executable and check its version. macOS/Linux examples: `command -v kiro-cli`, `command -v claude`, `command -v codex`. On Windows use `where kiro-cli`, `where claude` or `where codex`.
3. Desktop applications do not necessarily inherit interactive shell startup files or version-manager PATH. Configure an absolute executable override when needed.
4. Authenticate/configure that runtime using its supported local mechanism under the same user/home the backend runs as.
5. Restart Michi after environment changes and test a small request.

Supported launch variables include `KIRO_CLI_BIN`, `CLAUDE_CLI_BIN`, `CODEX_CLI_BIN`, optionally `CODEX_HOME`, and `MICHI_ANTIGRAVITY_BIN` for the opt-in Antigravity runtime (otherwise `agy` is searched on PATH, then `~/.local/bin`). Of these, the macOS background service passes through only `KIRO_CLI_BIN`; see below. Do not paste credentials into a prompt or into a shared diagnostic transcript. See `runtimes` for provider details.

## Pi provider credentials

Configure the provider in Settings → Runtime & model (Provider and Model rows in its Model section). API-key providers need the selected provider's credentials. Amazon Bedrock supports an AWS Profile, Bearer Token, Access Keys or the SDK default credential chain, plus region and optional credential refresh command.

On a local or desktop backend, existing environment variables take precedence over saved settings: AWS variables over saved Bedrock configuration, and a provider's API-key variable (for example `ANTHROPIC_API_KEY`) over a key saved in Settings. Hosted per-user keys come only from the user's encrypted vault. If Michi uses an unexpected account/region, inspect which credential source is active without printing secrets. Credential presence is not proof of valid access to a chosen model.

Local credentials are stored in `~/.michi/config.json`; hosted per-user keys use a separate encrypted vault. Use `privacy-and-data` for storage boundaries.

## Pi web search

Local and desktop backends, including one reached by remote or phone access, offer web search; hosted multi-user deployments other than Railway do not. In Settings → Runtime & model → Web search, set Search provider to Jina Search or Tavily and save its API key. The key stays on the backend with the other provider keys. On a local or desktop backend `JINA_API_KEY` / `TAVILY_API_KEY` take precedence; a hosted (Railway) deployment keeps each user's key in its encrypted vault and ignores those variables. Settings only shows whether a key is saved. New Pi chats then receive `web_search` and `fetch_content`; choose Disabled to remove them. Queries go to the chosen provider, and `fetch_content` fetches public pages from the backend machine. `MICHI_WEB_SEARCH_ENABLED=0` hides the feature on any backend.

## Update an installed checkout

Preserve local source edits, pull the public `main` branch, run `npm install`, and rebuild the relevant target from the installation checkout. Follow the repository README for the platform you use. A local development commit is available to others only after publication.

On macOS, updating quits/replaces the app. On Linux it restarts a launcher-managed web server if it was running; on a Linux remote backend (a data directory with `remote.env`) it builds the new release beside the running one, then switches to it, interrupting running chats and restoring the old build if the new one fails to start. It keeps that old build for rollback and removes older releases (see `remote-backend`). On Windows it rebuilds the desktop installation. Preserve installation-source modifications first: macOS/Linux guard tracked local changes unless forced, but the Windows updater/bootstrap paths can reset them without the same protection. Forced update is not a routine recovery step.

Crew updates have a second step: `michi update`, then Sync the existing Michi Crew Runtime App in Crew. On a Linux remote backend, an App prepared from `~/.local/share/michi/devdesktop/current` follows updates without this Sync until the App files change (see `crew`). Approve a changed MCP launch and restart the Gateway when required by the Crew guide. Do not uninstall the App or create a second one as an update shortcut.

## Desktop windows and the menu bar

Every notification Michi raises comes from its backend: approvals and questions in your conversations, finished conversations, Agent Runs, scheduled jobs (a run that waits for approval, or one that finished with **Notify** on), and your agent's own: what needs you in Today, its posts, and a conversation it started that finished. **Settings → Notifications → Notify me** is one level for all of them: **All**; **Only when something needs me** (approvals, questions, what needs you in Today, and a task of yours that failed); or **Off**. You can also ask your agent in its conversation to change it. Michi stays quiet about what you are looking at. While Michi's windows are open they show notifications; while none is, the desktop app does, and a click opens what it is about.

In the desktop app, **Settings → Notifications → Menu bar** (**Notification area** on Windows) decides what stays once the windows are closed. **Keep Michi in the menu bar** (macOS; **Keep Michi in the notification area** on Windows), on by default, keeps Michi running after the last window closes, with your agent's status and what needs you in its menu, so check-ins and notifications go on; quit with **Quit Michi** in that menu. On macOS, **Hide the Dock icon when no windows are open** requires it; the installed Windows app also offers **Open Michi at login**. Browsers and phones do not offer these.

In the macOS app, **Settings → Appearance → Advanced → Window glass** turns window vibrancy off in every window, as launching with `MICHI_NO_VIBRANCY=1` does; turn it off if drawers or ⌘K flicker. The choice stays with that Mac.

## Keep the backend running on macOS

In the installed macOS app, **Settings → Machines → Local → Keep Michi running after you quit** (Settings → Scheduled jobs links to it, and the Scheduled page offers **Run in background** while it is off and jobs exist) runs the bundled backend as a per-user launchd LaunchAgent (`com.michi.backend`, `~/Library/LaunchAgents/com.michi.backend.plist`; state in `~/.michi/service.json`). It keeps running after you quit the app, starts when you log in, and the app attaches to it on the same loopback port. Other platforms, development runs and browsers do not offer it. If the service does not start, the app uses its own backend for that session; see `service.err.log` in the log directory (default `~/.michi/logs`).

The service always binds to 127.0.0.1 with remote access off. It does not inherit the app's environment: it receives `PATH`, `HOME`, `USER`, `LOGNAME`, `SHELL`, `LANG`, `LC_ALL`, `LC_CTYPE`, `TMPDIR`, `MICHI_DATA_DIR`, `MICHI_CONFIG_DIR`, `MICHI_DEFAULT_RUNTIME`, `MICHI_ENABLED_RUNTIMES` and `KIRO_CLI_BIN` when set, and reads `~/.michi/.env` itself (existing values win). Put other variables, such as `CLAUDE_CLI_BIN`, `CODEX_CLI_BIN`, `CODEX_HOME`, `MICHI_ENABLE_ANTIGRAVITY` or provider API-key variables, in `~/.michi/.env`. Quitting and reopening the app leaves the service running; turn the setting off and on to apply a changed `~/.michi/.env`. A new app build restarts it at the next launch.

## Directory and deployment overrides

`MICHI_DATA_DIR`, `MICHI_CONFIG_DIR` and `MICHI_LOG_DIR` choose state/config/log locations in supporting modules. The skill library follows `MICHI_CONFIG_DIR`; the skill mounts Michi generates for runtimes follow `MICHI_DATA_DIR`. `MICHI_ENABLED_RUNTIMES` (comma-separated ids) limits registration to the listed runtimes. Use `none` to start the web UI without the default runtimes. `MICHI_DISABLE_COMPANION=1` keeps your agent's watcher and check-ins from starting (you can still talk to it); it also does not start when scheduled jobs are off (`MICHI_SCHEDULED_JOBS=0`). Node.js 22.19+ is the source/remote baseline. The backend's default repository port and installed web launcher's port differ; use the actual printed address.

Development launchers, updates and Electron packaging can stop processes or replace the app. They are not read-only diagnostic commands. For remote deployment use `remote-backend` rather than a local desktop launch recipe.

Success check: the intended backend reports the expected runtime/model, a small request works, and the chosen settings survive reopening the relevant UI. If not, retain the error and inspect that backend's effective configuration source.

Related documents: `runtimes`, `permissions`, `crew`, `remote-backend`, `troubleshooting`.
