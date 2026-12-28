import './isolatedConfigDir';
/**
 * A Bot and Michi Memory, end to end on a real store (temp MICHI_DATA_DIR): what the user tells a Bot in its main
 * chat or in a task session is read by automatic extraction like any conversation, and a rule the user gave an end
 * date reaches every later turn of the Bot's work, its task sessions included, until that date.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { applyTurnEvent, createDurableTurn, type ChatStreamEvent } from 'michi-shared';
import { LOCAL_AGENT_OWNER_ID } from '../src/services/agentOwner';
import { workTasks } from '../src/services/bots/work/tasks';
import { closeDb, getDb, initDb } from '../src/services/db';
import { beginTurn, finalizeTurn } from '../src/services/dbRepository';
import { buildMemoryPack } from '../src/services/memory/contextBuilder';
import { ensureExtractionEnabledAt } from '../src/services/memory/extractionRepository';
import { nextConversationBatch, pendingExtractionConversation } from '../src/services/memory/extractionRun';
import { commitExtractionPayload, validateExtractionPayload } from '../src/services/memory/extractionV2';

const ME = LOCAL_AGENT_OWNER_ID;
const DAY = 86_400_000;
const saved = { data: process.env.MICHI_DATA_DIR, cloud: process.env.MICHI_CLOUD };
let dataDir: string;
let now: number;
let seq = 0;

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-bot-memory-'));
  process.env.MICHI_DATA_DIR = dataDir;
  delete process.env.MICHI_CLOUD;
  closeDb();
  initDb();
  seq = 0;
  now = Date.parse('2026-12-16T02:00:00.000Z');
  getDb().prepare("INSERT INTO workspaces (id, name, created_at, updated_at) VALUES ('ws', 'Michi-Remote', 1, 1)").run();
  getDb().prepare(`INSERT INTO bots(id,owner_user_id,name,name_key,default_workspace_id,runtime_profile,permission_tier,created_at,updated_at)
    VALUES('builder',?,'Builder','builder','ws',?,'trust',1,1)`)
    .run(ME, JSON.stringify({ runtimeId: 'codex', providerId: 'openai', modelId: 'gpt', reasoning: 'high' }));
  getDb().prepare("INSERT INTO nodes(id,workspace_id,bot_id,kind,status,title,created_at) VALUES('builder-main','ws','builder','chat','idle','Builder',1)").run();
  getDb().prepare("UPDATE bots SET main_node_id='builder-main' WHERE id='builder'").run();
});

afterEach(() => {
  closeDb();
  for (const [key, value] of [['MICHI_DATA_DIR', saved.data], ['MICHI_CLOUD', saved.cloud]] as const) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

/** A completed composer turn, as chatHub stores it. */
function completed(nodeId: string, user: string, reply: string): string {
  const turnId = `t-${++seq}`;
  now += 1_000;
  let turn = createDurableTurn({ turnId, assistantId: `a-${nodeId}-${turnId}`, nodeId, workspaceId: 'ws', displayUserText: user, startedAt: now });
  beginTurn(turn);
  turn = applyTurnEvent(turn, { event: 'chunk', data: { seq: 1, text: reply } } as ChatStreamEvent);
  finalizeTurn(applyTurnEvent(turn, { event: 'done', data: { seq: 2, stopReason: 'end_turn' } } as ChatStreamEvent));
  return turnId;
}

const openTask = () => workTasks.open(ME, { botId: 'builder', title: 'Fix phone keyboard', detail: 'The keyboard closes after Comment', operationId: 'op-1' });

describe('what the user tells a Bot reaches automatic memory', () => {
  test('its main chat and its task sessions are read like any conversation', async () => {
    ensureExtractionEnabledAt(ME, now - 60_000);
    const task = await openTask();
    completed('builder-main', '这周先别动 Pages，先修手机键盘', '好，这周不碰 Pages。');
    completed(task.nodeId!, '只改手机，不动桌面', '好。');
    const pending = (exclude: string[] = []) => pendingExtractionConversation({ ownerUserId: ME, workspaceId: 'ws', now, due: false, exclude: new Set(exclude) })?.nodeId ?? null;
    const first = pending();
    const second = first ? pending([first]) : null;
    assert.deepEqual(new Set([first, second]), new Set(['builder-main', task.nodeId]));
    const read = nextConversationBatch({ ownerUserId: ME, workspaceId: 'ws', workspaceName: 'Michi-Remote', nodeId: 'builder-main', after: 0, now, maxSources: 20, budget: 80_000 });
    assert.notEqual(read, 'navigation_off');
    assert.match(JSON.stringify(read), /这周先别动 Pages/);
  });
});

describe('a rule the user gave an end date', () => {
  /** What the production extractor answered for this turn in 9 of 9 trials (Opus 5.5, xhigh, 2026-12-18): a decision with an end. */
  function saveRule(turnId: string, validUntil: string): void {
    const payload = validateExtractionPayload({
      memories: [{ op: 'add', kind: 'decision', about: 'project', body: '用户决定这周（至 2026-12-20）先不动 Pages，等下周一回来再说。',
        keywords: ['Pages', '暂停', 'freeze', '这周'], quote: '这周先别动 Pages', source_turn: turnId, valid_until: validUntil }],
      turn_keys: [{ source_turn: turnId, keys: ['Pages', 'freeze', '暂停', 'this week', '这周'] }], exclude_turns: [], forget: [],
    });
    const result = commitExtractionPayload(payload, {
      ownerUserId: ME, workspaceId: 'ws', now,
      turns: [{ turnId, nodeId: 'builder-main', title: 'Builder', userText: '这周先别动 Pages，先修手机键盘', userAt: now }],
    });
    assert.equal(result.saved.length, 1, JSON.stringify(result.dropped));
  }
  const pack = (nodeId: string, at: number) => buildMemoryPack({ consumer: 'chat', ownerUserId: ME, workspaceId: 'ws', nodeId, query: 'keyboard closes after Comment', now: at }).text ?? '';

  test('rides every turn of a task session until that date, then stops', async () => {
    const task = await openTask();
    const turnId = completed('builder-main', '这周先别动 Pages，先修手机键盘', '好，这周不碰 Pages。');
    saveRule(turnId, '2026-12-20');
    assert.match(pack(task.nodeId!, now + DAY), /先不动 Pages/, 'a task about something else still carries it');
    assert.doesNotMatch(pack(task.nodeId!, Date.parse('2026-12-21T12:00:00.000Z')), /先不动 Pages/, 'past its end it is gone');
  });

  test('a decision with no end stays out of the pinned notes, as before', async () => {
    const task = await openTask();
    const turnId = completed('builder-main', 'Pages 用 SQLite 存，不换 Postgres', '好。');
    const result = commitExtractionPayload(validateExtractionPayload({
      memories: [{ op: 'add', kind: 'decision', about: 'project', body: '用户决定 Pages 继续用 SQLite 存储，不换 Postgres。',
        keywords: ['Pages', 'SQLite', 'Postgres', '存储'], quote: 'Pages 用 SQLite 存，不换 Postgres', source_turn: turnId }],
      turn_keys: [{ source_turn: turnId, keys: ['Pages', 'SQLite', 'Postgres', 'storage', '存储'] }], exclude_turns: [], forget: [],
    }), { ownerUserId: ME, workspaceId: 'ws', now, turns: [{ turnId, nodeId: 'builder-main', title: 'Builder', userText: 'Pages 用 SQLite 存，不换 Postgres', userAt: now }] });
    assert.equal(result.saved.length, 1, JSON.stringify(result.dropped));
    assert.doesNotMatch(pack(task.nodeId!, now + DAY), /SQLite/);
  });
});
