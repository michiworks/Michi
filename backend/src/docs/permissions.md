# Permissions and tool approvals

Applies to: ordinary chats on local/remote backends; hosted settings are owner-scoped. Source checked: 2026-12-13. Agent Runs use their own effective policy. Native sandbox and governance behavior depends on the runtime.

## Choose the mode in Michi

Open Settings › Runtime & model › Chats. **Use global permissions** applies one **Permission mode** to ordinary chats on that backend and hides per-chat composer controls. Turn it off to choose a mode in each chat; the row then reads **Set in each chat**. Individual choices are preserved while global control is enabled and restored when it is disabled. New chats default to Ask. While YOLO is the global mode and Claude is available, the row notes **Turning YOLO on or off restarts Claude chats; their running workflows stop.** Its **?** tip says **Agent Runs follow the chat’s mode within their own access** and names the runtimes that run YOLO as Trust.

The composer's permission chip shows the chat's mode with its own mark (YOLO is ⏵⏵, and the chip turns red), and its menu lists every mode: Ask, Approve for me, Trust and YOLO. A mode the chat's runtime lacks is greyed out with **Not on** and the runtime's name. Claude and Codex offer YOLO. Kiro V3, the default Kiro engine, and Pi offer Approve for me. Kiro, Crew, Pi, ACP registry agents and Antigravity (an opt-in runtime) have no YOLO: an existing YOLO choice displays as Trust there, with the same execution behavior. An Approve for me choice displays and runs as Ask on any other runtime, including Crew, Antigravity, Claude, Codex and Kiro v2. While a reply runs, the mode and model controls say **Available when the reply ends**. Local and remote backends each own their settings; hosted settings are scoped to the authenticated user. Delegated Agent Runs inherit the spawning chat’s mode and durable grants within their own permission ceiling.

## Ask, Trust and YOLO

- Ask: prompts for changes and tools requiring approval. Native read-only tools can run automatically. Pi also asks for unknown/external MCP tools. Michi's own conversation tools run without a permission card on every runtime, Crew included: reading Michi docs, skills, settings and workflow templates, threads, messages, panes, pages, tasks, scheduled jobs and Agent Runs; listing and searching Artifacts; recording a turn's overview, title and follow-ups; asking you a question, and showing blocks or a message in the reply; messaging another thread (with its own approval when requested); proposing a multi-model plan, a workflow or a delegation policy, or running a saved workflow, where its card (or your trust in the recipe) is the consent (a multi-model plan's branches copy the proposing chat's own permission setting); listing ready models; and Michi Memory. In Ask, a `spawn_agent` call that the chat's confirmed delegation policy settles (a task class it has a rule for, or a profile within a rule's access) also runs without its own card. Michi's page, artifact, scheduled-job, link, image, web, branch and other Agent Run actions ask on Kiro, Crew, Claude and Pi, except that in Pi Michi's branch, artifact, todo, image and web-read tools (`spawn_agent {surface: "thread"}`, its deprecated name `spawn_branches`, `save_artifact`, `update_artifact`, `todo`, `show_image`, `web_search`, `fetch_content`) also run without a card; Pi's `open_url` still asks. Codex and Antigravity run every Michi tool without a card; the tools keep their own approvals.
- Always allowed: in every mode and on every runtime, chats run Michi's own conversation tools above without a card, Michi Memory's `memory_search`, `memory_save`, `memory_update` and `memory_delete` and the Artifacts reads `list_artifacts` and `search_artifacts` included. Each tool applies its own scope and confirmation rules.
- Always asks: `delete_artifact`, `update_workspace_instructions`, `update_user_instructions`, `edit_skill`, `save_workflow` and `edit_custom_agent` (except its `list`) show their own card for every change, and `manage_threads` for a move to Trash, in Ask, Trust and YOLO and on every runtime, Codex included; a `delete_artifact` call that deletes several shows one card listing them all. `edit_bot` and a Bot’s `change_routine` show the same kind of card for what does not change at once (see `configuration`). Only the card's approving choice (**Delete**; **Save** or **Remove** for instructions) approves; a grant, session-wide trust, no answer or a chat with nobody to ask never does. The instructions card (**Change instructions for “<workspace>”?**, or Add or Remove) shows changes as a diff with expandable unchanged context, and nothing is saved if the instructions changed while it was open; Agent Runs, Pages upkeep and the conversation in the ⌘J panel do not get the tool. Another MCP server's tool named `list_artifacts`, `search_artifacts` or `delete_artifact` is not Michi's: it follows the chat's mode like any other tool.
- Dangerous calls in turns started by Michi: in a chat in Ask they ask whatever its grants say. In Trust and YOLO they run. See [What asks in turns started by Michi](#what-asks-in-turns-started-by-michi).
- Trust: automatically approves tools while retaining any native sandbox. For example, Codex allows workspace writes but retains sandbox restrictions.
- YOLO: automatically approves tools and requests full native access where supported. Claude uses its bypass mode and Codex uses full access. Kiro, Pi and Antigravity Trust and YOLO have the same backend auto-approval behavior; Michi does not add an OS sandbox for them.
- Approve for me (Kiro V3 and Pi): Ask, with workspace edits running without a card; anything else asks as in Ask. On Kiro V3, read-only shell commands run without a card too, and Kiro's own trust classifier is added: it judges what no rule settles, approves routine work, blocks actions it considers risky and sends an ordinary approval card when it is unsure. Michi does not see or record the operations Kiro approves itself; they appear as ordinary tool calls, and each classifier decision is an extra Kiro model call. On Pi it is rule-based, with no model call: Michi checks each call itself, so it also logs what it approved.

## What asks in turns started by Michi

Michi decides by who started the turn. A turn you sent follows the chat's mode, whatever it read: a web page, another MCP server's results, what a check-in wrote. Two kinds of turn are Michi's:

- **Started by Michi:** Michi, not you, sent the turn's message. That covers a conversation your agent started that you have not written in, a follow-up it sent, or a message another conversation's agent relayed.
- **A check-in's own turn:** nobody is there to answer, so whatever is not a read or a local change is refused.

In Trust and YOLO, a turn started by Michi runs as one of yours does: a dangerous call, an Agent Run or a branch starts without a card. To have them ask, set the chat, or the global mode, to Ask. A Bot's conversation asks before anything leaves the machine in every mode.

In a chat in Ask, a dangerous call in a turn started by Michi asks on a card with only Deny and Allow once, whatever an **Always allow this tool** grant or session-wide trust says. So does starting an Agent Run or a branch, or sending a Run more input: that work would not count as started by Michi. Everything else runs without asking.

| Dangerous call | Examples |
| --- | --- |
| A push, or a change to the default branch | git push, merging or checking out main/mainline/dev, gh pr merge, an MCP tool named push or merge |
| A deploy or a cloud change | AWS, kubectl, helm, terraform, pulumi, cdk or sam writes, publishing a package, a make target or script named deploy/release/publish |
| A code review or its comments | cr, gh or glab writes, an MCP tool that comments, reviews or opens a pull request |
| A message or email | mail and sendmail, git send-email, an MCP tool that sends, posts, replies, forwards or invites |

Other calls that leave the machine run without asking in turns started by Michi, in Ask too: curl or wget sending data, ssh/scp/rsync, `open_url`, other MCP write tools. So do commands Michi cannot read (sh -c on an expansion, inline code, another agent CLI), web reads and credential reads. If the work started from content someone else wrote, its cards say so. Creating a scheduled job asks on its own card. Saves to memory keep their own rules. Approve for me is off in turns started by Michi.

When you ask your agent for a new conversation in your own message, it starts it without a card, whatever that turn read. One it starts in a turn you did not send (a worker report, a reply from another conversation) asks first. A conversation your agent starts in a git repository opens on its own worktree and `michi/…` branch, so its edits stay off your checkout. Once that conversation is deleted, archived or idle for 14 days, Michi removes the worktree and branch, but only when nothing would be lost: uncommitted or staged edits, untracked files that are not ignored, commits no other branch, tag or remote has, a checkout moved off its branch, or a turn, session or process working there keep them. Reopening or writing to the conversation makes the worktree again from its branch, or from the commit it started at.

A message an agent on another of your machines sends with `send_to_thread` goes straight into the thread it names here, and that turn counts as started by Michi. A new thread, an Agent Run (`spawn_agent`) or a scheduled job (`create_scheduled_job`) it asks for in one of this machine's workspaces starts immediately by default. **Settings › Machines › Ask before other machines start tasks** makes new requests wait for you on this machine, in the Needs you queue and on Today: the card shows the machine and the time, **Start a thread in <workspace>**, **Start an Agent Run in <workspace>** or **Create a scheduled job in <workspace>**, a From line, the first message, the Run's task or the job's schedule and prompt, and what it will run with, with **Deny** and **Allow once**. The asking machine never sends a runtime, model or permission policy: a Run follows this workspace's delegation policy and gets the guarded Ask a Run from outside content gets. Deny tells the thread that asked.

Network: on Linux, a Codex Run an agent delegated reaches the internet when its policy allows Browse and nobody would have to be asked: its parent chat is in Trust or YOLO and the turn is not a check-in's own. Its commands go through Codex's network proxy with every public site allowed; this computer's services (Michi's own on `127.0.0.1` among them) and the private and cloud-metadata addresses Michi tried stay refused. An online Run never reads the locations above, whether it writes or not, and before it starts Michi also names every secret-named file in its working folder (an `.env`, a key) for its sandbox to deny, since the sandbox denies paths, not names; when that scan stops short, past 50,000 entries or at a folder it cannot read, the Run stays offline. A workflow's `agent()` step follows the chat that started the run the same way. A Run you start yourself stays offline, as does every Run on other platforms. An offline Run's shell has no network; one that writes still gets, on Linux, a loopback of its own for its tests. Codex's own web search follows Browse whatever the shell can reach. Claude, Kiro and Pi Runs have no sandbox of their own and are unchanged.

How each runtime enforces it (in Ask):
- Pi: every call passes Michi's policy.
- Claude: Michi's PreToolUse hook sends the calls that must ask to Michi, past your own allow rules and YOLO.
- Codex: a turn started by Michi runs sandboxed with network off and on-request approval, so a command that needs more asks Michi.
- Kiro: a turn started by Michi switches to `michi-guarded--<agent>` in `~/.kiro/agents`, a copy of the chat's agent that pre-approves only reads. A Kiro V3 mode with no agent file to copy (autonomous, for example) runs it on vibe instead, which asks before commands and file writes. Before the chat's next turn of yours it goes back to that mode, also after a restart. If Kiro does not confirm a switch, the turn does not run.

Known limitations:
- Commands are judged from their text. A script the agent wrote and then runs, a git alias, or a make target that does not name a release step reads as local, so what it sends out does not ask. Only Codex has a network-off sandbox underneath.
- On Kiro, tools the chat's own Kiro agent pre-approves (its allowedTools) run without asking.
- Another MCP server's tool is judged by its annotations when a runtime passes them, else by its ACP kind or name. Its name says whether a write is dangerous.

## Approve for me details

On Pi, Approve for me runs a call without asking only when it is one of Pi's own `write` or `edit` tools on an ordinary file inside the workspace, with symlinks resolved. Ordinary means a kind on a fixed list, told by the file's name: source code (`.ts`, `.py`, `.go`, `.rs`, `.sh` and other common languages), web pages and styles, prose (`.md`, `.txt`), data and config that a tool reads only when you run it (`.json`, `.yaml`, `.toml`, `.xml`, lock files), a few build files without an extension (`Makefile`, `Dockerfile`, `Gemfile`) and ignore lists such as `.gitignore` and `.editorconfig`. Every other kind asks: an unknown extension, a script without one, `.bat` or `.ps1`. So do MATLAB (`.m`), Clojure (`.clj`) and R (`.R`) files, because MATLAB runs `startup.m`, Clojure loads `user.clj` and renv projects run `renv/activate.R` when they start. A list means that a file some program runs on its own, if nobody thought of it, costs a card rather than running unseen. Within the list, every dot-named file or directory still asks (`.git`, `.vscode`, `.claude`, `.kiro`, `.mcp.json`, `.env`, CI and package-manager config), except the ignore lists. So do installed packages and virtual environments, git-directory files (`HEAD`, `config`), agent instruction files and their variants (`AGENTS.md`, `AGENTS.override.md`, `CLAUDE.local.md`, `SKILL.md`, other agents' `AGENT.md`, `CRUSH.md`, `QWEN.md` and `WARP.md`, and `README.md`, which Kiro loads as context), other agents' project config (`opencode.json`, `crush.json`) and files a tool runs on its own start (`*.pth`, `sitecustomize.py`, `mise*.toml`), because something may load or run them later without a new approval. Ordinary source and build files (`Makefile`, `package.json`, `build.rs`) are the edits the tier is for: a build or test still runs only through a command, which asks, but an open editor's language server may load them on its own, so review what changed. Michi's own read tools (other chats, pane output) do not count as outside content. Every shell command still asks, read-only ones included: whether a command only reads cannot be told from its text (globs expand later, git runs programs its repository config names, and a read reaches any file you can). Pi's own `read`, `ls`, `grep` and `find` already run without a card in Ask. A workspace that is your home directory, `/` or Michi's data directory gets no Approve for me at all. Michi's own tools and MCP tools ask as in Ask. It is checked on every call: a turn Michi drives or a workflow step asks as in Ask, and once a turn of the live session held outside content (a web page, an MCP result) Approve for me stays off for that session, because its context still holds it. Plan mode still blocks writes.

Kiro V3 applies Approve for me as its `approve-for-me` policy preset when it opens a session. Michi launches Kiro V3 with `KIRO_TRUST_CLASSIFIER_MODE=enforce`, which this preset requires, unless the backend environment already sets that variable. The classifier only judges rules whose effect is `evaluate`, so sessions without the preset keep Kiro's normal behavior.

Switching a chat into or out of Approve for me takes effect from its next message: Michi closes and reopens the idle native session with the new preset. The transcript, model and effort settings are kept. Michi does not reopen a session while it is running, compacting or while a Kiro workflow runs in the same process. If turning the preset off fails, the message is not sent, so Kiro's classifier never approves work in a chat set to Ask. Send the message again to retry. Trust and YOLO approve everything and leave a session's preset as it is.

Approve for me applies to ordinary chats. Agent Runs, Pages upkeep and your agent's own conversation in its ⌘J panel keep Kiro's default policy. With global permissions enabled, choosing Approve for me sets Ask on runtimes without it.

Changes apply from the next turn. Saving Ask or Approve for me clears applicable Michi always-allow chat grants. Approval remains enforced without a connected renderer. Approval controls do not enable a missing tool or override an upstream governance refusal.

## Approval cards

A tool approval reads the same on every runtime: the agent's stated purpose, or **Approve <tool>?** (for example **Approve bash?**), then the command and the folder it runs in. While it waits, the work line says **Waiting for you**. A call you declined ends quietly as **denied**, not as a failure. The buttons come in one order on the desktop and the phone: **Allow once** first, **Deny** beside it, then the choices that last in smaller words (on a phone, on the line under them). When Trust is offered, **Trust covers all tools until this session is recreated or its permissions change.** shows above the buttons.

- Allow once approves only this request.
- Deny rejects this request without saving a grant.
- Always allow this tool in this chat saves a grant for that tool in the current Michi chat and can survive resume. It is disabled when the runtime cannot identify the tool reliably.
- Trust all tools for this session trusts tools in the current runtime session. This grant is temporary, is not saved to the database and expires when the session is recreated or permission settings are explicitly changed.

Choose Ask or Approve for me to clear applicable chat grants. Treat session-wide trust as temporary; a resumed native session may be recreated. A visible button or a saved mode does not prove that an upstream runtime produced a pending request.

| Choice | Saves a grant? | Survives session recreation? | Clears when |
| --- | --- | --- | --- |
| Deny | No | Not applicable | Request ends |
| Allow once | No | No | Request ends |
| Always allow this tool | Current-chat tool grant | Can survive resume | Saving Ask or Approve for me clears it |
| Trust all tools for this session | Temporary session grant | No | Session recreation or explicit permission change |

Michi's own approvals are single-use and save no grant: creating, changing, running or deleting a scheduled job, deleting an Artifact, sending a message to another thread when it asks, running a tool in Michi's work after outside content, and a Pi extension's confirm. Their card in the chat shows what you approve (a scheduled job's days and time, permissions, thread and prompt) with its choices as buttons, and one press answers. A press in the first moment after such a card appears is ignored, so a click meant for what was there before does not approve it. Sending a message in the chat instead leaves it unapproved.

Every question and approval that waits in a conversation you are not looking at, and every approval an Agent Run waits on, also waits in the **Needs you** queue in the top-right corner, oldest first, with how long each has waited. Its first item is answered in place: a tool approval with **Deny** or **Allow once**, one of Michi's own with its card's choices (the title opens the conversation), and a question with **Answer**, which opens it. The rest are listed under it, with **All N** once there are more than three. An approval it holds raises no separate toast. Today lists the same waits.

Saving Ask or Approve for me in Settings clears every chat grant on a local or remote backend, or all of your grants on a hosted one. So does turning Use global permissions on or off while the global mode is Ask or Approve for me. Saving it in one chat clears that chat's grants. Forks do not inherit those grants. Approval buttons are neutral until hover/focus; they have no dedicated shortcuts. Use click or keyboard focus plus Enter/Space.

## Approval and sandbox are different

| Runtime | Trust / full-access boundary |
| --- | --- |
| Kiro | Michi auto-approval; no added Michi OS sandbox; native policy still applies. Approve for me uses Kiro V3's classifier, not a sandbox |
| Crew | Auto-answers pending native requests; Crew allowlists/governance still apply |
| Pi | Michi policy and filesystem path checks; arbitrary shell commands are not OS-isolated by a working directory |
| Claude | Native permission handling; YOLO uses native bypass; equivalent OS isolation is not verified by Michi |
| Codex | Trust retains native sandbox/workspace writes; YOLO requests full native access |
| Antigravity | Trust auto-answers agy's requests for edits and commands; agy does not ask before workspace reads or MCP tool calls, so Ask cannot intercept them; no added Michi OS sandbox |

An approval decision authorizes the described request. It does not mean files can always be rolled back, credentials are valid, a tool is installed or an upstream service will allow the action.

## Test and diagnose an approval

1. Confirm runtime, backend, effective global/per-chat mode and tool availability.
2. In a disposable directory, ask for a small clearly identified write. Review the actual native request if one appears.
3. Allow once for one request, then test Deny on a separate file and check actual file results.
4. Revoke any test grants by returning to Ask.

Reads may run without a card. If no card appears for an operation, check whether the upstream runtime already approved it or whether no tool ran at all. Do not claim a test passed merely because a mode or button was visible.

If the renderer disconnects, backend policy still applies; a request may wait for a decision, but disconnection is not approval. Restore the same chat and inspect pending interactions. An Ask User information card is separate from a permission card.

## Crew approvals and required consent

Michi MCP and sessionApproval are required parts of Crew setup. Missing or revoked consent is incomplete setup and blocks new turns. sessionApproval lets Michi receive and answer Crew's native pending tool requests; consent itself does not automatically approve every tool.

Crew's own allowlists, governance and global YOLO apply first. If Crew already auto-approved an operation, Michi Ask cannot intercept it because there is no pending request. Choose Ask / Trust in Michi for daily use. A global Michi YOLO preference behaves as Trust for Crew.

The upstream sessionApproval grant can also cover user-owned Crew chats. Michi's adapter limits access to its own local unlinked App sessions. Do not control the same session concurrently from Crew and Michi. Read the `crew` guide for the exact one-time authorization steps.

## Changes only the Michi app makes

Some changes decide what agents may later do without asking you, or carry what an agent must not read, so an agent should not make them itself: turning Settings › Agents › Use agents or Ask before multi-step work, or Settings › Experimental › Claude Code Mode or Bots, on or off; exporting, previewing or importing a profile in Settings › Backup & restore › Move to another Michi; and pressing a workflow run's buttons (Start, Cancel, Apply, Discard). While Use agents is on, so are saving or deleting a delegation policy and confirming or discarding one an agent proposed, and saving a workflow template, trusting one or revoking that trust: a template you trusted runs without a plan card.

- **The backend the Michi app starts itself:** the app's windows hold a secret that backend keeps in memory only. Only a request carrying it makes these changes, so an agent's shell, a script, a browser tab or a phone cannot, whatever mode the chat is in. A change made elsewhere is refused with what to do instead, such as opening Michi on that computer.
- **A remote machine, the background service ("Keep Michi running after you quit"), or a backend started from a terminal:** nothing on that backend can tell the app from an agent, so it takes these changes from any request it already lets in: on a remote machine, one with that machine's connection token, which the desktop app and its phone link send. You can switch Use agents on and off there. This is the bar for answering an approval card on those backends, and you accepted it. The limit: there, an agent that already runs shell commands without asking (Trust or YOLO) can make these changes too. Such an agent can already do anything a workflow could.

On every backend, writing Michi's database or config file directly is outside these checks.

## Agent Runs

A delegated Run takes a snapshot of the spawning chat’s effective Ask, Trust or YOLO mode, durable tool grants and turn restrictions. A nested Run inherits that snapshot and its parent Run’s permission ceiling. The backend applies the Run’s access tier, tool allowlist, read-only restrictions and platform policy to every attempt. A tool call that needs another approval is refused immediately: nobody is asked and nothing waits. The Run can try an alternative; the parent receives the operation and reason in the handoff, and Background work marks the Run **Restricted**. This applies to wait, wake, notify and detach. A task question still uses the Run’s input flow. A script workflow's `agent()` step gets the same snapshot (Approve for me included), but its approvals ask you. A Run you start yourself asks you, with **Deny** and **Allow once**. See `custom-agents`.

Access tiers, lowest first (Settings › Agents, the Access step): **Read-only** reads the workspace folder; **Git worktree** edits a copy without ignored files, and its changes come back for review; **Workspace folder** edits in place, ignored files too; **Full access** also writes your home and temp folders, never Michi's own folders. In every tier, a write outside the tier's folders and anything that sends, pushes, publishes or deletes needs an approval, so a delegated Run is refused it. Claude, Kiro and Pi have no sandbox of their own: there, a shell command of a Run that writes in place and names a path outside its folders counts as such a write. A Run limited to folders still runs read-only commands (`git log`, `ls`, `wc -l`) and version checks without asking.

A Run can call your external MCP servers' read-only tools without asking. One that may run commands can also run an `aws` command that only reads (a describe, list or get, for example) with exactly one `--profile` that is in `~/.aws/config` and that STS reports as an assumed role whose name says ReadOnly. A hosted backend offers neither. A read-only Run is refused Michi's tools that change something, its Artifacts aside, and other external tools.

### What a read-only Agent Run reads

A Run is read-only when its environment is read-only or its policy denies file writes. Such a Run never reads the following, whoever approves:

- Credential stores in your home folder: `~/.aws`, `~/.auth`, `~/.ssh`, `~/.gnupg`, `~/.cache`, kiro-cli's data folder `~/.local/share/kiro-cli` (its login token), `~/.claude.json`, `~/.claude/.credentials.json`, `~/.codex/auth.json`, `~/.config/gh/hosts.yml`, `~/.npmrc`, `~/.docker/config.json`, `~/.netrc`, `~/.git-credentials`, `~/.kube/config` and a few more, and the Kerberos ticket cache `/tmp/krb5cc_<uid>`.
- Michi's data and config folders (`~/.michi`, and `MICHI_DATA_DIR` and `MICHI_CONFIG_DIR` when set): `data.db`, `remote.env`, `config.json` and everything else there. A Run whose working folder is inside one, such as a worktree Michi made for it, reads that folder and Michi's skill folders, nothing else there.
- Files whose names mark secrets, anywhere: `.env`, `*.pem`, `id_rsa`, `credentials` and the like.

It reads these without asking: its working folder, Michi's skill library, the `node_modules` a worktree links into its main checkout, the other checkouts of its repository (the main checkout and its worktrees). Michi compares paths with their links resolved the way the system opens them, a link before the `..` after it, so a link to a denied file, or a `..` after a link that leads next to one, is denied, even from inside an allowed folder. A path through another process's own links in `/proc` (`/proc/self/cwd`, `/proc/<pid>/root`, `/proc/self/fd/<n>`, `/dev/fd/<n>`) is denied too, because where it leads depends on that process; standard input, output and error (`/dev/stdin`, `/dev/stdout`, `/dev/stderr`) stay usable.

Any other read outside its working folder asks first, as does a Codex request to run a command outside its sandbox: you answer it for a Run you started or a workflow step, and a delegated Run is refused it.

How each runtime enforces it:

- Codex: the Run's thread runs under Codex's own permission profile, based on `:read-only` and offline unless the Run reaches the internet (below), which hides the denied locations from every command it runs. Michi does not start or resume the Run when Codex does not report that profile active. Its commands get no environment variable whose name contains `KEY`, `SECRET` or `TOKEN`. Other files outside the working folder are read without asking. Codex's own web search runs without a permission request, so a Run whose policy does not allow Browse starts with it off.
- Claude: Michi's PreToolUse hook sends every call to the Run's permission broker.
- Kiro: the Run runs on `michi-guarded-ro--<agent>` (or the stand-in `michi-guarded-ro`, for an agent without a file to copy) in `~/.kiro/agents`, copies that pre-approve no tool that reads files, so each read reaches Michi as a permission request. Kiro's code-intelligence, knowledge and introspect tools are not available to such a Run.
- Pi: every call reaches the Run's permission broker. Pi's file tools also keep to the working folder and skill folders, so an approved read outside them still fails.

Not covered:

- Environment variables beyond Codex's name filter. Claude, Kiro and Pi commands inherit the backend's environment. A command line that expands a variable (`echo $AWS_SECRET_ACCESS_KEY`) asks first, but a program reads its own environment unseen.
- Platforms: Codex hides the denied locations with bwrap and seccomp on Linux and with Seatbelt on macOS; Michi has tested only Linux. The list names Linux locations plus kiro-cli's macOS data folder. macOS Keychain items are not files and are not covered.
- The shell guard for Claude, Kiro and Pi judges the command line only. It reads the command's words, expands `~`, braces and file patterns, and resolves the links of the paths it names. A script the command runs, a program that opens files of its own choosing, and a link a recursive search meets below a folder are not seen. It is not a sandbox; only Codex has one.
- Kiro's v2 engine reads files in the working folder without asking, whatever the agent says, so a `.env` file there, or a link there to a denied file, is not refused. The default v3 engine asks for every read.
- Secrets in files outside the denied locations whose names do not mark them as secrets.
- Codex's built-in web search in a read-only workflow lane step under Ask runs without asking.
- What an online Run sends: the proxy allows by site, not by request, so a Run misled by a page it read could post anything it can read to a public site: the workspace's code, and files outside it that are neither denied above nor secret-named.

## Script workflows

With Settings › Agents › Ask before multi-step work on, a script a chat proposes shows a plan card, and its **Start** is the consent. A recipe you trusted in Settings › Skills › Workflows (**Review and trust**, then **Trust this version**) starts without the card when you run it with `/name` or the agent picks it, unless it is built in, its file changed since you trusted it, this run asks for more access or a higher limit than the recipe, a model it needs cannot run now, or the turn read outside content or was not asked for by you (a check-in, Michi on its own, another thread). Steps follow the starting chat's effective mode, the global setting first, which the plan and run cards show. A step that only reads never changes or sends anything, and otherwise runs what its chat would run: under Ask, what would ask asks. A writing step under Ask asks for everything but reads, under Trust and YOLO for nothing.

Related documents: `runtimes`, `runtime-capabilities`, `crew`, `sessions-and-recovery`, `troubleshooting`.
