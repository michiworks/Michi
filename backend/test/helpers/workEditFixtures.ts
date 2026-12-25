import fs from 'node:fs';
import path from 'node:path';
import { getDb } from '../../src/services/db';
import { createPage, getPage } from '../../src/services/pages/repository';
import { workEdits } from '../../src/services/bots/work/edits';
import { workTasks } from '../../src/services/bots/work/tasks';

export function madeFile(nodeId = 'builder-main', filePath = 'page.md', note = 'Make this shorter') {
  const page = createPage({ workspaceId: 'ws', ownerUserId: 'alice', title: 'Trip' });
  getDb().prepare("UPDATE pages SET collection='saved',blocks=? WHERE id=?").run(JSON.stringify([
    { id: 'saved-source', rev: 1, type: 'file', path: filePath, title: 'Trip' },
    { id: 'note', rev: 1, type: 'markdown', text: note, anchor: { kind: 'text', exact: 'old words' } },
    { id: 'other-note', rev: 1, type: 'markdown', text: 'Another comment' },
  ]), page.id);
  getDb().prepare('UPDATE page_revisions SET source=? WHERE page_id=? AND revision=1')
    .run(JSON.stringify({ kind: 'chat', nodeId, turnId: 'origin', assistantId: 'origin-answer' }), page.id);
  return getPage(page.id, 'alice');
}

export function sandboxFile(content = 'before\r\nold words\r\nafter\n') {
  const root = path.join(process.env.MICHI_DATA_DIR!, 'user-cwds', 'alice', 'ws-ws');
  fs.mkdirSync(root, { recursive: true });
  const file = path.join(root, 'page.md');
  fs.writeFileSync(file, content);
  return { root, file };
}

export async function readComment(pageId: string, noteId = 'note') {
  const { taskId } = await workEdits.comment('alice', pageId, noteId);
  const task = workTasks.get('alice', taskId)!;
  const word = task.words.find(word => word.on?.noteId === noteId)!;
  const turnId = `read-${word.id}`;
  getDb().prepare(`INSERT INTO turns(turn_id,node_id,assistant_message_id,status,started_at,updated_at)
    VALUES(?,?,?,'active',1,1)`).run(turnId, task.nodeId, `answer-${word.id}`);
  workTasks.read('alice', taskId, [word.id], turnId);
  return { taskId, wordId: word.id, turnId };
}
