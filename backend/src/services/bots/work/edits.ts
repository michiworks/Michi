import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  WORK_LIMITS, clipCodePoints, fileKindForPath, onlyAsks, savedPageSource, withEditVersion,
  type ChangeSource, type PageDto, type WorkEdit, type WorkSpot, type WorkTaskDto, type WorkWord,
} from 'michi-shared';
import { getDb, runInTransaction } from '../../db';
import { invalidatePages } from '../../pages/core';
import { getPage, savePageContent } from '../../pages/repository';
import { resolveWorkspaceFileRoot, resolveWorkspaceRegularFile } from '../../workspaceFiles';
import { BotError } from '../contract';
import type { WorkEdits } from './contract';
import { madePage } from './made';
import { publishWork, tasksOf, text } from './rows';
import { sayToWork } from './speech';
import { workTasks } from './tasks';

const CONFLICT = 'These words have changed since the Bot edited them. Leave this version and ask the Bot to change them again.';
const pendingComments = new Map<string, ReturnType<WorkEdits['comment']>>();

function expire(owner: string): void {
  getDb().prepare('DELETE FROM work_edits WHERE owner_user_id=? AND created_at<=?').run(owner, Date.now() - WORK_LIMITS.editWindowMs);
}

function filePage(owner: string, pageId: string) {
  const made = madePage(owner, pageId);
  if (!made) throw new BotError('not_found', 'Page not found');
  const page = getPage(pageId, owner, { write: true }), source = savedPageSource(page);
  if (source?.kind !== 'file' || !['html', 'markdown', 'image'].includes(fileKindForPath(source.path))) {
    throw new BotError('invalid', 'Comments need an HTML, Markdown or image page made by a Bot');
  }
  return { made, page, filePath: source.path };
}

/** Paths are read only from the stored page, and resolved just as workspace Artifact reads are. */
function resolveFile(owner: string, page: PageDto, filePath: string): string {
  if (!['html', 'markdown'].includes(fileKindForPath(filePath))) throw new BotError('invalid', 'Images have comments, but no text versions');
  const root = resolveWorkspaceFileRoot({ user: { id: owner, email: '' } }, page.workspaceId);
  try {
    return resolveWorkspaceRegularFile(path.isAbsolute(filePath) ? path.relative(root, filePath) : filePath, root).realPath;
  } catch {
    throw new BotError('invalid', 'The page must name a regular file inside its workspace');
  }
}

type EditRow = Omit<WorkEdit, 'anchor' | 'versions' | 'names'> & { anchor: string | null; versions: string; names: string | null };
const COLUMNS = 'id,task_id AS taskId,page_id AS pageId,note_id AS noteId,anchor,before,versions,names,picked,lead,trail,created_at AS at';
const decode = ({ names, ...row }: EditRow): WorkEdit => ({ ...row, anchor: row.anchor ? JSON.parse(row.anchor) : null, versions: JSON.parse(row.versions), ...(names && { names: JSON.parse(names) }) });

/** The turn that read the comment; null while none has. */
function sourceOf(task: WorkTaskDto, word: WorkWord): ChangeSource | null {
  const turn = word.turnId ? getDb().prepare('SELECT node_id,assistant_message_id FROM turns WHERE turn_id=?').get(word.turnId) as
    { node_id: string; assistant_message_id: string } | undefined : undefined;
  if (!turn || turn.node_id !== task.nodeId) return null;
  return { kind: 'chat', nodeId: turn.node_id, turnId: word.turnId!, assistantId: turn.assistant_message_id };
}

function finishNote(owner: string, page: PageDto, noteId: string, source: ChangeSource): void {
  const blocks = page.blocks.map(block => block.type === 'markdown' && block.id === noteId && !block.resolved
    ? { ...block, resolved: true as const, rev: page.revision + 1 } : block);
  if (blocks.every((block, i) => block === page.blocks[i])) return;
  const now = Date.now();
  savePageContent(page.id, owner, { ...page, blocks, revision: page.revision + 1 }, { source, now, expectedRevision: page.revision });
  invalidatePages([page.id], now, 'agent');
}

function currentFilePage(owner: string, page: PageDto, filePath: string): PageDto {
  const current = filePage(owner, page.id);
  if (current.filePath !== filePath) throw new BotError('conflict', 'The page now points to a different file');
  return current.page;
}

function fileText(bytes: Buffer): string {
  const text = bytes.toString('utf8');
  if (!Buffer.from(text, 'utf8').equals(bytes)) throw new BotError('invalid', 'The page file must contain valid UTF-8 text');
  return text;
}

/** Replaces a file whole, so a reader never sees half of it. */
function replaceFile(file: string, content: Buffer | string): void {
  const next = path.join(path.dirname(file), `.michi-edit-${randomUUID()}`);
  try {
    fs.writeFileSync(next, content, { flag: 'wx' });
    fs.chmodSync(next, fs.statSync(file).mode);
    fs.renameSync(next, file);
  } finally { fs.rmSync(next, { force: true }); }
}

/** The file and its rows change together: a file that cannot be written rolls the rows back, a failed commit puts the file back. */
function writeFileAndRows(file: string, before: Buffer, after: string, resolveAgain: () => string, writeRows: () => void): void {
  let written = false;
  const putBack = () => { if (written) { replaceFile(file, before); written = false; } };
  try {
    runInTransaction(() => {
      // A busy commit runs this body again.
      putBack();
      writeRows();
      if (resolveAgain() !== file || !fs.readFileSync(file).equals(before)) throw new BotError('conflict', CONFLICT);
      replaceFile(file, after);
      written = true;
    });
  } catch (error) { putBack(); throw error; }
}

export const workEdits: WorkEdits = {
  async comment(owner, pageId, noteId) {
    expire(owner);
    const { made, page } = filePage(owner, pageId);
    const about = tasksOf(owner).filter(task => task.words.some(word => word.on?.pageId === pageId));
    const known = about.find(task => task.words.some(word => word.on?.noteId === noteId));
    if (known) return { taskId: known.id, how: known.haltedAt === null ? 'reading' : 'kept_stopped' };
    const key = JSON.stringify([owner, pageId, noteId]), pending = pendingComments.get(key);
    if (pending) return pending;
    const note = page.blocks.slice(1).find(block => block.id === noteId);
    if (note?.type !== 'markdown' || !note.text.trim()) throw new BotError('not_found', 'Page note not found');
    const on: WorkSpot = { pageId, title: page.title, noteId, anchor: note.anchor ?? null };
    const promise = (async () => {
      // A page made outside a task keeps to the one its first comment opened.
      const task = workTasks.byNode(owner, made.nodeId) ?? about.at(-1) ?? await workTasks.open(owner, {
        botId: made.botId, workspaceId: page.workspaceId,
        title: clipCodePoints(note.text.replace(/\s+/g, ' ').trim(), WORK_LIMITS.title), detail: '',
        operationId: `comment:${pageId}:${noteId}`,
      });
      const result = await sayToWork(owner, task.id, { text: note.text, by: 'user', on });
      return { taskId: task.id, ...result };
    })();
    pendingComments.set(key, promise);
    try { return await promise; } finally { pendingComments.delete(key); }
  },
  change(owner, taskId, input) {
    expire(owner);
    const task = workTasks.get(owner, taskId);
    if (!task) throw new BotError('not_found', 'Task not found');
    const word = task.words.find(word => word.id === input.wordId && word.on);
    if (!word?.on) throw new BotError('not_found', 'Comment not found in this task');
    const { made, page, filePath } = filePage(owner, word.on.pageId);
    if (made.botId !== task.botId) throw new BotError('not_found', 'Page not found');
    text(input.old, 'old', WORK_LIMITS.editText);
    if (!input.old.length) throw new BotError('invalid', 'old must not be empty');
    if (!Array.isArray(input.versions) || !input.versions.length || input.versions.length > WORK_LIMITS.editVersions) throw new BotError('invalid', 'Give one to three versions');
    for (const version of input.versions) text(version, 'version', WORK_LIMITS.editText);
    const names = input.versions.length > 1 ? [...input.names ?? []] : undefined;
    if (names && names.length !== input.versions.length) throw new BotError('invalid', 'names needs one for new and one for each option, in that order');
    for (const name of names ?? []) text(name, 'name', WORK_LIMITS.editName, true);
    const file = resolveFile(owner, page, filePath), bytes = fs.readFileSync(file), content = fileText(bytes);
    let count = 0, start = -1;
    for (let at = content.indexOf(input.old); at !== -1; at = content.indexOf(input.old, at + 1)) { count++; start = at; }
    if (count !== 1) throw new BotError('conflict', count === 0 ? 'old was not found in the file' : `old occurs ${count} times; give a passage that occurs exactly once`);
    const edit: WorkEdit = { id: `edit-${randomUUID()}`, taskId, pageId: page.id, noteId: word.on.noteId, anchor: word.on.anchor,
      before: input.old, versions: [...input.versions], ...(names && { names }), picked: 0, lead: content.slice(Math.max(0, start - WORK_LIMITS.editContext), start),
      trail: content.slice(start + input.old.length, start + input.old.length + WORK_LIMITS.editContext), at: Date.now() };
    const source = sourceOf(task, word);
    if (!source) throw new BotError('conflict', 'Read this comment in the task before changing its page');
    const after = content.slice(0, start) + edit.versions[0] + content.slice(start + input.old.length);
    writeFileAndRows(file, bytes, after, () => resolveFile(owner, page, filePath), () => {
      const currentPage = currentFilePage(owner, page, filePath);
      getDb().prepare(`INSERT INTO work_edits(id,owner_user_id,task_id,page_id,note_id,anchor,before,versions,names,picked,lead,trail,created_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(edit.id, owner, taskId, page.id, edit.noteId, edit.anchor ? JSON.stringify(edit.anchor) : null,
        edit.before, JSON.stringify(edit.versions), names ? JSON.stringify(names) : null, edit.picked, edit.lead, edit.trail, edit.at);
      finishNote(owner, currentPage, edit.noteId, source);
      invalidatePages([page.id], edit.at, 'agent');
      publishWork(owner);
    });
    return edit;
  },
  of(owner, pageId) {
    expire(owner); filePage(owner, pageId);
    return (getDb().prepare(`SELECT ${COLUMNS} FROM work_edits WHERE owner_user_id=? AND page_id=? ORDER BY created_at,rowid`).all(owner, pageId) as unknown as EditRow[]).map(decode);
  },
  pick(owner, editId, version) {
    expire(owner);
    const row = getDb().prepare(`SELECT ${COLUMNS} FROM work_edits WHERE id=? AND owner_user_id=?`).get(editId, owner) as EditRow | undefined;
    if (!row) throw new BotError('not_found', 'Edit not found');
    const edit = decode(row), { page, filePath } = filePage(owner, edit.pageId);
    if (!Number.isInteger(version) || version < -1 || version >= edit.versions.length) throw new BotError('invalid', 'Version not found');
    if (version === edit.picked) return edit;
    const file = resolveFile(owner, page, filePath), bytes = fs.readFileSync(file), after = withEditVersion(fileText(bytes), edit, version);
    if (after === null) throw new BotError('conflict', CONFLICT);
    writeFileAndRows(file, bytes, after, () => resolveFile(owner, page, filePath), () => {
      currentFilePage(owner, page, filePath);
      const picked = getDb().prepare('SELECT picked FROM work_edits WHERE id=? AND owner_user_id=?').get(editId, owner) as { picked: number } | undefined;
      if (picked?.picked !== edit.picked) throw new BotError('conflict', CONFLICT);
      getDb().prepare('UPDATE work_edits SET picked=? WHERE id=? AND owner_user_id=?').run(version, editId, owner);
      invalidatePages([page.id], Date.now(), 'user');
      publishWork(owner);
    });
    return { ...edit, picked: version };
  },
};

workTasks.onClosed((owner, task) => {
  if (task.outcome !== 'done') return;
  expire(owner);
  runInTransaction(() => {
    for (const word of task.words) {
      const source = word.on ? sourceOf(task, word) : null;
      // An answer is read where it was asked, and is the person's to tick off.
      if (word.reply || onlyAsks(word.text)) continue;
      if (!word.on || !source || !madePage(owner, word.on.pageId)) continue;
      finishNote(owner, getPage(word.on.pageId, owner, { write: true }), word.on.noteId, source);
    }
    publishWork(owner);
  });
});
