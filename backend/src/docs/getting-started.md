# Getting started with Michi

Applies to: ordinary chats in desktop/web, with local or connected remote backends. Source checked: 2026-11-12. Runtime availability depends on the backend installation. This is a source-reviewed guide, not a live test of your credentials.

## Install, launch and update

On macOS (Apple Silicon), use the desktop release linked from the repository README, or install from the public source:

```bash
curl -fsSL https://raw.githubusercontent.com/michiworks/Michi/main/install.sh | bash
```

The source installer uses `~/Michi` and installs the macOS application at `~/Applications/michi.app`. The default application state and configuration live under `~/.michi`; your workspace project folder is separate. A standalone desktop bundle does not include the source checkout required for Crew's portable App.

For a source checkout on supported platforms, install Node.js 22.19+ and run `npm install` followed by `npm run dev`. Open the printed frontend URL (normally `http://localhost:3001`). Configure the desired runtime on the backend machine; agent CLIs are not bundled. See the repository README for platform-specific desktop builds.

For an existing source installation, preserve local changes, pull the public `main` branch, reinstall dependencies and rebuild the desired target. On macOS `npm run electron:build` quits Michi and replaces the installed app. Development launchers and packaging can stop processes; they are not read-only diagnostics. Use `remote-backend` for remote server lifecycle instructions.

## 1. Choose where work runs

Michi does not ask for a workspace when it first opens. Until you create one, chats you start from Home go to **Chats**, a workspace with no folder. When the agent needs your project, create a workspace with **New workspace** and point it at your project folder. For a remote workspace, choose the saved connection and a path that exists on that server. The backend owns chat data, runtime processes and filesystem operations for the workspace.

Use a disposable project folder while learning so that you can inspect a small file-writing exercise.

Success check: the workspace shows the intended folder and backend. A laptop path is not automatically available to a remote backend.

## 2. Connect one runtime

Open Settings → Runtime & model for the backend you are using. Choose an available runtime and model. A runtime is the agent engine; a model is the model it uses.

| Runtime | What must be ready on the backend machine |
| --- | --- |
| Kiro | `kiro-cli` installed and authenticated |
| Kiro Crew | Official local Gateway running; complete `crew`, including required Michi MCP and sessionApproval |
| Pi | Provider credentials configured; no separate agent CLI |
| Claude | Claude CLI installed and authenticated/configured |
| Codex | Codex CLI installed and authenticated/configured |
| Antigravity | Off by default: the backend must start with `MICHI_ENABLE_ANTIGRAVITY=1` (or `antigravity` in `MICHI_ENABLED_RUNTIMES`); `agy` installed and signed in |

The desktop app does not bundle agent CLIs. A listed runtime may be unavailable, and opening Michi does not prove provider authentication works. See `runtimes` for prerequisites.

Choose Ask while learning. With Use global permissions enabled in Settings → Runtime & model → Chats, the backend's global mode applies and per-chat permission controls are hidden. See `permissions` for each choice's scope.

## 3. Complete a first task

Send this in a new chat from Home (with that workspace selected) or the workspace composer:

> Tell me the workspace directory you are using. Read the top-level filenames and explain what is here in three sentences. Do not edit files or run project scripts.

Inspect the actual tool activity. A convincing explanation alone does not establish that the agent inspected the correct directory. Compare its folder and filenames with your project.

Then try this in a disposable workspace:

> Create `michi-first-task.md` containing a short summary of this folder. Read it back and show the path. Do not change any other files.

If a permission card appears, inspect the operation and choose Allow once. Low-risk reads can run automatically, and upstream policies can auto-approve operations. A particular prompt is not guaranteed to produce a card.

Success check: the file exists on the backend machine, its contents match the request, and the agent explains its verification. Retain any failure and find the symptom in `troubleshooting`.

## 4. Resume and branch

Reopen the same conversation under its workspace in the Conversations sidebar (**By project**; **Recent** lists threads by activity), or press ⌘K, which lists recent threads first and searches messages on every connected backend, and ask a follow-up. Michi saves history; native session restoration depends on the runtime and settings. See `sessions-and-recovery`.

Create a branch for another direction with inherited context. For example:

> Create two research branches: one for a simple implementation and one for an extensible design. Compare the findings here before editing anything.

Explicitly ask when you want split work. `spawn_agent {surface: "thread"}` opens up to five branch chats with this chat's permission setting. The deprecated `spawn_branches` name also works when Agent Runs are off. A spawned branch can fan out once more, and at most 20 agent-spawned branches grow from one conversation; past that, branch by hand. Conversation branches do not automatically isolate project files. See `concepts-and-context` and `common-workflows` before parallel implementation.

## 5. Keep useful results

Use Artifacts for reusable specs, reports, files, images and links. Ask the agent to save a summary as an Artifact, then reference its name with `@` in another prompt. Favoriting an Artifact moves it to the Artifacts drawer's Favorites group, and a new chat's first message names it; it does not send the full document on every turn, and the agent finds other Artifacts with `list_artifacts` and `search_artifacts`.

Use a thread's Export action for a Markdown transcript. A transcript is useful for reading and sharing, but is not a full restorable application backup. See `files-and-artifacts` and `data-and-backups`.

## 6. Keep a living Page

Open **Pages** for native documents, child pages and database views. Click **+** to start text, or choose **Other blocks** for another native block. Use **Page actions → Layout preferences** to describe how this page should be organized. To ask about the page you are on, open the Pages **Assistant**: your agent's panel (⌘J; it carries your agent's name, Michi unless you renamed it), whose **⋯** menu has **New conversation** and **History…**.

A remote connection's pages, workspace homes, databases and tasks show in Pages, read through that connection (its homes are written by that machine's own Pages upkeep); your agent's ⌘J panel cannot read a remote page yet. Automatic updates require Michi to run (it is off until you turn it on with Get started's **Start** or its switch in **Settings → Michi**), workspace maintenance to be enabled, the page tree not to be excluded, and an available Background work runtime in **Settings → Michi → Model** (the Settings page is named after your agent: Michi unless you renamed it); saving a preference does not start an update. See `pages-and-components`, `pages-maintenance` and `page-component-design` before relying on automation or generating custom components.

## Get help

If a chat disconnects, reopen it before repeating the task; the backend may still be working. Use Stop to request cancellation. A remote backend, the macOS background service (Settings → Machines → Local → Keep Michi running after you quit) or a Linux `michi start` server keeps running after you close the desktop app or browser. Otherwise local execution ends when the app's backend process stops.

Ask: “Consult Michi's built-in docs and diagnose this error. Distinguish documented behavior from what you actually checked.” The agent can call `michi_docs` when available. If Michi tools are missing, open the human guide directly; a missing docs tool cannot diagnose itself.

Related documents: `help`, `runtimes`, `permissions`, `common-workflows`, `troubleshooting`.
