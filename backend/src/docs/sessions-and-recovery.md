# Task states, queued messages and session recovery

Applies to: ordinary desktop/web chats, including remote workspaces. Agent Runs use the lifecycle in `custom-agents`. Source checked: 2026-12-13; native behavior depends on installed runtimes.

## Is the task working or stuck?

| Observation | Possible meaning | First action |
| --- | --- | --- |
| Thinking/reasoning | Model is working | Check reasoning level and progress |
| Active tool call | Command, network request or tool running | Inspect that call's output/duration |
| Approval card; the work line says **Waiting for you** | Permission decision needed | Review and answer it, in the chat or the Needs you queue |
| Ask User card | Information needed | Answer the question, or write your answer as a message (the card then reads **Answered in chat**); Trust does not answer it for you |
| A row in the card under the last reply naming a command | A shell command the agent left running in the background (Claude) | Open it for its latest output; **Open in Background work** also shows the command line and **Stop** |
| Queued message | Input awaits a boundary or later turn | Check the queue before sending a copy |
| Failed line with a clock (**Usage limit reached · resumes at …**, **Throttled · retrying in …**) | Michi will carry the turn on by itself | Wait, or use its button; see below |
| Disconnected view | Lost backend/stream connection | Reopen the same chat; check the connection |
| Complete-looking answer, briefly busy send | Runtime still owns/cleans up the turn | Allow normal cleanup |

A spinner alone does not identify the cause. Inspect recent activity and relevant logs before cancelling or restarting.

## Send while an agent is working

The composer follows current session capabilities.

| Runtime | Busy input |
| --- | --- |
| Kiro CLI | Steering at a supported agent boundary; engine/version matters |
| Pi | Steering at the next assistant-turn boundary |
| Codex | Native `turn/steer` |
| Claude | Native steer in chats: joins the running turn at its next tool round, or runs right after it within the same Michi turn. Agent Runs queue for the next turn |
| Crew | Queues for the next turn; official App callers cannot same-turn steer |
| Antigravity (opt-in: `MICHI_ENABLE_ANTIGRAVITY=1`, or `antigravity` listed in `MICHI_ENABLED_RUNTIMES`) | No steering; a busy send waits for the next turn |

Queued messages wait above the composer as lines at the prompt, under one caption (**Queued · sends when the reply ends**). Several ordinary messages go as one message; a command, a skill and an answer to a block each go alone, in order. **Steer** steers what goes next into the running turn as that one message, where the runtime supports steering: it sits beside Stop, and ⌥↵ / Alt+Enter with an empty composer does the same; on a phone it is in the queue's caption. In a Bot's conversation a message steers by itself once the reply has begun, and waits in the queue only if the runtime does not take it. A queued skill is a turn of its own and is never steered. If the reply ends before the steer reaches it, those messages go as the next message instead. Clicking a line takes its message back into the composer, in front of what you have typed since. After Stop or a failed reply the queue pauses (**Paused after Stop**, **Paused · the reply failed**): a later turn end does not send it, so press **Send now**, or take the lines back and send them yourself.

Steering does not instantly roll back an executing command. If execution must stop, use Stop, inspect actual effects, then send the corrected request. Queueing and steering do not undo prior effects.

## Stop, close, refresh and quit

| Action | Effect |
| --- | --- |
| Stop a chat (Stop in the composer, or **Stop reply** in ⌘K) | Requests targeted cancellation; prior file/external changes remain |
| Close a chat pane | Closes the view; does not delete history or request cancellation. A blank branch with nothing in it is discarded |
| Refresh/reload | Detaches subscriptions, then rehydrates/reconnects |
| Close a desktop window | Does not itself send cancellation; process lifetime depends on platform/app. On macOS and Windows, with **Keep Michi in the menu bar** (Windows: **Keep Michi in the notification area**; on by default, Settings › Notifications › Menu bar, or Notification area on Windows), closing the last window keeps Michi and its backend running |
| Quit the local app | An app-owned backend stops with the app, and its local execution ends; saved history remains. On macOS, with **Keep Michi running after you quit** (Settings › Machines › Local) on, the backend keeps running after you quit, and so do its turns, scheduled jobs and SSH tunnels |
| Quit desktop using a remote workspace | Does not stop the remote backend or its turns. For an SSH machine, the local tunnel stops only when the local backend stops (not in macOS background-service mode) |
| Restart a backend | Interrupts running processes; durable records support recovery, not uninterrupted work |

Cancellation may take time while output drains. Stop is not proof of external rollback. Check actual resources before repeating consequential actions.

## Reconnect without duplicating work

1. Return to the original backend, workspace and chat.
2. Restore connectivity and let history/activity load.
3. Determine whether the original turn is active, completed, cancelled or failed.
4. Continue once its state is known; check effects before repeating an action.

A reopened chat replays the running or just-finished reply from where the view left off: from memory while the backend holds it, otherwise from the stream record in data.db, which is kept for a day after the turn ends and survives a backend restart. A stream HTTP 410 means neither holds the whole reply. Michi then reads the turn's saved record. A turn that finished shows its saved reply with no error. A turn a restart cut short shows **Turn interrupted · Michi restarted** with **Resume**, which asks the agent to carry on from the kept partial output instead of sending the request again; its tool calls may already have taken effect. Once the backend is back, Michi also carries such a turn on by itself: a line **Automatic continuation 1/3** heads a message that asks the agent to confirm an action did not take effect before repeating it. That happens whatever **Auto-continue your chats** says, for the chat's latest turn only, cut short within the last 30 minutes, at most three in a row and three within five minutes in one chat; never for a turn you stopped, an archived or trashed chat, a check-in, Pages upkeep, a scheduled run, or while Michi is paused. A turn the agent's credentials expiring stopped (Claude's "authentication failed", a Bedrock 403, AWS credentials that cannot load, a Kiro SSO token exception) shows **<runtime> credentials expired · sign in again, then resume** with the same **Resume**; sign in again first. When Michi cannot tell whether the turn's result was saved, the line offers **Check original turn**, which reads the saved record again; its ▾ has **Run again…**, which asks first (**Run again anyway**, **Keep current result**). A 410 does not prove provider failure or lost history. A `409` with code `turn_active` identifies a busy durable turn; Michi handles its supported retry internally. Other conflicts and ambiguous failures do not justify blind resending.

### When Michi continues a turn by itself

Settings › Michi › **Auto-continue your chats** (off by default) lets Michi carry your own chats on when a turn stopped for a reason outside the task. Conversations Michi started and still follows are always carried on. A continuation is a message that says what stopped the turn and asks the agent to go on.

| What stopped the turn | When Michi continues it | The failed line while it waits |
| --- | --- | --- |
| A step or output limit, a short-lived error, a lost connection | After 5 minutes (1 minute in a conversation Michi started), up to 3 in a row | — |
| A usage limit with a reset time (Claude, Codex) | Once, at the reset plus up to 2 minutes | **Usage limit reached · resumes at 14:05**, with **Don’t resume**; its ▾ has **Retry now**, **Retry on <model>** and **Switch model…** |
| A throttle (429, 529, overloaded) | After 1, 2, 4, 8 and 16 minutes, at most five | **Throttled · retrying in 3:42** and a dot per try, with **Retry now**; **Details** shows each wait |

A waiting line is not red; it turns into the plain failure only when Michi gives up (after five throttled tries, **Still throttled · 31 min**). A usage-limit or throttle wait survives a backend restart. Stop, a newer message, archiving or deleting the chat, turning the switch off, or **Don’t resume** (**Don’t retry** in a throttle's ▾) withdraws it, and it also waits while an approval, a question or a card in the reply waits on you. Michi's continuation message is not shown: the reply reads on as one reply, and a try that wrote nothing leaves no row. Where the reply had written something, a line between its parts says why: **Resumed after usage limit reset**, **Retried after throttling** or **Automatic continuation 2/3**. An answer that came through after throttled tries counts them in its info line (**2 retries**), and Retry on it sends your own message again when nothing was written before the last try. The continued turn follows the chat's own permission mode, as your own "continue" would. A usage limit with no reset time (Kiro, Pi) is paced like the first row. Michi never continues a Stop, a refused request, or another sign-in failure.

### Interrupted tasks notice

After a restart, an update or expired credentials, a notice titled **Interrupted** in the top-right corner (under the Needs you queue, where toasts appear) lists every task that stopped before finishing, across workspaces and connected backends. It does not close by itself. Each task has **Resume** (opens the chat and carries the turn on, as above; never a resend) and **×** (dismiss); its title opens the chat. **Resume all** carries every listed task on at once, without opening them; **All N** lists more than three; **Dismiss all** clears them. **–** (or Esc inside it) shrinks the notice to a tab with the count, and it stays shrunk after a reload of the window; a new interruption opens it again. On a phone it starts as the tab. While you type in a composer or the pane's find bar that the notices would cover, they step aside off the edge and come back when you leave it. A task leaves the list once its chat moves on (Resume, or any new message) or is dismissed; dismissals are kept on the backend. Tasks older than 7 days, Scheduled Job runs (see the Scheduled page), multi-model runs and maintenance chats are not listed.

If unclear, collect timestamp, runtime, visible status and a small adjacent log excerpt. Preserve the chat rather than deleting it to force a binding.

## Native Resume and Native Fork

Settings › Runtime & model (Model section) shows a **Native Resume** and a **Native Fork** switch for the currently selected runtime when it supports them. Each runtime keeps its own setting, and the two switches are independent. Choosing a different runtime in **New chats** there to reach its switches also makes it the default for new chats; existing chats keep their runtime.

Native Resume restores provider-side state when available. Disabling it changes cold-session reconstruction and does not interrupt live sessions. Text reconstruction uses persisted conversation material; hidden native state and every original tool result may not be restored.

Native Fork creates a child from compatible native history. Parents generally must be idle and match runtime/workspace/owner constraints. A fork cut at an earlier message is exact when the runtime supports that anchor (Kiro rewind, a persisted Claude message position, or the completed Codex turn saved for that message); otherwise Michi falls back to a textual transcript that stops at the selected branch point, not at the parent's latest state. Missing or unsupported history uses textual context; ambiguous runtime failures can surface instead of silently starting over.

Crew forks copy Gateway transcripts into independent sessions and inherit Memory identity/mode; they are not Kiro CLI checkpoint clones. A Pi branch cut at the parent's last message, while the parent is idle and its saved SDK transcript still matches Michi's history, starts from a copy of that transcript; a Pi branch cut at an earlier message, or one whose parent's transcript does not match, starts from the conversation text up to the branch point.

JSON backup imports deliberately clear live native bindings. See `data-and-backups`.

## Worktrees of conversations Michi started

A conversation your agent starts in a git repository works in its own worktree on a `michi/…` branch (see `permissions`). Once the conversation is deleted, archived or idle for 14 days, Michi removes that worktree and its branch when nothing in them would be lost; ignored files such as `node_modules` or `.env` go with it. A folder under Michi's `worktrees` folder that no conversation owns goes the same way. Nothing is shown when this happens: the backend checks 10 minutes after it starts, then hourly. Restoring the conversation from the Trash, unarchiving it or writing to it makes the worktree again from its branch, or from the commit it started at when the branch is gone. If that fails (another folder now sits at that path, for example), the conversation runs in the workspace folder instead. Hosted Michi makes no such worktrees.

## Edit/resend and file changes

**Edit and resend** on a user message, and **Retry this turn** on one before your latest message, first show **Replaces this message and everything after it** beside the confirming button; while a reply runs they say **Wait for the current reply to finish** instead. Retry on your latest message runs at once. Editing and resending a previous message changes the conversation path. It does not rewind files. Inspect current files/diffs and use Git or another explicit recovery mechanism for rollback.

Success check: the intended chat is open, its backend/folder are correct, the original task's state is understood, and a follow-up succeeds without duplicate changes.

Related documents: `troubleshooting`, `permissions`, `runtime-capabilities`, `data-and-backups`, `remote-backend`.

An Agent Run opened as a chat keeps the Run’s task and activity in one turn. If Michi restarts, that view ends with its saved output; it does not automatically rerun the task. The Run keeps its own recovery and result delivery. Your next message opens a normal session with the saved conversation history.
