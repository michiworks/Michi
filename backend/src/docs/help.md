# Find Michi help

Applies to: bundled product documentation served by the current backend. Source checked: 2026-12-13. Most articles state their own applicability. The Crew guide records its own dated real-provider/version/platform acceptance; source checks do not rerun those tests.

## Choose a document

| Document ID | Use it when |
| --- | --- |
| `getting-started` | Installing/launching and completing the first task |
| `concepts-and-context` | Understanding trees, branches, references, instructions, Michi Memory, and your agent (⌘J) with what it watches, its check-ins and Today |
| `common-workflows` | Researching alternatives, asking several models, running a workflow, implementing, reviewing changes and CRs, delegating, running a prompt on a schedule and handing off |
| `runtime-capabilities` | Comparing supported integration behavior and limits |
| `skills` | Keeping skills in the Michi library, using runtime skills and running skills with / |
| `pages-and-components` | Pages navigation, asking your agent about a page, blocks, tasks and task boards, grids, Sources, layout preferences, database views, component APIs and chat Home customization |
| `pages-maintenance` | Pages upkeep runtime, initial Home generation, automatic updates, the editor pass and text budget, stops in each workspace, workspace instructions, catch-up and proposals |
| `page-component-design` | Generated-component design conventions, theme tokens, sandbox limits and preview workflow |
| `page-interactions` | Optional named views, text links, metric actions and block entries that open content inline, in drawers or dialogs |
| `permissions` | Choosing Ask/Approve for me/Trust/YOLO, understanding approval grants and cards, the Needs you queue, requests from another machine, Agent Run access tiers and script workflows |
| `sessions-and-recovery` | Queueing, steering, Stop, reconnection and stream replay, Michi continuing a turn by itself, resuming interrupted tasks, native resume and fork, and cleanup of the worktrees Michi made |
| `files-and-artifacts` | Finding files, opening file and terminal links, the image viewer, uploading attachments, reusing sources, running shell code blocks and viewing websites |
| `data-and-backups` | Recovering history, Trash and deletion, what Michi clears on its own, export, backup, moving your profile (`.michi-profile`) and migration |
| `configuration` | Finding a setting, settings scope and Sync settings, authentication and Auth sign-in, CLI paths, environment, Pi web search, dictation, updates, the menu bar and sleep, and the macOS background service |
| `performance-and-usage` | Slow responses, context, reasoning and usage/billing distinctions |
| `privacy-and-data` | Data locations, external recipients, Michi Memory, logs and activity reporting |
| `troubleshooting` | Finding an error/symptom and gathering useful evidence |
| `custom-agents` | Experimental delegation, Agent Runs, access tiers, permissions, watches, Run results and script workflows |
| `crew` | Required Crew App/MCP/sessionApproval setup, signing in to Crew, keeping the App updated (Sync, then Approve update), Memory, tool approvals and the reasoning display |
| `remote-backend` | Remote launch, connecting by host/SSH/URL, tokens, updates, Sync settings, sign-in recovery, working across machines and backend lifecycle |
| `mobile-access` | Browser access: opening Michi on a phone or another computer through Tailscale, updating from the phone, the phone's title menu, drawer and composer, dictation, text size and terminals |

## Ask a question

Useful prompts:

- “Use Michi's docs to explain what a branch inherits and whether it isolates files.”
- “Check the documented approval modes, then inspect which mode my chat actually uses.”
- “My stream returned 410. Consult the docs, check the original task state and avoid duplicating work.”
- “Read the backup guide and explain what I need to preserve before moving machines.”
- “Read the Pages and component-design guides, inspect this page’s preferences, and use native blocks before generating a component.”

If the tool is unavailable, open `docs/user-guide.md` in a source or installation checkout. A source installation keeps canonical Markdown files under `backend/src/docs/`; built backends carry flattened copies of the catalogued documents under `backend/dist/docs/`. A packaged desktop app does not include the user guide, and its `backend/dist/docs/` is inside the app archive. The `crew`, `remote-backend` and `mobile-access` documents have canonical sources outside `backend/src/docs/`: `runtime/src/adapters/crew/GETTING_STARTED.md`, `docs/remote-backend.md` and `docs/mobile-access.md`.

## Agent lookup procedure

1. Call `michi_docs` with action `list` to discover valid IDs.
2. Search a short topic, error string or indexed alias, then read the selected document. Search is keyword matching, not general semantic question answering; if a full sentence finds nothing, shorten it or list the index.
3. Continue from `nextStartLine` if the relevant text is on another page. Read the conditions and adjacent limitations, not only one search snippet.
4. Cite document ID and lines when answering; distinguish the documented rule from inspected live state.

Conceptual argument examples:

```json
{"action":"search","query":"turn_active"}
{"action":"read","docId":"sessions-and-recovery","startLine":1,"limit":80}
```

Use the actual tool schema. MCP variants can require the current issued `session_id`; use only that identity, never another session's ID or an invented endpoint.

Reads default to 80 lines, allow at most 160 and cap output at 16,000 bytes. Searches default to five results and allow at most ten. Queries are limited to 200 characters. Document IDs are catalogued references; file paths and URLs are not accepted as `docId`.

## Versions and evidence

`contentVersion` and `docsVersion` are content fingerprints. They identify the text returned by this backend, not a semantic app version or proof of provider compatibility. Read each article's applicability/review statement, where present, and the native runtime's actual version.

Bundled docs work offline and are public product references. They do not inspect credentials, running processes, current permissions, account balances or private conversations. They do not grant authorization to change those things.

Supported, conditional, unavailable and experimental are distinct. The presence of a control/schema does not prove live execution. If a diagnosis requires logs/settings, inspect them with appropriate tools and disclose what remains unknown. Redact credentials and private content when reporting a problem.

Related documents: `getting-started`, `troubleshooting`, `runtime-capabilities`, `privacy-and-data`.
