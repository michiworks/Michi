/**
 * Unified pages in what agents see: the Artifact's pageId in save_artifact /
 * update_artifact results and their artifact_saved / artifact_updated events
 * (bridge, Michi's MCP answer, Pi's mapper, the SSE frame), in list_artifacts
 * and search_artifacts, and read_page on an Artifact's page.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { parseChatStreamEvent, savedPageIdFor } from 'michi-shared';
import { createAgentToolBridge } from '../src/agents/toolBridge';
import { decodeMichiHostEvent } from '../src/agents/hostEvents';
import { mapAgentEvent } from '../src/agents/pi/eventMapper';
import { artifactResultText, artifactTool } from '../src/agents/artifactTools';
import { runPageTool, SAVED_PAGE_TEXT_MAX_BYTES, type PageToolCaller } from '../src/agents/pageTools';
import { toChatStreamEvent } from '../src/routes/chatStreamEvents';
import { closeDb, getDb, initDb } from '../src/services/db';
import { saveContext, type ContextRow } from '../src/services/dbRepository';
import { unifiedPagesFeature } from '../src/services/pages/savedPages';

describe('pageId on artifact events and save results', () => {
  test('the bridge returns the page persistence names, and nothing new without one', () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-saved-bridge-'));
    try {
      const withPage = createAgentToolBridge({ createChild: async () => ({ chatId: 'c', nodeId: 'n' }),
        persistContext: () => ({ id: 'ctx-1', pageId: 'pg-ctx-ctx-1' }) });
      assert.deepEqual(withPage.saveContext({ cwd, chatId: 'chat', name: 'notes', body: 'v1' }),
        { id: 'ctx-1', pageId: 'pg-ctx-ctx-1', name: 'notes', filePath: '.contexts/notes.md', size: 2 });
      assert.deepEqual(withPage.updateContext({ cwd, chatId: 'chat', name: 'notes', body: 'v2!' }),
        { id: 'ctx-1', pageId: 'pg-ctx-ctx-1', name: 'notes', filePath: '.contexts/notes.md', size: 3 });
      const withoutPage = createAgentToolBridge({ createChild: async () => ({ chatId: 'c', nodeId: 'n' }), persistContext: () => ({ id: 'ctx-2' }) });
      assert.deepEqual(withoutPage.saveContext({ cwd, chatId: 'chat', name: 'other', body: 'x' }),
        { id: 'ctx-2', name: 'other', filePath: '.contexts/other.md', size: 1 });
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });

  test('the answer names the page; without one it is as before', () => {
    assert.equal(artifactResultText('Saved', { name: 'notes', pageId: 'pg-ctx-1' }), 'Saved artifact: @notes\npageId: pg-ctx-1');
    assert.equal(artifactResultText('Updated', { name: 'notes' }), 'Updated artifact: @notes');
  });

  test('host events and Pi\'s mapper carry pageId to the SSE frame; a malformed one drops the event', () => {
    const payload = { contextId: 'ctx-1', name: 'notes', filePath: '.contexts/notes.md', size: 2, pageId: 'pg-ctx-ctx-1' };
    const decoded = decodeMichiHostEvent({ kind: 'host_event', type: 'artifact_saved', payload });
    assert.deepEqual(decoded?.payload, payload);
    assert.equal(decodeMichiHostEvent({ kind: 'host_event', type: 'artifact_updated', payload: { ...payload, pageId: 7 } }), null);
    const plain = decodeMichiHostEvent({ kind: 'host_event', type: 'artifact_saved', payload: { name: 'n', filePath: 'n.md' } });
    assert.equal(plain && 'pageId' in plain.payload, false);

    const mapped = [...mapAgentEvent({ type: 'tool_execution_end', toolCallId: 't1', toolName: 'update_artifact', isError: false,
      result: { details: { id: 'ctx-1', name: 'notes', filePath: '.contexts/notes.md', size: 2, pageId: 'pg-ctx-ctx-1' } } },
    { cumulative: { inputTokens: 0, outputTokens: 0, totalCost: 0 }, contextWindow: 1000, runStartMs: 0 })];
    const hostEvent = mapped.find((event) => event.kind === 'host_event');
    assert.deepEqual(hostEvent, { kind: 'host_event', type: 'artifact_updated', payload: { ...payload } });

    const frame = toChatStreamEvent({ kind: 'host_event', type: 'artifact_saved', payload });
    assert.equal(frame?.event, 'artifact_saved');
    const parsed = parseChatStreamEvent(frame!.event, JSON.stringify(frame!.data));
    assert.equal((parsed?.data as { pageId?: string }).pageId, 'pg-ctx-ctx-1');
  });
});

describe('artifact tools and read_page on Artifacts\' pages', () => {
  let dataDir: string;
  let cwd: string;
  const caller: PageToolCaller = { ownerUserId: null, workspaceId: 'ws-a', nodeId: 'n-chat', ownerKind: 'chat_node' };

  beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-saved-tools-'));
    cwd = path.join(dataDir, 'workspace');
    fs.mkdirSync(path.join(cwd, '.contexts'), { recursive: true });
    process.env.MICHI_DATA_DIR = path.join(dataDir, 'data');
    delete process.env.MICHI_CLOUD;
    closeDb();
    initDb();
    getDb().prepare('INSERT INTO workspaces(id,name,cwd,created_at,updated_at) VALUES (?,?,?,1,1)').run('ws-a', 'A', cwd);
    unifiedPagesFeature.apply({ enableUnifiedPages: true });
  });

  afterEach(() => {
    unifiedPagesFeature.apply(null);
    closeDb();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  function artifact(id: string, filePath: string, body?: string): void {
    if (body !== undefined) fs.writeFileSync(path.join(cwd, filePath), body);
    saveContext({ id, workspace_id: 'ws-a', name: id, file_path: filePath, size: body?.length ?? 0, auto_inject: 0, source: 'agent',
      type: 'doc', kind: 'embedded', created_at: 1, updated_at: 1 } as ContextRow);
  }

  function json(result: { content: Array<{ text: string }> }): Record<string, any> {
    return JSON.parse(result.content[0]!.text) as Record<string, any>;
  }

  test('list_artifacts and search_artifacts name each page while the switch is on', async () => {
    artifact('notes', '.contexts/notes.md', 'hello');
    const listed = json(await artifactTool('list_artifacts', { ownerUserId: null, workspaceId: 'ws-a', cwd }, {}));
    assert.equal(listed.artifacts[0].pageId, savedPageIdFor('notes'));
    const found = json(await artifactTool('search_artifacts', { ownerUserId: null, workspaceId: 'ws-a', cwd }, { query: 'notes' }));
    assert.equal(found.artifacts[0].pageId, savedPageIdFor('notes'));
    unifiedPagesFeature.apply({ enableUnifiedPages: false });
    const off = json(await artifactTool('list_artifacts', { ownerUserId: null, workspaceId: 'ws-a', cwd }, {}));
    assert.equal('pageId' in off.artifacts[0], false);
  });

  test('an agent pins a note with edit_page, rewording keeps the pin, and read_page shows both and counts only open notes', async () => {
    artifact('proto', 'proto.html', '<main><button id="confirm">Confirm</button></main>');
    const pageId = savedPageIdFor('proto');
    getDb().prepare('INSERT INTO trees(id,workspace_id,root_node_id,last_active_at,created_at) VALUES (?,?,?,?,?)').run('tree', 'ws-a', 'n-chat', 1, 1);
    getDb().prepare("INSERT INTO nodes(id,workspace_id,tree_id,kind,status,created_at) VALUES (?,?,?,'chat','running',1)").run('n-chat', 'ws-a', 'tree');
    getDb().prepare("INSERT INTO turns(turn_id,node_id,assistant_message_id,status,started_at,updated_at) VALUES ('turn','n-chat','assistant','active',1,1)").run();
    const agent: PageToolCaller = { ...caller, cwd, getActivePageTurnAttribution: () => ({ turnId: 'turn', assistantId: 'assistant' }) };
    const anchor = { kind: 'element', selector: '#confirm', tag: 'button', text: 'Confirm', x: 0.5, y: 0.5 };
    const edit = async (ops: unknown[]) => {
      const result = await runPageTool('edit_page', agent, { pageId, ops }) as { structuredContent?: Record<string, any>; content: Array<{ text: string }> };
      return result.structuredContent ?? JSON.parse(result.content[0]!.text) as Record<string, any>;
    };
    const read = () => runPageTool('read_page', agent, { pageId }).structuredContent as Record<string, any>;
    const added = await edit([{ op: 'insert', after: 'saved-source', block: { type: 'markdown', text: 'Give it 8px more', anchor } }]);
    assert.equal(added.result.applied.length, 1, JSON.stringify(added));
    let note = read().blocks[1];
    assert.deepEqual(note.anchor, anchor);
    await edit([{ op: 'update', id: note.id, expectRev: note.rev, block: { type: 'markdown', text: 'Give it 12px more' } }]);
    note = read().blocks[1];
    assert.deepEqual([note.text, note.anchor], ['Give it 12px more', anchor]);
    await edit([{ op: 'update', id: note.id, expectRev: note.rev, block: { type: 'markdown', text: 'Give it 12px more', resolved: true } }]);
    const page = read();
    assert.equal(page.blocks[1].resolved, true);
    assert.equal(page.savedPage.notesCount, 0);
    assert.match(page.savedPage.note, /anchor/);
  });

  test('read_page gives a Markdown page\'s text, up to its cap, and only the path of an HTML page', () => {
    artifact('notes', '.contexts/notes.md', '# Notes\nFirst line');
    artifact('big', '.contexts/big.md', 'x'.repeat(SAVED_PAGE_TEXT_MAX_BYTES + 10));
    fs.mkdirSync(path.join(cwd, 'out'));
    artifact('proto', 'out/proto.html', '<html><title>Proto</title></html>');
    const read = (id: string) => runPageTool('read_page', { ...caller, cwd }, { pageId: savedPageIdFor(id) }).structuredContent as Record<string, any>;
    const notes = read('notes');
    assert.equal(notes.blocks[0].type, 'file');
    assert.deepEqual({ ...notes.savedPage, note: undefined }, {
      kind: 'markdown', path: '.contexts/notes.md', notesCount: 0, note: undefined, text: '# Notes\nFirst line', textTruncated: false,
    });
    const big = read('big');
    assert.equal(big.savedPage.text.length, SAVED_PAGE_TEXT_MAX_BYTES);
    assert.equal(big.savedPage.textTruncated, true);
    const proto = read('proto').savedPage;
    assert.deepEqual([proto.kind, proto.path, 'text' in proto], ['html', 'out/proto.html', false]);
    fs.rmSync(path.join(cwd, '.contexts/notes.md'));
    assert.equal(read('notes').savedPage.textUnavailable, true);
  });
});
