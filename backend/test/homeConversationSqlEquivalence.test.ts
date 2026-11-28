/**
 * The conversation queries of the Spaces Home (sections, All threads, the
 * thread count, thread states; pages/homeSections.ts) and of the Companion's
 * Michi source (companion/sources/michi.ts) against the SQL they replaced:
 * the latest turn by rowid from idx_turns_node_started (migration 0110), the
 * candidate tests reordered so the turn's times come before its reply's
 * blocks and text, and the count without the reply join. On one seeded
 * database, around every time cut-off and in both owner modes, each returns
 * the same rows in the same order. The old SQL stays here as the reference,
 * with the one column added since (wake_pending: a wake Michi still owes the
 * chat, services/wakes/wakeStore.ts pendingWakeSql), and some seeded chats
 * are owed one.
 */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { SQLInputValue, StatementSync } from 'node:sqlite';
import { closeDb, getDb, initDb } from '../src/services/db';
import { LOCAL_AGENT_OWNER_ID, ownerMatchSql } from '../src/services/agentOwner';
import { silentCollaborationTurnSql } from '../src/services/collaborationTurnSql';
import { notTemporaryChatSql } from '../src/services/memory/temporaryChat';
import { archiveGroupSql, liveConversationSql } from '../src/services/nodeLifecycleSql';
import { CHAT_BLOCK_WAIT_MAX_AGE_MS, replyShowsCardSql } from '../src/services/pages/chatBlockWait';
import { setWorkspaceHomeHidden } from '../src/services/pages/homePages';
import { homeHiddenJoin } from '../src/services/pages/homeVisibility';
import { conversationCount, homeConversations, homeSections, threadStates } from '../src/services/pages/homeSections';
import { candidateRows, MICHI_ABANDONED_AFTER_MS, MICHI_DONE_WINDOW_MS } from '../src/services/companion/sources/michi';
import { pendingWakeSql } from '../src/services/wakes/wakeStore';
import { seedConversation, type SeedTurn } from './helpers/homeConversations';

// ── The reference: the SQL before migration 0110 ───────────────────────────

const TRAILING_QUESTION_SQL = "substr(rtrim(COALESCE(a.content,''),' '||char(9)||char(10)||char(13)),-1) IN ('?','？')";
const SCHEDULED_SQL = "COALESCE(json_extract(CASE WHEN json_valid(um.metadata) THEN um.metadata ELSE '{}' END,'$.scheduledJobId'),'')";

const OLD_HOME_COLUMNS = `t.turn_id,n.id AS node_id,n.workspace_id,n.title,n.created_at AS node_created_at,n.viewed_at,
      CASE WHEN trim(COALESCE(n.title,''))='' THEN (SELECT f.content FROM messages f WHERE f.node_id=n.id AND f.role='user'
        AND trim(f.content)<>'' ORDER BY f.seq LIMIT 1) END AS first_user,
      w.name AS workspace_name,w.owner_user_id AS workspace_owner,w.settings AS workspace_settings,
      t.status AS turn_status,t.stop_reason,t.error,t.started_at,t.updated_at,t.completed_at,
      a.id AS reply_id,a.content AS reply,${replyShowsCardSql('a')} AS shows_card,
      ${silentCollaborationTurnSql({ turn: 't', input: 'um', node: 'n' })} AS silent,
      EXISTS(SELECT 1 FROM messages r WHERE r.node_id=n.id AND r.role='user' AND r.id IS NOT t.user_message_id
        AND r.created_at>COALESCE(t.completed_at,t.updated_at)) AS replied,
      (SELECT MAX(m.created_at) FROM messages m WHERE m.node_id=n.id) AS last_message_at,
      ${pendingWakeSql('n')} AS wake_pending`;

const OLD_LATEST_TURN_JOIN = `LEFT JOIN turns t ON t.turn_id=(SELECT l.turn_id FROM turns l WHERE l.node_id=n.id ORDER BY l.started_at DESC,l.rowid DESC LIMIT 1)
    LEFT JOIN messages a ON a.id=t.assistant_message_id AND a.node_id=n.id
    LEFT JOIN messages um ON um.id=t.user_message_id AND um.node_id=n.id`;

const OLD_CONVERSATIONS_FROM = `FROM nodes n JOIN workspaces w ON w.id=n.workspace_id
    LEFT JOIN trees tr ON tr.id=n.tree_id
    ${homeHiddenJoin('w')}
    ${OLD_LATEST_TURN_JOIN}
    WHERE n.kind='chat' AND ${liveConversationSql({ node: 'n', tree: 'tr' })} AND n.maintenance_job_id IS NULL AND n.scheduled_only_job_id IS NULL
      AND w.deleted_at IS NULL AND w.purged_at IS NULL AND w.archived_at IS NULL AND hp.hidden_at IS NULL
      AND ${ownerMatchSql()}
      AND (t.turn_id IS NOT NULL OR EXISTS(SELECT 1 FROM messages e WHERE e.node_id=n.id))
      AND ${SCHEDULED_SQL}=''`;

const OLD_HOME_ALL = `SELECT ${OLD_HOME_COLUMNS}
    ${OLD_CONVERSATIONS_FROM} `;
const OLD_HOME_CANDIDATES = `SELECT ${OLD_HOME_COLUMNS}
    ${OLD_CONVERSATIONS_FROM} AND (t.status IN ('active','error')
      OR (t.status='completed' AND (${TRAILING_QUESTION_SQL} OR t.completed_at>?
        OR (${replyShowsCardSql('a')} AND COALESCE(t.completed_at,t.updated_at,t.started_at)>=?))))`;
const OLD_HOME_COUNT = `SELECT w.settings,COUNT(*) AS n ${OLD_CONVERSATIONS_FROM} GROUP BY w.id`;
const oldThreadStates = (count: number) => `SELECT ${OLD_HOME_COLUMNS},n.deleted_at IS NOT NULL AS archived
    FROM nodes n JOIN workspaces w ON w.id=n.workspace_id
    ${OLD_LATEST_TURN_JOIN}
    WHERE n.id IN (${Array(count).fill('?').join(',')}) AND w.deleted_at IS NULL AND w.purged_at IS NULL AND n.kind='chat'
      AND (n.deleted_at IS NULL OR ${archiveGroupSql('n.deletion_group_id')}) AND n.purged_at IS NULL AND ${ownerMatchSql()}`;

const OLD_COMPANION_CANDIDATES = `SELECT t.turn_id,n.id AS node_id,n.workspace_id,n.title,n.created_at AS node_created_at,n.viewed_at,
      CASE WHEN trim(COALESCE(n.title,''))='' THEN (SELECT substr(f.content,1,400) FROM messages f WHERE f.node_id=n.id AND f.role='user'
        AND trim(f.content)<>'' ORDER BY f.seq LIMIT 1) END AS first_user,
      w.name AS workspace_name,w.settings AS workspace_settings,
      t.status AS turn_status,t.stop_reason,substr(t.error,1,400) AS error,t.started_at,t.updated_at,t.completed_at,
      a.id AS reply_id,substr(a.content,1,400) AS reply_head,substr(rtrim(COALESCE(a.content,'')),-800) AS reply_tail,
      ${TRAILING_QUESTION_SQL} AS asks,${replyShowsCardSql('a')} AS shows_card,
      ${silentCollaborationTurnSql({ turn: 't', input: 'um', node: 'n' })} AS silent,
      EXISTS(SELECT 1 FROM messages r WHERE r.node_id=n.id AND r.role='user' AND r.id IS NOT t.user_message_id
        AND r.created_at>COALESCE(t.completed_at,t.updated_at)) AS replied,
      ${pendingWakeSql('n')} AS wake_pending
    FROM nodes n JOIN workspaces w ON w.id=n.workspace_id
    LEFT JOIN trees tr ON tr.id=n.tree_id
    JOIN turns t ON t.turn_id=(SELECT l.turn_id FROM turns l WHERE l.node_id=n.id ORDER BY l.started_at DESC,l.rowid DESC LIMIT 1)
    LEFT JOIN messages a ON a.id=t.assistant_message_id AND a.node_id=n.id
    LEFT JOIN messages um ON um.id=t.user_message_id AND um.node_id=n.id
    WHERE n.kind='chat' AND n.deleted_at IS NULL AND n.purged_at IS NULL AND n.status<>'archived' AND n.maintenance_job_id IS NULL
    AND ${notTemporaryChatSql('n')}
    AND tr.archived_at IS NULL AND w.deleted_at IS NULL AND w.purged_at IS NULL AND w.archived_at IS NULL AND (w.owner_user_id=? OR (?='local-user' AND ?<>'1')) AND ${SCHEDULED_SQL}=''
      AND COALESCE(t.completed_at,t.updated_at,t.started_at)>=?
      AND (t.status IN ('active','error') OR (t.status='completed' AND (${TRAILING_QUESTION_SQL} OR t.completed_at>? OR ${replyShowsCardSql('a')})))`;

// ── Running the new SQL as the code runs it ─────────────────────────────────

type Row = Record<string, unknown>;
interface Run { sql: string; params: SQLInputValue[]; rows: Row[] }

/** Plain copies, taken before a caller adds anything to the rows. */
const plain = (rows: readonly object[]): Row[] => rows.map((row) => ({ ...row }));

/** Every conversation query `fn` runs (FROM nodes n JOIN workspaces w), with its parameters and rows. */
function conversationQueries(fn: () => unknown): Run[] {
  const db = getDb();
  const prepare = db.prepare;
  const runs: Run[] = [];
  db.prepare = ((sql: string) => {
    const statement = prepare.call(db, sql) as StatementSync;
    if (!sql.includes('FROM nodes n JOIN workspaces w')) return statement;
    const all = statement.all.bind(statement) as (...params: SQLInputValue[]) => object[];
    // The instrumented database (performanceDiagnostics.ts) defines `all` as a read-only own property.
    Object.defineProperty(statement, 'all', { configurable: true, value: (...params: SQLInputValue[]) => {
      const rows = all(...params);
      runs.push({ sql, params, rows: plain(rows) });
      return rows;
    } });
    return statement;
  }) as typeof db.prepare;
  try { fn(); } finally { db.prepare = prepare; }
  return runs;
}

function only(runs: Run[], what: string): Run {
  assert.equal(runs.length, 1, `${what}: ${runs.length} conversation queries`);
  return runs[0]!;
}

const reference = (sql: string, params: SQLInputValue[]): Row[] => plain(getDb().prepare(sql).all(...params));

// ── The seeded database ─────────────────────────────────────────────────────

const OWNER = LOCAL_AGENT_OWNER_ID;
const CLOUD_OWNER = 'someone-else';
const DAY = 24 * 60 * 60 * 1000;
const NOW = 200 * DAY;
const SINCE = NOW - 2 * DAY;

/** Times on and either side of every cut-off the queries compare with, and some between. */
const TIMES = [
  SINCE - 1, SINCE, SINCE + 1,
  NOW - CHAT_BLOCK_WAIT_MAX_AGE_MS - 1, NOW - CHAT_BLOCK_WAIT_MAX_AGE_MS, NOW - CHAT_BLOCK_WAIT_MAX_AGE_MS + 1,
  NOW - MICHI_ABANDONED_AFTER_MS - 1, NOW - MICHI_ABANDONED_AFTER_MS, NOW - MICHI_ABANDONED_AFTER_MS + 1,
  NOW - MICHI_DONE_WINDOW_MS - 1, NOW - MICHI_DONE_WINDOW_MS, NOW - MICHI_DONE_WINDOW_MS + 1,
  NOW - 1_000, NOW - DAY, NOW - 5 * DAY, NOW - 40 * DAY, NOW - 90 * DAY,
];

const FORM = { id: 'cb-form', type: 'form', title: 'Trip', prompt: 'Plan it', fields: [{ key: 'city', label: 'City', type: 'text' }] };
const POLL = { id: 'cb-poll', type: 'poll', question: 'When?', options: ['Mon', 'Tue?'] };
const STAT = { id: 'cb-stat', type: 'stat', label: 'Nights', value: '3' };
const showing = (block: Record<string, unknown>) => [
  { id: 'b0', kind: 'answer', rawText: 'Before I plan:' },
  { id: 'b1', kind: 'blocks', blocks: [block], fallbackText: 'The card as text' },
];

/** A deterministic generator (mulberry32), so a failure reproduces. */
function random(seed: number) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let x = Math.imul(state ^ (state >>> 15), 1 | state);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
  const pick = <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!;
  return { pick, chance: (p: number) => next() < p };
}

const WORKSPACES: Array<{ id: string; owner?: string; settings?: unknown; deleted?: boolean; archived?: boolean; purged?: boolean }> = [
  { id: 'ws' }, { id: 'ws-2' }, { id: 'ws-cloud', owner: CLOUD_OWNER }, { id: 'ws-x', owner: 'another-one' },
  { id: 'ws-sys', settings: { system: 'assistant' } }, { id: 'ws-off', settings: { aiGlobalContext: false } },
  { id: 'ws-hidden' }, { id: 'ws-gone', deleted: true }, { id: 'ws-arch', archived: true }, { id: 'ws-purged', purged: true },
];

/** How many seeded conversations' latest turn is not the one inserted last: what ordering by rowid alone would get wrong. */
let reordered = 0;

function seed(): string[] {
  const db = getDb();
  const insert = db.prepare('INSERT INTO workspaces(id,name,owner_user_id,settings,deleted_at,archived_at,purged_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,1,1)');
  for (const ws of WORKSPACES) {
    insert.run(ws.id, ws.id, ws.owner ?? null, ws.settings === undefined ? null : JSON.stringify(ws.settings),
      ws.deleted ? NOW - DAY : null, ws.archived ? NOW - DAY : null, ws.purged ? NOW - DAY : null);
  }
  setWorkspaceHomeHidden('ws-hidden', OWNER, true, NOW - DAY);
  const r = random(110);
  const nodeIds: string[] = [];
  const turnIds: string[] = [];
  reordered = 0;
  const conversation = (nodeId: string, turns: SeedTurn[], extra: Partial<Parameters<typeof seedConversation>[0]> = {}) => {
    seedConversation({ nodeId, workspaceId: 'ws', turns, ...extra });
    nodeIds.push(nodeId);
    turns.forEach((turn, index) => turnIds.push(turn.id ?? `${nodeId}-t${index}`));
    const newest = Math.max(...turns.map((turn) => turn.startedAt));
    if (turns.length > 1 && turns[turns.length - 1]!.startedAt < newest) reordered += 1;
  };

  // Named edge cases.
  conversation('no-turns', []);
  conversation('no-turns-message', []);
  db.prepare("INSERT INTO messages(id,node_id,role,content,seq,created_at) VALUES ('ntm-u','no-turns-message','user','Hello',0,?)").run(NOW - DAY);
  conversation('tie', [
    { status: 'completed', startedAt: NOW - DAY, reply: 'Which one?' },
    { status: 'completed', startedAt: NOW - DAY, reply: 'Done.' },
  ]);
  conversation('newer-first', [
    { status: 'completed', startedAt: NOW - DAY, reply: 'Which one?' },
    { status: 'error', startedAt: NOW - 5 * DAY, error: 'boom' },
  ]);
  conversation('done-at-since', [{ status: 'completed', startedAt: SINCE - 10, completedAt: SINCE, reply: 'Done.' }]);
  conversation('done-after-since', [{ status: 'completed', startedAt: SINCE - 10, completedAt: SINCE + 1, reply: 'Done.' }]);
  conversation('card-at-cutoff', [{ status: 'completed', startedAt: NOW - CHAT_BLOCK_WAIT_MAX_AGE_MS - 10,
    completedAt: NOW - CHAT_BLOCK_WAIT_MAX_AGE_MS, reply: 'Before I plan:', replyBlocks: showing(FORM) }]);
  conversation('card-past-cutoff', [{ status: 'completed', startedAt: NOW - CHAT_BLOCK_WAIT_MAX_AGE_MS - 10,
    completedAt: NOW - CHAT_BLOCK_WAIT_MAX_AGE_MS - 1, reply: 'Before I plan:', replyBlocks: showing(POLL) }]);
  conversation('old-question', [{ status: 'completed', startedAt: NOW - 90 * DAY, reply: 'Shall I go on？ \n\t' }]);
  conversation('no-completed-at', [{ status: 'completed', startedAt: NOW - DAY, reply: 'Done.' }]);
  db.prepare("UPDATE turns SET completed_at=NULL WHERE node_id='no-completed-at'").run();

  // Random conversations over every combination the queries tell apart.
  const statuses: SeedTurn['status'][] = ['active', 'completed', 'completed', 'completed', 'error', 'cancelled'];
  const replies = ['Done.', 'Which one?', 'どれにしますか？', 'Shall I?  \n', '', 'Plain text', '?\n\nThen more.'];
  const blocks = [undefined, undefined, showing(FORM), showing(POLL), showing(STAT)];
  const metadata: Array<Record<string, unknown> | undefined> = [undefined, undefined, undefined,
    { threadMessage: { fromNodeId: 'elsewhere' } }, { threadMessage: { fromNodeId: 'elsewhere', plan: 'p' } }, { autoContinue: {} }, { companionSend: true }];
  for (let i = 0; i < 400; i++) {
    const nodeId = `r${i}`;
    const turns: SeedTurn[] = Array.from({ length: r.pick([0, 1, 1, 1, 2, 2, 3]) }, () => {
      const startedAt = r.pick(TIMES);
      return {
        status: r.pick(statuses), startedAt,
        completedAt: r.chance(0.5) ? Math.max(startedAt, r.pick(TIMES)) : undefined,
        updatedAt: r.chance(0.3) ? Math.max(startedAt, r.pick(TIMES)) : undefined,
        reply: r.pick(replies), replyBlocks: r.pick(blocks), userMetadata: r.pick(metadata),
        scheduledJobId: r.chance(0.08) ? 'job' : undefined, counted: r.chance(0.5),
        error: r.chance(0.5) ? 'boom' : undefined, stopReason: r.chance(0.2) ? 'max_tokens' : undefined,
      };
    });
    const deletedAt = r.chance(0.08) ? NOW - DAY : undefined;
    conversation(nodeId, turns, {
      workspaceId: r.pick(WORKSPACES).id,
      title: r.pick([undefined, null, '', '  ', 'Named']),
      userMessageAt: r.chance(0.2) ? r.pick(TIMES) : undefined,
      nodeStatus: r.chance(0.05) ? 'archived' : 'idle',
      maintenanceJobId: r.chance(0.05) ? 'maint' : undefined,
      deletedAt, deletionGroupId: deletedAt === undefined ? undefined : r.pick(['trash-1', 'arch-1']),
      treeArchivedAt: r.chance(0.05) ? NOW - DAY : undefined,
    });
    if (turns.length === 0 && r.chance(0.5)) {
      db.prepare("INSERT INTO messages(id,node_id,role,content,seq,created_at) VALUES (?,?,'user','Hi',0,?)").run(`${nodeId}-only`, nodeId, r.pick(TIMES));
    }
    if (r.chance(0.05)) db.prepare('UPDATE nodes SET scheduled_only_job_id=? WHERE id=?').run('job', nodeId);
    if (r.chance(0.05)) db.prepare("UPDATE nodes SET memory_mode='off' WHERE id=?").run(nodeId);
    if (r.chance(0.3)) db.prepare('UPDATE nodes SET viewed_at=? WHERE id=?').run(r.pick(TIMES), nodeId);
  }
  // A turn without a user message, and an active turn that has a completion time.
  for (const id of turnIds.filter((_, index) => index % 23 === 0)) db.prepare('UPDATE turns SET user_message_id=NULL WHERE turn_id=?').run(id);
  for (const id of turnIds.filter((_, index) => index % 17 === 0)) db.prepare("UPDATE turns SET completed_at=? WHERE turn_id=? AND status='active'").run(NOW - DAY, id);
  // Wakes owed to some chats: pending, pending but begun (its id is a turn's), and settled.
  const owe = db.prepare(`INSERT INTO wakes(id,owner_user_id,workspace_id,target_node_id,source_kind,source_ref,state,created_at,updated_at)
    SELECT ?,NULL,n.workspace_id,n.id,'run_end',?,?,1,1 FROM nodes n WHERE n.id=?`);
  nodeIds.forEach((nodeId, index) => {
    if (index % 7 === 0) owe.run(`wake-${nodeId}`, `watch-${nodeId}`, 'pending', nodeId);
    else if (index % 11 === 0) owe.run(`wake-${nodeId}`, `watch-${nodeId}`, 'withdrawn', nodeId);
  });
  for (const id of turnIds.filter((_, index) => index % 13 === 0)) {
    db.prepare(`INSERT OR IGNORE INTO wakes(id,owner_user_id,workspace_id,target_node_id,source_kind,source_ref,state,created_at,updated_at)
      SELECT t.turn_id,NULL,n.workspace_id,n.id,'run_end','begun','pending',1,1 FROM turns t JOIN nodes n ON n.id=t.node_id WHERE t.turn_id=?`).run(id);
  }
  return nodeIds;
}

let dir: string;
let oldData: string | undefined;
let oldCloud: string | undefined;
let nodeIds: string[];

beforeEach(() => {
  oldData = process.env.MICHI_DATA_DIR;
  oldCloud = process.env.MICHI_CLOUD;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-home-sql-'));
  process.env.MICHI_DATA_DIR = dir;
  delete process.env.MICHI_CLOUD;
  closeDb(); initDb();
  nodeIds = seed();
});

afterEach(() => {
  closeDb();
  if (oldData === undefined) delete process.env.MICHI_DATA_DIR; else process.env.MICHI_DATA_DIR = oldData;
  if (oldCloud === undefined) delete process.env.MICHI_CLOUD; else process.env.MICHI_CLOUD = oldCloud;
  fs.rmSync(dir, { recursive: true, force: true });
});

/** On the desktop (every workspace the local user's) and in cloud mode (only the owner's). */
const MODES = [{ cloud: false, owner: OWNER }, { cloud: true, owner: CLOUD_OWNER }];
function inMode(mode: typeof MODES[number]): void {
  if (mode.cloud) process.env.MICHI_CLOUD = '1'; else delete process.env.MICHI_CLOUD;
}

test('the seeded database exercises the latest-turn order and every query', () => {
  assert.ok(reordered >= 20, `only ${reordered} conversations whose latest turn was not inserted last`);
  const sections = only(conversationQueries(() => homeSections({ ownerUserId: OWNER, now: NOW, since: SINCE })).filter((run) => run.sql.includes('first_user')), 'sections');
  const all = only(conversationQueries(() => homeConversations({ ownerUserId: OWNER, now: NOW })), 'all threads');
  const companion = only(conversationQueries(() => candidateRows(OWNER, NOW)), 'companion');
  assert.ok(sections.rows.length >= 40, `${sections.rows.length} candidate rows`);
  assert.ok(all.rows.length > sections.rows.length + 40, `${all.rows.length} rows in all threads`);
  assert.ok(all.rows.some((row) => row.turn_id === null), 'a conversation with messages and no turn');
  assert.ok(companion.rows.length >= 20, `${companion.rows.length} companion rows`);
  assert.ok(all.rows.some((row) => row.wake_pending === 1), 'a conversation owed a wake');
  assert.ok(all.rows.some((row) => row.wake_pending === 0), 'a conversation owed none');
});

test('the Spaces Home sections, All threads and the thread count read the rows the old SQL read, in its order', () => {
  for (const mode of MODES) {
    inMode(mode);
    for (const since of [SINCE, NOW - 40 * DAY, NOW]) {
      const runs = conversationQueries(() => homeSections({ ownerUserId: mode.owner, now: NOW, since }));
      const sections = only(runs.filter((run) => run.sql.includes('first_user')), 'sections');
      const count = only(runs.filter((run) => run.sql.includes('COUNT(*) AS n')), 'count');
      assert.deepStrictEqual(sections.rows, reference(OLD_HOME_CANDIDATES, sections.params), `sections, cloud ${mode.cloud}, since ${since}`);
      assert.deepStrictEqual(count.rows, reference(OLD_HOME_COUNT, count.params), `count, cloud ${mode.cloud}`);
    }
    const all = only(conversationQueries(() => homeConversations({ ownerUserId: mode.owner, now: NOW })), 'all threads');
    assert.deepStrictEqual(all.rows, reference(OLD_HOME_ALL, all.params), `all threads, cloud ${mode.cloud}`);
    const waiting = only(conversationQueries(() => homeConversations({ ownerUserId: mode.owner, now: NOW, state: 'waiting' })), 'waiting');
    assert.deepStrictEqual(waiting.rows, reference(OLD_HOME_CANDIDATES, waiting.params), `waiting, cloud ${mode.cloud}`);
    const counted = only(conversationQueries(() => conversationCount(mode.owner)), 'conversationCount');
    assert.deepStrictEqual(counted.rows, reference(OLD_HOME_COUNT, counted.params));
  }
});

test('thread states read the latest turn the old SQL read', () => {
  for (const mode of MODES) {
    inMode(mode);
    const run = only(conversationQueries(() => threadStates({ ownerUserId: mode.owner, nodeIds, now: NOW })), 'thread states');
    assert.ok(run.rows.length > (mode.cloud ? 10 : 100), `${run.rows.length} thread states, cloud ${mode.cloud}`);
    assert.deepStrictEqual(run.rows, reference(oldThreadStates(nodeIds.length), run.params), `cloud ${mode.cloud}`);
  }
});

test('the Companion reads the candidates the old SQL read, around its abandoned and done cut-offs', () => {
  for (const mode of MODES) {
    inMode(mode);
    for (const now of [NOW, NOW - DAY, NOW + MICHI_DONE_WINDOW_MS, NOW + 31 * DAY]) {
      const run = only(conversationQueries(() => candidateRows(mode.owner, now)), 'companion');
      assert.deepStrictEqual(run.rows, reference(OLD_COMPANION_CANDIDATES, run.params), `cloud ${mode.cloud}, now ${now}`);
    }
  }
});

test('the latest turn is one seek in idx_turns_node_started, with no sort', () => {
  const runs = [
    ...conversationQueries(() => homeSections({ ownerUserId: OWNER, now: NOW, since: SINCE })),
    ...conversationQueries(() => candidateRows(OWNER, NOW)),
  ];
  assert.equal(runs.length, 3);
  for (const run of runs) {
    const plan = (getDb().prepare(`EXPLAIN QUERY PLAN ${run.sql}`).all(...run.params) as Array<{ detail: string }>).map((row) => row.detail);
    assert.ok(plan.includes('SEARCH l USING COVERING INDEX idx_turns_node_started (node_id=?)'), plan.join('\n'));
    assert.ok(plan.includes('SEARCH t USING INTEGER PRIMARY KEY (rowid=?)') || plan.includes('SEARCH t USING INTEGER PRIMARY KEY (rowid=?) LEFT-JOIN'), plan.join('\n'));
    assert.ok(!plan.some((line) => line.includes('TEMP B-TREE FOR ORDER BY')), plan.join('\n'));
  }
});
