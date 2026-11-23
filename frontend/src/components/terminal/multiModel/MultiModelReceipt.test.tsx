import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MultiModelGraphView, MultiModelRunView, WorkflowRunDtoV1 } from 'michi-shared';
import type { ToolCallState } from '../../../state/chatTypes';
import { WorkflowDomainProvider, useOptionalWorkflowDomain, type WorkflowDomainApi } from '../../../state/workflowDomain';
import { onOpenBackgroundWork, type OpenBackgroundWorkDetail } from '../backgroundWork/backgroundWorkEvents';
import { MultiModelReceipt } from './MultiModelReceipt';

vi.mock('../../../state/chatStore', () => ({ useOptionalChatActions: () => null, useChatNode: () => undefined }));

const result = {
  status: 'proposed', runId: 'wfr_1', nativeId: 'mm_1',
  threads: [{ key: 't1', label: 'Codex · GPT-6.1 Sol', context: 'fork' }], reviewRounds: 1,
  next: 'The plan card is shown to the user. End your turn now with one short sentence.',
};

const view: MultiModelRunView = {
  version: 1, phase: 'running', title: 'Caching', askPreview: 'Ask', callerNodeId: 'caller', callerMessageId: 'm1',
  callerRuntimeId: 'claude', callerRuntimeLabel: 'Claude Code', callerModelLabel: 'Opus 5.5', permissionMode: 'ask', reviewRounds: 0,
  startedAt: 1_000,
  threads: [{
    key: 't1', runtimeId: 'codex', providerId: null, modelId: 'sol', reasoning: null, runtimeLabel: 'Codex', modelLabel: 'GPT-6.1 Sol',
    context: 'fork', promptPreview: 'Why?', childNodeId: 'c1', steps: [{ kind: 'answer', round: 0, status: 'failed', error: 'boom' }],
  }],
  synthesis: { status: 'pending' },
};

function run(patch: Partial<WorkflowRunDtoV1> = {}): WorkflowRunDtoV1 {
  return {
    version: 1, id: 'wfr_1', runtime: 'michi', nativeId: 'mm_1', workspaceId: 'ws', nodeId: 'caller', parentToolCallId: null,
    name: 'Caching', status: 'running', nodes: [], log: [], actions: [], startedAt: 1_000, updatedAt: 2_000, revision: 2,
    multiModel: view, ...patch,
  };
}

function graphView(patch: Partial<MultiModelGraphView> = {}): MultiModelGraphView {
  return {
    version: 2, phase: 'proposed', title: 'Review the retry design', taskPreview: '', planRevision: 1, callerNodeId: 'caller', callerMessageId: 'm1',
    autonomyChoices: ['ask'], budget: { limitTokens: null, usedTokens: 0 },
    lanes: [{
      key: 'author', label: 'Author', runtimeId: 'claude', providerId: null, modelId: null, effort: null, runtimeLabel: 'Claude Code',
      modelLabel: 'Opus 5.5', context: 'fresh', access: 'write', childNodeId: null,
    }],
    steps: [{ id: 'draft', lane: 'author', status: 'pending', wave: 1, access: 'write', context: 'fresh', inputs: [], minInputs: 0, promptPreview: 'Draft it.', segments: [] }],
    finish: { kind: 'deliver', step: 'draft', status: 'pending' },
    ...patch,
  };
}

const graphRun = (graph: MultiModelGraphView, patch: Partial<WorkflowRunDtoV1> = {}) => run({ multiModel: undefined, multiModelGraph: graph, ...patch });

const mcp = (value: unknown) => JSON.stringify({ content: [{ type: 'text', text: JSON.stringify(value) }] });

function tool(patch: Partial<ToolCallState> = {}): ToolCallState {
  return {
    id: 'call-1', title: 'mcp____michi_internal____propose_multi_model_plan', status: 'completed',
    inputJson: JSON.stringify({ title: 'Caching' }), output: mcp(result), ...patch,
  };
}

/** A propose call of the workflow plan wfr_1 at `revision`. */
const graphTool = (revision: number) => tool({ id: `call-${revision}`, output: mcp({ status: 'proposed', runId: 'wfr_1', nativeId: 'mm_1', shape: 'graph', revision }) });

function setup(tools: ToolCallState[], opts: { runs?: WorkflowRunDtoV1[]; get?: WorkflowDomainApi['get']; readOnly?: boolean } = {}) {
  const handlers: Array<Parameters<WorkflowDomainApi['subscribe']>[1]> = [];
  const api: WorkflowDomainApi = {
    act: vi.fn(), answer: vi.fn(),
    get: opts.get ?? vi.fn(async () => run()),
    subscribe: vi.fn((_workspaceId, options) => { handlers.push(options); return () => {}; }),
  };
  let domain: ReturnType<typeof useOptionalWorkflowDomain> = null;
  function Probe() { domain = useOptionalWorkflowDomain(); return null; }
  const ui = (next: ToolCallState[]) => (
    <WorkflowDomainProvider api={api}>
      <Probe />
      <MultiModelReceipt tools={next} readOnly={opts.readOnly} />
    </WorkflowDomainProvider>
  );
  const utils = render(ui(tools));
  if (opts.runs) {
    act(() => { domain!.subscribeWorkspace('ws'); });
    act(() => { for (const value of opts.runs!) handlers[0].onRun(value); });
  }
  return { ...utils, api, push: (value: WorkflowRunDtoV1) => act(() => handlers[0].onRun(value)), setTools: (next: ToolCallState[]) => utils.rerender(ui(next)) };
}

beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true }); });
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('MultiModelReceipt', () => {
  it.each([
    ['Claude (MCP)', tool()],
    ['Kiro', tool({ title: 'Completed: @michi/propose_multi_model_plan' })],
    ['Pi', tool({ title: 'propose_multi_model_plan', output: JSON.stringify(result) })],
    ['Crew', tool({ title: 'michi_call_tool', inputJson: JSON.stringify({ tool: 'propose_multi_model_plan', arguments: { title: 'Caching' } }) })],
    // ACP cut the input at 16 KB: the output still names the plan.
    ['Crew, input cut', tool({ title: 'michi_call_tool', inputJson: `{"tool":"propose_multi_model_plan","arguments":{"threads":[{"prompt":"${'x'.repeat(16_000)}` })],
  ])('renders the card of a %s proposal', (_name, call) => {
    setup([call], { runs: [run()] });
    expect(screen.getByTestId('multi-model-card').getAttribute('data-phase')).toBe('running');
  });

  it('renders the update line for a plan of a version it cannot render', () => {
    setup([tool()], { runs: [run({ multiModel: undefined, multiModelGraph: { version: 3, phase: 'running', title: 'Next', unsupported: true } })] });
    expect(screen.queryByTestId('multi-model-card')).toBeNull();
    expect(screen.getByTestId('multi-model-card-unsupported')).toBeTruthy();
  });

  it('renders a workflow plan\'s plan card before Start, and its progress card from Start on', () => {
    const { push } = setup([graphTool(1)], { runs: [graphRun(graphView())] });
    expect(screen.getByTestId('graph-plan-card').dataset.phase).toBe('proposed');
    push(graphRun(graphView({ phase: 'running', autonomy: 'ask', startedAt: 3_000 }), { revision: 3 }));
    expect(screen.queryByTestId('graph-plan-card')).toBeNull();
    expect(screen.getByTestId('graph-progress-card').dataset.phase).toBe('running');
  });

  it('folds the receipt of a revision the agent replaced in place to one line; the latest revision\'s receipt has the card', () => {
    const { setTools } = setup([graphTool(1)], { runs: [graphRun(graphView({ planRevision: 2 }))] });
    expect(screen.queryByTestId('graph-plan-card')).toBeNull();
    expect(screen.getByTestId('multi-model-card-revised').textContent).toBe('Workflow planReview the retry designPlan revised below (version 2)');
    // A reply that proposed twice: its latest call counts.
    setTools([graphTool(1), graphTool(2)]);
    expect(screen.queryByTestId('multi-model-card-revised')).toBeNull();
    expect(screen.getByTestId('graph-plan-card').dataset.revision).toBe('2');
  });

  it('fetches the run again when Start finds the plan revised since the card showed it', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'The plan changed. Check it and press Start again.', code: 'revision_mismatch' }), { status: 409 })));
    const get = vi.fn(async () => graphRun(graphView({ planRevision: 2 }), { revision: 3 }));
    // The reply proposed revision 2 before the feed brought it.
    setup([graphTool(2)], { runs: [graphRun(graphView())], get });
    expect(screen.getByTestId('graph-plan-card').dataset.revision).toBe('1');
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    await waitFor(() => expect(screen.getByTestId('graph-plan-card').dataset.revision).toBe('2'));
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('renders the save card of a preset draft, saves the draft it shows, and stays saved once the agent drafted it again', async () => {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => new Response(JSON.stringify({ run: graphRun(graphView()) })));
    vi.stubGlobal('fetch', fetchMock);
    const presetDraft: NonNullable<MultiModelGraphView['presetDraft']> = {
      revision: 1, status: 'proposed', name: 'review-loop', title: 'Review loop', whenToUse: 'A design needs a review',
      args: [{ name: 'task', hint: 'the design', required: true }],
      slots: [{ key: 'author', label: 'Author', runtimeId: 'claude', runtimeLabel: 'Claude Code', modelLabel: 'Opus 5.5' }],
    };
    const draftTool = tool({ id: 'call-draft', output: mcp({ status: 'preset_proposed', runId: 'wfr_1', draftRevision: 1, next: 'End your turn.' }) });
    const { push } = setup([draftTool], { runs: [graphRun(graphView({ phase: 'completed', startedAt: 3_000, presetDraft }))] });
    const card = screen.getByTestId('preset-save-card');
    expect(card.dataset.state).toBe('proposed');
    fireEvent.click(within(card).getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(fetchMock.mock.calls.map(([url, init]) => [String(url).replace(/^.*\/api/, ''), JSON.parse(init.body as string)]))
      .toEqual([['/multi-model-runs/wfr_1/preset-draft/confirm', { draftRevision: 1 }]]));
    const saved = { revision: 1, status: 'saved' as const, name: 'review-loop', title: 'Review loop', presetRevision: 1 };
    push(graphRun(graphView({ phase: 'completed', startedAt: 3_000, presetDraft: { ...presetDraft, revision: 2, answered: [saved] } }), { revision: 5 }));
    expect(screen.getByTestId('preset-save-card').dataset.state).toBe('saved');
    expect(screen.getByTestId('preset-save-card').textContent).toContain('Saved as /review-loop (version 1)');
    // A draft the user never answered folds under the newer one.
    push(graphRun(graphView({ phase: 'completed', startedAt: 3_000, presetDraft: { ...presetDraft, revision: 2 } }), { revision: 6 }));
    expect(screen.getByTestId('preset-save-card').dataset.state).toBe('replaced');
  });

  it('renders nothing for a failed, refused or other call', () => {
    const refused = mcp({ status: 'error', code: 'refused', message: 'Not available inside a branch of a multi-model plan.' });
    setup([
      tool({ status: 'failed' }),
      tool({ id: 'c2', output: refused }),
      tool({ id: 'c3', title: 'create_scheduled_job' }),
    ], { runs: [run()] });
    expect(screen.queryByTestId('multi-model-card')).toBeNull();
  });

  it('fetches a run the feed has not brought after a delay, backs off on failures, then offers a Retry', async () => {
    const get = vi.fn(async (): Promise<WorkflowRunDtoV1> => { throw new Error('getWorkflowRun failed: 503'); });
    setup([tool()], { get });
    await act(async () => { vi.advanceTimersByTime(1_400); });
    expect(get).not.toHaveBeenCalled();
    await act(async () => { vi.advanceTimersByTime(200); });
    expect(get).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('multi-model-card-error')).toBeNull();
    // Then 3s, 6s and 12s later.
    for (const [wait, calls] of [[2_900, 1], [200, 2], [6_000, 3], [12_000, 4]] as const) {
      await act(async () => { vi.advanceTimersByTime(wait); });
      expect(get).toHaveBeenCalledTimes(calls);
    }
    await act(async () => { vi.advanceTimersByTime(60_000); });
    expect(get).toHaveBeenCalledTimes(4);
    const error = screen.getByTestId('multi-model-card-error');
    expect(error.textContent).toBe("Multi-model planCouldn't load itRetry");
    get.mockResolvedValueOnce(run());
    await act(async () => { fireEvent.click(within(error).getByRole('button', { name: 'Retry' })); });
    expect(get).toHaveBeenCalledTimes(5);
    expect(screen.queryByTestId('multi-model-card-error')).toBeNull();
    expect(screen.getByTestId('multi-model-card').getAttribute('data-phase')).toBe('running');
  });

  it('stops retrying once the feed brings the run', async () => {
    const get = vi.fn(async (): Promise<WorkflowRunDtoV1> => { throw new Error('offline'); });
    const { push } = setup([tool()], { get, runs: [] });
    await act(async () => { vi.advanceTimersByTime(1_600); });
    expect(get).toHaveBeenCalledTimes(1);
    push(run());
    await act(async () => { vi.advanceTimersByTime(30_000); });
    expect(get).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('multi-model-card')).toBeTruthy();
  });

  // Every tool event replaces the reply's tool calls; the run's identity stays.
  it('keeps waiting out the delay through later tool calls of the same reply', async () => {
    const get = vi.fn(async () => run());
    const { setTools } = setup([tool()], { get });
    await act(async () => { vi.advanceTimersByTime(1_000); });
    setTools([tool(), tool({ id: 'c2', title: 'create_scheduled_job', output: 'ok' })]);
    await act(async () => { vi.advanceTimersByTime(600); });
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('fetches a trimmed run whole, once per trimmed revision', async () => {
    const get = vi.fn(async () => run({ revision: 2 }));
    const { push } = setup([tool()], { runs: [run({ partial: true })], get });
    await act(async () => {});
    expect(get).toHaveBeenCalledTimes(1);
    push(run({ revision: 2, partial: true }));
    await act(async () => {});
    expect(get).toHaveBeenCalledTimes(1);
    push(run({ revision: 3, partial: true }));
    await act(async () => {});
    expect(get).toHaveBeenCalledTimes(2);
  });

  it('opens the Background work drawer on a row\'s step', () => {
    const opened: OpenBackgroundWorkDetail[] = [];
    const stop = onOpenBackgroundWork((detail) => opened.push(detail));
    try {
      setup([tool()], { runs: [run()] });
      fireEvent.click(screen.getByTestId('mm-row'));
      expect(opened).toEqual([{ nodeId: 'caller', focus: { kind: 'workflow', runKey: JSON.stringify(['local', 'wfr_1']), threadKey: 't1', step: 0 } }]);
    } finally {
      stop();
    }
  });

  it('passes read-only to the card', () => {
    setup([tool()], { runs: [run()], readOnly: true });
    const card = screen.getByTestId('multi-model-card');
    expect(within(card).queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(within(card).getByTestId('mm-row').textContent).toContain('boom');
  });

  it('offers the row controls when not read-only', () => {
    setup([tool()], { runs: [run()] });
    expect(within(screen.getByTestId('multi-model-card')).getByRole('button', { name: 'Retry' })).toBeTruthy();
  });
});
