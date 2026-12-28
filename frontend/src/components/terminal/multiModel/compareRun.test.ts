import { describe, expect, it } from 'vitest';
import { compareRetryKey, compareRunModel, compareStopKey, isCompareScriptRun } from './compareRun';
import { comparePlan, compareNode, compareRoles, compareRun, startedCompareRun } from './compareRunTestData';

const rowsOf = (threads: ReadonlyArray<{ key: string; runtimeLabel: string; modelLabel: string; childNodeId: string | null; steps: ReadonlyArray<{ status: string }> }>) =>
  threads.map((thread) => [thread.key, `${thread.runtimeLabel} · ${thread.modelLabel}`, thread.steps[0]?.status ?? null, thread.childNodeId]);

describe('compareRunModel', () => {
  it('makes a proposed Compare into the plan: a row per branch, the synthesis a row of its own, no review rounds', () => {
    const model = compareRunModel(compareRun())!;
    const view = model.run.multiModel!;
    expect(view).toMatchObject({ phase: 'proposed', title: 'Memory extraction timing', reviewRounds: 0, callerNodeId: 'caller', synthesis: { status: 'pending' } });
    expect(view.startedAt).toBeUndefined();
    expect(rowsOf(view.threads)).toEqual([
      ['t1', 'Codex · GPT-6.1 Sol', null, null],
      ['t2', 'Kiro · Fable 5.1', null, null],
      ['t3', 'Pi · Gemini 4 Argon', null, null],
    ]);
    expect(view.threads[2]).toMatchObject({ runtimeId: 'pi', providerId: 'google', modelId: 'argon' });
    expect(model.synthesis).toMatchObject({ key: 'synth', runtimeId: 'claude', runtimeLabel: 'Claude Code', modelLabel: 'Opus 5.5', steps: [] });
    expect(model.planRevision).toBe(1);
    expect(model.unavailable).toEqual([]);
  });

  it('maps a started run\'s steps to row statuses, the synthesis row included, and each approval onto its row', () => {
    const model = compareRunModel(startedCompareRun())!;
    const view = model.run.multiModel!;
    expect(view.phase).toBe('running');
    expect(view.startedAt).toBe(startedCompareRun().startedAt);
    expect(rowsOf(view.threads)).toEqual([
      ['t1', 'Codex · GPT-6.1 Sol', 'completed', 'n-t1'],
      ['t2', 'Kiro · Fable 5.1', 'failed', 'n-t2'],
      ['t3', 'Pi · Gemini 4 Argon', 'waiting', 'n-t3'],
    ]);
    // A completed answer is one line; a failure keeps its reason; a running step says what it does.
    expect(view.threads[0].steps[0].summary).toBe('Idle batching: dedupe and save tokens. The rest of the answer.');
    // The seat it opens to has as much of it as the run carries.
    expect(view.threads[0].steps[0].excerpt).toBe(startedCompareRun().nodes.find((node) => node.agentName === 't1')!.result);
    expect(view.threads[1].steps[0].excerpt).toBeUndefined();
    expect(model.synthesisText).toBeUndefined();
    expect(view.threads[1].steps[0].error).toBe('Kiro exited (code 1)');
    expect(view.threads[2].steps[0].now).toBe('Running rg -n extraction');
    expect(rowsOf([model.synthesis!])).toEqual([['synth', 'Claude Code · Opus 5.5', 'pending', null]]);
    expect(view.synthesis.status).toBe('pending');
    expect(model.run.approvals?.map((approval) => approval.nodeId)).toEqual(['t3@0']);
    expect([...model.retryable]).toEqual(['t2']);
  });

  it('reads the synthesis step: writing, then written with its text beside the row, failed with Retry', () => {
    const base = startedCompareRun({ approvals: [] });
    const withSynth = (patch: Parameters<typeof compareNode>[1]) => compareRunModel({ ...base, nodes: [...base.nodes, compareNode('synth', { parentId: 'phase:2', phaseIndex: 2, startedAt: 1_000, ...patch })] })!;
    expect(withSynth({ status: 'running' }).run.multiModel!.synthesis.status).toBe('running');
    const written = withSynth({ status: 'completed', endedAt: 9_000, result: 'The synthesis, which the chat shows.' });
    expect(written.synthesis!.steps[0]).toMatchObject({ status: 'completed', startedAt: 1_000, endedAt: 9_000 });
    // The drawer's row does not say it; the chat's seat does.
    expect(written.synthesis!.steps[0].summary).toBeUndefined();
    expect(written.synthesisText).toBe('The synthesis, which the chat shows.');
    expect(withSynth({ status: 'running', result: 'Half of' }).synthesisText).toBeUndefined();
    expect(written.run.multiModel!.synthesis).toMatchObject({ status: 'completed', endedAt: 9_000 });
    const failed = withSynth({ status: 'failed', error: 'Claude exited' });
    expect(failed.run.multiModel!.synthesis).toMatchObject({ status: 'failed', error: 'Claude exited' });
    expect([...failed.retryable]).toEqual(['t2', 'synth']);
  });

  it('says how the run ended: a stop before the synthesis leaves it skipped, an interruption is not a stop', () => {
    const stopped = compareRunModel(startedCompareRun({ status: 'cancelled', approvals: [] }))!;
    expect(stopped.run.multiModel!.phase).toBe('cancelled');
    expect(stopped.synthesis!.steps[0].status).toBe('skipped');
    expect(compareRunModel(startedCompareRun({ status: 'cancelled', interrupted: true }))!.run.multiModel!.phase).toBe('interrupted');
    expect(compareRunModel(startedCompareRun({ status: 'failed' }))!.run.multiModel!.phase).toBe('failed');
    const cancelledPlan = compareRunModel(compareRun({ status: 'cancelled', scriptPlan: comparePlan({ phase: 'cancelled' }) }))!;
    expect(cancelledPlan.run.multiModel).toMatchObject({ phase: 'cancelled' });
    expect(cancelledPlan.run.multiModel!.startedAt).toBeUndefined();
  });

  it('names the models that cannot run now', () => {
    const roles = comparePlan().roles.map((role) => (role.key === 'synth' ? { ...role, unavailable: true as const } : role));
    expect(compareRunModel(compareRun({ scriptPlan: comparePlan({ roles }) }))!.unavailable).toEqual(['Opus 5.5']);
  });

  it('is a Compare only for a michi script run whose card is compare', () => {
    expect(isCompareScriptRun(compareRun())).toBe(true);
    const generic = compareRun({ scriptPlan: { ...comparePlan(), card: undefined } as never });
    expect(isCompareScriptRun(generic)).toBe(false);
    expect(compareRunModel(generic)).toBeNull();
    expect(isCompareScriptRun(compareRun({ runtime: 'claude' }))).toBe(false);
  });

  it('reads each branch\'s context from its role, fresh when it says none; the synthesis is always fresh', () => {
    const model = compareRunModel(compareRun({ scriptPlan: comparePlan({ roles: compareRoles({ t1: 'fork', t2: 'fresh', synth: 'fork' }) }) }))!;
    expect(model.run.multiModel!.threads.map((thread) => [thread.key, thread.context])).toEqual([['t1', 'fork'], ['t2', 'fresh'], ['t3', 'fresh']]);
    expect(model.synthesis!.context).toBe('fresh');
  });

  it('reads the permission the branches run under from the plan, and says when the plan has none', () => {
    const withPermission = (permission: unknown) => compareRunModel(compareRun({ scriptPlan: { ...comparePlan(), permission } as never }))!;
    expect(withPermission({ mode: 'trust' })).toMatchObject({ permission: true, run: { multiModel: { permissionMode: 'trust' } } });
    expect(withPermission({ mode: 'yolo', approveForMe: false }).run.multiModel).toMatchObject({ permissionMode: 'yolo' });
    const approving = withPermission({ mode: 'ask', approveForMe: true });
    expect(approving.permission).toBe(true);
    expect(approving.run.multiModel).toMatchObject({ permissionMode: 'ask', approveForMe: true });
    expect(withPermission({ mode: 'ask' }).run.multiModel!.approveForMe).toBeUndefined();
    for (const malformed of [undefined, null, 'trust', { mode: 'admin' }, {}]) {
      const model = withPermission(malformed);
      expect(model.permission, JSON.stringify(malformed)).toBe(false);
      expect(model.run.multiModel!.permissionMode).toBe('ask');
    }
  });

  it('says which branches Stop and Replace model apply to, by their step; never the synthesis, never before Start', () => {
    const plan = compareRunModel(compareRun())!;
    expect([plan.stoppable.size, plan.replaceable.size]).toEqual([0, 0]);
    // Answered, failed, running on an approval.
    const started = compareRunModel(startedCompareRun())!;
    expect([...started.stoppable]).toEqual(['t3']);
    expect([...started.replaceable]).toEqual(['t1', 't2']);
    const base = startedCompareRun({ approvals: [] });
    const at = (patch: Record<string, Parameters<typeof compareNode>[1] | null>, run = base) => compareRunModel({
      ...run,
      nodes: [
        ...run.nodes.flatMap((node) => (node.agentName && node.agentName in patch ? [] : [node])),
        ...Object.entries(patch).flatMap(([key, value]) => (value ? [compareNode(key, { parentId: 'phase:1', phaseIndex: 1, ...value })] : [])),
      ],
    })!;
    // Queued and paused steps stop too; a branch with no step yet, or a step without an effect key, cannot.
    const queued = at({ t1: { status: 'queued' }, t2: { status: 'paused' }, t3: null });
    expect([...queued.stoppable]).toEqual(['t1', 't2']);
    expect(queued.run.multiModel!.threads.map((thread) => thread.steps[0].status)).toEqual(['queued', 'waiting', 'queued']);
    expect([...at({ t3: { status: 'running', effectKey: undefined } }).stoppable]).toEqual([]);
    // The synthesis stops with the run.
    const writing = at({ synth: { status: 'running', parentId: 'phase:2', phaseIndex: 2 } });
    expect(writing.stoppable.has('synth')).toBe(false);
    expect(at({ synth: { status: 'completed', parentId: 'phase:2', phaseIndex: 2 } }).replaceable.has('synth')).toBe(false);
  });

  it('shows a branch stopped while the run goes on as stopped, and one the run\'s stop ended as cancelled', () => {
    const base = startedCompareRun({ approvals: [] });
    const nodes = base.nodes.map((node) => (node.agentName === 't3' ? { ...node, status: 'cancelled' as const } : node));
    const stopped = compareRunModel({ ...base, nodes })!;
    expect(stopped.run.multiModel!.threads[2].steps[0].status).toBe('stopped');
    expect(stopped.replaceable.has('t3')).toBe(true);
    expect(stopped.stoppable.has('t3')).toBe(false);
    const cancelled = compareRunModel({ ...base, status: 'cancelled', nodes })!;
    expect(cancelled.run.multiModel!.threads[2].steps[0].status).toBe('cancelled');
    expect(compareRunModel({ ...base, status: 'cancelled', interrupted: true, nodes })!.run.multiModel!.threads[2].steps[0].status).toBe('interrupted');
  });

  it('stops a branch\'s step in flight by its effect key, and nothing else', () => {
    const run = startedCompareRun();
    expect(compareStopKey(run, 't3')).toBe('say|t3|0123456789abcdef01234567|0');
    expect(compareStopKey(run, 't1')).toBeUndefined();
    expect(compareStopKey(run, 't2')).toBeUndefined();
    expect(compareStopKey({ nodes: [compareNode('synth', { status: 'running' })] }, 'synth')).toBeUndefined();
    expect(compareStopKey({ nodes: [compareNode('t1', { status: 'queued' })] }, 't1')).toBe('say|t1|0123456789abcdef01234567|0');
  });

  it('retries a failed step by its effect key, and nothing else', () => {
    const run = startedCompareRun();
    expect(compareRetryKey(run, 't2')).toBe('say|t2|0123456789abcdef01234567|0');
    expect(compareRetryKey(run, 't1')).toBeUndefined();
    expect(compareRetryKey({ nodes: [compareNode('t2', { status: 'failed', effectKey: undefined })] }, 't2')).toBeUndefined();
  });
});
