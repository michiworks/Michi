import type { WorkflowApprovalDto, WorkflowNodeDto, WorkflowRunDtoV1, WorkflowScriptPlanViewV1, WorkflowScriptRoleViewV1 } from 'michi-shared';

/**
 * Stable fixtures of a Compare on the script workflow engine (the built-in
 * compare.js, scriptPlan.card 'compare'): three branches t1..t3 and the
 * synthesis role synth, one say() step each.
 */

export const COMPARE_RUN_ID = 'wfr_compare';
export const COMPARE_NOW = Date.parse('2026-11-25T10:00:00');

export const COMPARE_SCRIPT = [
  'export const meta = {',
  "  name: 'compare',",
  '  agents: {',
  "    t1: { runtime: 'codex', model: 'sol' },",
  "    t2: { runtime: 'kiro', model: 'fable' },",
  "    t3: { runtime: 'pi', provider: 'google', model: 'argon' },",
  "    synth: { runtime: 'claude', model: 'opus' },",
  '  },',
  '}',
].join('\n');

const role = (key: string, runtimeId: string, runtimeLabel: string, modelId: string, modelLabel: string, providerId: string | null = null): WorkflowScriptRoleViewV1 => ({
  key, runtimeId, runtimeLabel, providerId, modelId, modelLabel, access: 'read-only', executor: 'thread',
});

export const COMPARE_ROLES: WorkflowScriptRoleViewV1[] = [
  role('t1', 'codex', 'Codex', 'sol', 'GPT-6.1 Sol'),
  role('t2', 'kiro', 'Kiro', 'fable', 'Fable 5.1'),
  role('t3', 'pi', 'Pi', 'argon', 'Gemini 4 Argon', 'google'),
  role('synth', 'claude', 'Claude Code', 'opus', 'Opus 5.5'),
];

/** The permission a Compare's branches run under (`scriptPlan.permission`), which the shared view does not type yet. */
interface ComparePermissionFixture {
  mode: 'ask' | 'trust' | 'yolo';
  approveForMe?: boolean;
}

/** The roles with a branch's context (`roles[i].context`, which the shared view does not type yet); unnamed ones say none. */
export function compareRoles(contexts: Partial<Record<string, 'fork' | 'fresh'>>, roles: WorkflowScriptRoleViewV1[] = COMPARE_ROLES): WorkflowScriptRoleViewV1[] {
  return roles.map((item) => {
    const context = contexts[item.key];
    return context ? { ...item, context } as WorkflowScriptRoleViewV1 : item;
  });
}

/** The plan view with its card (and a permission, given one). */
export function comparePlan(patch: Partial<WorkflowScriptPlanViewV1> & { permission?: ComparePermissionFixture } = {}): WorkflowScriptPlanViewV1 {
  const plan: WorkflowScriptPlanViewV1 & { card: string; permission?: ComparePermissionFixture } = {
    card: 'compare',
    phase: 'proposed',
    planRevision: 1,
    phases: [
      { title: 'Answer separately', agents: ['t1', 't2', 't3'] },
      { title: 'Synthesis', agents: ['synth'] },
    ],
    roles: COMPARE_ROLES,
    script: COMPARE_SCRIPT,
    ...patch,
  };
  return plan;
}

/** A say() step's node, with the effect key the shared node does not type yet. */
export function compareNode(key: string, patch: Partial<WorkflowNodeDto> & { effectKey?: string } = {}): WorkflowNodeDto {
  return { id: `node-${key}`, kind: 'agent', title: key, agentName: key, status: 'queued', effectKey: `say|${key}|0123456789abcdef01234567|0`, ...patch } as WorkflowNodeDto;
}

export function compareRun(patch: Partial<WorkflowRunDtoV1> = {}): WorkflowRunDtoV1 {
  return {
    version: 1, id: COMPARE_RUN_ID, runtime: 'michi', nativeId: 'wfs_compare', workspaceId: 'ws', nodeId: 'caller', parentToolCallId: 'toolu_1',
    name: 'Memory extraction timing', status: 'paused', nodes: [], log: [], actions: ['stop'],
    startedAt: COMPARE_NOW - 72_000, updatedAt: COMPARE_NOW, revision: 3,
    scriptPlan: comparePlan(),
    ...patch,
  };
}

export const compareApproval = (patch: Partial<WorkflowApprovalDto> = {}): WorkflowApprovalDto => ({
  id: 'appr_t3', nodeId: 'node-t3', title: 'Approve Bash?', detail: 'rg -n "extraction" backend/src',
  options: [{ optionId: 'allow', name: 'Allow once', kind: 'allow_once' }, { optionId: 'deny', name: 'Deny', kind: 'reject_once' }],
  requestedAt: COMPARE_NOW, ...patch,
});

/**
 * Started: Codex answered, Kiro failed (its step can run again), Pi waits on
 * an approval, and the synthesis has not begun.
 */
export function startedCompareRun(patch: Partial<WorkflowRunDtoV1> = {}): WorkflowRunDtoV1 {
  const started = COMPARE_NOW - 60_000;
  return compareRun({
    status: 'running',
    scriptPlan: comparePlan({ phase: 'started', script: undefined }),
    nodes: [
      { id: 'phase:1', kind: 'phase', title: 'Answer separately', status: 'running', phaseIndex: 1 },
      { id: 'phase:2', kind: 'phase', title: 'Synthesis', status: 'queued', phaseIndex: 2 },
      compareNode('t1', {
        parentId: 'phase:1', status: 'completed', runtime: 'codex', model: 'GPT-6.1 Sol', open: { thread: 'n-t1' }, phaseIndex: 1,
        startedAt: started, endedAt: started + 30_000, result: 'Idle batching: dedupe and save tokens.\nThe rest of the answer.',
      }),
      compareNode('t2', { parentId: 'phase:1', status: 'failed', runtime: 'kiro', open: { thread: 'n-t2' }, phaseIndex: 1, startedAt: started, endedAt: started + 5_000, error: 'Kiro exited (code 1)' }),
      compareNode('t3', { parentId: 'phase:1', status: 'running', runtime: 'pi', open: { thread: 'n-t3' }, phaseIndex: 1, startedAt: started, statusMessage: 'Running rg -n extraction' }),
    ],
    approvals: [compareApproval()],
    startedAt: started,
    ...patch,
  });
}
