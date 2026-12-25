import type { Page, Route } from '@playwright/test';
import {
  AgentRunCompletionMode, AgentRunEventType, AgentRunInvocationMode, AgentRunStatus, AgentRunWaitingReason,
  parseAgentRunDtoV1, parseAgentRunEventV1, parseAgentRunInteractionDtoV1,
  type AgentRunDtoV1, type AgentRunEventV1, type AgentRunInteractionDtoV1, type BackgroundTaskInfo, type JsonValue,
} from 'michi-shared';
import type { WorkflowNodeDto, WorkflowRunDtoV1 } from '../../shared/src';
import { installMockApi } from './mockApi';
import { openThreadFromSidebar } from './shell';

/**
 * One conversation with every kind of background work in every state the
 * Background work drawer shows: a Run that asks, one that failed, one that
 * left changes, running and finished ones, a staged workflow with a failed
 * agent, and commands. Every backend request is the mock's.
 */

const WS = 'bgw-ws';
export const NODE = 'bgw-node';
const MIN = 60_000;

const permissionPolicy = { version: 1, preset: 'build', categories: {}, maxDelegationDepth: 1, maxConcurrentRuns: 9, maxWallTimeMs: 60_000, maxAttempts: 2 } as const;
const effectiveDefinition = {
  version: 1, name: 'Subagent', description: 'A subagent', instructions: 'Do the task.',
  runtimeProfile: { version: 1, runtimeId: 'claude', providerId: null, modelId: 'claude-sonnet-5' }, fallbackChain: [],
  capabilitySnapshot: { version: 1, entries: [] }, permissionPolicy,
  contextPolicy: { version: 1, includeWorkspaceInstructions: true, allowMessageContext: true, allowFileContext: true, allowArtifactContext: true, maxEstimatedChars: 10_000 },
} as unknown as AgentRunDtoV1['effectiveDefinition'];

function run(now: number, id: string, title: string, minutes: number, patch: Partial<AgentRunDtoV1> = {}): AgentRunDtoV1 {
  const startedAt = now - minutes * MIN;
  return {
    version: 1, id, ownerUserId: 'local-user', workspaceId: WS, definitionId: null, definitionRevision: null, effectiveDefinition,
    invocationMode: AgentRunInvocationMode.Delegated, completionMode: AgentRunCompletionMode.Wake, task: title, title,
    contextManifest: { version: 1, entries: [], assembledAt: 1, estimatedChars: 0 }, expectedResult: null,
    executionEnvironment: { version: 1, kind: 'git_worktree', cwd: '/mock/worktree', sourceWorkspaceId: WS, baseCommit: 'abc123', snapshotHash: 'a'.repeat(64), createdAt: 1 },
    status: AgentRunStatus.Running, waitingReason: null, activeAttemptId: `${id}-1`, resultBundle: null,
    parentRunId: null, parentAttemptId: null, parentNodeId: NODE, parentTurnId: 'turn-1', parentMessageId: 'answer', parentToolCallId: null,
    latestEventSeq: 0, createdAt: startedAt, startedAt, completedAt: null, archivedAt: null, expiresAt: null, ...patch,
  } as AgentRunDtoV1;
}

function ended(now: number, id: string, title: string, minutes: number, agoMinutes: number, conclusion: string, patch: Partial<AgentRunDtoV1> = {}): AgentRunDtoV1 {
  return run(now, id, title, minutes, {
    status: AgentRunStatus.Completed, activeAttemptId: null, completedAt: now - agoMinutes * MIN,
    resultBundle: {
      version: 1, status: 'completed', source: 'submitted', handoff: { conclusion, artifactsOrChanges: '', unresolvedIssues: '' },
      artifacts: [], resourceMutations: [], externalActions: [],
    },
    ...patch,
  });
}

type EventInput = [type: AgentRunEventType, secondsAgo: number, payload: JsonValue];
const INPUT: Record<string, string> = { read: 'file_path', edit: 'file_path', grep: 'pattern', glob: 'pattern', bash: 'command' };
const tool = (id: string, title: string, kindType: string, detail: string, status: string, output?: string): JsonValue =>
  ({ toolCallId: id, title, kindType, inputJson: JSON.stringify({ [INPUT[kindType]]: detail }), status, ...(output ? { output } : {}) });

function steps(...calls: Array<[id: string, title: string, kind: string, detail: string, startedAgo: number, tookSeconds: number, output?: string]>): EventInput[] {
  return calls.flatMap(([id, title, kind, detail, ago, took, output]): EventInput[] => [
    [AgentRunEventType.ToolCall, ago, tool(id, title, kind, detail, 'in_progress')],
    [AgentRunEventType.ToolCallUpdate, ago - took, tool(id, title, kind, detail, 'completed', output)],
  ]);
}

const PHASES = ['Find callers', 'Change each', 'Fix failures', 'Run the tests'];

export function migrateCallers(now: number): WorkflowRunDtoV1 {
  const leaf = (index: number, title: string, patch: Partial<WorkflowNodeDto>): WorkflowNodeDto => ({
    id: `leaf:${index}`, parentId: 'phase:2', kind: 'agent', title, status: 'completed', phaseIndex: 2, startedAt: now - 9 * MIN, endedAt: now - 5 * MIN, ...patch,
  });
  const running = (index: number, title: string, seconds: number) => leaf(index, title, { status: 'running', startedAt: now - seconds * 1000, endedAt: undefined, currentTool: `Edit ${title}` });
  return {
    version: 1, id: 'wfr_migrate', runtime: 'claude', nativeId: 'n-migrate', workspaceId: WS, nodeId: NODE, parentToolCallId: 'toolu_wf',
    name: 'migrate-callers', description: 'Move every caller to the retry client', definition: "phase('Find callers')", status: 'running',
    nodes: [
      { id: 'phase:1', kind: 'phase', title: PHASES[0], status: 'completed', startedAt: now - 10 * MIN, endedAt: now - 10 * MIN + 54_000 },
      { id: 'leaf:0', parentId: 'phase:1', kind: 'agent', title: 'Search the packages', status: 'completed', startedAt: now - 10 * MIN, endedAt: now - 10 * MIN + 54_000, result: '14 callers in 3 packages.' },
      { id: 'phase:2', kind: 'phase', title: PHASES[1], status: 'running', startedAt: now - 9 * MIN },
      ...['cart.ts', 'refund.ts', 'ledger.ts', 'payout.ts', 'tax.ts', 'fees.ts', 'audit.ts', 'wallet.ts', 'webhook.ts'].map((title, index) => leaf(index + 1, title, { result: `Moved ${title}.` })),
      leaf(10, 'invoice.ts', { status: 'failed', error: 'The type check failed: retryPolicy is missing in InvoiceClient', prompt: 'Move invoice.ts to the retry client.' }),
      running(11, 'billing.ts', 161), running(12, 'receipt.ts', 182), running(13, 'export.ts', 144), running(14, 'admin.ts', 96),
      { id: 'phase:3', kind: 'phase', title: PHASES[2], status: 'pending' },
      { id: 'phase:4', kind: 'phase', title: PHASES[3], status: 'pending' },
    ],
    log: [], actions: ['stop'], startedAt: now - 10 * MIN, updatedAt: now, revision: 3,
  };
}

/** A workflow held by an approval: an agent's own permission request goes to its parent agent, a workflow's to the person. */
function phoneTests(now: number): WorkflowRunDtoV1 {
  return {
    version: 1, id: 'wfr_phone', runtime: 'claude', nativeId: 'n-phone', workspaceId: WS, nodeId: NODE, parentToolCallId: 'toolu_wf2',
    name: 'phone-tests', status: 'running',
    nodes: [
      { id: 'phase:1', kind: 'phase', title: 'Fix', status: 'completed', startedAt: now - 9 * MIN, endedAt: now - 8 * MIN },
      { id: 'phase:2', kind: 'phase', title: 'Check', status: 'running', startedAt: now - 8 * MIN },
      { id: 'leaf:1', parentId: 'phase:2', kind: 'agent', title: 'Run the tests', status: 'running', phaseIndex: 2, startedAt: now - 8 * MIN },
    ],
    approvals: [{
      id: 'appr-1', nodeId: 'leaf:1', title: 'Run the phone tests', detail: 'npm test -- phone',
      options: [{ optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' }, { optionId: 'reject_once', name: 'Deny', kind: 'reject_once' }],
      requestedAt: now - 7 * MIN,
    }],
    log: [], actions: ['stop'], startedAt: now - 9 * MIN, updatedAt: now, revision: 2,
  };
}

const RESULT = [
  'VS Code keeps **three copies** of the settings: local, remote and the last one both machines had.',
  '', '- A key that only one side changed takes that side.', '- A key both sides changed becomes a conflict, and the person picks.',
  '', '```ts', "const merged = merge(local, remote, base);", '```',
].join('\n');

const LONG = 'Check that a very long title with no natural place to break, like src/settings/ConflictResolutionPanel.tsx';
const CHINESE = '检查手机上的布局：在三百九十像素宽的屏幕上逐页核对标题、按钮和间距有没有溢出或者没对齐的地方';

export interface BackgroundWorkState {
  runs: AgentRunDtoV1[];
  events: Record<string, AgentRunEventV1[]>;
  interactions: Record<string, AgentRunInteractionDtoV1[]>;
  workflows: WorkflowRunDtoV1[];
  tasks: BackgroundTaskInfo[];
  changes: Record<string, { status: string; files: Array<{ path: string; added: number; removed: number }> }>;
}

/** `many` adds enough running and finished work to fold the list, with long and Chinese titles. */
export function backgroundWorkState(now = Date.now(), many = false): BackgroundWorkState {
  const events: BackgroundWorkState['events'] = {};
  const put = (runId: string, inputs: EventInput[]) => {
    events[runId] = inputs.map(([type, secondsAgo, payload], index) => ({
      version: 1, runId, seq: index + 1, attemptId: `${runId}-1`, type, payload, createdAt: now - secondsAgo * 1000,
    }));
  };
  put('run-vscode', [
    ...steps(
      ['s1', 'Glob', 'glob', 'src/**/*sync*', 200, 4], ['s2', 'Read', 'read', 'README.md', 190, 3],
      ['s3', 'Grep', 'grep', 'settingsMerge', 150, 8, 'src/sync/settingsMerge.ts:12\nsrc/sync/userDataSyncService.ts:88'],
      ['s4', 'Read', 'read', 'src/sync/userDataSyncService.ts', 130, 8],
    ),
    [AgentRunEventType.Assistant, 100, { text: 'It keeps three copies: local, remote and the last one both had. ' }],
    [AgentRunEventType.Assistant, 99, { text: 'I am checking what happens when both sides changed one key.' }],
    [AgentRunEventType.ToolCall, 78, tool('s5', 'Read', 'read', 'src/sync/settingsMerge.ts', 'in_progress')],
  ]);
  put('run-phone', [
    ...steps(['p1', 'Read', 'read', 'src/phone.css', 340, 3], ['p2', 'Edit', 'edit', 'src/phone.css', 320, 5]),
    [AgentRunEventType.Assistant, 310, { text: 'The row wraps now. It breaks at 360 px though.' }],
  ]);
  put('run-keys', [
    ...steps(['k1', 'Grep', 'grep', 'oldKey', 900, 6], ['k2', 'Edit', 'edit', 'src/settings.ts', 800, 20], ['k3', 'Bash', 'bash', 'npm test', 600, 90, 'Tests: 212 passed']),
    [AgentRunEventType.Assistant, 485, { text: 'All fourteen files use the new keys.' }],
  ]);
  put('run-prefs', steps(['f1', 'Read', 'read', 'src/prefs.ts', 300, 4]));
  const failed: Partial<AgentRunDtoV1> = {
    status: AgentRunStatus.Failed, activeAttemptId: null, completedAt: now - 2 * MIN,
    stopReason: { code: 'context', message: 'Ran out of context after 6 of 9 files' },
  };
  const extra = many ? [
    ...[LONG, CHINESE, 'Compare the three sync designs', 'Read the storage notes', 'List every caller of save()', 'Time the first paint'].map((title, index) => run(now, `run-more-${index}`, title, index + 1)),
    ...Array.from({ length: 10 }, (_, index) => ended(now, `run-done-${index}`, index === 0 ? CHINESE : `Finished check ${index + 1}`, 70 + index, 60 + index, 'Nothing to fix.', {
      executionEnvironment: { version: 1, kind: 'shared_workspace', cwd: '/mock', sourceWorkspaceId: WS, snapshotHash: 'a'.repeat(64), createdAt: 1 },
    })),
  ] : [];
  return {
    runs: [
      run(now, 'run-phone', 'Check the phone layout', 6, { status: AgentRunStatus.Waiting, waitingReason: AgentRunWaitingReason.UserInput }),
      run(now, 'run-prefs', 'Where Michi writes prefs today', 7, failed),
      ended(now, 'run-keys', 'Rename the settings keys', 16, 8, 'All fourteen files use the **new keys**. The old ones are read once and rewritten.'),
      { ...run(now, 'run-vscode', 'How VS Code resolves conflicts', 3.47), task: 'Find out how VS Code merges settings when two machines changed the same key.' },
      run(now, 'run-obsidian', 'How Obsidian resolves conflicts', 2.34),
      ended(now, 'run-notes', 'Read the release notes', 30, 25, RESULT, {
        executionEnvironment: { version: 1, kind: 'shared_workspace', cwd: '/mock', sourceWorkspaceId: WS, snapshotHash: 'a'.repeat(64), createdAt: 1 },
      }),
      ...extra,
    ],
    events,
    interactions: {
      'run-phone': [{
        version: 1, id: 'ask-1', runId: 'run-phone', attemptId: 'run-phone-1', kind: 'user_input', status: 'pending',
        request: { question: 'Should the row wrap at 360 px too, or scroll?' }, response: null, createdAt: now - 5 * MIN, resolvedAt: null,
      } as AgentRunInteractionDtoV1],
    },
    workflows: [migrateCallers(now), phoneTests(now)],
    tasks: [
      { taskId: 'b-sync', kind: 'shell', description: 'Run the sync tests on a copy', status: 'running', startedAt: now - 4.5 * MIN, live: true, command: 'cd /tmp/copy && npm test -- sync --runInBand' },
    ],
    changes: {
      'run-keys': { status: 'pending', files: Array.from({ length: 14 }, (_, index) => ({ path: `src/settings/key${index}.ts`, added: index === 0 ? 31 : 15, removed: index === 0 ? 16 : 14 })) },
    },
  };
}

export interface BackgroundWorkCalls {
  opened: string[];
  answered: Array<{ runId: string; body: unknown }>;
  settled: string[];
  cancelled: string[];
}

/** Opens the conversation with `state` behind it, and records what the drawer asks the backend to do. */
export async function openBackgroundWork(page: Page, state: BackgroundWorkState, prefs: Record<string, unknown> = {}): Promise<BackgroundWorkCalls> {
  // A Run the app's parser refuses would only leave the list empty; say why here.
  state.runs.forEach((item) => parseAgentRunDtoV1(item));
  Object.values(state.events).flat().forEach((item) => parseAgentRunEventV1(item));
  Object.values(state.interactions).flat().forEach((item) => parseAgentRunInteractionDtoV1(item));
  const calls: BackgroundWorkCalls = { opened: [], answered: [], settled: [], cancelled: [] };
  const now = Date.now();
  const patchRun = (runId: string, patch: Partial<AgentRunDtoV1>) => {
    state.runs = state.runs.map((item) => item.id === runId ? { ...item, ...patch, latestEventSeq: item.latestEventSeq + 1 } : item);
    return state.runs.find((item) => item.id === runId)!;
  };
  const custom = async (route: Route): Promise<boolean> => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace(/^.*\/api/, '');
    const method = route.request().method();
    const json = async (body: unknown, status = 200) => { await route.fulfill({ status, json: body as object }); return true; };
    // The app follows a workspace's Runs only while the backend says it runs them.
    if (path === '/agent/status') {
      return json({
        runtime: 'claude', label: 'Claude', hasRequiredKey: true, customAgentsEnabled: true,
        capabilities: { modes: true, permissions: true, models: false, providerModels: false, reasoning: false, apiKeys: false, warmSessions: false, saveContext: false, spawnBranches: true },
        availableRuntimes: [{ id: 'claude', label: 'Claude', available: true }],
      });
    }
    if (path === '/workflow-runs/subscribe') {
      const frames = [
        ...state.workflows.map((item) => `event: workflow_run\ndata: ${JSON.stringify({ version: 1, event: 'workflow_run', run: item, emittedAt: Date.now() })}\n\n`),
        `event: background_tasks\ndata: ${JSON.stringify({ version: 1, event: 'background_tasks', run: null, backgroundTasks: { snapshot: true, nodes: { [NODE]: state.tasks } }, emittedAt: Date.now() })}\n\n`,
      ];
      await route.fulfill({ status: 200, headers: { 'content-type': 'text/event-stream' }, body: frames.join('') }).catch(() => {});
      return true;
    }
    if (path === '/workflow-runs') return json({ runs: state.workflows });
    const workflow = path.match(/^\/workflow-runs\/([^/]+)$/);
    if (method === 'GET' && workflow) return json({ run: state.workflows.find((item) => item.id === workflow[1]) });
    if (path.startsWith(`/background-tasks/${NODE}/`) && path.endsWith('/output')) {
      return json({ output: '> test\n> jest sync --runInBand\n\n\u001b[32mPASS\u001b[0m src/sync/merge.test.ts\n\u001b[32mPASS\u001b[0m src/sync/queue.test.ts\n  12 of 40 done\n', totalBytes: 140, truncated: false });
    }
    if (method === 'GET' && path === `/workspaces/${WS}`) return json(workspace);
    if (method === 'GET' && path === `/workspaces/${WS}/trees/bgw-tree/messages`) {
      const nodeId = new URL(route.request().url()).searchParams.get('nodeId');
      return json({ messages: workspace.messages.filter((message) => !nodeId || message.node_id === nodeId) });
    }
    if (path === '/agent-runs') return json({ runs: state.runs });
    if (path === '/agent-runs/subscribe') { await route.fulfill({ contentType: 'text/event-stream', body: ': keepalive\n\n' }); return true; }
    const target = path.match(/^\/agent-runs\/([^/]+)(\/.*)?$/);
    const item = target && state.runs.find((candidate) => candidate.id === decodeURIComponent(target[1]));
    if (!target || !item) return false;
    const rest = target[2] ?? '';
    if (method === 'GET' && rest === '') return json({ run: item, attempts: [], events: state.events[item.id] ?? [], interactions: state.interactions[item.id] ?? [], delegation: null });
    if (method === 'GET' && rest === '/events') return json({ events: state.events[item.id] ?? [] });
    if (method === 'GET' && rest === '/changes') return json({ version: 1, runId: item.id, status: 'discarded', files: [], conflicts: [], ...state.changes[item.id] });
    if (method === 'POST' && (rest === '/apply' || rest === '/discard')) {
      calls.settled.push(`${item.id}${rest}`);
      state.changes[item.id] = { ...state.changes[item.id], status: rest === '/apply' ? 'applied' : 'discarded' };
      return json({ version: 1, runId: item.id, conflicts: [], ...state.changes[item.id] });
    }
    if (method === 'POST' && rest === '/open-as-chat') {
      calls.opened.push(item.id);
      // The chat is new: this window has not seen it when the reply lands.
      const nodeId = `chat-${item.id}`, at = Date.now();
      workspace.nodes.push({ ...workspace.nodes[0], id: nodeId, parent_node_id: NODE, title: item.title ?? item.task, origin_job_id: `agent-run:${item.id}`, created_at: at });
      workspace.edges.push({ id: `edge-${item.id}`, workspace_id: WS, source_node_id: NODE, target_node_id: nodeId, kind: 'branch', anchor_message_id: 'answer', created_at: at });
      workspace.messages.push(
        { id: `u-self-${nodeId}`, node_id: nodeId, role: 'user', seq: 1, content: item.task, created_at: at,
          metadata: JSON.stringify({ startedFrom: { kind: 'thread', fromNodeId: NODE, fromTitle: 'Payment retry design', agentRun: true } }) },
        { id: `a-self-${nodeId}`, node_id: nodeId, role: 'assistant', seq: 2, content: 'It got as far as six of nine files.', created_at: at },
      );
      return json({ version: 1, runId: item.id, workspaceId: WS, nodeId, treeId: 'bgw-tree', parentNodeId: NODE, created: true });
    }
    if (method === 'POST' && rest.startsWith('/interactions/')) {
      calls.answered.push({ runId: item.id, body: route.request().postDataJSON() });
      state.interactions[item.id] = (state.interactions[item.id] ?? []).map((ask) => ({ ...ask, status: 'resolved', response: { decision: 'allow' }, resolvedAt: Date.now() } as AgentRunInteractionDtoV1));
      patchRun(item.id, { status: AgentRunStatus.Running, waitingReason: null });
      return json({ interaction: state.interactions[item.id][0] });
    }
    if (method === 'POST' && rest === '/cancel') {
      calls.cancelled.push(item.id);
      return json({ run: patchRun(item.id, { status: AgentRunStatus.Cancelled, activeAttemptId: null, completedAt: Date.now() }) });
    }
    return false;
  };
  const workspace = {
    workspace: { id: WS, name: 'Payments', active_tree_id: 'bgw-tree', created_at: 1 },
    trees: [{ id: 'bgw-tree', workspace_id: WS, root_node_id: NODE, name: 'Payment retry design', created_at: 1, last_active_at: 1 }],
    nodes: [{ id: NODE, workspace_id: WS, tree_id: 'bgw-tree', kind: 'chat', title: 'Payment retry design', runtime_id: 'claude', status: 'idle', created_at: 1 }],
    edges: [], contexts: [],
    messages: [
      { id: 'ask', node_id: NODE, role: 'user', seq: 1, content: 'Move every caller to the retry client, and find out how others resolve conflicts.', created_at: now - 40 * MIN },
      { id: 'answer', node_id: NODE, role: 'assistant', seq: 2, content: 'I split it up. I put it together when they are back.', created_at: now - 39 * MIN },
    ],
  };
  await installMockApi(page, { workspaces: [workspace], custom });
  await page.addInitScript((value) => localStorage.setItem('michi:v1:prefs', JSON.stringify(value)), { onboardingCompletedAt: 1, sidebarCollapsed: false, ...prefs });
  await page.goto('/');
  await openThreadFromSidebar(page, 'Payment retry design');
  await page.locator('[data-msg-id="answer"]').waitFor();
  return calls;
}
