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
function Connected({ readOnly, inDrawer }: { readOnly?: boolean; inDrawer?: boolean }) {
  const domain = useOptionalWorkflowDomain();
  held.domain = domain;
  useEffect(() => { void domain?.load(IDENTITY); }, [domain]);
  const { resource, pending, error } = useWorkflowRun(workflowRunKey(IDENTITY));
  return resource ? <CompareRunCard run={resource.value} identity={IDENTITY} pending={pending} error={error} readOnly={readOnly} inDrawer={inDrawer} /> : null;
}

function setup(value: WorkflowRunDtoV1, opts: { readOnly?: boolean; inDrawer?: boolean } = {}) {
  answer = value;
  const api: WorkflowDomainApi & Record<'act' | 'get', ReturnType<typeof vi.fn>> = {
    get: vi.fn(async () => value), act: vi.fn(async () => value), answer: vi.fn(async () => value), subscribe: vi.fn(() => () => {}),
  };
  const scriptApi = {
    start: vi.fn(async () => value), edit: vi.fn(async () => value), cancel: vi.fn(async () => value),
    changes: vi.fn(), wait: vi.fn(), save: vi.fn(), trust: vi.fn(), revoke: vi.fn(),
  } as unknown as WorkflowScriptApi & Record<keyof WorkflowScriptApi, ReturnType<typeof vi.fn>>;
  render(<WorkflowDomainProvider api={api} scriptApi={scriptApi}><Connected {...opts} /></WorkflowDomainProvider>);
  return { api, scriptApi };
}

/** The backend's next copy of the run, read as the feed would deliver it (unparsed: the contract's fields stay). */
async function deliver(api: { get: ReturnType<typeof vi.fn> }, next: WorkflowRunDtoV1) {
  api.get.mockResolvedValue(next);
  await act(async () => { await held.domain!.load(IDENTITY); });
}

const card = () => screen.findByTestId('multi-model-card');
const who = (rows: HTMLElement[]) => rows.map((row) => `${row.querySelector('.seat__title')?.textContent} ${row.querySelector('.seat__sub')?.textContent}`);
/** The end of a seat's tile: the controls beside its button. */
const foot = (root: HTMLElement, key: string) => root.querySelector<HTMLElement>(`[data-testid="mm-seat-foot"][data-key="${key}"]`)!;
const says = (seat: HTMLElement) => seat.querySelector('.seat__second')?.textContent ?? null;
/** What a seat opens to, opened. */
function opened(seat: HTMLElement): HTMLElement {
  if (seat.getAttribute('aria-expanded') !== 'true') fireEvent.click(seat);
  return document.getElementById(seat.getAttribute('aria-controls')!)!;
}
const planRow = (plan: HTMLElement, key: string) => within(plan).getAllByTestId('mm-plan-row').find((row) => row.getAttribute('data-key') === key)!;
const progressRow = (progress: HTMLElement, key: string) => within(progress).getAllByTestId('mm-row').find((row) => row.getAttribute('data-key') === key)!;
/** Each seat's controls of `names` in the chat, on it and in what it opens to. */
const controlsBySeat = (root: HTMLElement, seats: HTMLElement[], names: readonly string[]) => seats.map((seat) => {
  const key = seat.getAttribute('data-key')!;
  const inside = seat.tagName === 'BUTTON' ? opened(seat) : null;
  return [key, names.filter((name) => within(foot(root, key)).queryByRole('button', { name })), names.filter((name) => inside && within(inside).queryByRole('button', { name }))];
});
/** Each row's controls of `names` in the drawer, by row. */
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
  it('gives each branch a seat that picks its model, with its context tag and Remove, the Synthesis one that only picks, and Add model', async () => {
    setup(compareRun());
    const plan = await card();
    expect(plan.getAttribute('data-phase')).toBe('proposed');
    expect(plan.getAttribute('aria-label')).toBe('Multi-model plan Memory extraction timing, needs you');
    expect(plan.querySelector('.mm-head-mark')?.getAttribute('data-mark')).toBe('waiting');
    const rows = within(plan).getAllByTestId('mm-plan-row');
    expect(rows.map((row) => row.getAttribute('data-key'))).toEqual(['t1', 't2', 't3', 'synth']);
    expect(who(rows)).toEqual(['Codex GPT-6.1 Sol', 'Kiro Fable 5.1', 'Pi Gemini 4 Argon', 'Synthesis Claude Code · Opus 5.5']);
    expect(rows.map((row) => [row.tagName, row.getAttribute('aria-label')])).toEqual([
      ['BUTTON', 'Replace Codex · GPT-6.1 Sol'], ['BUTTON', 'Replace Kiro · Fable 5.1'], ['BUTTON', 'Replace Pi · Gemini 4 Argon'], ['BUTTON', 'Replace Claude Code · Opus 5.5'],
    ]);
    // A branch: its context tag (fresh unless the plan says fork) with its explanation as its title, and Remove.
    for (const row of rows.slice(0, 3)) {
      const end = foot(plan, row.getAttribute('data-key')!);
      expect(within(end).getByRole('button', { name: 'Fresh' }).getAttribute('title')).toBe('Fresh: only the prompt the agent wrote');
      expect(within(end).getAllByRole('button').map((button) => button.getAttribute('aria-label') ?? button.textContent)).toEqual(['Fresh', row.getAttribute('aria-label')!.replace('Replace', 'Remove')]);
    }
    // The Synthesis: a model swap, nothing else, in a place of its own under the branches.
    expect(plan.querySelector('.mm-flow')).toBeNull();
    expect(rows[3].closest('.mm-synthesis')).not.toBeNull();
    expect(within(foot(plan, 'synth')).queryAllByRole('button')).toEqual([]);
    expect((within(plan).getByRole('button', { name: '＋ Add model' }) as HTMLButtonElement).disabled).toBe(false);
    expect(plan.textContent).not.toContain('Review');
    expect(plan.textContent).not.toContain('Asks you before leaving the plan');
    expect(within(plan).getByRole('button', { name: 'Start 3 branches' })).toBeTruthy();
    expect(within(plan).getByRole('button', { name: 'Cancel' })).toBeTruthy();
  });

  it('tags each branch with the context its role says; the synthesis has no tag', async () => {
    setup(compareRun({ scriptPlan: comparePlan({ roles: compareRoles({ t1: 'fork', t2: 'fresh', synth: 'fork' }) }) }));
    const plan = await card();
    expect(within(foot(plan, 't1')).getByRole('button', { name: 'With context' }).getAttribute('title')).toBe("With context: inherits this conversation's history");
    expect(within(foot(plan, 't2')).getByRole('button', { name: 'Fresh' })).toBeTruthy();
    expect(within(foot(plan, 't3')).getByRole('button', { name: 'Fresh' })).toBeTruthy();
    expect(within(foot(plan, 'synth')).queryByRole('button')).toBeNull();
  });

  it('a click on the tag switches the branch\'s context over the revision shown, then explains the new one', async () => {
    const { api } = setup(compareRun({ scriptPlan: comparePlan({ planRevision: 2 }) }));
    const plan = await card();
    fireEvent.click(within(foot(plan, 't2')).getByRole('button', { name: 'Fresh' }));
    await waitFor(() => expect(sent()).toEqual([[`${ROUTES}/compare/edit`, { expectedRevision: 2, op: 'context', key: 't2', context: 'fork' }]]));
    await deliver(api, compareRun({ revision: 4, scriptPlan: comparePlan({ planRevision: 3, roles: compareRoles({ t2: 'fork' }) }) }));
    const row = foot(plan, 't2');
    const tag = within(row).getByRole('button', { name: 'With context' });
    expect(tag.getAttribute('aria-expanded')).toBe('true');
    expect(row.querySelector('.mm-explain')?.textContent).toBe("With context: inherits this conversation's history");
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
    expect(planRow(plan, 't1').getAttribute('aria-label')).toBe('Replace Codex · GPT-6.1 Sol');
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
    const row = foot(plan, 't1');
    fireEvent.click(within(row).getByRole('button', { name: 'With context' }));
    expect(row.querySelector('.mm-explain')?.textContent).toBe("With context: inherits this conversation's history");
    expect(posts()).toEqual([]);
  });
});

describe('CompareRunCard: progress', () => {
  const CONTROLS = ['Stop', 'Retry', 'Replace model'] as const;

  it('each seat says its branch\'s status, the approval on its seat; Stop on the branch in flight, Retry on the failed one, Replace model on the ended ones', async () => {
    setup(startedCompareRun());
    const progress = await card();
    expect(progress.getAttribute('data-phase')).toBe('running');
    const rows = within(progress).getAllByTestId('mm-row');
    expect(rows.map((row) => [row.dataset.key, row.dataset.mark, row.querySelector('.sr-only')?.textContent])).toEqual([
      ['t1', 'done', 'Answered: '], ['t2', 'failed', 'Failed: '], ['t3', 'waiting', 'Needs you: '], ['synth', 'pending', 'Waiting: '],
    ]);
    expect(says(rows[0])).toContain('Idle batching: dedupe and save tokens.');
    expect(says(rows[1])).toBe('Kiro exited (code 1)');
    expect(who([rows[3]])).toEqual(['Synthesis Claude Code · Opus 5.5']);
    expect(within(foot(progress, 't3')).getByRole('button', { name: 'Allow once' })).toBeTruthy();
    // On the seat what needs doing now; the rest once it is opened. The waiting branch's Stop sits in its approval's note.
    expect(controlsBySeat(progress, rows, CONTROLS)).toEqual([
      ['t1', [], ['Replace model']], ['t2', ['Retry', 'Replace model'], []], ['t3', ['Stop'], []], ['synth', [], []],
    ]);
    expect(within(foot(progress, 't3').querySelector<HTMLElement>('.apl .note')!).getByRole('button', { name: 'Stop' })).toBeTruthy();
    expect(within(progress).queryByRole('button', { name: 'Retry failed' })).toBeNull();
    expect(progress.textContent).not.toContain('Review');
    // A plan that does not say its permission shows none.
    expect(progress.querySelector('.mm-made')?.textContent).not.toContain('Ask');
  });

  it('offers Stop while a branch\'s step is queued, running or waiting, never before it has a step', async () => {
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
    expect(rows.slice(0, 3).map((row) => [row.dataset.key, row.dataset.mark, says(row)])).toEqual([
      ['t1', 'pending', 'Queued'], ['t2', 'running', 'Reading the extraction code'], ['t3', 'waiting', 'Waiting for you: your answer in the branch'],
    ]);
    expect(controlsBySeat(progress, rows, CONTROLS)).toEqual([['t1', [], ['Stop']], ['t2', [], ['Stop']], ['t3', ['Stop'], []], ['synth', [], []]]);
    // A branch the run has not reached yet is queued with no step to stop.
    await deliver(api, { ...base, revision: 9, nodes: nodes.filter((node) => node.agentName !== 't3') });
    const unstarted = progressRow(progress, 't3');
    expect([unstarted.dataset.mark, says(unstarted)]).toEqual(['pending', 'Queued']);
    expect(controlsBySeat(progress, [unstarted], CONTROLS)).toEqual([['t3', [], []]]);
  });

  it('Stop posts the step\'s effect key to the step stop route', async () => {
    setup(startedCompareRun());
    await act(async () => { fireEvent.click(within(foot(await card(), 't3')).getByRole('button', { name: 'Stop' })); });
    await waitFor(() => expect(sent()).toEqual([[`${ROUTES}/steps/say%7Ct3%7C0123456789abcdef01234567%7C0/stop`, {}]]));
  });

  it('Replace model after Start sends the branch and the pick to the compare\'s replace; other branches\' models are not offered', async () => {
    setup(startedCompareRun());
    fireEvent.click(within(opened(progressRow(await card(), 't1'))).getByRole('button', { name: 'Replace model' }));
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
    expect([stopped.dataset.mark, says(stopped)]).toEqual(['stopped', 'Stopped']);
    expect(controlsBySeat(progress, [stopped], CONTROLS)).toEqual([['t3', ['Replace model'], []]]);
    // A run with nothing left in flight has no Stop.
    expect(within(progress).queryByRole('button', { name: 'Stop all' })).toBeNull();
  });

  it('Retry posts the failed step\'s effect key to the step retry route', async () => {
    setup(startedCompareRun());
    const failed = foot(await card(), 't2');
    await act(async () => { fireEvent.click(within(failed).getByRole('button', { name: 'Retry' })); });
    await waitFor(() => expect(posts()).toEqual([`${ROUTES}/steps/say%7Ct2%7C0123456789abcdef01234567%7C0/retry`]));
  });

  it('Stop all stops the run through its stop action', async () => {
    const { api } = setup(startedCompareRun());
    fireEvent.click(within(await card()).getByRole('button', { name: 'Stop all' }));
    await waitFor(() => expect(api.act).toHaveBeenCalledWith('local', COMPARE_RUN_ID, 'stop'));
  });

  it.each([
    [{ mode: 'trust' as const }, 'Trust'],
    [{ mode: 'yolo' as const }, 'YOLO'],
    [{ mode: 'ask' as const }, 'Ask'],
    [{ mode: 'ask' as const, approveForMe: true }, 'Ask · Approve for me'],
  ])('names the permission %o the plan\'s branches run under in the footer', async (permission, text) => {
    setup(startedCompareRun({ scriptPlan: comparePlan({ phase: 'started', script: undefined, permission }) }));
    const meta = (await card()).querySelector('.mm-made')!;
    const line = [...meta.querySelectorAll(':scope > span[title]')];
    expect(line.map((part) => [part.textContent, part.getAttribute('title')])).toEqual([[text, 'Same permissions as this chat']]);
  });

  it('read-only: the rows and the approvals, no Stop, Retry or Replace model', async () => {
    setup(startedCompareRun(), { readOnly: true });
    const progress = await card();
    expect(controlsBySeat(progress, within(progress).getAllByTestId('mm-row'), CONTROLS)).toEqual([['t1', [], []], ['t2', [], []], ['t3', [], []], ['synth', [], []]]);
    expect(within(progress).queryByRole('button', { name: 'Stop all' })).toBeNull();
    expect(within(foot(progress, 't3')).getByRole('button', { name: 'Allow once' })).toBeTruthy();
  });

  it('once every branch has ended, the failed seat keeps Retry and Replace model, an answered one Replace model where it opens', async () => {
    const base = startedCompareRun({ approvals: [] });
    const nodes = base.nodes.map((node) => (node.agentName === 't3' ? { ...node, status: 'completed' as const, endedAt: COMPARE_NOW - 20_000, result: 'Batch when idle.' } : node));
    // The synthesis is written though Kiro failed: the answers sit side by side.
    setup({ ...base, nodes: [...nodes, compareNode('synth', { status: 'running', startedAt: COMPARE_NOW - 10_000 })] });
    const progress = await card();
    const columns = within(progress).getAllByTestId('mm-col');
    expect(controlsBySeat(progress, columns, CONTROLS)).toEqual([['t1', [], ['Replace model']], ['t2', ['Retry', 'Replace model'], []], ['t3', [], ['Replace model']]]);
    await act(async () => { fireEvent.click(within(foot(progress, 't2')).getByRole('button', { name: 'Retry' })); });
    await waitFor(() => expect(posts()).toEqual([`${ROUTES}/steps/say%7Ct2%7C0123456789abcdef01234567%7C0/retry`]));
    // Replace model hangs its picker under its link and sends the compare's replace.
    fireEvent.click(within(opened(columns[0])).getByRole('button', { name: 'Replace model' }));
    const picker = await screen.findByRole('dialog', { name: 'Replace Codex · GPT-6.1 Sol · ready models only' });
    await waitFor(() => expect(within(picker).getByRole('button', { name: /Sonnet 5/ })).toBeTruthy());
    fireEvent.click(within(picker).getByRole('button', { name: /Sonnet 5/ }));
    await waitFor(() => expect(sent().at(-1)).toEqual([`${ROUTES}/compare/replace`, { key: 't1', pick: { runtimeId: 'claude', providerId: null, modelId: 'sonnet' } }]));
  });

  it('a run paused on its budget says Needs you, not Running, and asks +50% or Stop on the card', async () => {
    const base = startedCompareRun({ approvals: [], status: 'paused', statusDetail: 'Paused: this run used its 16M tokens' });
    const nodes = base.nodes.map((node) => (node.agentName === 't3' ? { ...node, status: 'completed' as const, endedAt: COMPARE_NOW - 20_000, result: 'Batch when idle.' } : node));
    const { api } = setup({
      ...base,
      nodes,
      approvals: [{
        id: 'appr_budget', kind: 'budget', title: 'This run used its 16M tokens', detail: '16.5M of 16M tokens',
        options: [{ optionId: 'extend', name: '+50% and continue', kind: 'allow_once' }, { optionId: 'stop', name: 'Stop', kind: 'reject_once' }],
        requestedAt: COMPARE_NOW,
      }],
    });
    const paused = await card();
    expect(within(paused).getByTestId('mm-chip').textContent).toContain('Needs you');
    expect(within(paused).getByTestId('mm-chip').textContent).not.toContain('Running');
    const ask = within(paused).getByTestId('workflow-approval');
    expect(ask.getAttribute('data-kind')).toBe('budget');
    expect(ask.textContent).toContain('This run used its 16M tokens');
    // Its title says why: the status line does not say it again.
    expect(paused.querySelector('.mm-status')).toBeNull();
    await act(async () => { fireEvent.click(within(ask).getByRole('button', { name: '+50% and continue' })); });
    await waitFor(() => expect(api.answer).toHaveBeenCalledWith('local', COMPARE_RUN_ID, 'appr_budget', 'extend'));
  });

  it('a run the user paused says Paused and why', async () => {
    setup(startedCompareRun({ approvals: [], status: 'paused', statusDetail: 'Paused' }));
    const paused = await card();
    expect(within(paused).getByTestId('mm-chip').textContent).toContain('Paused');
    expect(paused.querySelector('.mm-status')?.textContent).toBe('Paused');
    expect(within(paused).queryByTestId('workflow-approval')).toBeNull();
  });

  it('the synthesis\'s text is on its seat under the answers, three in a row joined to it until one is open', async () => {
    const base = startedCompareRun({ approvals: [], status: 'completed', endedAt: COMPARE_NOW });
    const nodes = base.nodes.map((node) => (node.agentName === 't2' || node.agentName === 't3' ? { ...node, status: 'completed' as const, error: undefined } : node));
    setup({ ...base, nodes: [...nodes, compareNode('synth', { status: 'completed', startedAt: COMPARE_NOW - 10_000, endedAt: COMPARE_NOW, result: 'The **whole** synthesis.' })] });
    const done = await card();
    expect(done.getAttribute('data-phase')).toBe('completed');
    const columns = within(done).getAllByTestId('mm-col');
    expect(columns.map((column) => [column.dataset.key, column.style.getPropertyValue('--seat-span')])).toEqual([['t1', '2'], ['t2', '2'], ['t3', '2']]);
    // The line stands right after the answers, whose opened seat hides it (MultiModelSeats.css).
    expect(done.querySelector('.mm-answers + .mm-join + .mm-synthesis')).not.toBeNull();
    const synthesis = progressRow(done, 'synth');
    expect([synthesis.dataset.mark, says(synthesis)]).toEqual(['done', 'The whole synthesis.']);
    expect(opened(synthesis).querySelector('strong')?.textContent).toBe('whole');
    expect(within(done).queryByRole('button', { name: 'Retry' })).toBeNull();
  });

  it('an answer opens in place to the longest text the run carries, with its branch and nothing else to open here', async () => {
    const base = startedCompareRun({ approvals: [] });
    const nodes = base.nodes.map((node) => (node.agentName === 't1' ? { ...node, result: 'Idle batching.\n\n- dedupe\n- save tokens' } : node));
    setup({ ...base, nodes });
    const seat = progressRow(await card(), 't1');
    expect(says(seat)).toBe('Idle batching. - dedupe - save tokens');
    const inside = opened(seat);
    expect([...inside.querySelectorAll('li')].map((item) => item.textContent)).toEqual(['dedupe', 'save tokens']);
    expect(within(inside).queryByRole('button', { name: 'Open in Background work' })).toBeNull();
  });
});

describe('CompareRunCard: in the Background work drawer', () => {
  const CONTROLS = ['Stop', 'Retry', 'Replace model'] as const;

  it('shows each branch\'s status, a Synthesis row, the approval on its row; Stop on the branch in flight, Retry on the failed one, Replace model on the ended ones', async () => {
    setup(startedCompareRun(), { inDrawer: true });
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
    const { api } = setup({ ...base, nodes }, { inDrawer: true });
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

  it('shows a branch stopped while the run goes on as Stopped, with Replace model and no Retry', async () => {
    const base = startedCompareRun({ approvals: [] });
    const nodes = base.nodes.map((node) => (node.agentName === 't3' ? { ...node, status: 'cancelled' as const, endedAt: COMPARE_NOW - 1_000, statusMessage: undefined } : node));
    setup({ ...base, nodes }, { inDrawer: true });
    const progress = await card();
    const stopped = progressRow(progress, 't3');
    expect(stopped.querySelector('.st')?.className).toBe('st stop');
    expect(stopped.querySelector('.st')?.textContent?.trim()).toBe('Stopped');
    expect(controlsByRow([stopped], CONTROLS)).toEqual([['t3', ['Replace model']]]);
    // A run with nothing left in flight has no Stop.
    expect(within(progress).queryByRole('button', { name: 'Stop all' })).toBeNull();
  });

  it('once every branch has ended, each column keeps its row\'s Retry and Replace model', async () => {
    const base = startedCompareRun({ approvals: [] });
    const nodes = base.nodes.map((node) => (node.agentName === 't3' ? { ...node, status: 'completed' as const, endedAt: COMPARE_NOW - 20_000, result: 'Batch when idle.' } : node));
    // The synthesis is written though Kiro failed: the answers sit side by side.
    setup({ ...base, nodes: [...nodes, compareNode('synth', { status: 'running', startedAt: COMPARE_NOW - 10_000 })] }, { inDrawer: true });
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
    setup({ ...base, nodes: [...nodes, compareNode('synth', { status: 'completed', startedAt: COMPARE_NOW - 10_000, endedAt: COMPARE_NOW, result: 'The whole synthesis.' })] }, { inDrawer: true });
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
