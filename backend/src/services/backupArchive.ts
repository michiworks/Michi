/**
 * Backup archives (routes/backup.ts): the portable form of a Workspace, what
 * a selective export measures and writes, and the reader of the streamed
 * archive (BACKUP_STREAM_VERSION). Export work runs in backupArchiveWorker.ts
 * on a read-only connection, so these readers use getDb() unchanged.
 */
import { createInterface } from 'node:readline';
import { createGunzip, gzipSync } from 'node:zlib';
import { Readable } from 'node:stream';
import {
  BACKUP_STREAM_VERSION,
  isSystemWorkspaceSettings,
  parseBackupStreamHeader,
  type AgentRunBackupFragmentV2,
  type BackupContents,
  type BackupSelection,
  type BackupStreamHeader,
} from 'michi-shared';
import { getDb } from './db';
import {
  getWorkspace, listContexts, listEdges, listNodes, listTrees, listWorkspaces,
  type ContextRow, type EdgeRow, type MessageRow, type NodeRow, type TreeRow, type WorkspaceRow,
} from './dbRepository';
import {
  exportAgentRunBackup, portableContextRow, portableEncodedJson, portableMessageRow, sanitizeAgentNodeForBackup,
} from './agentRunBackup';
import { savedPageNotesForBackup, splitNoteMarks, type NoteMark } from './pages/savedPages';

/**
 * Version 3 is version 2 with the notes of Artifacts' pages (unified pages):
 * an export says 3 only when it carries some, so a backup without notes
 * still imports into a backend that knows only 2. Version 4 is the streamed
 * archive; its reader hands the importer this shape.
 */
export interface BackupPayload {
  version: 1 | 2 | 3;
  exportedAt: number;
  app: string;
  workspaces: BackupWorkspace[];
  agents?: AgentRunBackupFragmentV2;
}

export interface BackupWorkspace {
  workspace: WorkspaceRow;
  trees: TreeRow[];
  nodes: NodeRow[];
  edges: EdgeRow[];
  messages: MessageRow[];
  contexts: ContextRow[];
  /** Version 3: by context id, the notes on that Artifact's page (the blocks after its file); only Artifacts with notes. */
  savedPageNotes?: Record<string, unknown[]>;
  /** Beside version 3's notes: by context id and note id, each pinned or done note's anchor and done mark (NoteMark). */
  savedPageNoteMarks?: Record<string, Record<string, NoteMark>>;
}

/** A selection that names a Workspace the caller cannot export. */
export class BackupSelectionError extends Error {}

type Ref = { id: string; node_id: string };
type Shape<M extends Ref> = Omit<BackupWorkspace, 'messages'> & { messages: M[] };

/** The Workspace with its Artifacts' notes (savedPageNotes), when it has any. */
export function withSavedPageNotes<T extends Omit<BackupWorkspace, 'messages'>>(data: T): T {
  const notes = savedPageNotesForBackup(data.workspace.id, data.contexts.map((context) => context.id));
  if (!Object.keys(notes).length) return data;
  const plain: Record<string, unknown[]> = {};
  const marks: Record<string, Record<string, NoteMark>> = {};
  for (const [contextId, blocks] of Object.entries(notes)) {
    const split = splitNoteMarks(blocks);
    plain[contextId] = split.notes;
    if (Object.keys(split.marks).length) marks[contextId] = split.marks;
  }
  return { ...data, savedPageNotes: plain, ...(Object.keys(marks).length ? { savedPageNoteMarks: marks } : {}) };
}

export function backupVersion(workspaces: ReadonlyArray<{ savedPageNotes?: unknown }>): 2 | 3 {
  return workspaces.some((workspace) => workspace.savedPageNotes) ? 3 : 2;
}

/**
 * A system workspace (the Michi assistant's) is not the user's work and is
 * neither exported nor imported: an import would write it without its
 * server-owned marker (saveWorkspace keeps only the stored one), turning its
 * conversation into an ordinary thread.
 */
export function portable(data: unknown): boolean {
  if (!data || typeof data !== 'object') return true;
  const workspace = (data as { workspace?: unknown }).workspace;
  const settings = workspace && typeof workspace === 'object' ? (workspace as { settings?: unknown }).settings : null;
  return !isSystemWorkspaceSettings(typeof settings === 'string' ? settings : null);
}

export function sanitizeWorkspace<M extends Ref>(data: Shape<M>): Shape<M> {
  return {
    ...data,
    workspace: { ...data.workspace, cwd: null, folders: '[]', settings: portableEncodedJson(data.workspace.settings) },
    nodes: data.nodes.map((node) => sanitizeAgentNodeForBackup(
      node as unknown as Record<string, unknown>,
    ) as unknown as NodeRow),
    messages: data.messages.map((message) => 'role' in message ? portableMessageRow(message as M & MessageRow) : message),
    contexts: data.contexts.map(portableContextRow),
  };
}

/**
 * Only ordinary conversations: Page helpers (a Node with page_id) and, unless
 * `keepArchived`, archived Trees go, with every Node under them and what
 * refers to those Nodes or their Messages. A Workspace is the unit a backup
 * keeps whole; inside it only this closure is cut, so no kept row refers to a
 * missing one. `messages` may be the full rows or just their ids and Nodes.
 */
export function pruneWorkspace<M extends Ref>(data: Shape<M>, keepArchived = true): Shape<M> {
  const hidden = new Set(data.nodes.filter((node) => node.page_id != null).map((node) => node.id));
  const hiddenTrees = new Set(data.trees
    .filter((tree) => hidden.has(tree.root_node_id) || (!keepArchived && tree.archived_at != null))
    .map((tree) => tree.id));
  if (!hidden.size && !hiddenTrees.size) return data;

  for (const node of data.nodes) if (node.tree_id && hiddenTrees.has(node.tree_id)) hidden.add(node.id);
  let changed = true;
  while (changed) {
    changed = false;
    for (const node of data.nodes) {
      if (!hidden.has(node.id) && node.parent_node_id && hidden.has(node.parent_node_id)) {
        hidden.add(node.id);
        changed = true;
      }
    }
  }

  const hiddenMessages = new Set(data.messages.filter((message) => hidden.has(message.node_id)).map((message) => message.id));
  const trees = data.trees.filter((tree) => !hiddenTrees.has(tree.id));
  const treeIds = new Set(trees.map((tree) => tree.id));
  const nodes = data.nodes.filter((node) => !hidden.has(node.id)).map((node) => ({
    ...node,
    ...(node.tree_id && !treeIds.has(node.tree_id) ? { tree_id: null } : {}),
    ...(node.follow_ups_source_message_id && hiddenMessages.has(node.follow_ups_source_message_id)
      ? { follow_ups_source_message_id: null } : {}),
  }));
  const nodeIds = new Set(nodes.map((node) => node.id));
  const messages = data.messages.filter((message) => nodeIds.has(message.node_id));
  const messageIds = new Set(messages.map((message) => message.id));
  const edges = data.edges.filter((edge) => nodeIds.has(edge.source_node_id) && nodeIds.has(edge.target_node_id)
    && (!edge.anchor_message_id || messageIds.has(edge.anchor_message_id))
    && (!edge.fork_boundary_message_id || messageIds.has(edge.fork_boundary_message_id)));
  const contexts = data.contexts.filter((context) => (!context.origin_node_id || nodeIds.has(context.origin_node_id))
    && (!context.origin_message_id || messageIds.has(context.origin_message_id)));
  const activeTreeId = data.workspace.active_tree_id && treeIds.has(data.workspace.active_tree_id)
    ? data.workspace.active_tree_id : null;
  return { ...data, workspace: { ...data.workspace, active_tree_id: activeTreeId }, trees, nodes, messages, edges, contexts };
}

/** A message's tool calls without their results; the calls (name, input, status) stay. */
export function withoutToolOutput<T extends { tool_calls?: unknown }>(row: T): T {
  if (typeof row.tool_calls !== 'string' || !row.tool_calls.includes('"output"')) return row;
  try {
    const calls = JSON.parse(row.tool_calls) as unknown;
    if (!Array.isArray(calls)) return row;
    return {
      ...row,
      tool_calls: JSON.stringify(calls.map((call) => {
        if (!call || typeof call !== 'object' || !('output' in call)) return call;
        const { output: _output, ...rest } = call as Record<string, unknown>;
        return rest;
      })),
    };
  } catch {
    return row;
  }
}

// ── What the picker measures ──────────────────────────────────────────────

/** Messages sampled for the tool output share and the compression ratio (as ANALYZE samples rows, not tables). */
const SAMPLE_ROWS = 200;
/** The compression ratio is measured on at most this much of the sample. */
const SAMPLE_GZIP_BYTES = 4 * 1024 * 1024;

function exportableWorkspaces(userId?: string): WorkspaceRow[] {
  return listWorkspaces(userId).filter((workspace) => workspace.deleted_at == null && portable({ workspace }));
}

/**
 * Per Workspace, what each part of an export weighs, from octet_length, which
 * reads record headers and not values (about 30 ms on a 2 GB database). The
 * share of tool call bytes that are results, and the compression ratio, come
 * from a random sample of messages.
 */
export function backupContents(ownerUserId: string, userId?: string): BackupContents {
  const db = getDb();
  const workspaces = exportableWorkspaces(userId);
  if (!workspaces.length) return { workspaces: [], gzipRatio: 1 };
  const ids = JSON.stringify(workspaces.map((workspace) => workspace.id));

  const sample = db.prepare(`SELECT m.content, m.blocks, m.metadata, m.tool_calls FROM messages m
    WHERE m.rowid IN (SELECT m2.rowid FROM messages m2 JOIN nodes n ON n.id = m2.node_id
      WHERE n.workspace_id IN (SELECT value FROM json_each(?)) AND n.purged_at IS NULL ORDER BY random() LIMIT ?)`)
    .all(ids, SAMPLE_ROWS) as Array<Pick<MessageRow, 'content' | 'blocks' | 'tool_calls'> & { metadata?: string | null }>;
  let toolBytes = 0;
  let outputBytes = 0;
  for (const row of sample) {
    if (typeof row.tool_calls !== 'string') continue;
    toolBytes += Buffer.byteLength(row.tool_calls);
    outputBytes += Buffer.byteLength(row.tool_calls) - Buffer.byteLength(withoutToolOutput(row).tool_calls as string);
  }
  const outputShare = toolBytes ? outputBytes / toolBytes : 0;
  const sampleText = JSON.stringify(sample).slice(0, SAMPLE_GZIP_BYTES);
  const gzipRatio = sample.length ? Math.min(1, gzipSync(sampleText).length / Math.max(1, Buffer.byteLength(sampleText))) : 1;

  // Summed per Node inside correlated subqueries: a GROUP BY that sorts copies the summed columns' values, not their lengths.
  const nodeSizes = db.prepare(`SELECT n.workspace_id AS workspace_id, n.tree_id AS tree_id,
      (SELECT SUM(octet_length(m.content) + COALESCE(octet_length(m.blocks), 0) + COALESCE(octet_length(m.metadata), 0))
        FROM messages m WHERE m.node_id = n.id) AS text,
      (SELECT SUM(COALESCE(octet_length(m.tool_calls), 0)) FROM messages m WHERE m.node_id = n.id) AS tools
    FROM nodes n WHERE n.workspace_id IN (SELECT value FROM json_each(?)) AND n.purged_at IS NULL AND n.page_id IS NULL`)
    .all(ids) as Array<{ workspace_id: string; tree_id: string | null; text: number | null; tools: number | null }>;
  const archivedTrees = new Set((db.prepare(`SELECT id FROM trees WHERE workspace_id IN (SELECT value FROM json_each(?))
    AND archived_at IS NOT NULL`).all(ids) as Array<{ id: string }>).map((row) => row.id));
  const sizes = new Map<string, { text: number; tools: number }>();
  for (const row of nodeSizes) {
    const key = `${row.workspace_id}\n${row.tree_id && archivedTrees.has(row.tree_id) ? 1 : 0}`;
    const size = sizes.get(key) ?? { text: 0, tools: 0 };
    size.text += row.text ?? 0;
    size.tools += row.tools ?? 0;
    sizes.set(key, size);
  }
  const trees = db.prepare(`SELECT t.workspace_id AS workspace_id, (t.archived_at IS NOT NULL) AS archived, COUNT(*) AS count
    FROM trees t JOIN nodes n ON n.id = t.root_node_id
    WHERE t.workspace_id IN (SELECT value FROM json_each(?)) AND n.page_id IS NULL AND n.purged_at IS NULL AND n.deleted_at IS NULL
    GROUP BY t.workspace_id, archived`).all(ids) as Array<{ workspace_id: string; archived: number; count: number }>;
  const artifacts = db.prepare(`SELECT workspace_id, COUNT(*) AS count FROM contexts
    WHERE workspace_id IN (SELECT value FROM json_each(?)) GROUP BY workspace_id`).all(ids) as Array<{ workspace_id: string; count: number }>;
  const runs = db.prepare(`SELECT r.workspace_id AS workspace_id,
      SUM(COALESCE(octet_length(r.effective_definition), 0) + COALESCE(octet_length(r.result_bundle), 0)
        + COALESCE((SELECT SUM(octet_length(e.payload)) FROM agent_run_events e WHERE e.run_id = r.id), 0)) AS bytes
    FROM agent_runs r WHERE r.owner_user_id = ? AND r.workspace_id IN (SELECT value FROM json_each(?)) GROUP BY r.workspace_id`)
    .all(ownerUserId, ids) as Array<{ workspace_id: string; bytes: number }>;

  return {
    gzipRatio,
    workspaces: workspaces.map((workspace) => {
      const size = (archived: boolean) => sizes.get(`${workspace.id}\n${archived ? 1 : 0}`);
      const count = (archived: boolean) => trees.find((row) => row.workspace_id === workspace.id && !!row.archived === archived)?.count ?? 0;
      const part = (archived: boolean) => {
        const row = size(archived);
        const tools = row?.tools ?? 0;
        return { text: (row?.text ?? 0) + Math.round(tools * (1 - outputShare)), output: Math.round(tools * outputShare) };
      };
      const active = part(false);
      const archived = part(true);
      return {
        id: workspace.id,
        name: workspace.name,
        conversations: count(false),
        archivedConversations: count(true),
        artifacts: artifacts.find((row) => row.workspace_id === workspace.id)?.count ?? 0,
        bytes: {
          conversations: active.text,
          archived: archived.text,
          toolOutput: active.output,
          archivedToolOutput: archived.output,
          agentRuns: runs.find((row) => row.workspace_id === workspace.id)?.bytes ?? 0,
        },
      };
    }),
  };
}

// ── The streamed export ───────────────────────────────────────────────────

/** A messages record closes at this many rows or (about) this many bytes. */
const BATCH_ROWS = 500;
const BATCH_BYTES = 4 * 1024 * 1024;
const PAGE_ROWS = 200;

interface Planned {
  data: Omit<BackupWorkspace, 'messages'>;
  nodeIds: string[];
  messages: number;
}

function plan(workspace: WorkspaceRow, selection: BackupSelection, userId?: string): Planned {
  const nodes = listNodes(workspace.id, userId);
  const refs = nodes.length ? getDb().prepare(
    'SELECT id, node_id FROM messages WHERE node_id IN (SELECT value FROM json_each(?))',
  ).all(JSON.stringify(nodes.map((node) => node.id))) as Ref[] : [];
  const pruned = sanitizeWorkspace(pruneWorkspace({
    workspace, trees: listTrees(workspace.id, userId), nodes, edges: listEdges(workspace.id, userId),
    messages: refs, contexts: selection.include.artifacts ? listContexts(workspace.id, userId) : [],
  }, selection.include.archived));
  const { messages, ...data } = pruned;
  return {
    data: selection.include.artifacts ? withSavedPageNotes(data) : data,
    nodeIds: pruned.nodes.map((node) => node.id),
    messages: messages.length,
  };
}

function line(value: unknown): string {
  return `${JSON.stringify(value)}\n`;
}

/**
 * The archive's lines, in order. Messages are read a page at a time per
 * Node, so memory holds one batch. The caller holds a read transaction
 * around the whole iteration so every line comes from one snapshot.
 */
export function* backupStreamLines(selection: BackupSelection, ownerUserId: string, userId?: string,
  now = Date.now()): Generator<string> {
  const workspaces = selection.workspaceIds.map((id) => {
    const workspace = getWorkspace(id, userId);
    if (!workspace || workspace.deleted_at != null || !portable({ workspace })) {
      throw new BackupSelectionError(`Workspace ${id} cannot be exported`);
    }
    return workspace;
  });
  const planned = workspaces.map((workspace) => plan(workspace, selection, userId));
  const header: BackupStreamHeader = {
    app: 'michi', version: BACKUP_STREAM_VERSION, exportedAt: now, include: selection.include,
    workspaces: planned.map(({ data, messages }) => ({
      id: data.workspace.id, name: data.workspace.name, conversations: data.trees.length, messages,
    })),
  };
  yield line(header);

  const page = getDb().prepare(`SELECT * FROM messages WHERE node_id = ? AND (seq > ? OR (seq = ? AND id > ?))
    ORDER BY seq, id LIMIT ${PAGE_ROWS}`);
  for (const { data, nodeIds } of planned) {
    yield line({ type: 'workspace', ...data });
    const workspaceId = JSON.stringify(data.workspace.id);
    let rows: string[] = [];
    let bytes = 0;
    const flush = () => {
      const text = `{"type":"messages","workspaceId":${workspaceId},"rows":[${rows.join(',')}]}\n`;
      rows = [];
      bytes = 0;
      return text;
    };
    for (const nodeId of nodeIds) {
      let seq = -1;
      let id = '';
      for (;;) {
        const batch = page.all(nodeId, seq, seq, id) as unknown as MessageRow[];
        for (const row of batch) {
          const kept = portableMessageRow(selection.include.toolOutput ? row : withoutToolOutput(row));
          const text = JSON.stringify(kept);
          rows.push(text);
          bytes += text.length;
          if (rows.length >= BATCH_ROWS || bytes >= BATCH_BYTES) yield flush();
        }
        if (batch.length < PAGE_ROWS) break;
        seq = batch[batch.length - 1].seq;
        id = batch[batch.length - 1].id;
      }
    }
    if (rows.length) yield flush();
  }

  yield line({
    type: 'agents',
    agents: exportAgentRunBackup(ownerUserId, null, {
      workspaceIds: new Set(workspaces.map((workspace) => workspace.id)),
      includeRuns: selection.include.agentRuns,
    }),
  });
  yield line({ type: 'end', workspaces: planned.length });
}

// ── Reading a streamed archive ────────────────────────────────────────────

/**
 * A version 4 archive (gzip or plain JSON Lines) as the payload the importer
 * takes, holding only the Workspaces in `only` when it is given. A file
 * without its end record was cut short and is refused whole.
 */
export async function readBackupStream(input: Readable, only: ReadonlySet<string> | null): Promise<BackupPayload> {
  const source = await gunzipWhenCompressed(input);
  const lines = createInterface({ input: source, crlfDelay: Infinity });
  // Asserted wide: take() assigns them, which flow analysis does not follow.
  let header = null as BackupStreamHeader | null;
  let current = null as BackupWorkspace | null;
  let ended = false as boolean;
  let agents: AgentRunBackupFragmentV2 | undefined;
  const workspaces: BackupWorkspace[] = [];
  try {
    for await (const text of lines) take(text);
  } catch (error) {
    if (typeof (error as { code?: unknown }).code === 'string' && (error as { code: string }).code.startsWith('Z_')) {
      throw new Error('Invalid backup: the archive is damaged');
    }
    throw error;
  }
  if (!header) throw new Error('Invalid backup: the archive is empty');
  if (!ended) throw new Error('Invalid backup: the archive is incomplete');
  return { app: 'michi', version: backupVersion(workspaces), exportedAt: header.exportedAt, workspaces, agents };

  function take(text: string): void {
    if (!text.trim()) return;
    if (!header) {
      header = parseBackupStreamHeader(text);
      if (!header) throw new Error('Invalid backup: not a Michi backup archive');
      return;
    }
    let record: { type?: unknown; [key: string]: unknown };
    try { record = JSON.parse(text); } catch { throw new Error('Invalid backup: a line of the archive is not JSON'); }
    if (ended) throw new Error('Invalid backup: data after the end record');
    if (record.type === 'workspace') {
      const { type: _type, ...data } = record;
      const id = (data.workspace as { id?: unknown } | undefined)?.id;
      if (typeof id !== 'string') throw new Error('Invalid backup: a Workspace record has no id');
      current = only && !only.has(id) ? null : { ...(data as unknown as Omit<BackupWorkspace, 'messages'>), messages: [] };
      if (current) workspaces.push(current);
    } else if (record.type === 'messages') {
      if (!Array.isArray(record.rows)) throw new Error('Invalid backup: a messages record has no rows');
      if (current && record.workspaceId === current.workspace.id) current.messages.push(...record.rows as MessageRow[]);
    } else if (record.type === 'agents') {
      agents = record.agents as AgentRunBackupFragmentV2;
    } else if (record.type === 'end') {
      ended = true;
    }
  }
}

async function gunzipWhenCompressed(input: Readable): Promise<Readable> {
  const iterator = input[Symbol.asyncIterator]();
  const first = await iterator.next();
  const head = first.done ? Buffer.alloc(0) : Buffer.from(first.value as Buffer);
  async function* replay() {
    if (head.length) yield head;
    for (;;) {
      const next = await iterator.next();
      if (next.done) return;
      yield next.value as Buffer;
    }
  }
  const stream = Readable.from(replay());
  if (head[0] !== 0x1f || head[1] !== 0x8b) return stream;
  const gunzip = createGunzip();
  stream.on('error', (error) => gunzip.destroy(error));
  return stream.pipe(gunzip);
}
