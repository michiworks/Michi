import { expect, test, type Locator, type Page, type Route } from '@playwright/test';
import { AgentRunCompletionMode, AgentRunInvocationMode, AgentRunStatus, type AgentRunDtoV1 } from 'michi-shared';
import type {
  RunSummaryV1, WorkflowNodeDto, WorkflowRunDtoV1, WorkflowScriptPlanViewV1, WorkflowScriptRoleViewV1, WorkflowTemplateSummaryV1,
} from '../../shared/src';
import { installMockApi, sseBody, type SseEvent } from './mockApi';
import { openThreadFromSidebar } from './shell';

/**
 * Script workflows (Settings › Experimental › Workflows) against the mock
 * API: one chat whose reply proposed or ran a script workflow, and the
 * workflow-runs feed that sends the run whenever it changes. The runs are
 * the moments of mocks/michi-workflows/mock/all.html: the review loop, the
 * CR wait, the caller migration with its worktrees.
 */

export const WS = 'wf-ws';
export const CALLER = 'wf-caller';
export const RUN_ID = 'wfr_script';
export const PROPOSE = 'mcp____michi_internal____propose_workflow';
export const RUN_WORKFLOW = 'mcp____michi_internal____run_workflow';
const MIN = 60_000;

/** Every moment runs on a desk and on a phone (plan §6). */
export const LAYOUTS = ['desktop', 'phone'] as const;
type Layout = (typeof LAYOUTS)[number];

/** The viewport of a layout, for test.use inside its describe. */
export function useLayout(layout: Layout): void {
  test.use(layout === 'phone' ? { viewport: { width: 400, height: 860 }, hasTouch: true, isMobile: true } : { viewport: { width: 1280, height: 900 } });
}

export const role = (key: string, runtimeId: string, runtimeLabel: string, modelId: string, modelLabel: string, patch: Partial<WorkflowScriptRoleViewV1> = {}): WorkflowScriptRoleViewV1 => ({
  key, runtimeId, runtimeLabel, providerId: null, modelId, modelLabel, access: 'read-only', executor: 'run', ...patch,
});

export const REVIEW_ROLES = [
  role('author', 'claude', 'Claude', 'claude-opus-5-5', 'Opus 5.5', { access: 'write', executor: 'thread' }),
  role('codexRev', 'codex', 'Codex', 'gpt-6.1-sol', 'GPT-6.1 sol'),
  role('kiroRev', 'kiro', 'Kiro', 'claude-sonnet-5', 'Sonnet 5'),
];

export const REVIEW_PHASES: WorkflowScriptPlanViewV1['phases'] = [
  { title: 'Draft', detail: 'drafts the design', agents: ['author'] },
  { title: 'Review', detail: 'review it', agents: ['codexRev', 'kiroRev'] },
  { title: 'Revise', detail: 'If either wants changes, revises and goes back to 2, up to 3 times', agents: ['author'] },
  { title: 'Decide', detail: 'You decide whether to take it' },
];

export function reviewScript(reviewer = { runtime: 'kiro', model: 'claude-sonnet-5' }): string {
  return [
    'export const meta = {',
    "  name: 'review-loop',",
    "  description: 'Opus 5.5 drafts, GPT-6.1 sol and Sonnet 5 review until both approve',",
    '  agents: {',
    "    author:   { runtime: 'claude', model: 'claude-opus-5-5', access: 'write', executor: 'thread' },",
    "    codexRev: { runtime: 'codex', model: 'gpt-6.1-sol', access: 'read-only' },",
    `    kiroRev:  { runtime: '${reviewer.runtime}', model: '${reviewer.model}', access: 'read-only' },`,
    '  },',
    "  uses: ['loop', 'gate'],",
    '  limits: { tokens: 3000000, wallMin: 120 },',
    '  phases: [',
    "    { title: 'Draft',  detail: 'drafts the design', agents: ['author'] },",
    "    { title: 'Review', detail: 'review it', agents: ['codexRev', 'kiroRev'] },",
    "    { title: 'Revise', detail: 'If either wants changes, revises and goes back to 2, up to 3 times', agents: ['author'] },",
    "    { title: 'Decide', detail: 'You decide whether to take it' },",
    '  ],',
    '}',
    "// … body: thread('author').say(…), loop({ max: 3 }, …), parallel([agent(…), agent(…)]), gate(…)",
  ].join('\n');
}

export function planView(patch: Partial<WorkflowScriptPlanViewV1> = {}): WorkflowScriptPlanViewV1 {
  return { phase: 'proposed', planRevision: 1, phases: REVIEW_PHASES, roles: REVIEW_ROLES, script: reviewScript(), ...patch };
}

export function scriptRun(patch: Partial<WorkflowRunDtoV1> = {}): WorkflowRunDtoV1 {
  const now = Date.now();
  return {
    version: 1, id: RUN_ID, runtime: 'michi', nativeId: 'mm_script', workspaceId: WS, nodeId: CALLER, parentToolCallId: 'toolu_wf1',
    name: 'review-loop', description: 'Opus 5.5 drafts, GPT-6.1 sol and Sonnet 5 review until both approve',
    status: 'paused', nodes: [], log: [], actions: [], startedAt: now - 10 * MIN, updatedAt: now, revision: 1,
    scriptPlan: planView(), ...patch,
  };
}

const node = (id: string, patch: Partial<WorkflowNodeDto>): WorkflowNodeDto => ({ id, kind: 'agent', title: id, status: 'queued', ...patch });

/** Page 2 of the mock: Draft done, round 2 of Review running, round 1 folded into the loop's rounds. */
export function reviewNodes(now = Date.now()): WorkflowNodeDto[] {
  return [
    node('p1', { kind: 'phase', title: 'Draft', status: 'completed', phaseIndex: 1 }),
    node('d1', { parentId: 'p1', title: 'Opus 5.5', status: 'completed', runtime: 'claude', model: 'claude-opus-5-5', open: { thread: 'wf-branch' }, result: 'Draft v1 · 4.1k chars', phaseIndex: 1, startedAt: now - 10 * MIN, endedAt: now - 7 * MIN, prompt: 'Write the design for: payment retry (docs/payments-retry.md)' }),
    node('p2', { kind: 'loop', title: 'Review', status: 'running', phaseIndex: 2, loop: { maxIterations: 3, onMaxIterations: 'pause' } }),
    node('r2c', {
      parentId: 'p2', title: 'GPT-6.1 sol', status: 'running', runtime: 'codex', model: 'gpt-6.1-sol', open: { run: 'ar_codex' }, iteration: 1, phaseIndex: 2,
      statusMessage: 'Reading src/payments/retry.ts', currentTool: 'Read src/payments/retry.ts', startedAt: now - MIN, prompt: 'Review this design: <<from author · Draft · nonce 7c1e>> … Answer with submit_result: { verdict, findings[] }',
      rounds: [{ iteration: 0, status: 'completed', result: 'CHANGES_REQUESTED · 3 findings', startedAt: now - 7 * MIN, endedAt: now - 5 * MIN }],
    }),
    node('r2k', {
      parentId: 'p2', title: 'Sonnet 5', status: 'completed', runtime: 'kiro', model: 'claude-sonnet-5', open: { run: 'ar_kiro' }, iteration: 1, phaseIndex: 2,
      result: 'APPROVED', startedAt: now - 3 * MIN, endedAt: now - MIN, rounds: [{ iteration: 0, status: 'completed', result: 'APPROVED' }],
    }),
    node('p3', { kind: 'phase', title: 'Revise', status: 'queued', phaseIndex: 3 }),
    node('p4', { kind: 'phase', title: 'Decide', status: 'queued', phaseIndex: 4 }),
  ];
}

export function reviewRun(patch: Partial<WorkflowRunDtoV1> = {}): WorkflowRunDtoV1 {
  const now = Date.now();
  return scriptRun({
    status: 'running', actions: ['pause', 'stop'], nodes: reviewNodes(now), revision: 5,
    usage: { totalTokens: 1_120_000, toolUses: 31 }, runtimes: ['claude', 'codex', 'kiro'], limits: { tokens: 3_000_000 },
    startedBy: { by: 'user', recipe: 'review-loop' }, scriptPlan: planView({ phase: 'started', script: undefined }),
    definition: reviewScript(),
    log: [
      { at: now - 10 * MIN, text: 'Started from /review-loop · no plan card' },
      { at: now - 5 * MIN, text: 'Round 1: codexRev asked for changes' },
      { at: now - 2 * MIN, text: 'Resumed after the backend restarted · 7 steps kept, none rerun' },
    ],
    ...patch,
  });
}

/** Page 4: respond-to-review waits on a CR; `auth`: the checks paused while Authentication is expired. */
export function watchRun(auth = false): WorkflowRunDtoV1 {
  const now = Date.now();
  return reviewRun({
    name: 'respond-to-review', description: 'Answer reviewer comments on a CR until it is approved, then follow it to Prod',
    status: auth ? 'paused' : 'running', statusDetail: auth ? 'Authentication expired · the 22h 48m left resumes after you sign in' : undefined,
    runtimes: ['claude'], limits: { tokens: 1_500_000 }, usage: { totalTokens: 340_000, toolUses: 22 },
    startedBy: { by: 'user', recipe: 'respond-to-review' },
    nodes: [
      node('p1', { kind: 'phase', title: 'Publish', status: 'completed', phaseIndex: 1 }),
      node('pub', { parentId: 'p1', title: 'Opus 5.5', status: 'completed', runtime: 'claude', open: { thread: 'wf-branch' }, result: 'Revision 4 posted', phaseIndex: 1, startedAt: now - 80 * MIN, endedAt: now - 74 * MIN }),
      node('p2', { kind: 'phase', title: 'Wait for review', status: auth ? 'paused' : 'running', phaseIndex: 2 }),
      node('w2', {
        parentId: 'p2', kind: 'watch', title: 'CR-100000001', status: auth ? 'paused' : 'running', phaseIndex: 2, startedAt: now - 72 * MIN,
        prompt: 'Wait for a new reviewer comment on CR-100000001',
        statusMessage: auth ? 'Authentication expired · checks paused, 22h 48m left kept' : undefined,
        watch: {
          polls: 14, lastPollAt: now - 2 * MIN, lastOutcome: 'idle', label: 'a new reviewer comment on CR-100000001',
          link: 'https://reviews.example.org/reviews/CR-100000001', nextCheckAt: now + 3 * MIN, giveUpAt: now + (22 * 60 + 48) * MIN,
        },
      }),
      node('p3', { kind: 'phase', title: 'Answer', status: 'queued', phaseIndex: 3 }),
      node('p4', { kind: 'phase', title: 'Follow to Prod', status: 'queued', phaseIndex: 4 }),
    ],
    log: [{ at: now - 80 * MIN, text: 'Started from /respond-to-review · no plan card' }, ...(auth ? [{ at: now - 10 * MIN, text: 'Authentication expired: waiting paused, 22h 48m left kept' }] : [])],
  });
}

const FILES = ['capture.ts', 'refund.ts', 'checkout.ts', 'retryQueue.ts', 'invoice.ts', 'dunning.ts', 'handlers/pay.ts', 'handlers/refund.ts', 'settle.ts', 'reconcile.ts', 'client.ts', 'sdk/retry.ts', 'fixtures/pay.ts', 'backfill.ts'];

/** Pages 5 and 6: a pipeline of 14 files, each in its own worktree; `done`: it ended with the changes not applied. */
export function migrateRun(done = false, patch: Partial<WorkflowRunDtoV1> = {}): WorkflowRunDtoV1 {
  const now = Date.now();
  // As the mock's page 5: four at work, one failed, nine done.
  const running = new Set([2, 6, 8, 11]);
  const state = (i: number): WorkflowNodeDto['status'] => (FILES[i] === 'invoice.ts' ? 'failed' : done || !running.has(i) ? 'completed' : 'running');
  const groups = FILES.flatMap((file, i) => [
    node(`g${i}`, { kind: 'group', parentId: 'fan', title: file, status: state(i), phaseIndex: 2 }),
    node(`f${i}`, {
      parentId: `g${i}`, title: file, status: state(i), runtime: 'codex', model: 'gpt-6.1', open: { run: `ar_${i}` }, phaseIndex: 2,
      startedAt: now - (12 - i % 4) * MIN, ...(state(i) === 'running' ? {} : { endedAt: now - MIN }),
      result: state(i) === 'completed' ? 'changed · verified' : undefined,
      statusMessage: state(i) === 'running' ? 'Editing in its worktree' : undefined,
      error: state(i) === 'failed' ? 'Tests failed after the edit (3 of 41)' : undefined,
      prompt: `Change retryPayment → retryWithKey in src/…/${file}, then run its tests`,
    }),
  ]);
  return scriptRun({
    name: 'migrate-callers', description: 'Find every caller of retryPayment, change each in its own worktree, verify',
    status: done ? 'completed' : 'running', actions: done ? [] : ['pause', 'stop'], revision: 7,
    ...(done ? { endedAt: now } : {}),
    usage: { totalTokens: done ? 1_340_000 : 860_000, toolUses: 96 }, runtimes: ['codex', 'claude'], limits: { tokens: 2_000_000 },
    startedBy: { by: 'user', recipe: 'migrate-callers' }, scriptPlan: planView({ phase: 'started', script: undefined, phases: [{ title: 'Find callers' }, { title: 'Change each' }, { title: 'Fix failures' }] }),
    nodes: [
      node('p1', { kind: 'phase', title: 'Find callers', status: 'completed', phaseIndex: 1 }),
      node('scout', { parentId: 'p1', title: 'GPT-6.1', status: 'completed', runtime: 'codex', open: { run: 'ar_scout' }, result: '14 sites', phaseIndex: 1, startedAt: now - 14 * MIN, endedAt: now - 13 * MIN }),
      node('p2', { kind: 'phase', title: 'Change each', status: done ? 'completed' : 'running', phaseIndex: 2 }),
      node('fan', { kind: 'parallel', parentId: 'p2', title: '14 files', status: done ? 'completed' : 'running', phaseIndex: 2 }),
      ...groups,
      node('p3', { kind: 'phase', title: 'Fix failures', status: done ? 'completed' : 'queued', phaseIndex: 3 }),
      node('fx', { parentId: 'p3', title: 'Opus 5.5', status: done ? 'completed' : 'queued', runtime: 'claude', open: { run: 'ar_fix' }, result: done ? 'invoice.ts fixed · verified' : undefined, phaseIndex: 3 }),
    ],
    log: [{ at: now - 14 * MIN, text: 'You started migrate-callers' }, { at: now - 6 * MIN, text: 'src/billing/invoice.ts dropped: tests failed' }],
    ...(done ? {
      changes: {
        status: 'pending', worktrees: 14,
        files: [{ path: 'src/payments/capture.ts', added: 14, removed: 11 }, { path: 'src/payments/refund.ts', added: 9, removed: 9 }, { path: 'src/orders/checkout.ts', added: 22, removed: 18 }],
        moreFiles: { count: 11, added: 181, removed: 160 },
      },
    } : {}),
    ...patch,
  });
}

/**
 * A delegated Agent Run under the reply that started the workflow;
 * `workflowRunId` makes it a workflow step's Run (U11).
 */
export function agentRun(id: string, task: string, patch: Partial<AgentRunDtoV1> = {}): AgentRunDtoV1 {
  return {
    version: 1, id, ownerUserId: 'local-user', workspaceId: WS, definitionId: null, definitionRevision: null,
    effectiveDefinition: {
      version: 1, name: task, description: task, instructions: 'Do the step.',
      runtimeProfile: { version: 1, runtimeId: 'codex', providerId: null, modelId: 'gpt-6.1-sol' }, fallbackChain: [],
      capabilitySnapshot: { version: 1, entries: [] },
      permissionPolicy: { version: 1, preset: 'build', categories: {}, maxDelegationDepth: 1, maxConcurrentRuns: 2, maxWallTimeMs: 60_000, maxAttempts: 2 },
      contextPolicy: { version: 1, includeWorkspaceInstructions: true, allowMessageContext: true, allowFileContext: true, allowArtifactContext: true, maxEstimatedChars: 10_000 },
    },
    invocationMode: AgentRunInvocationMode.Delegated, completionMode: AgentRunCompletionMode.Wake,
    parentRunId: null, parentAttemptId: null, parentNodeId: CALLER, parentTurnId: 'turn-wf', parentMessageId: 'wf-answer', parentToolCallId: 'toolu_wf1',
    task, contextManifest: { version: 1, entries: [], assembledAt: 1, estimatedChars: 0 }, expectedResult: null,
    executionEnvironment: { version: 1, kind: 'git_worktree', cwd: '/mock/worktree', sourceWorkspaceId: WS, baseCommit: 'abc123', snapshotHash: 'a'.repeat(64), createdAt: 1 },
    status: AgentRunStatus.Running, waitingReason: null, activeAttemptId: 'attempt-1', resultBundle: null,
    latestEventSeq: 0, createdAt: 1, startedAt: 2, completedAt: null, archivedAt: null, expiresAt: null,
    ...patch,
  };
}

/** A tool's output as the tool returns it: the JSON first. */
export const toolOutput = (result: unknown) => JSON.stringify({ content: [{ type: 'text', text: JSON.stringify(result) }] });

/** propose_workflow's own answer (WorkflowScriptProposalV1), as services/workflows/service.ts writes it. */
export const proposal = (planRevision = 1) => ({
  status: 'proposed', shape: 'script', runId: RUN_ID, planRevision, name: 'review-loop',
  description: 'Opus 5.5 drafts, GPT-6.1 sol and Sonnet 5 review until both approve', phases: REVIEW_PHASES, roles: {},
  next: 'The user can press Start now. If they do, the latest plan runs when you finish your turn.',
});

/** A library entry (GET /workflows). */
export const template = (name: string, source: WorkflowTemplateSummaryV1['source'], patch: Partial<WorkflowTemplateSummaryV1> = {}): WorkflowTemplateSummaryV1 => ({
  name, source, relPath: `${name}.js`, sha256: `${name.length.toString(16)}`.padEnd(64, source === 'repo' ? 'a' : source === 'personal' ? 'b' : 'c'),
  bytes: 1200, trusted: false, ...patch,
});

const chatNode = (id: string, title: string, patch: Record<string, unknown> = {}) => ({
  id, workspace_id: WS, tree_id: 'wf-tree', kind: 'chat', title, runtime_id: 'claude', status: 'idle', created_at: 1, ...patch,
});

export function workspace(opts: { title: string; ask: string; reply: string; tool: string; output: string }) {
  const branch = chatNode('wf-branch', 'author · Opus 5.5', { parent_node_id: CALLER, spawned_by_agent: 1, multi_model_run_id: RUN_ID, created_at: 2 });
  return {
    workspace: { id: WS, name: 'Workflows', active_tree_id: 'wf-tree', created_at: 1 },
    trees: [{ id: 'wf-tree', workspace_id: WS, root_node_id: CALLER, name: opts.title, created_at: 1, last_active_at: 1 }],
    nodes: [chatNode(CALLER, opts.title, { acp_session_id: CALLER }), branch],
    edges: [{ id: `branch-${CALLER}-wf-branch`, source_node_id: CALLER, target_node_id: 'wf-branch', kind: 'branch', created_at: 2 }],
    contexts: [],
    messages: [
      { id: 'wf-ask', node_id: CALLER, role: 'user', seq: 1, content: opts.ask },
      {
        id: 'wf-answer', node_id: CALLER, role: 'assistant', seq: 2, content: opts.reply,
        tool_calls: JSON.stringify([{ id: 'toolu_wf1', title: opts.tool, status: 'completed', kind: 'tool', inputJson: '{}', output: opts.output }]),
        blocks: JSON.stringify([
          { id: 'b0', kind: 'answer', rawText: opts.reply },
          { id: 'b1', kind: 'tool', toolCallId: 'toolu_wf1', section: 'answer', rawOffset: opts.reply.length },
        ]),
      },
    ],
  };
}

/**
 * The workspace's run feed. route.fulfill sends a whole body, so each
 * connection waits until the run changed since the last frame sent, sends
 * it, and ends; the client reconnects for the next.
 */
function runFeed(initial: WorkflowRunDtoV1) {
  let run = initial;
  let sent = 0;
  let closed = false;
  let waiters: Array<() => void> = [];
  const wake = () => { const woken = waiters; waiters = []; for (const resolve of woken) resolve(); };
  return {
    get run() { return run; },
    set(next: WorkflowRunDtoV1) { run = { ...next, revision: Math.max(next.revision, run.revision + 1) }; wake(); },
    close() { closed = true; wake(); },
    async handle(route: Route) {
      while (run.revision <= sent && !closed) await new Promise<void>((resolve) => waiters.push(resolve));
      if (closed) return;
      const frame = run;
      try {
        await route.fulfill({ status: 200, headers: { 'content-type': 'text/event-stream' }, body: `event: workflow_run\ndata: ${JSON.stringify({ version: 1, event: 'workflow_run', run: frame, emittedAt: Date.now() })}\n\n` });
        sent = frame.revision;
      } catch {
        // The page closed, or the client gave the request up.
      }
    },
  };
}

/** `compareEdit` and `compareReplace`: a Compare's plan edit and its Replace model after Start; `stepStop`: one step's Stop. */
export type Command = 'message' | 'start' | 'cancel' | 'edit' | 'answer' | 'action' | 'apply' | 'discard' | 'save' | 'compareEdit' | 'compareReplace' | 'stepStop';

const READY_MODELS = {
  version: 1,
  runtimes: [
    { runtimeId: 'claude', label: 'Claude', defaultModelId: 'claude-opus-5-5', defaultProviderId: null, models: [{ modelId: 'claude-opus-5-5', label: 'Opus 5.5' }, { modelId: 'claude-sonnet-5', label: 'Sonnet 5' }] },
    { runtimeId: 'codex', label: 'Codex', defaultModelId: 'gpt-6.1-sol', defaultProviderId: null, models: [{ modelId: 'gpt-6.1-sol', label: 'GPT-6.1 sol' }, { modelId: 'gpt-6.1', label: 'GPT-6.1' }] },
    { runtimeId: 'kiro', label: 'Kiro', defaultModelId: 'claude-sonnet-5', defaultProviderId: null, models: [{ modelId: 'claude-sonnet-5', label: 'Sonnet 5' }] },
    { runtimeId: 'pi', label: 'Pi', defaultModelId: 'gemini-3.1-pro', defaultProviderId: null, models: [{ modelId: 'gemini-3.1-pro', label: 'Gemini 3.1 Pro' }] },
  ],
};

/**
 * Open the chat over one mutable run; each command the page sends moves
 * it to its `next` and is recorded. Prefs turn Workflows on.
 */
export async function openScriptChat(page: Page, run: WorkflowRunDtoV1, opts: {
  title?: string;
  ask?: string;
  reply?: string;
  tool?: string;
  output?: string;
  next?: Partial<Record<Command, (body: unknown) => WorkflowRunDtoV1>>;
  /** The agent's reply to a message the user sends. */
  replyEvents?: SseEvent[];
  /** The workspace's Agent Runs; given, the backend has Agent Runs on (customAgentsEnabled). */
  agentRuns?: AgentRunDtoV1[];
  runs?: RunSummaryV1[];
  /** The template library (GET /workflows); empty by default: a backend with Workflows. */
  templates?: WorkflowTemplateSummaryV1[];
  /** The terminal palette (prefs.terminalPalette): bone and slate are light, monokai and gruvbox dark. */
  palette?: string;
} = {}) {
  const feed = runFeed(run);
  page.once('close', () => feed.close());
  const requests: Array<{ command: Command; path: string; method: string; body: unknown }> = [];
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const commandOf = (method: string, path: string): Command | null => {
    if (method !== 'POST') return null;
    if (/^\/chats\/[^/]+\/message$/.test(path)) return 'message';
    // The script's own routes (backend/src/routes/workflowScripts.ts) and the run's actions.
    const script = new RegExp(`^/workflow-scripts/${RUN_ID}/(start|edit|cancel|apply|discard)$`).exec(path);
    if (script) return script[1] as Command;
    const compare = new RegExp(`^/workflow-scripts/${RUN_ID}/compare/(edit|replace)$`).exec(path);
    if (compare) return compare[1] === 'edit' ? 'compareEdit' : 'compareReplace';
    if (new RegExp(`^/workflow-scripts/${RUN_ID}/steps/[^/]+/stop$`).test(path)) return 'stepStop';
    if (path === `/workflow-runs/${RUN_ID}/actions`) return 'action';
    if (path === '/workflows/save') return 'save';
    return new RegExp(`^/workflow-runs/${RUN_ID}/approvals/[^/]+$`).test(path) ? 'answer' : null;
  };
  const custom = async (route: Route): Promise<boolean> => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace(/^.*\/api/, '');
    const method = route.request().method();
    if (method === 'GET' && path === '/workflow-runs/subscribe') { await feed.handle(route); return true; }
    if (method === 'GET' && path === `/workflow-runs/${RUN_ID}`) { await route.fulfill({ json: { run: feed.run } }); return true; }
    if (path === '/workflow-runs') { await route.fulfill({ json: { runs: [feed.run] } }); return true; }
    if (method === 'GET' && path === '/multi-model/ready-models') { await route.fulfill({ json: READY_MODELS }); return true; }
    if (method === 'GET' && path === '/workflows') { await route.fulfill({ json: { templates: opts.templates ?? [] } }); return true; }
    const command = commandOf(method, path);
    if (command) {
      const body = route.request().postDataJSON() as unknown;
      requests.push({ command, path, method, body });
      const next = opts.next?.[command];
      if (next) feed.set(next(body));
      const saved = command === 'save' ? body as { name: string; source: WorkflowTemplateSummaryV1['source'] } : null;
      await route.fulfill(command === 'message'
        ? { status: 200, contentType: 'text/event-stream', body: sseBody(opts.replyEvents ?? []) }
        : saved ? { json: { template: { ...template(saved.name, saved.source, { trusted: true, trust: { id: 'wt_saved', trustedAt: Date.now() } }), script: reviewScript() } } }
          : { json: { run: feed.run } });
      return true;
    }
    if (path === '/agent-runs') { await route.fulfill({ json: { runs: opts.agentRuns ?? [] } }); return true; }
    if (path === '/agent-runs/subscribe') { await route.fulfill({ contentType: 'text/event-stream', body: ': keepalive\n\n' }); return true; }
    const agentRunDetail = opts.agentRuns && method === 'GET' ? opts.agentRuns.find((item) => path === `/agent-runs/${item.id}`) : undefined;
    if (agentRunDetail) { await route.fulfill({ json: { run: agentRunDetail, attempts: [], events: [], interactions: [] } }); return true; }
    if (opts.agentRuns && method === 'GET' && path === '/agent/status') {
      await route.fulfill({ json: {
        runtime: 'mock', label: 'Mock Runtime', hasRequiredKey: true, customAgentsEnabled: true,
        capabilities: { modes: false, permissions: false, providerModels: false, reasoning: false, apiKeys: false, warmSessions: false, saveContext: false, spawnBranches: false },
        availableRuntimes: [{ id: 'mock', label: 'Mock Runtime', available: true }],
      } });
      return true;
    }
    return false;
  };
  const title = opts.title ?? 'Payment retry design';
  await installMockApi(page, {
    runs: opts.runs,
    workspaces: [workspace({
      title,
      ask: opts.ask ?? '让 Claude 写支付重试的方案，Codex 和 Kiro 各审一遍，都通过才停，最多 3 轮，最后问我要不要。',
      reply: opts.reply ?? 'I wrote a workflow for this. It starts when you press Start.',
      tool: opts.tool ?? PROPOSE,
      output: opts.output ?? toolOutput(proposal(run.scriptPlan?.planRevision ?? 1)),
    })],
    prefs: { enableAgentRuns: true, enableScriptWorkflows: true, workflowsNeedApproval: true },
    custom,
  });
  await page.addInitScript((palette) => localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1, sidebarCollapsed: false, ...(palette ? { terminalPalette: palette } : {}) })), opts.palette);
  await page.goto('/');
  await openThreadFromSidebar(page, title);
  const message = page.locator('[data-msg-id="wf-answer"]');
  await expect(message).toBeVisible();
  return { message, requests, errors, feed };
}

/** Open the Background work drawer from the run under the reply (its one line once it ended, its card until then): what is opened in place has the way there. */
export async function openDrawerCard(page: Page, message: Locator): Promise<{ drawer: Locator; card: Locator }> {
  const open = message.getByRole('button', { name: 'View details' });
  // A seat that waits for the person or failed already stands open.
  if (!(await open.isVisible())) await message.getByTestId('workflow-run-line').or(message.getByTestId('workflow-run-card')).locator('button[aria-expanded]:not(.t-fold-line__toggle)').first().click();
  await open.click();
  const drawer = page.getByRole('dialog', { name: 'Background work' });
  await expect(drawer).toBeVisible();
  const card = drawer.getByTestId('background-work-workflow');
  await expect(card).toBeVisible();
  return { drawer, card };
}
