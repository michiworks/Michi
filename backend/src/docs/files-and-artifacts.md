# Files, Artifacts, attachments and the browser

Applies to: desktop/web with local or remote workspaces. Source checked: 2026-12-13. Native dialogs, the Files pane's folder browsing and the Browser pane require the desktop app; Terminal and code block runs use the workspace's backend; attachment interpretation depends on runtime/model.

## Where did the agent write my file?

Filesystem tools act on the workspace's backend machine. Ask the agent to report the absolute path and read back the result. A remote server path is not a local Finder/Explorer path.

The workspace folder is the working root, not the Michi installation directory. The public source installation is `~/Michi`; your repository can live elsewhere. The selected folder is not a universal OS sandbox for every native tool or shell command.

## Open a file from a reply or a terminal

The image viewer opens when you click an image. Its toolbar has **Zoom out** (−), the zoom level, which returns to **Fit to window** (0), **Zoom in** (+), **Copy image** (⌘C / Ctrl+C, copied as PNG) and **Save image** (⌘S / Ctrl+S). The wheel or a pinch zooms about the pointer, a double-click toggles 2× and fit, and a zoomed image drags. Esc or a click on the backdrop closes it.

## Choose the right kind of material

| Material | Use it for | Persistence and limits |
| --- | --- | --- |
| Generated project file | Code, data and deliverables | Lives on the backend filesystem; chat history is not a backup of its bytes |
| Document Artifact | Reusable report/spec/summary | `save_artifact` writes `.contexts/<name>.md` in the workspace and registers it |
| Imported file/image Artifact | A reusable source of any file type | `save_artifact` with `name` and `path` registers an existing workspace file without changing its bytes; uploads copy files, desktop imports may link them |
| External reference/symlink | Reuse a source without copying | Target must remain accessible; moving/deleting it can break the source |
| Link Artifact | A URL you want to retain | Saving a link does not automatically download or authenticate its target |
| Composer attachment | Material for a particular message | Uploads go under workspace `.attachments/`, up to 20 MB per file; they are not automatically shelf Artifacts |

The workspace's Artifacts tab lists Documents, Files, Images and Links; its + Add source button and drag/drop add files. The Artifacts drawer (topbar Artifacts button, or ⌘⇧A / Ctrl+Shift+A) lists the same material, and its + button saves a pasted URL as a Link Artifact and other pasted text as a document in `.contexts/`. Composer upload/paste is a separate message-attachment flow.

## Save and reuse a document

1. Ask: “Save the reviewed decision as an Artifact named `decision`, including source links and unresolved questions.” It is written to `.contexts/decision.md`; Artifact names may contain only letters of any language, digits, `_` and `-` (at most 200 bytes of UTF-8), and names that differ only in case name one Artifact, so saving `Decision` replaces the shelf entry `decision`. A name that breaks the rule is refused with the reason and how to fix it (a name to use instead, or to shorten it).
2. Confirm a successful tool result and find it in the workspace's Artifacts tab.
3. Open its preview to inspect the contents.
4. In another chat, type `@decision` or pick it from the `@` menu, and ask the agent to read the relevant part. A typed name becomes a chip for the Artifact's page as you type past it.

`save_artifact` accepts exactly one of `body` (Markdown text) or `path` (an existing file inside the workspace). Use `path` for screenshots in `.attachments/`, PDFs, code, HTML, archives, audio, video or any other file type. Registration retains the source path; keep that file available. Browser and remote Artifacts uploads accept all file types up to 20 MB per file; pasted text is limited to 1,000,000 characters. On a local workspace, the desktop Artifacts tab's + Add source and drag/drop reference the file in place instead of uploading it. Workspace images in PNG, JPEG, GIF or WebP preview inline. In the Artifacts drawer, HTML files open in a sandboxed preview. Other non-document files download in their original format; on desktop, references to files outside the workspace open with the system app.

`update_artifact` replaces an existing Markdown document Artifact's content; for registered files, edit the source file and call `save_artifact` with the same name and path to refresh metadata. If a document was already written to `.contexts/` and registered, an extra save can be redundant. An Artifact preview is read-only; ask for an update or use your file editor when editing is required.

Success check: the shelf entry points to the expected file and the next chat can read it. A shelf favorite affects ordering, not automatic full-content injection.

## Find and remove Artifacts from a chat

A chat's first message names only the pinned Artifacts and says how many the workspace has. The agent finds the others itself: `list_artifacts` lists the workspace's Artifacts, pinned first and then the most recently updated, with filters by type or pinned and paging; `search_artifacts` matches keywords in an Artifact's name, path or link and in the text of document Artifacts in `.contexts/`, reading a bounded amount of text per call. Both read only the chat's own workspace and run without an approval card.

A conversation with a primary Agent has only the tools its definition lists, which never include these three, so its first message names the workspace's Artifacts itself instead: pinned first, then the most recently updated, at most 50.

`delete_artifact` removes Artifacts by name when you ask, as the Artifacts drawer's Delete does: the entry leaves the shelf and can no longer be `@`-mentioned, but its file is not deleted. It always asks you first, on every runtime (Codex included) and in Ask, Trust and YOLO alike: a card names the Artifact, its type and its file or link, and only Delete removes it. Several Artifacts (up to 50) in one call share one card that lists each one, and its Delete removes them all; to keep some, answer in the chat instead and the agent asks again for the others. Cancel, no answer, or a chat with nobody to ask deletes nothing, and a saved "always allow" never answers the card; see `permissions`. An Artifact that was removed, saved again or changed while the card was open is not deleted either: the agent has to ask again. Open windows drop the entry when the agent reports the deletion.

## Upload and interpret attachments

Wait for upload completion before sending. Upload errors such as “No workspace folder for file attachment” require a usable workspace folder/backend, not a different permission mode.

Kiro CLI, Pi, Claude and Codex have image-input paths, subject to model/runtime support. For these, Michi scales an attached image down to at most 2000 px on its longest edge and 4.5 MB before a model gets it, and keeps the smaller copy in a `.fit/` folder beside the original; the work starts when the upload lands. An image the agent opens with its own tools is not resized. When the selected model's own catalog lists no image input (Codex's `inputModalities`, Pi's model `input`), the model picker marks it **No images**, and the composer holds the send before it goes: the image is dimmed and marked, a line under it says **<model> can’t read images** and offers **Switch model** and **Remove image**, and Send and Enter wait (Send's tip says **Remove the image or switch model**). A model whose catalog says nothing is not held. Antigravity and Crew receive attached images as file links with a note asking the agent to open them with its own file tool, not as inline image pixels; an ACP registry agent gets pixels only when it declares image input. Non-image attachments are generally supplied as paths for tools to read; they are not all converted into native multimodal blocks. A PDF, archive, video or audio file may need a suitable extraction tool. Do not claim successful inspection merely because its name appeared in a prompt.

Crew's Gateway takes text only, so a thumbnail in Michi does not prove Crew saw the image's pixels; it sees what its file tool reads from the path. Use a runtime with image input for image analysis, or provide a textual extraction and say so.

For remote workspaces, message uploads are sent to the remote backend. A desktop path alone is not an upload. Confirm the remote file exists and that the selected tools can read it.

## Broken or stale sources

If a source stops opening:

1. Confirm the backend connection and workspace folder.
2. Check the reported target path/URL and access permissions.
3. For an external reference, restore the target or add/relink the correct source.
4. Re-read changed files and rebuild dependent summaries where appropriate.

A symlink/reference is not an independent copy. Back up the original target and preserve or recreate its relationship after migration. See `data-and-backups` before removing source files.

## Run a shell command from an answer

A code block in `bash`, `sh`, `zsh`, `shell` or `console` has **Run** beside Copy; in a `console` block only the lines that start with `$ ` run. The command runs on the workspace's backend, in the workspace folder, through your shell, with no input. A multi-line command, one wider than the block, or one with hidden characters asks first: a confirmation shows the command with any hidden character spelled out, the folder and the machine, with **Cancel** and **Run**. While it runs the button is **Stop**. The output appears under the block, then the exit code and time, with **Add to message**, **Copy output**, **Open in Terminal** (pastes the command into a Terminal pane without pressing Enter) and **Clear**. Every window shows the same run. The backend keeps finished runs in memory for a day, at most 64 of them, and runs at most 8 at once. Runs follow the Terminal rule: none on hosted Michi, and through Browser access only with Settings › Machines › Browser access › Terminal on; otherwise the button shows a lock and its tip says why. An answer still being written, and archived or deleted chats and workspaces, offer no **Run**.

## Browser pane and website access

Opening a URL in Michi's Browser pane is a viewing action. It does not automatically give the agent browser automation, computer use, your page text or every logged-in cookie. Those require a separately available tool/integration and its permissions.

Likewise, saving a URL as an Artifact does not prove the agent read the page. Ask it to use an available retrieval/browser tool and cite the content actually obtained. If the tool cannot access a login-only page, provide the relevant allowed content or use an authorized integration rather than assuming shared authentication.

In remote workspaces, a Terminal pane and a code block's **Run** open on the remote machine. The Files pane's folder browsing stays local-only; use the remote agent's shell/filesystem tools and chat Artifacts for server files. A remote machine where node-pty did not build has no terminals: install Python 3.8 or newer, run `npm run remote:install` in the Michi folder it names, then restart Michi.

## Share results

Use the thread menu's “Export this thread…” action to get Markdown, then “Save as…”. Review it before sharing: transcripts can contain private prompts, tool results and paths. Share a reviewed Artifact when the recipient needs the deliverable rather than the whole conversation. Neither the Markdown export nor a JSON backup (Settings › Backup & restore › Export backup) packages every referenced external file; the backup also excludes attachment files.

Related documents: `concepts-and-context`, `data-and-backups`, `runtime-capabilities`, `privacy-and-data`, `remote-backend`.
