import { formatThreadMessage } from 'michi-shared';

/**
 * A workspace where threads talk to each other (pane collaboration): the
 * iOS redesign conversation and its two branches, plus a thread a scheduled
 * job reports in, which reads as it is.
 * Rows are shaped as GET /api/workspaces returns them.
 *
 * `live`: the main thread is still replying to the Settings branch (its node
 * streams, its last turn has no answer yet).
 */

export const COLLAB_WS = 'collab-ws';
export const COLLAB_MAIN = 'collab-main';
export const COLLAB_SETTINGS = 'collab-settings';
export const COLLAB_SCHEDULE = 'collab-schedule';
export const COLLAB_NIGHTLY = 'collab-nightly';

const MAIN_TITLE = 'Michi iOS Redesign';
const SETTINGS_TITLE = '设置';
const SCHEDULE_TITLE = 'Schedule 编辑器';
const SHOW_TO_USER = 'mcp____michi_internal____show_to_user';

// 2026-11-19 09:12 in Tokyo.
const T0 = Date.UTC(2026, 10, 19, 0, 12);
const at = (minutes: number, seconds = 0) => T0 + minutes * 60_000 + seconds * 1000;

type Row = Record<string, unknown>;

function user(node: string, id: string, seq: number, createdAt: number, content: string, metadata?: Row): Row {
  return { id, node_id: node, role: 'user', seq, content, created_at: createdAt, ...(metadata ? { metadata: JSON.stringify(metadata) } : {}) };
}

function fromThread(node: string, id: string, seq: number, createdAt: number, from: { id: string; title: string }, text: string): Row {
  return user(node, id, seq, createdAt, formatThreadMessage({ fromNodeId: from.id, fromTitle: from.title, text }),
    { threadMessage: { fromNodeId: from.id, fromTitle: from.title, hop: 1 } });
}

/** An answer, optionally with tool calls after its text (`show_to_user` among them). */
function assistant(node: string, id: string, seq: number, createdAt: number, text: string, tools: Row[] = []): Row {
  const blocks: Row[] = [{ id: `${id}-t`, kind: 'answer', rawText: text }];
  tools.forEach((tool, k) => blocks.push({ id: `${id}-c${k}`, kind: 'tool', toolCallId: tool.id, section: 'answer', rawOffset: text.length }));
  return {
    id, node_id: node, role: 'assistant', seq, content: text, created_at: createdAt,
    ...(tools.length ? { tool_calls: JSON.stringify(tools) } : {}), blocks: JSON.stringify(blocks),
  };
}

const showToUser = (id: string, startedAt: number, text: string): Row => ({
  id, title: SHOW_TO_USER, kind: 'other', status: 'completed', inputJson: JSON.stringify({ text }),
  output: 'Shown to the user.', startedAt, endedAt: startedAt + 120,
});

const spawn = (id: string, startedAt: number): Row => ({
  id, title: 'mcp____michi_internal____spawn_branches', kind: 'other', status: 'completed',
  inputJson: JSON.stringify({ branches: [{ title: SETTINGS_TITLE }, { title: SCHEDULE_TITLE }] }),
  output: `Spawned 2 branches: ${SETTINGS_TITLE}, ${SCHEDULE_TITLE}`, startedAt, endedAt: startedAt + 900,
});

export const COLLAB_TOLD_SETTINGS = '设置页的深色外观已在模拟器验证。请在 iPhone 上把系统切到深色，确认 Michi 选「跟随系统」时也会变暗。';
export const COLLAB_NIGHTLY_REPORT = '检查了设置首页和 Agent 编辑页。最大辅助字号下，Agent 编辑页的 Runtime 标题换行时被截断，其余排版正常。';

export function paneCollabWorkspace({ live = false }: { live?: boolean } = {}): Row {
  const mainFrom = { id: COLLAB_MAIN, title: MAIN_TITLE };
  const settingsFrom = { id: COLLAB_SETTINGS, title: SETTINGS_TITLE };
  const scheduleFrom = { id: COLLAB_SCHEDULE, title: SCHEDULE_TITLE };
  const main: Row[] = [
    user(COLLAB_MAIN, 'm-u0', 0, at(0), '开两个分支，分别检查设置的深色模式和定时任务的编辑器。'),
    assistant(COLLAB_MAIN, 'm-a0', 1, at(0, 30), '已创建两个分支：「设置」检查深色模式，「Schedule 编辑器」检查下滑关闭时会不会丢掉未保存的修改。它们做完会来这里汇报。',
      [spawn('tc-spawn', at(0, 10))]),
    fromThread(COLLAB_MAIN, 'm-u1', 2, at(4), scheduleFrom, '下滑关闭编辑器时，未保存的修改会弹出确认。三种外观的模拟器测试都通过了。'),
    assistant(COLLAB_MAIN, 'm-a1', 3, at(4, 20), '收到，Schedule 编辑器这一项记为已验证。'),
    fromThread(COLLAB_MAIN, 'm-u2', 4, at(6), settingsFrom, '应用内深色已验证。这台模拟器切换系统外观后，连系统设置都仍然显示浅色，跟随系统没法在这里验证。'),
  ];
  if (!live) {
    main.push(
      assistant(COLLAB_MAIN, 'm-a2', 5, at(6, 40), '我会把应用内深色记为已验证，把跟随系统切换留给真机验证。', [showToUser('tc-told', at(6, 35), COLLAB_TOLD_SETTINGS)]),
      fromThread(COLLAB_MAIN, 'm-u3', 6, at(9), scheduleFrom, '对照页补上了最大字号下的截图。'),
      assistant(COLLAB_MAIN, 'm-a3', 7, at(9, 15), '收到，对照页的验证表已更新。'),
    );
  }
  const settings: Row[] = [
    user(COLLAB_SETTINGS, 's-u0', 0, at(1), '检查设置页在深色模式下的表现，包括跟随系统切换。'),
    assistant(COLLAB_SETTINGS, 's-a0', 1, at(3), '应用内深色主题在设置首页、Agent 编辑页和 Runtime 选择页都正常。'),
    fromThread(COLLAB_SETTINGS, 's-u1', 2, at(5), mainFrom, '自动深色能在这台模拟器上验证吗？'),
    assistant(COLLAB_SETTINGS, 's-a1', 3, at(5, 50), '应用内的深色可以验证。模拟器的系统外观没有切换成功，跟随系统需要真机确认。'),
  ];
  const schedule: Row[] = [
    user(COLLAB_SCHEDULE, 'c-u0', 0, at(1), '检查编辑定时任务时，下滑是否会丢掉未保存的修改。'),
    assistant(COLLAB_SCHEDULE, 'c-a0', 1, at(3, 30), '有未保存修改时下滑，会先询问是否放弃修改。浅色、深色和最大字号都在模拟器上验证过。'),
  ];
  const nightly: Row[] = [
    user(COLLAB_NIGHTLY, 'n-u0', 0, at(-102), '运行每日界面巡检，检查设置页在最大辅助字号下的排版。', { scheduledJobId: 'job-nightly' }),
    assistant(COLLAB_NIGHTLY, 'n-a0', 1, at(-100), COLLAB_NIGHTLY_REPORT),
  ];
  const node = (id: string, title: string, extra: Row = {}) => ({
    id, workspace_id: COLLAB_WS, tree_id: id === COLLAB_NIGHTLY ? 'collab-tree-nightly' : 'collab-tree', kind: 'chat', title,
    runtime_id: 'claude', status: 'idle', created_at: at(0), ...extra,
  });
  return {
    workspace: { id: COLLAB_WS, name: 'michi', active_tree_id: 'collab-tree', created_at: at(-600) },
    trees: [
      { id: 'collab-tree', workspace_id: COLLAB_WS, root_node_id: COLLAB_MAIN, name: MAIN_TITLE, created_at: at(0), last_active_at: at(9) },
      { id: 'collab-tree-nightly', workspace_id: COLLAB_WS, root_node_id: COLLAB_NIGHTLY, name: '每日界面巡检', created_at: at(-102), last_active_at: at(-100) },
    ],
    nodes: [
      node(COLLAB_MAIN, MAIN_TITLE, live ? { status: 'streaming' } : {}),
      node(COLLAB_SETTINGS, SETTINGS_TITLE, { parent_node_id: COLLAB_MAIN, spawned_by_agent: 1, created_at: at(0, 20) }),
      node(COLLAB_SCHEDULE, SCHEDULE_TITLE, { parent_node_id: COLLAB_MAIN, spawned_by_agent: 1, created_at: at(0, 21) }),
      node(COLLAB_NIGHTLY, '每日界面巡检', { created_at: at(-102) }),
    ],
    edges: [
      { id: 'e-settings', source_node_id: COLLAB_MAIN, target_node_id: COLLAB_SETTINGS, kind: 'branch', created_at: at(0, 20) },
      { id: 'e-schedule', source_node_id: COLLAB_MAIN, target_node_id: COLLAB_SCHEDULE, kind: 'branch', created_at: at(0, 21) },
    ],
    contexts: [],
    messages: [...main, ...settings, ...schedule, ...nightly],
  };
}
