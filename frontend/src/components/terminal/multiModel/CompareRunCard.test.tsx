import { useEffect } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReadyModelsDto, WorkflowRunDtoV1 } from 'michi-shared';
import {
  WorkflowDomainProvider,
  useOptionalWorkflowDomain,
  useWorkflowRun,
  workflowRunKey,
  type WorkflowDomainApi,
  type WorkflowDomainContextValue,
  type WorkflowScriptApi,
} from '../../../state/workflowDomain';
import { backendApiBase } from '../../../config/backendConnections';
import { CompareRunCard } from './CompareRunCard';
import { COMPARE_NOW, COMPARE_ROLES, COMPARE_RUN_ID, compareNode, comparePlan, compareRoles, compareRun, startedCompareRun } from './compareRunTestData';

const IDENTITY = { backendConnectionId: 'local', id: COMPARE_RUN_ID };
const ROUTES = `${backendApiBase('local')}/workflow-scripts/${COMPARE_RUN_ID}`;

const READY: ReadyModelsDto = {
  version: 1,
  runtimes: [
    { runtimeId: 'codex', label: 'Codex', defaultModelId: 'sol', defaultProviderId: null, models: [{ modelId: 'sol', label: 'GPT-6.1 Sol' }] },
    { runtimeId: 'kiro', label: 'Kiro', defaultModelId: 'fable', defaultProviderId: null, models: [{ modelId: 'fable', label: 'Fable 5.1' }] },
    { runtimeId: 'claude', label: 'Claude Code', defaultModelId: 'opus', defaultProviderId: null, models: [{ modelId: 'opus', label: 'Opus 5.5' }, { modelId: 'sonnet', label: 'Sonnet 5' }] },
  ],
};

let fetchMock: ReturnType<typeof vi.fn>;
/** The run every command answers with; the same revision as the card's, so the card stays as it is. */
let answer: WorkflowRunDtoV1;
const postCalls = () => fetchMock.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === 'POST');
const posts = () => postCalls().map(([url]) => url as string);
/** Each command the card sent: its route and its JSON body. */
const sent = () => postCalls().map(([url, init]) => [url as string, JSON.parse(String((init as RequestInit).body))]);

const held: { domain: WorkflowDomainContextValue | null } = { domain: null };

/** The card of the run the domain holds, as the receipts connect it. */
function Connected({ readOnly }: { readOnly?: boolean }) {
  const domain = useOptionalWorkflowDomain();
  held.domain = domain;
  useEffect(() => { void domain?.load(IDENTITY); }, [domain]);
  const { resource, pending, error } = useWorkflowRun(workflowRunKey(IDENTITY));
  return resource ? <CompareRunCard run={resource.value} identity={IDENTITY} pending={pending} error={error} readOnly={readOnly} /> : null;
}

function setup(value: WorkflowRunDtoV1, opts: { readOnly?: boolean } = {}) {
  answer = value;
  const api: WorkflowDomainApi & Record<'act' | 'get', ReturnType<typeof vi.fn>> = {
    get: vi.fn(async () => value), act: vi.fn(async () => value), answer: vi.fn(async () => value), subscribe: vi.fn(() => () => {}),
  };
  const scriptApi = {
    start: vi.fn(async () => value), edit: vi.fn(async () => value), cancel: vi.fn(async () => value),
    changes: vi.fn(), wait: vi.fn(), save: vi.fn(), trust: vi.fn(), revoke: vi.fn(),
  } as unknown as WorkflowScriptApi & Record<keyof WorkflowScriptApi, ReturnType<typeof vi.fn>>;
  render(<WorkflowDomainProvider api={api} scriptApi={scriptApi}><Connected readOnly={opts.readOnly} /></WorkflowDomainProvider>);
  return { api, scriptApi };
}

/** The backend's next copy of the run, read as the feed would deliver it (unparsed: the contract's fields stay). */
async function deliver(api: { get: ReturnType<typeof vi.fn> }, next: WorkflowRunDtoV1) {
  api.get.mockResolvedValue(next);
  await act(async () => { await held.domain!.load(IDENTITY); });
}

const card = () => screen.findByTestId('multi-model-card');
const who = (rows: HTMLElement[]) => rows.map((row) => row.querySelector('.who')?.textContent);
const planRow = (plan: HTMLElement, key: string) => within(plan).getAllByTestId('mm-plan-row').find((row) => row.getAttribute('data-key') === key)!;
const progressRow = (progress: HTMLElement, key: string) => within(progress).getAllByTestId('mm-row').find((row) => row.getAttribute('data-key') === key)!;
/** Each row's controls of `names`, by row. */
const controlsByRow = (rows: HTMLElement[], names: readonly string[]) => rows.map((row) => [
  row.getAttribute('data-key'),
  names.filter((name) => within(row).queryByRole('button', { name }) !== null),
]);

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true, now: COMPARE_NOW });
  fetchMock = vi.fn(async (url: string) => new Response(JSON.stringify(url.includes('/ready-models') ? READY : { run: answer })));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  held.domain = null;
});

describe('CompareRunCard: the plan', () => {
  it('lists a row per branch with its context tag, Replace and Remove, a Synthesis row with only Replace, and Add model', async () => {
    setup(compareRun());
    const plan = await card();
    expect(plan.getAttribute('data-phase')).toBe('proposed');
    expect(plan.getAttribute('aria-label')).toContain('Multi-model plan');
    expect(plan.querySelector('.run-chip')?.textContent).toBe('Needs you');
    const rows = within(plan).getAllByTestId('mm-plan-row');
    expect(rows.map((row) => row.getAttribute('data-key'))).toEqual(['t1', 't2', 't3', 'synth']);
    expect(who(rows.slice(0, 3))).toEqual(['Codex GPT-6.1 Sol', 'Kiro Fable 5.1', 'Pi Gemini 4 Argon']);
    // A branch: its context tag (fresh unless the plan says fork) with its explanation as its title, and Replace and Remove on hover.
    for (const row of rows.slice(0, 3)) {
      expect(within(row).getByRole('button', { name: 'Fresh' }).getAttribute('title')).toBe('Fresh: only the prompt the agent wrote');
      expect([...row.querySelectorAll('.t-reveal')].map((button) => button.getAttribute('aria-label')))
        .toEqual([`Replace ${who([row])[0]!.replace(' ', ' · ')}`, `Remove ${who([row])[0]!.replace(' ', ' · ')}`]);
    }
    // The Synthesis row sits where the flow line's Synthesis would be, under its own label: a model swap, nothing else.
    const synthesis = rows[3];
    expect(plan.querySelector('.mm-flow')).toBeNull();
    expect(synthesis.closest('.mm-plan-synth')?.querySelector('.mm-sublabel')?.textContent).toBe('Synthesisafter reading every answer');
    expect(who([synthesis])).toEqual(['Claude Code Opus 5.5']);
    expect([...synthesis.querySelectorAll('button')].map((button) => button.getAttribute('aria-label'))).toEqual(['Replace Claude Code · Opus 5.5']);
    expect((within(plan).getByRole('button', { name: '＋ Add model' }) as HTMLButtonElement).disabled).toBe(false);
    expect(plan.textContent).not.toContain('Review');
    expect(plan.textContent).not.toContain('Asks you before leaving the plan');
    expect(within(plan).getByRole('button', { name: 'Start 3 branches' })).toBeTruthy();
    expect(within(plan).getByRole('button', { name: 'Cancel' })).toBeTruthy();
  });

  it('tags each branch with the context its role says; the synthesis has no tag', async () => {
    setup(compareRun({ scriptPlan: comparePlan({ roles: compareRoles({ t1: 'fork', t2: 'fresh', synth: 'fork' }) }) }));
    const plan = await card();
    expect(within(planRow(plan, 't1')).getByRole('button', { name: 'With context' }).getAttribute('title')).toBe("With context: inherits this conversation's history");
    expect(within(planRow(plan, 't2')).getByRole('button', { name: 'Fresh' })).toBeTruthy();
    expect(within(planRow(plan, 't3')).getByRole('button', { name: 'Fresh' })).toBeTruthy();
    expect(planRow(plan, 'synth').querySelector('.ctxq')).toBeNull();
  });

  it('a click on the tag switches the branch\'s context over the revision shown, then explains the new one', async () => {
    const { api } = setup(compareRun({ scriptPlan: comparePlan({ planRevision: 2 }) }));
    const plan = await card();
    fireEvent.click(within(planRow(plan, 't2')).getByRole('button', { name: 'Fresh' }));
    await waitFor(() => expect(sent()).toEqual([[`${ROUTES}/compare/edit`, { expectedRevision: 2, op: 'context', key: 't2', context: 'fork' }]]));
    await deliver(api, compareRun({ revision: 4, scriptPlan: comparePlan({ planRevision: 3, roles: compareRoles({ t2: 'fork' }) }) }));
    const row = planRow(plan, 't2');
    const tag = within(row).getByRole('button', { name: 'With context' });
    expect(tag.getAttribute('aria-expanded')).toBe('true');
    expect(row.querySelector('.ctxx')?.textContent).toBe("With context: inherits this conversation's history");
    // Back to fresh, over the plan's new revision.
    fireEvent.click(tag);
    await waitFor(() => expect(sent().at(-1)).toEqual([`${ROUTES}/compare/edit`, { expectedRevision: 3, op: 'context', key: 't2', context: 'fresh' }]));
  });

  it('removes a branch as the plan\'s edit; the only branch left has no Remove', async () => {
    const { api } = setup(compareRun());
    const plan = await card();
    fireEvent.click(within(plan).getByRole('button', { name: 'Remove Kiro · Fable 5.1' }));
    await waitFor(() => expect(sent()).toEqual([[`${ROUTES}/compare/edit`, { expectedRevision: 1, op: 'remove', key: 't2' }]]));
    // The removed branch leaves the plan: no struck row, no Undo.
    await deliver(api, compareRun({ revision: 4, scriptPlan: comparePlan({ planRevision: 2, roles: COMPARE_ROLES.filter((role) => role.key !== 't2') }) }));
    expect(within(plan).getAllByTestId('mm-plan-row').map((row) => row.getAttribute('data-key'))).toEqual(['t1', 't3', 'synth']);
    expect(within(plan).queryByRole('button', { name: /^Undo/ })).toBeNull();
    expect(within(plan).getByRole('button', { name: 'Start 2 branches' })).toBeTruthy();
    await deliver(api, compareRun({ revision: 5, scriptPlan: comparePlan({ planRevision: 3, roles: COMPARE_ROLES.filter((role) => role.key === 't1' || role.key === 'synth') }) }));
    expect(within(plan).queryByRole('button', { name: /^Remove/ })).toBeNull();
    expect(within(planRow(plan, 't1')).getByRole('button', { name: 'Replace Codex · GPT-6.1 Sol' })).toBeTruthy();
  });

  it('adds a model no other branch uses as the plan\'s edit; the synthesis\'s model is free for it', async () => {
    setup(compareRun());
    fireEvent.click(within(await card()).getByRole('button', { name: '＋ Add model' }));
    const picker = await screen.findByRole('dialog', { name: 'Add a model · ready models only' });
    await waitFor(() => expect(within(picker).getByRole('button', { name: /GPT-6\.1 Sol/ })).toBeTruthy());
    expect((within(picker).getByRole('button', { name: /GPT-6\.1 Sol/ }) as HTMLButtonElement).disabled).toBe(true);
    expect((within(picker).getByRole('button', { name: /Fable 5\.1/ }) as HTMLButtonElement).disabled).toBe(true);
    expect((within(picker).getByRole('button', { name: /Opus 5\.5/ }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(within(picker).getByRole('button', { name: /Sonnet 5/ }));
    await waitFor(() => expect(sent()).toEqual([[`${ROUTES}/compare/edit`, { expectedRevision: 1, op: 'add', pick: { runtimeId: 'claude', providerId: null, modelId: 'sonnet' } }]]));
  });

  it('holds Add model at five branches', async () => {
    const five = ['t1', 't2', 't3', 't4', 't5'].map((key, index) => ({ ...COMPARE_ROLES[0], key, modelId: `m${index}`, modelLabel: `Model ${index}` }));
    setup(compareRun({ scriptPlan: comparePlan({ roles: [...five, COMPARE_ROLES[3]] }) }));
    const plan = await card();
    expect((within(plan).getByRole('button', { name: '＋ Add model' }) as HTMLButtonElement).disabled).toBe(true);
    expect(within(plan).getByRole('button', { name: 'Start 5 branches' })).toBeTruthy();
  });

  it('swaps the Synthesis model before Start as the plan\'s replace, a branch\'s model free for it', async () => {
    const { scriptApi } = setup(compareRun());
    fireEvent.click(within(await card()).getByRole('button', { name: 'Replace Claude Code · Opus 5.5' }));
    const picker = await screen.findByRole('dialog', { name: 'Replace Claude Code · Opus 5.5 · ready models only' });
    await waitFor(() => expect(within(picker).getByRole('button', { name: /GPT-6\.1 Sol/ })).toBeTruthy());
    expect((within(picker).getByRole('button', { name: /GPT-6\.1 Sol/ }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(within(picker).getByRole('button', { name: /Sonnet 5/ }));
    await waitFor(() => expect(sent()).toEqual([[`${ROUTES}/compare/edit`, { expectedRevision: 1, op: 'replace', key: 'synth', pick: { runtimeId: 'claude', providerId: null, modelId: 'sonnet' } }]]));
    // Not the script's own edit any more.
    expect(scriptApi.edit).not.toHaveBeenCalled();
  });

  it('starts the revision it shows and cancels through the script\'s routes', async () => {
    const { scriptApi } = setup(compareRun({ scriptPlan: comparePlan({ planRevision: 2 }) }));
    fireEvent.click(within(await card()).getByRole('button', { name: 'Start 3 branches' }));
    await waitFor(() => expect(scriptApi.start).toHaveBeenCalledWith('local', COMPARE_RUN_ID, 2));
    fireEvent.click(within(await card()).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(scriptApi.cancel).toHaveBeenCalledWith('local', COMPARE_RUN_ID));
  });

  it('holds Start while a model cannot run now', async () => {
    const roles = comparePlan().roles.map((role) => (role.key === 'synth' ? { ...role, unavailable: true as const } : role));
    setup(compareRun({ scriptPlan: comparePlan({ roles }) }));
    const plan = await card();
    expect((within(plan).getByRole('button', { name: 'Start 3 branches' }) as HTMLButtonElement).disabled).toBe(true);
    expect(within(plan).getByRole('status').textContent).toBe("Opus 5.5 can't run now. Pick another model to start.");
  });

  it('read-only: no plan controls; the context tag only explains itself', async () => {
    setup(compareRun({ scriptPlan: comparePlan({ roles: compareRoles({ t1: 'fork' }) }) }), { readOnly: true });
    const plan = await card();
    for (const name of [/^Start/, /^Replace/, /^Remove/, 'Cancel', '＋ Add model']) expect(within(plan).queryByRole('button', { name }), String(name)).toBeNull();
    const row = planRow(plan, 't1');
    fireEvent.click(within(row).getByRole('button', { name: 'With context' }));
    expect(row.querySelector('.ctxx')?.textContent).toBe("With context: inherits this conversation's history");
    expect(posts()).toEqual([]);
  });
});

describe('CompareRunCard: progress', () => {
  const CONTROLS = ['Stop', 'Retry', 'Replace model'] as const;

  it('shows each branch\'s status, a Synthesis row, the approval on its row; Stop on the branch in flight, Retry on the failed one, Replace model on the ended ones', async () => {
    setup(startedCompareRun());
    const progress = await card();
    expect(progress.getAttribute('data-phase')).toBe('running');
    expect([...progress.querySelectorAll('.mm-stepper > .mm-seg .name')].map((name) => name.textContent)).toEqual(['Answer', 'Synthesis']);
    const rows = within(progress).getAllByTestId('mm-row');
    const branches = rows.filter((row) => row.getAttribute('data-key') !== 'synth');
    expect(branches.map((row) => [row.getAttribute('data-key'), row.querySelector('.st')?.textContent?.trim()])).toEqual([
      ['t1', 'Answered'], ['t2', 'Failed'], ['t3', 'Needs you'],
    ]);
    expect(branches[0].textContent).toContain('Idle batching: dedupe and save tokens.');
    expect(within(branches[2]).getByRole('button', { name: 'Allow once' })).toBeTruthy();
    const synthesis = rows.filter((row) => row.getAttribute('data-key') === 'synth');
    expect(synthesis).toHaveLength(1);
    expect(synthesis[0].querySelector('.who')?.textContent).toBe('Claude Code Opus 5.5');
    expect(synthesis[0].querySelector('.st')?.textContent?.trim()).toBe('○ Waiting');
    expect(controlsByRow(rows, CONTROLS)).toEqual([
      ['t1', ['Replace model']],
      ['t2', ['Retry', 'Replace model']],
      ['t3', ['Stop']],
      ['synth', []],
    ]);
    // The waiting branch's Stop sits in its approval's note; the failed one's controls follow its error.
    expect(within(branches[2].querySelector<HTMLElement>('.apl .note')!).getByRole('button', { name: 'Stop' })).toBeTruthy();
    expect(branches[1].querySelector('.line.err')?.textContent).toBe('Kiro exited (code 1) · Retry · Replace model');
    expect(within(progress).queryByRole('button', { name: 'Retry failed' })).toBeNull();
    expect(progress.textContent).not.toContain('Review');
    // A plan that does not say its permission shows none.
    expect(progress.querySelector('.mm-foot__meta')?.textContent).not.toContain('Ask');
  });

  it('offers Stop while a branch\'s step is queued, running (with or without a line) or waiting, never before it has a step', async () => {
    const base = startedCompareRun({ approvals: [] });
    const nodes = [
      ...base.nodes.slice(0, 2),
      compareNode('t1', { parentId: 'phase:1', status: 'queued', phaseIndex: 1 }),
      compareNode('t2', { parentId: 'phase:1', status: 'running', phaseIndex: 1, startedAt: COMPARE_NOW - 10_000, statusMessage: 'Reading the extraction code' }),
      compareNode('t3', { parentId: 'phase:1', status: 'running', phaseIndex: 1, startedAt: COMPARE_NOW - 10_000, needsInput: true }),
    ];
    const { api } = setup({ ...base, nodes });
    const progress = await card();
    const rows = within(progress).getAllByTestId('mm-row');
    expect(rows.map((row) => [row.getAttribute('data-key'), row.querySelector('.st')?.textContent?.trim()])).toEqual([
      ['t1', '○ Queued'], ['t2', 'Answering'], ['t3', 'Needs you'], ['synth', '○ Waiting'],
    ]);
    expect(controlsByRow(rows, CONTROLS)).toEqual([['t1', ['Stop']], ['t2', ['Stop']], ['t3', ['Stop']], ['synth', []]]);
    // What the running branch does stays on its line, with its Stop after it.
    expect(progressRow(progress, 't2').querySelector('.line.now.acts')?.textContent).toBe('❯ Reading the extraction code·Stop');
    expect(progressRow(progress, 't3').querySelector('.line.wait')?.textContent).toBe('Waiting for your answer in the branch · Stop');
    // A branch the run has not reached yet is queued with no step to stop.
    await deliver(api, { ...base, revision: 9, nodes: nodes.filter((node) => node.agentName !== 't3') });
    const unstarted = progressRow(progress, 't3');
    expect(unstarted.querySelector('.st')?.textContent?.trim()).toBe('○ Queued');
    expect(controlsByRow([unstarted], CONTROLS)).toEqual([['t3', []]]);
  });

  it('Stop posts the step\'s effect key to the step stop route', async () => {
    setup(startedCompareRun());
    await act(async () => { fireEvent.click(within(progressRow(await card(), 't3')).getByRole('button', { name: 'Stop' })); });
    await waitFor(() => expect(sent()).toEqual([[`${ROUTES}/steps/say%7Ct3%7C0123456789abcdef01234567%7C0/stop`, {}]]));
  });

  it('Replace model after Start sends the branch and the pick to the compare\'s replace; other branches\' models are not offered', async () => {
    setup(startedCompareRun());
    fireEvent.click(within(progressRow(await card(), 't1')).getByRole('button', { name: 'Replace model' }));
    const picker = await screen.findByRole('dialog', { name: 'Replace Codex · GPT-6.1 Sol · ready models only' });
    await waitFor(() => expect(within(picker).getByRole('button', { name: /Fable 5\.1/ })).toBeTruthy());
    expect((within(picker).getByRole('button', { name: /Fable 5\.1/ }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(picker).getByRole('button', { name: /Sonnet 5/ }));
    await waitFor(() => expect(sent()).toEqual([[`${ROUTES}/compare/replace`, { key: 't1', pick: { runtimeId: 'claude', providerId: null, modelId: 'sonnet' } }]]));
  });

  it('shows a branch stopped while the run goes on as Stopped, with Replace model and no Retry', async () => {
    const base = startedCompareRun({ approvals: [] });
    const nodes = base.nodes.map((node) => (node.agentName === 't3' ? { ...node, status: 'cancelled' as const, endedAt: COMPARE_NOW - 1_000, statusMessage: undefined } : node));
    setup({ ...base, nodes });
    const progress = await card();
    const stopped = progressRow(progress, 't3');
    expect(stopped.querySelector('.st')?.className).toBe('st stop');
    expect(stopped.querySelector('.st')?.textContent?.trim()).toBe('Stopped');
    expect(controlsByRow([stopped], CONTROLS)).toEqual([['t3', ['Replace model']]]);
    // A run with nothing left in flight has no Stop.
    expect(within(progress).queryByRole('button', { name: 'Stop all' })).toBeNull();
  });

  it('Retry posts the failed step\'s effect key to the step retry route', async () => {
    setup(startedCompareRun());
    const failed = progressRow(await card(), 't2');
    await act(async () => { fireEvent.click(within(failed).getByRole('button', { name: 'Retry' })); });
    await waitFor(() => expect(posts()).toEqual([`${ROUTES}/steps/say%7Ct2%7C0123456789abcdef01234567%7C0/retry`]));
  });

  it('Stop all stops the run through its stop action', async () => {
    const { api } = setup(startedCompareRun());
    fireEvent.click(within(await card()).getByRole('button', { name: 'Stop all' }));
    await waitFor(() => expect(api.act).toHaveBeenCalledWith('local', COMPARE_RUN_ID, 'stop'));
  });

  it.each([
    [{ mode: 'trust' as const }, '· Trust'],
    [{ mode: 'yolo' as const }, '· YOLO'],
    [{ mode: 'ask' as const }, '· Ask'],
    [{ mode: 'ask' as const, approveForMe: true }, '· Ask · Approve for me'],
  ])('names the permission %o the plan\'s branches run under in the footer', async (permission, text) => {
    setup(startedCompareRun({ scriptPlan: comparePlan({ phase: 'started', script: undefined, permission }) }));
    const meta = (await card()).querySelector('.mm-foot__meta')!;
    const line = [...meta.querySelectorAll(':scope > span[title]')];
    expect(line.map((part) => [part.textContent, part.getAttribute('title')])).toEqual([[text, 'Same permissions as this chat']]);
  });

  it('read-only: the rows and the approvals, no Stop, Retry or Replace model', async () => {
    setup(startedCompareRun(), { readOnly: true });
    const progress = await card();
    expect(controlsByRow(within(progress).getAllByTestId('mm-row'), CONTROLS)).toEqual([['t1', []], ['t2', []], ['t3', []], ['synth', []]]);
    expect(within(progress).queryByRole('button', { name: 'Stop all' })).toBeNull();
    expect(within(progressRow(progress, 't3')).getByRole('button', { name: 'Allow once' })).toBeTruthy();
  });

  it('once every branch has ended, each column keeps its row\'s Retry and Replace model', async () => {
    const base = startedCompareRun({ approvals: [] });
    const nodes = base.nodes.map((node) => (node.agentName === 't3' ? { ...node, status: 'completed' as const, endedAt: COMPARE_NOW - 20_000, result: 'Batch when idle.' } : node));
    // The synthesis is written though Kiro failed: the answers sit side by side.
    setup({ ...base, nodes: [...nodes, compareNode('synth', { status: 'running', startedAt: COMPARE_NOW - 10_000 })] });
    const progress = await card();
    expect(progress.querySelector('[data-open]')).toBeNull();
    const columns = within(progress).getAllByTestId('mm-col');
    expect(controlsByRow(columns, CONTROLS)).toEqual([['t1', ['Replace model']], ['t2', ['Retry', 'Replace model']], ['t3', ['Replace model']]]);
    expect(columns[1].querySelector('.mm-col__fix')?.textContent).toBe('Retry · Replace model');
    await act(async () => { fireEvent.click(within(columns[1]).getByRole('button', { name: 'Retry' })); });
    await waitFor(() => expect(posts()).toEqual([`${ROUTES}/steps/say%7Ct2%7C0123456789abcdef01234567%7C0/retry`]));
    // Replace model hangs its picker under the column and sends the compare's replace.
    fireEvent.click(within(columns[0]).getByRole('button', { name: 'Replace model' }));
    const picker = await screen.findByRole('dialog', { name: 'Replace Codex · GPT-6.1 Sol · ready models only' });
    await waitFor(() => expect(within(picker).getByRole('button', { name: /Sonnet 5/ })).toBeTruthy());
    fireEvent.click(within(picker).getByRole('button', { name: /Sonnet 5/ }));
    await waitFor(() => expect(sent().at(-1)).toEqual([`${ROUTES}/compare/replace`, { key: 't1', pick: { runtimeId: 'claude', providerId: null, modelId: 'sonnet' } }]));
  });

  it('marks the synthesis written without showing its text', async () => {
    const base = startedCompareRun({ approvals: [], status: 'completed', endedAt: COMPARE_NOW });
    const nodes = base.nodes.map((node) => (node.agentName === 't2' || node.agentName === 't3' ? { ...node, status: 'completed' as const, error: undefined } : node));
    setup({ ...base, nodes: [...nodes, compareNode('synth', { status: 'completed', startedAt: COMPARE_NOW - 10_000, endedAt: COMPARE_NOW, result: 'The whole synthesis.' })] });
    const done = await card();
    expect(done.getAttribute('data-phase')).toBe('completed');
    // No step is open: a column per branch, three across where three fit, and the Synthesis row below them.
    expect(done.querySelector('[data-open]')).toBeNull();
    const columns = within(done).getAllByTestId('mm-col');
    expect(columns.map((column) => column.getAttribute('data-key'))).toEqual(['t1', 't2', 't3']);
    expect((done.querySelector('.mm-cols__grid') as HTMLElement).style.getPropertyValue('--cb-at3')).toBe('3');
    // Nothing to open here (the drawer's own item has no drawer to open): the columns hold no button that opens it.
    expect(columns.map((column) => column.querySelector('.mm-col__open')?.tagName)).toEqual(['DIV', 'DIV', 'DIV']);
    // Each column keeps what its row offers once the branch has ended.
    expect(controlsByRow(columns, CONTROLS)).toEqual([['t1', ['Replace model']], ['t2', ['Replace model']], ['t3', ['Replace model']]]);
    expect(within(done).getAllByTestId('mm-row').map((row) => row.getAttribute('data-key'))).toEqual(['synth']);
    const synthesis = progressRow(done, 'synth');
    expect(synthesis.querySelector('.st')?.textContent?.trim()).toBe('Written');
    expect(done.textContent).not.toContain('The whole synthesis.');
    expect(within(done).queryByRole('button', { name: 'Retry' })).toBeNull();
  });
});
