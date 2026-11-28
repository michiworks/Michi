# Complete common tasks with Michi

Applies to: ordinary chats with the relevant Michi tools available. Source checked: 2026-11-12. These are example workflows, not claims that a task has already run. Custom Agent Runs require the separate experimental feature.

## Research alternatives and make a decision

Goal: compare alternatives, preserve evidence and keep the final choice with you.

1. Create a workspace for the research and start a root chat. State the question, constraints and evidence standard.
2. Ask for explicit branches, for example:

   > Create three research branches comparing A, B and C. Each should report sources, tradeoffs and unresolved questions. Do not make a purchase or change any accounts.

3. Keep branches in separate panes; to read one at full width, zoom its pane (double-click its caption or its row in the sidebar, or ⇧⌘Enter) while the others keep running. Use the branch overview (**Map → Doc**) to catch up and read original passages when a claim matters. `spawn_agent {surface: "thread"}` opens up to five branch chats per call. `spawn_branches` is the deprecated name.
4. Select relevant chats of one thread and use Merge for a comparison conversation, or Digest for a source-connected synthesis (Digest is off by default: turn it on in **Settings → Experimental → Digest**). These do not imply the source transcripts were all copied verbatim.
5. Ask the synthesis to cite evidence, identify disagreements and recommend a choice under your constraints. Correct assumptions before accepting the decision.
6. Save the reviewed result as an Artifact, including sources, decision criteria and open questions.

Success check: each alternative has traceable evidence; the comparison reflects the constraints; the saved Artifact can be read from a new chat. If sources change, re-read them and rebuild the synthesis.

## Ask several models and compare their answers

Goal: get independent answers from other runtimes or models, then one synthesis in the original chat.

1. In an ordinary chat, ask for it ("also ask Codex and Claude what they think"), or run `/compare <question>`, a built-in skill.
2. The agent calls `list_ready_models`, then `propose_multi_model_plan`. This only shows a **Multi-model plan** card under its reply; nothing runs yet.
3. On the card, remove, replace or add models (at most five) and check each row's **Fork** (inherits this conversation up to your request) or **Fresh** (only the prompt the agent wrote). Review rounds are off unless you ask for them (at most two): each branch then reads the others' answers and may revise, which tends to pull minority views toward the majority. Press **Start**, or **Cancel**.
4. Each model answers in a real branch of this chat, with the same permissions as this chat. Answer a branch's approval on its row; **Retry** or **Replace model** a failed one; **Side by side** opens the branches together; the Background work drawer lists the run.
5. When the branches finish, the chat that proposed the plan wakes with their answers and writes the synthesis (and an addendum for an answer that arrives later). A branch with no answer is named as missing.

Success check: each branch answered the intended prompt, disagreements are named in the synthesis, and you can open each branch's original answer. Plans are not available in Agent Runs, the Pages Assistant (your agent's ⌘J panel), maintenance or inside a plan's branch; a backend started with `MICHI_DISABLE_MULTI_MODEL=1` has none.

## Implement a feature and verify it

Goal: make a scoped change with inspectable evidence.

1. Choose the repository workspace and confirm its backend/path. Preserve unrelated edits.
2. Start with a concrete behavior and acceptance criteria:

   > Inspect the current implementation. Fix this reproduction case, preserve unrelated changes, run the relevant checks and report exactly what was verified. Ask before expanding the scope.

3. For parallel implementation, create separate Git worktrees and separate workspaces pointing to them first. Ordinary conversation branches share files unless you explicitly arrange isolation.
4. Supply the relevant spec/Artifact and project instructions. Ask for a short plan when the change spans several modules.
5. Inspect tool activity, approval requests and changed-file receipts. A receipt/diff helps inspect work but does not itself prove correctness or assign exclusive ownership of every displayed change.
6. Run appropriate tests/build checks for the behavior. Ask the agent to distinguish automated checks, real-provider checks and unverified cases.
7. Request review in a separate branch/chat with the exact path and diff scope. Ask it to inspect current files, not just the implementer's description.
8. Resolve findings, inspect the final diff and explicitly decide whether to commit, merge or publish.

Success check: the reproduction is fixed, evidence matches the requested behavior, unrelated changes remain intact and remaining limits are disclosed. A green mock test alone does not prove real-runtime compatibility.

## Review existing work without editing

Open the repository workspace and ask:

> Review the current changes for correctness and regressions. Read the relevant implementation and tests. Report actionable findings with file locations and reproduction conditions. Do not edit or commit.

If multiple chats share the directory, state the exact base/ref or file set. A new review conversation does not freeze the files. Finish with findings and supporting evidence, including when no actionable issue was found.

## Continue a long-running investigation

1. Reopen the original chat and wait for history/activity to hydrate; scrolling up loads older messages.
2. Read the branch overview (**Map → Doc**), then ask for the exact source messages/files behind uncertain details.
3. State the new constraint or next goal. Use steering if supported, otherwise queue the next turn.
4. Save a compact handoff Artifact named `handoff` containing the goal, current state, paths, verification, pending decisions and sources. A `save_artifact` name uses only ASCII letters, digits, `_` and `-`, with no extension; an @-mention attaches an Artifact only when it matches the whole name, ignoring case.

Example:

> Read `@handoff`, verify the current files and task status, then continue the next unresolved item. Do not repeat completed external actions.

Success check: the agent confirms current state before acting. Saved history, a handoff Artifact and Memory (**Settings → Memory**) have different scopes; none removes the need to verify drift-prone facts.

## Maintain a source-backed Page

1. Open a local workspace page in **Pages**, or ask a workspace chat with native Page tools to create a page when the task needs one. Read the page and current revisions before changing it.
2. Set page-local **Layout preferences** for organization. Ask the Assistant (your agent's ⌘J panel, which sees the page on screen) to preserve manual edits, use native blocks, and cite the exact conversations it read.
3. Publish complete groups of related edits. Inspect applied/proposed/rejected receipts; a suggestion is not an applied change. Use **Sources** to inspect the original evidence.
4. Opening **Pages** turns on **Conversation maintenance** for each local workspace that has none yet and, while **Settings → Michi → Pages → Keep workspace overviews up to date** is on (the Settings page is named after your agent: Michi unless you renamed it), starts its initial workspace-home read over the **First read** range. Every page tree that is not excluded takes part, existing ones included; clear a page's **Keep … up to date from workspace conversations** checkbox in its **Conversation maintenance** panel to exclude it. Check **Settings → Michi → Pages**, exclusions and progress. Incremental maintenance reads only newly completed turns; turns completed while a page was excluded need an explicit catch-up.
5. For a missing native capability, read `page-component-design` and the component contract before generating source. Inspect a preview and the actual host when UI tools are available; saving alone does not prove rendering.

Success check: the saved page reflects the intended content, manual changes remain protected, Sources resolve to actual evidence, and maintenance status distinguishes completed decisions from unaccepted suggestions. A remote connection's pages, workspace homes, databases and tasks show in Pages, read through that connection; its homes are written by that machine's own Pages upkeep. Your agent's ⌘J panel cannot read a remote page yet, so ask about one in a conversation on that machine's workspace instead.

## Run a prompt on a schedule

Goal: have an agent repeat a check or report without you starting it.

1. Open **Scheduled** and choose **New job** (or **Create with agent** to describe it in your agent's conversation), or ask an agent in a chat: it uses `create_scheduled_job`, and each change except pausing waits for your approval of that one change, whatever the chat's permission mode.
2. Choose the workspace, the prompt and when it runs: every N minutes, hours or days, on chosen days at a time, a 5-field cron expression with a time zone, or once at a set time. **Agent**, **Model** and **Reasoning** pick what it runs on.
3. Choose **Permissions** (Trust by default, since nobody is watching; Ask turns approvals into notifications), **Thread** (**New thread each run** or **One ongoing thread**), **Runs show** (**In the workspace** or **Only in Scheduled**, where a run can later be moved with **Move to workspace**), the time limit (30 minutes by default) and **Notify me when a run finishes**.
4. Use **Run now** once to check the result before relying on it.

Each connected machine runs its own jobs. Scheduled lists them beside this computer's, under the machine's name once more than one machine has jobs, and every action goes to the machine that owns the job; a new job can go in any workspace whose machine has a scheduler. A machine that stays unreachable is listed as **Offline**, without its jobs. Jobs run only while their backend runs; on macOS, **Settings → Machines → Local → Keep Michi running after you quit** keeps this computer's going (see `configuration`).

Missed runs collapse into one catch-up run, an occurrence that would overlap a running one is skipped, and a job pauses itself after five failures in a row. Agent tools for scheduled jobs are not offered to Agent Runs and refuse to run inside a scheduled run.

Success check: the job's first run appears where **Runs show** says and its result answers the prompt. If a run fails, open it from Scheduled to read why.

## Share a result or hand it to another chat

Use a reviewed Artifact for the deliverable and thread Export for a readable transcript. Remove private content before sharing externally. Agents use `send_to_thread` directly for coordination within your task, including progress reports and replies to a parent thread. They can set `requestApproval=true` when a user decision is needed or you asked to review messages first. A received message stays attributed to its sending agent and does not authorize work beyond your request.

The sending agent gets the reply one of three ways. By default it checks the other chat's turn itself. With `wait` it waits for the reply (20 seconds by default, at most 30, including any time the other chat is busy) and gets it in the same call; if time runs out, the call returns the same follow-up arguments as the default, so the agent can keep checking. With `wake` it ends its turn, and when the other chat finishes, the reply starts a new turn in the sending chat, shown as **Reply from** that chat. With `wait` or `wake`, the other chat is told that its answer goes back by itself, so it does not send it a second time. The agent is also told when the other chat is waiting for your approval or answer: its message, and so the reply, comes only after you respond there. Stopping either side ends a wake: if you stop the sending chat's turn, or the other chat's turn for the message, no reply turn starts. A wake survives a backend restart, but after a restart Michi starts no turn on its own for a reply that the restart cut short or for a message that never started. If the sending chat cannot be opened or its reply turn cannot start when the reply arrives, Michi tries again after about a minute, then waits twice as long before each next try; after five failed attempts in total, the first included (about a quarter of an hour), it drops the wake and shows a notice. Michi also drops a wake if, meanwhile, the sending chat was deleted, archived or put in the trash, its workspace was archived or put in the trash, or the workspace's AI navigation setting was turned off (it is on by default, and Settings has no control for it). To keep chats from waking each other indefinitely, `wake` is refused after two automatic reply round trips without you. Only your next message in the chain resets the count; a turn that no one typed, such as a scheduled job or a background task finishing, continues the count of the turn before it. If no earlier turn in that chat records a count (for example, a scheduled job's first turn in a new chat), `wake` is refused and the agent uses `wait` or the default instead. The Pages Assistant (your agent's own conversation in its ⌘J panel) cannot use `wake`.

When experimental Runs are enabled, Continue as Branch can import selected Run task/result/transcript material. It does not merge a Run worktree automatically. See `custom-agents`.

Related documents: `concepts-and-context`, `files-and-artifacts`, `sessions-and-recovery`, `permissions`, `data-and-backups`.
