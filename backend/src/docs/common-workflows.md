# Complete common tasks with Michi

Applies to: ordinary chats with the relevant Michi tools available. Source checked: 2026-12-13. These are example workflows, not claims that a task has already run. Custom Agent Runs require the separate experimental feature.

## Research alternatives and make a decision

Goal: compare alternatives, preserve evidence and keep the final choice with you.

1. Create a workspace for the research and start a root chat. State the question, constraints and evidence standard.
2. Ask for explicit branches, for example:

   > Create three research branches comparing A, B and C. Each should report sources, tradeoffs and unresolved questions. Do not make a purchase or change any accounts.

3. Keep branches in separate panes; to read one at full width, zoom its pane (double-click its caption or its row in the sidebar, or ⇧⌘Enter) while the others keep running. Use the branch overview (**Map › Doc**) to catch up and read original passages when a claim matters. `spawn_agent {surface: "thread"}` opens up to five branch chats per call. `spawn_branches` is the deprecated name.
4. Select relevant chats of one thread and use Merge for a comparison conversation, or Digest for a source-connected synthesis (Digest is off by default: turn it on in **Settings › Experimental › Digest**). These do not imply the source transcripts were all copied verbatim.
5. Ask the synthesis to cite evidence, identify disagreements and recommend a choice under your constraints. Correct assumptions before accepting the decision.
6. Save the reviewed result as an Artifact, including sources, decision criteria and open questions.

Success check: each alternative has traceable evidence; the comparison reflects the constraints; the saved Artifact can be read from a new chat. If sources change, re-read them and rebuild the synthesis.

## Ask several models and compare their answers

Goal: get independent answers from other runtimes or models, then one synthesis in the original chat.

1. In an ordinary chat, ask for it ("also ask Codex and Claude what they think"), or run `/compare <question>`, a built-in skill.
2. The agent calls `list_ready_models`, then `propose_multi_model_plan`. This only shows a **Multi-model plan** card under its reply; nothing runs yet.
3. On the card, remove, replace or add answering models (up to five). Choose **With context** to inherit the conversation up to your request, or **Fresh** to send only the prompt. Check the synthesis model and press **Start N branches** (for example **Start 3 branches**). Pressed while the agent is still writing its reply, the card says **Starts when Michi finishes**.
4. Each answering branch can write files, run commands and publish under the starting chat’s permission mode. In a Git workspace each branch works in its own worktree from HEAD. If a worktree cannot be created, branches take turns writing in the shared workspace. Answer approvals on the branch’s row. Use **Retry** or **Replace model** for a failed branch. If the run reaches its token or time limit, it asks: **+50% and continue** or **Stop**. **Side by side** opens the branch chats together, and Background work lists the run.
5. Once every branch has ended, the card shows the answers side by side in columns. A read-only synthesis model that did not answer compares them without knowing which model wrote which, and Michi delivers its synthesis to the original chat. Open a branch from its row to continue there. Ask it to run `pwd` for its working directory or run `git worktree list` in the original repository to locate the branch’s files.

Success check: each branch answered the intended prompt, disagreements are named in the synthesis, and you can open each branch's original answer. Plans are not available in Agent Runs, your agent's own conversation (⌘J), maintenance or inside a plan's branch; a backend started with `MICHI_DISABLE_MULTI_MODEL=1` has none.

## Run a workflow (experimental)

Goal: run a script whose steps are Agent Runs and branch chats, after you approve one plan.

Turn on **Settings › Experimental › Agent Runs**, then **Workflows** there (greyed with **Needs Agent Runs** until then). Chats then have `list_workflows`, `propose_workflow` and `run_workflow`. Ask for the work, or type `/<name>` for a saved workflow.

1. A plan card lists the steps, each with the model that runs it; **View script** shows the script with the lines Michi changed. Press **Start**, or **Cancel**.
2. **Settings › Workflows** lists workflows from **Repo** (`.michi/workflows/` in the workspace folder), **Personal** (`~/.michi/workflows/`) and **Built-in** (`review-loop`, `fanout-review`, `triage-then-fix`, `compare`). **Review and trust** (**Review changes** after the file changed), then **Trust this version**, lets a saved workflow start without the plan card, whether you typed it or an agent chose it. The card still comes for a built-in workflow, a file that is not the trusted version, a turn that read outside content or that you did not start, and a run that asks for more than the saved one. **Revoke** takes the trust back.
3. Its card in the chat lists the stages; open one for its agents and result. When a step needs your approval, the stage reads "Waiting for you" and the buttons are at the bottom of the chat, where a command's approval is. A step that waits on a CR, a pipeline or a time shows **Check now** and **Stop waiting** (**Refresh Auth** when the sign-in expired). A finished run is one line. When it changed files in worktrees the line says how many files are "not applied yet"; open it for **Apply to this checkout**, **Review diff** and **Discard…**.
4. Keep a script the agent wrote with **Save as /name**, in **This repo** or **Just me**.

Success check: the run's steps match the plan you started and its worktree changes are applied or discarded on purpose. See `custom-agents` for roles, access and limits.

## Implement a feature and verify it

Goal: make a scoped change with inspectable evidence.

1. Choose the repository workspace and confirm its backend/path. Preserve unrelated edits.
2. Start with a concrete behavior and acceptance criteria:

   > Inspect the current implementation. Fix this reproduction case, preserve unrelated changes, run the relevant checks and report exactly what was verified. Ask before expanding the scope.

3. For parallel implementation, create separate Git worktrees and separate workspaces pointing to them first. Ordinary conversation branches share files unless you explicitly arrange isolation.
4. Supply the relevant spec/Artifact and project instructions. Ask for a short plan when the change spans several modules.
5. Inspect tool activity, approval requests and changed-file receipts; **Review** on the chat's caption opens the latest turn that changed files in the Review pane (a turn's diffs are cleared after 30 days). A receipt/diff helps inspect work but does not itself prove correctness or assign exclusive ownership of every displayed change.
6. Run appropriate tests/build checks for the behavior. Ask the agent to distinguish automated checks, real-provider checks and unverified cases.
7. Request review in a separate branch/chat with the exact path and diff scope. Ask it to inspect current files, not just the implementer's description.
8. Resolve findings, inspect the final diff and explicitly decide whether to commit, merge or publish.

Success check: the reproduction is fixed, evidence matches the requested behavior, unrelated changes remain intact and remaining limits are disclosed. A green mock test alone does not prove real-runtime compatibility.

## Review existing work without editing

Open the repository workspace and ask:

> Review the current changes for correctness and regressions. Read the relevant implementation and tests. Report actionable findings with file locations and reproduction conditions. Do not edit or commit.

If multiple chats share the directory, state the exact base/ref or file set. A new review conversation does not freeze the files. Finish with findings and supporting evidence, including when no actionable issue was found.

A chat follows the CRs it created or revised, and a CR you name in it and ask it to follow (at most five a turn). When one changes, the chat gets a turn whose line reads like "From CR-… · ↩ Replied · 2 comments" (or **✕ <analyzer> failed**, **✕ Conflict**, **✓ Approved**, **✓ Ready to merge**); the agent may only read the CR, sum up and suggest. A strip under the caption lists the CRs it follows. Following needs your agent on with its Code reviews source, and only your own CRs are observed; a follow ends when its CR merges or closes, or when the chat is archived, put in Trash or deleted.

## Continue a long-running investigation

1. Reopen the original chat and wait for history/activity to hydrate; scrolling up loads older messages.
2. Read the branch overview (**Map › Doc**), then ask for the exact source messages/files behind uncertain details.
3. State the new constraint or next goal. While a reply runs, a message you send waits in the queue; **Steer** (⌥↵, beside Stop) moves it into the running reply where the runtime supports it.
4. Save a compact handoff Artifact named `handoff` containing the goal, current state, paths, verification, pending decisions and sources. A `save_artifact` name uses only letters of any language, digits, `_` and `-` (at most 200 bytes of UTF-8), with no spaces or extension; an @-mention attaches an Artifact only when it matches the whole name, ignoring case.

Example:

> Read `@handoff`, verify the current files and task status, then continue the next unresolved item. Do not repeat completed external actions.

Success check: the agent confirms current state before acting. Saved history, a handoff Artifact and Memory (**Settings › Memory**) have different scopes; none removes the need to verify drift-prone facts.

## Maintain a source-backed Page

1. Open a local workspace page in **Pages**, or ask a workspace chat with native Page tools to create a page when the task needs one. Read the page and current revisions before changing it.
2. Set page-local **Layout preferences** for organization. Ask your agent (its ⌘J panel sees the page on screen) to preserve manual edits, use native blocks, and cite the exact conversations it read.
3. Publish complete groups of related edits. Inspect applied/proposed/rejected receipts; a suggestion is not an applied change. Use **Sources** to inspect the original evidence.
4. Opening **Pages** turns on **Conversation maintenance** for each local workspace that has none yet and, while **Settings › Michi › Pages › Keep workspace overviews up to date** is on (the Settings page is named after your agent: Michi unless you renamed it), starts its initial workspace-home read over the **First read** range. Every page tree that is not excluded takes part, existing ones included; turn off a page's **Keep “<page>” up to date from workspace threads** switch in its **Conversation maintenance** panel to exclude it. Check **Settings › Michi › Pages**, exclusions and progress; the panel names the runtime it runs on, with **Change in Settings › Michi › Check-ins and Pages upkeep**. Incremental maintenance reads only newly completed turns; turns completed while a page was excluded need an explicit catch-up.
5. For a missing native capability, read `page-component-design` and the component contract before generating source. Inspect a preview and the actual host when UI tools are available; saving alone does not prove rendering.

Success check: the saved page reflects the intended content, manual changes remain protected, Sources resolve to actual evidence, and maintenance status distinguishes completed decisions from unaccepted suggestions. A remote connection's pages, workspace homes, databases and tasks show in Pages, read through that connection; its homes are written by that machine's own Pages upkeep. Your agent's ⌘J panel cannot read a remote page yet, so ask about one in a conversation on that machine's workspace instead.

## Run a prompt on a schedule

Goal: have an agent repeat a check or report without you starting it.

1. Open **Scheduled** and write what should run, and when, in the line at the bottom of the page: it goes to your agent's conversation, which creates the job. To fill in the form yourself, open ⌘K and choose **New scheduled job**; where your agent is off or cannot make jobs, the page has no line and shows **New job** instead. Or ask an agent in a chat: it uses `create_scheduled_job`. A new job is saved at once unless **Settings › Scheduled jobs › Ask before agents create scheduled jobs** is on (off by default) or the turn read content from outside the conversation. Updating, running now and deleting always wait for your approval of that one change, whatever the chat's permission mode; pausing does not.
2. Choose the workspace, the prompt and when it runs: every N minutes, hours or days, on chosen days at a time, a 5-field cron expression with a time zone, or once at a set time. **Agent**, **Model** and **Reasoning** pick what it runs on. An agent is told to read "tomorrow" said between 00:00 and 04:59 as the coming morning, and to say the weekday and time it chose.
3. Choose **Permissions** (Trust by default, since nobody is watching; Ask turns approvals into notifications), **Thread** (**New thread each run** or **One ongoing thread**; new jobs start with **Settings › Scheduled jobs › Default scheduled job thread**, One ongoing thread unless you change it), **Runs show** (**In the workspace** or **Only in Scheduled**, where a run can later be moved with **Move to workspace**), the time limit (30 minutes by default) and **Notify me when a run finishes**.
4. Open a job to see its name, when it runs next, its prompt and its runs: beside the list, in a dialog when the window is too narrow for both, or as the whole screen on a phone. A job already open beside the list takes the list's place while the page is too narrow, for example once your agent's panel docks beside it. Use **Run now** once to check the result before relying on it. The **Details** fold shows the date of the next run, the workspace, agent, permissions, thread, where runs show and notification. To change a job, write what to change in the line at the bottom (**Change when or what**): your agent changes it once you approve. **Edit** (the pencil) opens the form; a job on another machine has **Edit** only, and **Delete** is under ⋯.

Each connected machine runs its own jobs. Scheduled lists them beside this computer's, under the machine's name once more than one machine has jobs, and every action goes to the machine that owns the job; a new job can go in any workspace whose machine has a scheduler. A machine that stays unreachable is listed as **Offline**, without its jobs. Jobs run only while their backend runs; on macOS, **Settings › Machines › Local › Keep Michi running after you quit** keeps this computer's going, and Scheduled offers **Run in background** while it is off (see `configuration`). In the sidebar, **Recent** lists each job whose runs show in the workspace under **Scheduled**, by its newest run.

Missed runs collapse into one catch-up run, which records when it was due and how late it ran (a run's `lateNote`: "Scheduled for 09:00, ran 42 min late"). An occurrence that would overlap a running one is skipped, as is one whose workspace is missing, in Trash or archived; the job's last error then says which run was skipped and why ("Skipped the 09:00 run: the last run was still running"). On the Scheduled page each job's row says this in short words where it would say when the job runs next (`Skipped 09:00 · last run still going`, `Ran 42 min late`, `Paused · Auth expired`; the full sentence is the hover tip) and ends in its last six runs as marks: a dot for a success, × for a failure, a square for a run that was stopped or interrupted, a hollow ring for a skip, a ring around a late run's mark. A job pauses itself after five failures in a row; a run you stop, one that hits a usage or rate limit and one stopped by an expired sign-in such as Auth do not count. Agent tools for scheduled jobs are not offered to Agent Runs and refuse to run inside a scheduled run.

A scheduled run works alone by default: **Settings › Scheduled jobs › Agent Runs in scheduled runs** is **Off**, so its turn is not given the delegation policy, and `spawn_agent`, `spawn_branches` and Claude's own Agent/Task are refused in it. **Ask each time** asks before each one where you sent the turn (a **Resume**, **Continue** or **Retry** of the job's turn) and refuses where nobody is watching (the scheduled turn itself and Michi's continuations of it); **Allowed** lets the job delegate like any other chat. The setting covers every job on that machine and only the job's own turns: what you write in a job's thread yourself follows the chat as usual. Codex and Kiro's own subagent tools cannot be refused per call; their turn is only told not to use them.

Success check: the job's first run appears where **Runs show** says and its result answers the prompt. If a run fails, open it from Scheduled to read why; while your agent watches Michi conversations, its Today also lists the failure, with **Retry**.

## Share a result or hand it to another chat

Use a reviewed Artifact for the deliverable and **Export this thread…** (a thread row's menu) for a readable transcript. Remove private content before sharing externally. Agents use `send_to_thread` without asking you to send another thread what it needs to continue its work, or what you asked them to pass on. They can set `requestApproval=true` when a user decision is needed or you asked to review messages first. A received message stays attributed to its sending agent and does not authorize work beyond your request. A turn another chat started, and the reply turn it brings back, fold into one line, **Talked with <chat> · N messages** (**Replying to <chat>…** while it runs); what the agent shows you with `show_to_user` follows the fold as an ordinary reply.

The sending agent gets the reply one of three ways. By default it checks the other chat's turn itself. With `wait` it waits for the reply (20 seconds by default, at most 30, including any time the other chat is busy) and gets it in the same call; if time runs out, the call returns the same follow-up arguments as the default, so the agent can keep checking. With `wake` it ends its turn, and when the other chat finishes, the reply starts a new turn in the sending chat. With `wait` or `wake`, the other chat is told that its answer goes back by itself, so it does not send it a second time. The agent is also told when the other chat is waiting for your approval or answer: its message, and so the reply, comes only after you respond there. Stopping either side ends a wake: if you stop the sending chat's turn, or the other chat's turn for the message, no reply turn starts. A wake survives a backend restart, but after a restart Michi starts no turn on its own for a reply that the restart cut short or for a message that never started. If the sending chat cannot be opened or its reply turn cannot start when the reply arrives, Michi tries again after about a minute, then waits twice as long before each next try; after five failed attempts in total, the first included (about a quarter of an hour), it drops the wake and shows a notice. Michi also drops a wake if, meanwhile, the sending chat was deleted, archived or put in the trash, its workspace was archived or put in the trash, or the workspace's AI navigation setting was turned off (it is on by default, and Settings has no control for it). To keep chats from waking each other indefinitely, `wake` is refused after two automatic reply round trips without you. Only your next message in the chain resets the count; a turn that no one typed, such as a scheduled job or a background task finishing, continues the count of the turn before it. If no earlier turn in that chat records a count (for example, a scheduled job's first turn in a new chat), `wake` is refused and the agent uses `wait` or the default instead. Your agent's own conversation (⌘J) cannot use `wake`.

Across machines, an agent can send to a thread on another connected machine (a `remote:` id from a result read there), or start a new thread, an Agent Run or a scheduled job in a workspace there. These requests start immediately by default; the target machine can enable approval in Settings › Machines. The reply comes back only by `wake`, and a machine that is offline gets nothing, then or later (see `remote-backend`).

## Delegate a task to an Agent Run (experimental)

With **Settings › Experimental › Agent Runs** on, an agent can hand a task to another runtime as an Agent Run (`spawn_agent`); it shows in the chat as a subagent line. **Settings › Delegation** sets which runtime and model each kind of task goes to, for **Your defaults**, **This workspace** or **This chat**, and each route has an access tier: **Read-only**, **Git worktree** (changes come back for review), **Workspace folder** or **Full access** (both write in place at once). Sending, pushing, publishing and deleting still ask on every tier. **Open as chat** opens a branch with the Run’s task and activity while it runs or after it ends. You can message the running Run there and continue the conversation after it ends. Its result still returns to its original parent, and opening a chat does not apply its worktree changes. See `custom-agents`.

Related documents: `concepts-and-context`, `custom-agents`, `files-and-artifacts`, `sessions-and-recovery`, `permissions`, `data-and-backups`.
