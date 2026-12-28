import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  MultiModelRunView,
  MultiModelStepStatus,
  MultiModelStepView,
  MultiModelThreadView,
  ReadyModelsDto,
  WorkflowApprovalDto,
  WorkflowRunDtoV1,
} from 'michi-shared';
import { WorkflowDomainProvider, type WorkflowDomainApi } from '../../../state/workflowDomain';
import { backendApiBase } from '../../../config/backendConnections';
import { MultiModelRunCard } from './MultiModelRunCard';

/** Text a reader sees: BusyLabel keeps its other label in the same cell, aria-hidden. */
const visibleText = (el: Element) => { const c = el.cloneNode(true) as Element; c.querySelectorAll('[aria-hidden="true"]').forEach((n) => n.remove()); return c.textContent; };

const chat = vi.hoisted(() => ({
  actions: null as null | { openPanesSideBySide: ReturnType<typeof vi.fn> },
  nodes: {} as Record<string, { projectId: string; permissionMode?: 'ask' | 'trust' | 'yolo'; permissionApproveForMe?: boolean }>,
}));
vi.mock('../../../state/chatStore', () => ({
  useOptionalChatActions: () => chat.actions,
  useStructuralSelector: (selector: (nodes: typeof chat.nodes) => unknown) => selector(chat.nodes),
}));
/** Settings › Permissions on the local backend. */
const prefs = vi.hoisted(() => ({ globalPermissions: false, permissionMode: 'ask' as 'ask' | 'trust' | 'yolo', permissionApproveForMe: false }));
vi.mock('../../../state/prefs', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../state/prefs')>(),
  usePrefs: () => ({ prefs, setPermissionSettings: vi.fn() }),
}));

const NOW = Date.parse('2026-11-08T11:42:00');
const identity = { backendConnectionId: 'local', id: 'wfr_1' };

function steps(statuses: MultiModelStepStatus[], patch: Array<Partial<MultiModelStepView>> = []): MultiModelStepView[] {
  return statuses.map((status, round) => ({ kind: round === 0 ? 'answer' : 'review', round, status, ...patch[round] }));
}

function thread(key: string, runtimeId: string, runtimeLabel: string, modelLabel: string, patch: Partial<MultiModelThreadView> = {}): MultiModelThreadView {
  return {
    key, runtimeId, providerId: null, modelId: modelLabel.toLowerCase(), reasoning: null, runtimeLabel, modelLabel,
    context: 'fork', promptPreview: `Prompt for ${runtimeLabel}`, childNodeId: null, steps: [], ...patch,
  };
}

const sol = (patch: Partial<MultiModelThreadView> = {}) => thread('t1', 'codex', 'Codex', 'GPT-6.1 Sol', { modelId: 'sol', ...patch });
const fable = (patch: Partial<MultiModelThreadView> = {}) => thread('t2', 'kiro', 'Kiro', 'Fable 5.1', { modelId: 'fable', ...patch });
const argon = (patch: Partial<MultiModelThreadView> = {}) => thread('t3', 'pi', 'Pi', 'Gemini 4 Argon', { providerId: 'google', modelId: 'argon', context: 'fresh', ...patch });

function view(patch: Partial<MultiModelRunView> = {}): MultiModelRunView {
  return {
    version: 1, phase: 'proposed', title: 'Memory extraction timing', askPreview: 'Per turn or idle batch?',
    callerNodeId: 'caller', callerMessageId: 'msg-1', callerRuntimeId: 'claude', callerRuntimeLabel: 'Claude Code',
    callerModelLabel: 'Opus 5.5', permissionMode: 'ask', reviewRounds: 1,
    threads: [sol(), fable(), argon()], synthesis: { status: 'pending' }, ...patch,
  };
}

function run(multiModel: MultiModelRunView, patch: Partial<WorkflowRunDtoV1> = {}): WorkflowRunDtoV1 {
  return {
    version: 1, id: 'wfr_1', runtime: 'michi', nativeId: 'mm_1', workspaceId: 'ws', nodeId: 'caller', parentToolCallId: null,
    name: multiModel.title, status: multiModel.phase === 'proposed' ? 'paused' : 'running', nodes: [], log: [], actions: [],
    startedAt: NOW - 72_000, updatedAt: NOW, revision: 3, multiModel, ...patch,
  };
}

const running = (patch: Partial<MultiModelRunView> = {}) => view({
  phase: 'running', startedAt: NOW - 72_000,
  threads: [
    sol({ childNodeId: 'c1', steps: steps(['waiting', 'pending'], [{ startedAt: NOW - 72_000 }]) }),
    fable({ childNodeId: 'c2', steps: steps(['running', 'pending'], [{ startedAt: NOW - 72_000, now: 'Streaming · estimating credits' }]) }),
    argon({ childNodeId: 'c3', steps: steps(['completed', 'pending'], [{ startedAt: NOW - 72_000, endedAt: NOW - 24_000, summary: 'Idle batching: dedupe and save tokens.' }]) }),
  ],
  ...patch,
});

const approval = (patch: Partial<WorkflowApprovalDto> = {}): WorkflowApprovalDto => ({
  id: 't1:turn:7', nodeId: 't1@0', title: 'Approve Bash?', detail: 'rg -n "extraction" backend/src/services',
  options: [{ optionId: 'allow', name: 'Allow once', kind: 'allow_once' }, { optionId: 'deny', name: 'Deny', kind: 'reject_once' }],
  requestedAt: NOW, ...patch,
});

const READY: ReadyModelsDto = {
  version: 1,
  runtimes: [
    { runtimeId: 'codex', label: 'Codex', defaultModelId: 'sol', defaultProviderId: null, models: [{ modelId: 'sol', label: 'GPT-6.1 Sol' }, { modelId: 'astra', label: 'GPT-6 Astra' }] },
    { runtimeId: 'kiro', label: 'Kiro', defaultModelId: 'fable', defaultProviderId: null, models: [{ modelId: 'fable', label: 'Fable 5.1' }, { modelId: 'kopus', label: 'Opus 5.5' }] },
    { runtimeId: 'pi', label: 'Pi', defaultModelId: null, defaultProviderId: 'google', models: [], providers: [{ providerId: 'google', label: 'Google', models: [{ modelId: 'argon', label: 'Gemini 4 Argon' }] }] },
  ],
};

let fetchMock: ReturnType<typeof vi.fn>;
function api(): WorkflowDomainApi {
  return {
    get: vi.fn(), act: vi.fn(), subscribe: vi.fn(() => () => {}),
    answer: vi.fn(async () => run(running())),
  };
}

function renderCard(value: WorkflowRunDtoV1, props: Partial<React.ComponentProps<typeof MultiModelRunCard>> = {}, domainApi = api()) {
  const utils = render(
    <WorkflowDomainProvider api={domainApi}>
      <MultiModelRunCard run={value} identity={identity} {...props} />
    </WorkflowDomainProvider>,
  );
  return { ...utils, api: domainApi, card: screen.getByTestId('multi-model-card') };
}

/** The seats' marks and words: runtime, model, what each says now. */
const seats = (card: HTMLElement) => [...card.querySelectorAll<HTMLElement>('.mm-answers > .seat')];
const says = (seat: HTMLElement) => seat.querySelector('.seat__second')?.textContent ?? null;
/** The end of a seat's tile: the controls beside its button. */
const foot = (card: HTMLElement, key: string) => card.querySelector<HTMLElement>(`[data-testid="mm-seat-foot"][data-key="${key}"]`)!;
/** What a seat opened to. */
const panel = (seat: HTMLElement) => document.getElementById(seat.getAttribute('aria-controls')!)!;
const labels = (el: HTMLElement) => within(el).queryAllByRole('button').map((button) => button.getAttribute('aria-label') ?? button.textContent);

const base = `${backendApiBase('local')}/multi-model-runs/wfr_1`;
const calls = () => fetchMock.mock.calls.map(([url, init]) => [url as string, (init as RequestInit | undefined)?.method ?? 'GET', (init as RequestInit | undefined)?.body]);

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true, now: NOW });
  chat.actions = { openPanesSideBySide: vi.fn() };
  chat.nodes = {};
  Object.assign(prefs, { globalPermissions: false, permissionMode: 'ask', permissionApproveForMe: false });
  fetchMock = vi.fn(async (url: string) => new Response(JSON.stringify(url.includes('/ready-models') ? READY : { run: run(view()) })));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('MultiModelRunCard: the plan', () => {
  it('gives each model a seat that picks it, with its context tag and Remove beside it, then the flow and the footer', () => {
    const { card } = renderCard(run(view()));
    // The kind is the card's name, not a label; the dot before the title says it waits.
    expect(card.getAttribute('aria-label')).toBe('Multi-model plan Memory extraction timing, needs you');
    expect(card.querySelector('.mm-title')?.textContent).toBe('Memory extraction timing');
    expect(card.querySelector('.seat-ground__head > .mm-head-mark')?.getAttribute('data-mark')).toBe('waiting');
    expect(card.textContent).not.toContain('branches start together');
    const rows = within(card).getAllByTestId('mm-plan-row');
    expect(rows.map((row) => [row.querySelector('.seat__title')?.textContent, row.querySelector('.seat__sub')?.textContent])).toEqual([['Codex', 'GPT-6.1 Sol'], ['Kiro', 'Fable 5.1'], ['Pi', 'Gemini 4 Argon']]);
    // The seat is the model's button; nothing pressable sits inside it.
    expect(rows.map((row) => [row.tagName, row.getAttribute('aria-label'), row.getAttribute('aria-haspopup'), row.getAttribute('aria-expanded')])).toEqual([
      ['BUTTON', 'Replace Codex · GPT-6.1 Sol', 'dialog', 'false'], ['BUTTON', 'Replace Kiro · Fable 5.1', 'dialog', 'false'], ['BUTTON', 'Replace Pi · Gemini 4 Argon', 'dialog', 'false'],
    ]);
    expect(card.querySelector('button button')).toBeNull();
    expect(labels(foot(card, 't1'))).toEqual(['With context', 'Remove Codex · GPT-6.1 Sol']);
    expect(within(foot(card, 't1')).getByRole('button', { name: 'With context' }).getAttribute('title')).toBe("With context: inherits this conversation's history");
    expect(within(foot(card, 't3')).getByRole('button', { name: 'Fresh' }).getAttribute('title')).toBe('Fresh: only the prompt the agent wrote');
    // The prompt on its second line; the whole of it is the seat's title.
    expect([says(rows[0]), rows[0].title]).toEqual(['Prompt for Codex', 'Prompt for Codex']);
    expect(card.querySelector('.mm-flow [aria-hidden]')?.textContent).toBe('Answer → Review ×1 → Synthesis by Claude Code');
    expect(card.querySelector('.mm-made')?.textContent).toBe('Same permissions as this chat (Ask)');
    expect(within(card).getByRole('button', { name: 'Start 3 branches' }).className).toContain('ui-btn--primary');
    expect(within(card).getByRole('button', { name: 'Cancel' }).className).toContain('ui-btn--ghost');
  });

  it('shows the chat\'s current permission mode while proposed', () => {
    chat.nodes.caller = { projectId: 'ws', permissionMode: 'ask', permissionApproveForMe: true };
    const { card } = renderCard(run(view({ permissionMode: 'yolo' })));
    expect(card.querySelector('.mm-made')?.textContent).toBe('Same permissions as this chat (Ask · Approve for me)');
  });

  it.each([
    [{ permissionMode: 'trust' as const }, 'Trust'],
    [{ permissionMode: 'yolo' as const }, 'YOLO'],
    [{ permissionMode: 'ask' as const, permissionApproveForMe: true }, 'Ask · Approve for me'],
  ])('says the global permission %o every branch inherits, not the chat\'s own', (global, text) => {
    Object.assign(prefs, { globalPermissions: true, ...global });
    chat.nodes.caller = { projectId: 'ws', permissionMode: 'ask' };
    const { card } = renderCard(run(view({ permissionMode: 'ask' })));
    expect(card.querySelector('.mm-made')?.textContent).toBe(`Same permissions as this chat (${text})`);
  });

  it('removes a row through the plan edit, and a removed row offers Undo', async () => {
    const { card } = renderCard(run(view()));
    fireEvent.click(within(card).getByRole('button', { name: 'Remove Kiro · Fable 5.1' }));
    await waitFor(() => expect(calls()).toEqual([[`${base}/plan`, 'PATCH', JSON.stringify({ op: 'remove', key: 't2' })]]));
  });

  it('strikes a removed row with Undo and counts only live rows on Start', async () => {
    const { card } = renderCard(run(view({ threads: [sol(), fable({ removed: true }), argon()] })));
    const removed = within(card).getAllByTestId('mm-plan-row')[1];
    expect(removed.className).toContain('is-removed');
    // Nothing to pick on it any more.
    expect(removed.tagName).toBe('DIV');
    expect(labels(foot(card, 't2'))).toEqual(['Undo removing Kiro · Fable 5.1']);
    expect(within(card).getByRole('button', { name: 'Start 2 branches' })).toBeTruthy();
    fireEvent.click(within(foot(card, 't2')).getByRole('button', { name: 'Undo removing Kiro · Fable 5.1' }));
    await waitFor(() => expect(calls()[0]).toEqual([`${base}/plan`, 'PATCH', JSON.stringify({ op: 'restore', key: 't2' })]));
  });

  it('disables Start without a live row and Add model at five live rows', () => {
    const { card, unmount } = renderCard(run(view({ threads: [sol({ removed: true })] })));
    const start = within(card).getByRole('button', { name: 'Start 0 branches' }) as HTMLButtonElement;
    expect(start.disabled).toBe(true);
    expect(start.title).toBe('Add a model first');
    unmount();
    const five = ['t1', 't2', 't3', 't4', 't5'].map((key, i) => thread(key, 'codex', 'Codex', `Model ${i}`));
    const full = renderCard(run(view({ threads: five })));
    expect((within(full.card).getByRole('button', { name: '＋ Add model' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('replaces a model from the ready list, where another row\'s model is not offered', async () => {
    const { card } = renderCard(run(view()));
    fireEvent.click(within(card).getByRole('button', { name: 'Replace Kiro · Fable 5.1' }));
    // A popover: in a portal, not in the card.
    const picker = await screen.findByRole('dialog', { name: 'Replace Kiro · Fable 5.1 · ready models only' });
    expect(card.contains(picker)).toBe(false);
    await waitFor(() => expect(within(picker).getByRole('button', { name: /GPT-6\.1 Sol/ })).toBeTruthy());
    const solOption = within(picker).getByRole('button', { name: /GPT-6\.1 Sol/ }) as HTMLButtonElement;
    expect(solOption.textContent).toContain('In the plan');
    expect(solOption.disabled).toBe(true);
    expect(within(picker).getByRole('button', { name: /Fable 5\.1/ }).textContent).toContain('Current');
    expect(within(picker).getByRole('group', { name: 'Pi · Google' })).toBeTruthy();
    fireEvent.click(within(picker).getByRole('button', { name: /Opus 5\.5/ }));
    await waitFor(() => expect(calls().at(-1)).toEqual([
      `${base}/plan`, 'PATCH', JSON.stringify({ op: 'replace', key: 't2', pick: { runtimeId: 'kiro', providerId: null, modelId: 'kopus' } }),
    ]));
    expect(calls()[0][0]).toBe(`${backendApiBase('local')}/multi-model/ready-models?workspaceId=ws`);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('adds a model, and Start and Cancel post to the run', async () => {
    const { card } = renderCard(run(view()));
    fireEvent.click(within(card).getByRole('button', { name: '＋ Add model' }));
    const picker = await screen.findByRole('dialog', { name: 'Add a model · ready models only' });
    await waitFor(() => expect(within(picker).getByRole('button', { name: /GPT-6 Astra/ })).toBeTruthy());
    fireEvent.click(within(picker).getByRole('button', { name: /GPT-6 Astra/ }));
    await waitFor(() => expect(calls().at(-1)?.[2]).toBe(JSON.stringify({ op: 'add', pick: { runtimeId: 'codex', providerId: null, modelId: 'astra' } })));
    fireEvent.click(within(card).getByRole('button', { name: 'Start 3 branches' }));
    await waitFor(() => expect(calls().at(-1)?.slice(0, 2)).toEqual([`${base}/start`, 'POST']));
    fireEvent.click(within(card).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(calls().at(-1)?.slice(0, 2)).toEqual([`${base}/cancel`, 'POST']));
  });

  it('gives the focus to the row\'s model on open, back to the toggle on Escape, and to the row after a pick', async () => {
    const { card } = renderCard(run(view()));
    const toggle = within(card).getByRole('button', { name: 'Replace Kiro · Fable 5.1' });
    toggle.focus();
    fireEvent.click(toggle);
    const picker = await screen.findByRole('dialog');
    await waitFor(() => expect(document.activeElement?.textContent).toBe('KFable 5.1Current'));
    expect(picker.contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(toggle);
    // A pick disables ⇄ while the edit is sent: the focus stays in the row.
    fireEvent.click(toggle);
    const reopened = await screen.findByRole('dialog');
    await waitFor(() => expect(reopened.contains(document.activeElement)).toBe(true));
    fireEvent.click(within(reopened).getByRole('button', { name: /Opus 5\.5/ }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(within(card).getAllByTestId('mm-plan-row')[1].contains(document.activeElement)).toBe(true);
  });

  it('a click in a progress row\'s picker opens no drawer', async () => {
    const onOpenDrawer = vi.fn();
    const { card } = renderCard(run(view({
      phase: 'running', startedAt: NOW - 90_000,
      threads: [sol({ steps: steps(['running', 'pending']) }), fable({ steps: steps(['failed', 'pending'], [{ error: 'session expired' }]) })],
    })), { onOpenDrawer });
    fireEvent.click(within(foot(card, 't2')).getByRole('button', { name: 'Replace model' }));
    const picker = await screen.findByRole('dialog', { name: 'Replace Kiro · Fable 5.1 · ready models only' });
    await waitFor(() => expect(within(picker).getByRole('button', { name: /Opus 5\.5/ })).toBeTruthy());
    fireEvent.click(within(picker).getByText('Kiro'));
    fireEvent.click(within(picker).getByRole('button', { name: /Opus 5\.5/ }));
    await waitFor(() => expect(calls().at(-1)?.slice(0, 2)).toEqual([`${base}/threads/t2/replace`, 'POST']));
    expect(onOpenDrawer).not.toHaveBeenCalled();
    // Nor does it open its seat.
    expect(within(card).getAllByTestId('mm-row')[1].getAttribute('aria-expanded')).toBe('false');
  });

  it('keeps rows looking the same under a hover (touch) and explains With context on a tap', () => {
    const { card } = renderCard(run(view()));
    const row = within(card).getAllByTestId('mm-plan-row')[0];
    const before = row.outerHTML;
    fireEvent.mouseEnter(row);
    fireEvent.mouseOver(row);
    expect(row.outerHTML).toBe(before);
    const tag = within(foot(card, 't1')).getByRole('button', { name: 'With context' });
    fireEvent.click(tag);
    expect(foot(card, 't1').textContent).toContain("With context: inherits this conversation's history");
    // The tag explains the context; it does not change it.
    expect(tag.getAttribute('aria-expanded')).toBe('true');
    expect(calls()).toEqual([]);
  });

  it('read-only: no controls', () => {
    const { card } = renderCard(run(view()), { readOnly: true });
    for (const name of [/^Start/, /^Replace/, /^Remove/, 'Cancel', '＋ Add model']) {
      expect(within(card).queryByRole('button', { name })).toBeNull();
    }
    expect(within(card).getAllByTestId('mm-plan-row').map((row) => row.tagName)).toEqual(['DIV', 'DIV', 'DIV']);
  });
});

describe('MultiModelRunCard: progress', () => {
  it('ticks the time, and each seat says its branch\'s state in its corner and on its second line', () => {
    const { card } = renderCard(run(running(), { approvals: [approval()] }), { onOpenDrawer: vi.fn() });
    expect(card.textContent).not.toContain('Started the plan');
    expect(screen.getByTestId('mm-start-time').textContent).toBe('11:40');
    expect(visibleText(screen.getByTestId('mm-chip'))).toBe('Running1m 12s');
    // Running is read out; the seats show it.
    expect(screen.getByTestId('mm-chip').firstElementChild?.className).toBe('sr-only');
    act(() => { vi.advanceTimersByTime(1_000); });
    expect(visibleText(screen.getByTestId('mm-chip'))).toBe('Running1m 13s');
    const rows = within(card).getAllByTestId('mm-row');
    expect(rows.map((row) => [row.dataset.key, row.dataset.mark, row.querySelector('.sr-only')?.textContent, says(row)])).toEqual([
      ['t1', 'waiting', 'Needs you: ', 'Waiting for you: Approve Bash?'],
      ['t2', 'running', 'Answering: ', 'Streaming · estimating credits'],
      ['t3', 'done', 'Answered: ', 'Idle batching: dedupe and save tokens.'],
    ]);
    expect(rows[2].querySelector('.seat__end')?.textContent).toBe('48s');
    // The synthesis keeps its place under them, still to come.
    expect(screen.getByTestId('mm-synthesis').dataset.mark).toBe('pending');
    expect(card.querySelector('button button')).toBeNull();
    // A branch in flight has no Stop of its own here (the drawer's row has), nor an answered one Replace model.
    rows.slice(1).forEach((row) => fireEvent.click(row));
    expect(within(card).queryByRole('button', { name: 'Stop' })).toBeNull();
    expect(within(card).queryByRole('button', { name: 'Replace model' })).toBeNull();
    expect([...card.querySelectorAll('.mm-made > span')].map((part) => part.textContent)).toEqual(['Ask', '11:40']);
    expect(within(card).getByRole('button', { name: 'Side by side' })).toBeTruthy();
    expect(within(card).getByRole('button', { name: 'Stop all' })).toBeTruthy();
  });

  it('a click on a seat opens it in place; Open in Background work, the last link in it, opens the drawer on its step', () => {
    const onOpenDrawer = vi.fn();
    const { card } = renderCard(run(running()), { onOpenDrawer });
    const seat = within(card).getAllByTestId('mm-row')[1];
    fireEvent.click(seat);
    expect(seat.getAttribute('aria-expanded')).toBe('true');
    expect(onOpenDrawer).not.toHaveBeenCalled();
    expect(labels(panel(seat))).toEqual(['Open branch', 'Open in Background work']);
    fireEvent.click(within(panel(seat)).getByRole('button', { name: 'Open in Background work' }));
    expect(onOpenDrawer.mock.calls).toEqual([[{ threadKey: 't2', step: 0 }]]);
    fireEvent.click(within(panel(seat)).getByRole('button', { name: 'Open branch' }));
    expect(chat.actions!.openPanesSideBySide).toHaveBeenLastCalledWith('caller', ['c2'], { focusNodeId: 'c2' });
    // The card around the seats opens nothing.
    fireEvent.click(card.querySelector('.mm-title')!);
    fireEvent.click(card.querySelector('.mm-made')!);
    expect(onOpenDrawer).toHaveBeenCalledTimes(1);
    fireEvent.click(seat);
    expect(seat.getAttribute('aria-expanded')).toBe('false');
  });

  it('a press on a seat\'s end beside its controls is the seat\'s; one that ends a text selection is not', () => {
    const { card } = renderCard(run(view({
      phase: 'running', startedAt: NOW - 200_000,
      threads: [sol({ childNodeId: 'c1', steps: steps(['running', 'pending']) }), fable({ childNodeId: 'c2', steps: steps(['failed', 'pending'], [{ error: 'session expired' }]) })],
    })));
    const seat = within(card).getAllByTestId('mm-row')[1];
    const end = foot(card, 't2');
    window.getSelection()!.selectAllChildren(end);
    try {
      fireEvent.click(end);
    } finally {
      window.getSelection()!.removeAllRanges();
    }
    expect(seat.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(end);
    expect(seat.getAttribute('aria-expanded')).toBe('true');
  });

  it('a review is its branch\'s next state: the seat says it, and opens to it and the answer before it', () => {
    const { card } = renderCard(run(view({
      phase: 'running', startedAt: NOW - 200_000,
      threads: [
        sol({ childNodeId: 'c1', steps: steps(['completed', 'running'], [{ summary: 'Enqueue each turn.' }, { now: 'Reading Pi' }]) }),
        fable({ childNodeId: 'c2', steps: steps(['failed', 'skipped'], [{ error: 'kiro-cli is not signed in' }, { error: 'Failed in step 1' }]) }),
        argon({ childNodeId: 'c3', steps: steps(['completed', 'completed'], [{ summary: 'Batch when idle.' }, { summary: 'Accepts the queue.' }]) }),
      ],
    })));
    const rows = within(card).getAllByTestId('mm-row');
    expect(rows.map((row) => [row.dataset.step, row.dataset.mark, says(row)])).toEqual([
      ['1', 'running', 'Reviewing · Reading Pi'], ['0', 'failed', 'kiro-cli is not signed in'], ['1', 'done', 'Accepts the queue.'],
    ]);
    expect(labels(foot(card, 't2'))).toEqual(['Retry', 'Replace model']);
    const said = (row: HTMLElement) => [...panel(row).querySelectorAll('.mm-said')].map((part) => part.textContent);
    // One text needs no name; two are named, the latest first.
    fireEvent.click(rows[0]);
    expect(said(rows[0])).toEqual(['Enqueue each turn.']);
    fireEvent.click(rows[2]);
    expect(said(rows[2])).toEqual(['ReviewAccepts the queue.', 'AnswerBatch when idle.']);
    // Why the review was skipped is there too; why it failed stays on the seat.
    fireEvent.click(rows[1]);
    expect(said(rows[1])).toEqual(["Didn't take part: Failed in step 1"]);
  });

  it('retries a failed answer whose review was skipped, from its seat on a done run', async () => {
    const { card } = renderCard(run(view({
      phase: 'completed', startedAt: NOW - 200_000,
      synthesis: { status: 'completed' },
      threads: [
        sol({ childNodeId: 'c1', steps: steps(['completed', 'skipped'], [{ summary: 'Enqueue each turn.' }, { error: 'Only one answer, nothing to review' }]) }),
        fable({ childNodeId: 'c2', steps: steps(['failed', 'skipped'], [{ error: 'session expired' }, { error: 'Failed in step 1' }]) }),
      ],
    })));
    const columns = within(card).getAllByTestId('mm-col');
    expect(columns.map((column) => [column.dataset.key, says(column)])).toEqual([['t1', 'Enqueue each turn.'], ['t2', 'session expired']]);
    expect([labels(foot(card, 't1')), labels(foot(card, 't2'))]).toEqual([[], ['Retry', 'Replace model']]);
    fireEvent.click(within(foot(card, 't2')).getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(calls().at(-1)?.slice(0, 2)).toEqual([`${base}/threads/t2/retry`, 'POST']));
    expect(columns[1].getAttribute('aria-expanded')).toBe('false');
  });

  it('offers Retry · Replace model on a failed row and retries it', async () => {
    const { card } = renderCard(run(view({
      phase: 'running', startedAt: NOW - 90_000,
      threads: [sol({ steps: steps(['running', 'pending']) }), fable({ steps: steps(['failed', 'pending'], [{ error: 'session expired' }]) })],
    })));
    const second = within(card).getAllByTestId('mm-row')[1].querySelector('.seat__second')!;
    expect([second.textContent, second.getAttribute('data-tone')]).toEqual(['session expired', 'failed']);
    expect(labels(foot(card, 't2'))).toEqual(['Retry', 'Replace model']);
    fireEvent.click(within(foot(card, 't2')).getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(calls().at(-1)?.slice(0, 2)).toEqual([`${base}/threads/t2/retry`, 'POST']));
  });

  it('answers a row\'s approval through the run; it attaches to its own row only', async () => {
    const domainApi = api();
    const { card } = renderCard(run(running(), { approvals: [approval()] }), {}, domainApi);
    expect(within(foot(card, 't2')).queryByTestId('mm-approval')).toBeNull();
    const line = within(foot(card, 't1')).getByRole('group', { name: 'Approval needed: Approve Bash?' });
    expect(line.querySelector('.ak')?.textContent).toBe('Run');
    // The permission slot's own buttons on the desktop: Allow once first and primary, Deny beside it (owner 2026-12-23).
    expect([...line.querySelectorAll('.bb button')].map((button) => [button.textContent, button.className])).toEqual([
      ['Allow once', 'ui-btn ui-btn--primary ui-btn--sm t-permission-decision t-permission-decision--primary'],
      ['Deny', 'ui-btn ui-btn--sm t-permission-decision t-permission-decision--secondary'],
    ]);
    fireEvent.click(within(line).getByRole('button', { name: 'Allow once' }));
    await waitFor(() => expect(domainApi.answer).toHaveBeenCalledWith('local', 'wfr_1', 't1:turn:7', 'allow'));
  });

  it('shows the title of an approval without detail (Kiro, Pi), in mono after its kind word', () => {
    const waiting = running({
      threads: [
        sol({ childNodeId: 'c1', steps: steps(['waiting', 'pending'], [{ startedAt: NOW - 72_000 }]) }),
        fable({ childNodeId: 'c2', steps: steps(['waiting', 'pending'], [{ startedAt: NOW - 72_000 }]) }),
        argon({ childNodeId: 'c3', steps: steps(['waiting', 'pending'], [{ startedAt: NOW - 72_000 }]) }),
      ],
    });
    const approvals = [
      approval({ id: 't1:turn:1', nodeId: 't1@0', title: '@michi/set_branch_overview', detail: undefined }),
      approval({ id: 't2:turn:2', nodeId: 't2@0', title: 'wc -l README.md', detail: undefined }),
      approval({ id: 't3:turn:3', nodeId: 't3@0', title: 'Run: wc -l README.md', detail: undefined }),
    ];
    const { card } = renderCard(run(waiting, { approvals }));
    const lines = within(card).getAllByTestId('mm-approval');
    expect(lines.map((line) => [line.querySelector('.ak')?.textContent, line.querySelector('code')?.textContent])).toEqual([
      ['Allow', '@michi/set_branch_overview'],
      ['Run', 'wc -l README.md'],
      ['Run', 'wc -l README.md'],
    ]);
    expect(within(lines[2]).getByRole('button', { name: 'Allow once' }).className).toBe('ui-btn ui-btn--primary ui-btn--sm t-permission-decision t-permission-decision--primary');
    expect(lines[2].getAttribute('aria-label')).toBe('Approval needed: Run: wc -l README.md');
  });

  it("shows a step's notice under its summary and keeps its status", () => {
    const noticed = running({
      threads: [
        sol({ childNodeId: 'c1', steps: steps(['completed', 'pending'], [{ startedAt: NOW - 72_000, endedAt: NOW - 1_000, summary: 'The command was denied.', notice: 'The approval waited 5 minutes, so Codex denied it.' }]) }),
        fable({ childNodeId: 'c2', steps: steps(['running', 'pending'], [{ startedAt: NOW - 72_000 }]) }),
      ],
    });
    const { card } = renderCard(run(noticed));
    const [first] = within(card).getAllByTestId('mm-row');
    expect([first.dataset.mark, says(first), foot(card, 't1').querySelector('.mm-notice')?.textContent]).toEqual(['done', 'The command was denied.', 'The approval waited 5 minutes, so Codex denied it.']);
    expect(foot(card, 't2').querySelector('.mm-notice')).toBeNull();
  });

  it('a clamped request expands, points to the branch and keeps the slot\'s Allow once', () => {
    const detail = 'x'.repeat(3_999);
    const { card } = renderCard(run(running(), { approvals: [approval({ title: 'Approve Write?', detail })] }));
    const line = within(card).getByRole('group', { name: 'Approval needed: Approve Write?' });
    expect(line.querySelector('.ak')?.textContent).toBe('Edit');
    expect(within(line).getByRole('button', { name: 'Allow once' }).className).toBe('ui-btn ui-btn--primary ui-btn--sm t-permission-decision t-permission-decision--primary');
    expect(line.textContent).toContain('Long request: check it in the branch');
    const code = within(line).getByRole('button', { name: detail });
    fireEvent.click(code);
    expect(code.classList.contains('open')).toBe(true);
    fireEvent.click(within(line).getByRole('button', { name: 'Open branch' }));
    expect(chat.actions!.openPanesSideBySide).toHaveBeenCalledWith('caller', ['c1'], { focusNodeId: 'c1' });
  });

  it('opens the chat and its branches side by side', () => {
    const { card } = renderCard(run(running()));
    fireEvent.click(within(card).getByRole('button', { name: /Side by side/ }));
    expect(chat.actions!.openPanesSideBySide).toHaveBeenCalledWith('caller', ['c1', 'c2', 'c3']);
  });

  it('says on its seat that the synthesis is being written, and offers Stop only while a branch is in flight', () => {
    const answered = (steps_: MultiModelStepStatus[]) => view({
      phase: 'running', startedAt: NOW - 120_000, reviewRounds: 0,
      threads: [sol({ childNodeId: 'c1', steps: steps(['completed'], [{ summary: 'A' }]) }), fable({ childNodeId: 'c2', steps: steps(steps_, [{ summary: 'B' }]) })],
      synthesis: { status: 'running', startedAt: NOW - 10_000 },
    });
    const { card, rerender } = renderCard(run(answered(['completed'])));
    // Every branch answered: their answers side by side above the synthesis line.
    expect(within(card).getAllByTestId('mm-col').map(says)).toEqual(['A', 'B']);
    expect(card.querySelector('.mm-answers ~ .mm-synthesis')).not.toBeNull();
    expect(within(card).queryAllByTestId('mm-row')).toHaveLength(0);
    const synthesis = within(card).getByTestId('mm-synthesis');
    expect([synthesis.dataset.mark, says(synthesis), synthesis.querySelector('.seat__sub')?.textContent]).toEqual(['running', 'Opus 5.5 is writing the synthesis…', 'Claude Code · Opus 5.5']);
    // Only the synthesis is left: nothing here to stop, though Side by side stays.
    expect(within(card).queryByRole('button', { name: 'Stop all' })).toBeNull();
    expect(within(card).getByRole('button', { name: /Side by side/ })).toBeTruthy();
    rerender(
      <WorkflowDomainProvider api={api()}>
        <MultiModelRunCard run={run(answered(['running']))} identity={identity} />
      </WorkflowDomainProvider>,
    );
    expect(within(screen.getByTestId('multi-model-card')).getByRole('button', { name: 'Stop all' })).toBeTruthy();
    // A branch still answers: its step's rows, with its live line and Stop.
    expect(screen.queryAllByTestId('mm-col')).toHaveLength(0);
    expect(screen.getAllByTestId('mm-row')).toHaveLength(2);
  });

  it('renders outside a chat provider, without Side by side or Open branch', () => {
    chat.actions = null;
    const { card } = renderCard(run(running(), { approvals: [approval()] }));
    expect(within(card).getAllByTestId('mm-row')).toHaveLength(3);
    expect(within(card).queryByRole('button', { name: /Side by side/ })).toBeNull();
    expect(within(card).queryByRole('button', { name: 'Open branch' })).toBeNull();
  });

  // A Scheduled-only transcript (TPane readOnly): its approvals stay answerable, as a workflow's do.
  it('read-only: rows, Side by side and the approvals, no run controls', () => {
    const { card } = renderCard(run(view({
      phase: 'interrupted', startedAt: NOW - 90_000,
      threads: [sol({ childNodeId: 'c1', steps: steps(['waiting', 'pending']) }), fable({ childNodeId: 'c2', steps: steps(['failed', 'pending'], [{ error: 'boom' }]) })],
    }), { statusDetail: 'Interrupted: Michi restarted while this ran. Retry continues it.', approvals: [approval()] }), { readOnly: true });
    for (const name of ['Retry', 'Replace model', 'Stop']) {
      expect(within(card).queryByRole('button', { name })).toBeNull();
    }
    for (const name of ['Allow once', 'Deny', /Side by side/]) {
      expect(within(card).getByRole('button', { name })).toBeTruthy();
    }
    expect(within(card).getAllByTestId('mm-row')).toHaveLength(2);
  });
});

describe('MultiModelRunCard: controls', () => {
  it('stops every branch from the card while it runs', async () => {
    const { card } = renderCard(run(running()));
    fireEvent.click(within(card).getByRole('button', { name: 'Stop all' }));
    await waitFor(() => expect(calls().at(-1)?.slice(0, 2)).toEqual([`${base}/stop`, 'POST']));
  });

  it('holds a row\'s Retry and Replace model while a stopped run settles, and offers neither after its only answer', () => {
    // A running run is always settling and takes them; a stopped one refuses them until its turns end.
    const { card } = renderCard(run(view({
      phase: 'cancelled', startedAt: NOW - 90_000, settling: true,
      threads: [
        sol({ steps: steps(['completed', 'skipped'], [{ summary: 'A' }, { error: 'Only one answer, nothing to review' }]) }),
        fable({ steps: steps(['failed', 'skipped'], [{ error: 'session expired' }, { error: 'Failed in step 1' }]) }),
      ],
    })));
    // It answered, though its review was skipped: nothing to replace, on its seat or in it.
    const [answered] = within(card).getAllByTestId('mm-row');
    fireEvent.click(answered);
    expect(labels(foot(card, 't1'))).toEqual([]);
    expect(within(panel(answered)).queryByRole('button', { name: 'Replace model' })).toBeNull();
    expect((within(foot(card, 't2')).getByRole('button', { name: 'Retry' }) as HTMLButtonElement).disabled).toBe(true);
    expect((within(foot(card, 't2')).getByRole('button', { name: 'Replace model' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('a finished run with a failed branch retries all failed branches through the run', async () => {
    const { card } = renderCard(run(view({
      phase: 'completed', startedAt: NOW - 60_000, reviewRounds: 0,
      threads: [sol({ steps: steps(['completed'], [{ summary: 'A' }]) }), fable({ steps: steps(['failed'], [{ error: 'boom' }]) })],
      synthesis: { status: 'completed', messageId: 'self-caller-syn' },
    }), { status: 'completed', endedAt: NOW }));
    fireEvent.click(within(card.querySelector('.mm-status') as HTMLElement).getByRole('button', { name: 'Retry failed' }));
    await waitFor(() => expect(calls().at(-1)?.slice(0, 2)).toEqual([`${base}/retry`, 'POST']));
  });
});

describe('MultiModelRunCard: ended runs', () => {
  it("a completed run shows each model's answer side by side and points to the synthesis below", () => {
    const scrolls: unknown[] = [];
    const record = (event: Event) => scrolls.push((event as CustomEvent).detail);
    window.addEventListener('michi:scroll-to-message', record);
    try {
      const onOpenDrawer = vi.fn();
      const { card } = renderCard(run(view({
        phase: 'completed', startedAt: NOW - 401_000,
        threads: [
          sol({ steps: steps(['completed', 'completed'], [{ startedAt: NOW - 400_000, summary: 'A' }, { endedAt: NOW - 20_000, summary: '每个回合**排队**，合并到开发分支：见 `queue.ts` 和[说明](https://x.test/n)。' }]) }),
          fable({ steps: steps(['failed', 'skipped'], [{ startedAt: NOW - 400_000, endedAt: NOW - 390_000, error: 'kiro-cli is not signed in', notice: 'The approval waited 5 minutes, so Kiro denied it.' }, {}]) }),
          argon({ steps: steps(['completed', 'completed'], [{ startedAt: NOW - 400_000, summary: 'B' }, { endedAt: NOW - 160_000, summary: '## Batch\n- idle\n- merge' }]) }),
          thread('t4', 'claude', 'Claude Code', 'Opus 5.5', { steps: steps(['stopped', 'skipped'], [{ startedAt: NOW - 400_000, endedAt: NOW - 300_000 }, {}]) }),
        ],
        synthesis: { status: 'completed', messageId: 'self-caller-syn' },
      }), { status: 'completed', endedAt: NOW }), { onOpenDrawer });
      expect(visibleText(screen.getByTestId('mm-chip'))).toBe('Done6m 41s');
      expect(screen.getByTestId('mm-chip').firstElementChild?.className).toBe('sr-only');
      expect(within(card).queryAllByTestId('mm-row')).toHaveLength(0);
      // A seat per model in plan order, each with the same parts: who, its mark and time, then its
      // latest step's words as plain text, its error, or how it ended.
      const columns = within(card).getAllByTestId('mm-col');
      expect(columns.map((column) => [column.dataset.key, column.dataset.mark, column.querySelector('.seat__title')?.textContent, column.querySelector('.seat__sub')?.textContent, says(column)])).toEqual([
        ['t1', 'done', 'Codex', 'GPT-6.1 Sol', '每个回合排队，合并到开发分支：见 queue.ts 和说明。'],
        ['t2', 'failed', 'Kiro', 'Fable 5.1', 'kiro-cli is not signed in'],
        ['t3', 'done', 'Pi', 'Gemini 4 Argon', 'Batch idle merge'],
        ['t4', 'stopped', 'Claude Code', 'Opus 5.5', 'Stopped'],
      ]);
      expect(columns.map((column) => column.querySelector('.sr-only')?.textContent)).toEqual(['Revised: ', 'Failed: ', 'Revised: ', 'Stopped: ']);
      // A Chinese answer wraps between words over its lines, never inside one (CjkWrap, UX-CT-07); English is left as it is.
      const runs = columns[0].querySelector('.seat__second .cjk-wrap')!.innerHTML.split('<wbr>');
      expect(runs).toContain('开发');
      expect(runs.some((run) => run.startsWith('分支'))).toBe(true);
      expect(columns[2].querySelector('.cjk-wrap')).toBeNull();
      // The step's notice stays on its seat, before the seat's controls.
      expect([...foot(card, 't2').children].map((child) => child.className)).toEqual(['mm-notice', 'seat-links']);
      expect(foot(card, 't2').querySelector('.mm-notice')?.textContent).toBe('The approval waited 5 minutes, so Kiro denied it.');
      expect(['t1', 't3', 't4'].map((key) => foot(card, key).querySelector('.mm-notice'))).toEqual([null, null, null]);
      expect(labels(foot(card, 't2'))).toEqual(['Retry', 'Replace model']);
      // Four go two by two, not three and one; no line joins them.
      expect(columns.map((column) => column.style.getPropertyValue('--seat-span'))).toEqual(['3', '3', '3', '3']);
      expect(card.querySelector('.mm-join')).toBeNull();
      // Opened, the whole text as it was written, and the way to its step in the drawer.
      fireEvent.click(columns[2]);
      expect([...panel(columns[2]).querySelectorAll('li')].map((item) => item.textContent)).toEqual(['idle', 'merge']);
      fireEvent.click(within(panel(columns[2])).getByRole('button', { name: 'Open in Background work' }));
      expect(onOpenDrawer.mock.calls).toEqual([[{ threadKey: 't3', step: 1 }]]);
      onOpenDrawer.mockClear();
      // The synthesis is below: its seat scrolls the chat there and does not open the drawer.
      fireEvent.click(within(foot(card, 'synthesis')).getByRole('button', { name: 'Synthesis below ↓' }));
      expect(scrolls).toEqual([{ nodeId: 'caller', messageId: 'self-caller-syn' }]);
      expect(onOpenDrawer).not.toHaveBeenCalled();
      expect(within(card).getByTestId('mm-synthesis').getAttribute('aria-expanded')).toBe('false');
      // Only the synthesis can be left: no Stop (and a finished run has none anyway).
      expect(within(card).queryByRole('button', { name: 'Stop all' })).toBeNull();
    } finally {
      window.removeEventListener('michi:scroll-to-message', record);
    }
  });

  it('a stopped run marks its branches stopped, not failed, and says the synthesis was not written', () => {
    const { card } = renderCard(run(view({
      phase: 'cancelled', startedAt: NOW - 60_000,
      threads: [sol({ steps: steps(['cancelled', 'pending']) }), fable({ steps: steps(['stopped', 'pending']) })],
    }), { status: 'cancelled', statusDetail: 'Stopped' }));
    expect(seats(card).map((seat) => seat.dataset.mark)).toEqual(['stopped', 'stopped']);
    const synthesis = within(card).getByTestId('mm-synthesis');
    expect([synthesis.dataset.mark, says(synthesis)]).toEqual(['stopped', 'Not written: the run was stopped']);
    expect(card.querySelector('.mm-status')?.textContent).toBe('StoppedRetry');
  });

  it('shows late work as late work, then the addendum it wrote', () => {
    const late = (status: MultiModelStepStatus) => fable({ late: true, childNodeId: 'c2b', steps: steps([status], [{ startedAt: NOW - 12_000, summary: 'Late.' }]) });
    const written = { status: 'completed' as const, messageId: 'self-caller-syn', startedAt: NOW - 100_000, endedAt: NOW - 80_000 };
    const started = { startedAt: NOW - 400_000, reviewRounds: 0 as const };
    const { card, rerender } = renderCard(run(view({
      ...started, phase: 'running', synthesis: written,
      threads: [sol({ steps: steps(['completed'], [{ summary: 'A' }]) }), late('running')],
    })));
    expect(visibleText(screen.getByTestId('mm-chip'))).toBe('Adding 1 late answer12s');
    const synthesis = () => screen.getByTestId('multi-model-card').querySelector('.mm-synthesis') as HTMLElement;
    expect(synthesis().textContent).toContain('Synthesis below ↓');
    expect(card.querySelector('.mm-status')).toBeNull();
    const after = (lastAddendumStatus: 'completed' | 'failed', statusDetail?: string) => rerender(
      <WorkflowDomainProvider api={api()}>
        <MultiModelRunCard identity={identity} run={run(view({
          ...started, phase: 'completed', lastMessageId: 'self-caller-add',
          synthesis: { ...written, addenda: 1, lastAddendumStatus },
          threads: [sol({ steps: steps(['completed'], [{ summary: 'A' }]) }), late('completed')],
        }), { status: 'completed', endedAt: NOW, statusDetail })} />
      </WorkflowDomainProvider>,
    );
    // While the late branch answers, its step's rows; once it answered, its column beside the others.
    expect(screen.getAllByTestId('mm-row').map((row) => row.dataset.key)).toEqual(['t1', 't2']);
    after('completed');
    expect(screen.getAllByTestId('mm-col').map((column) => column.dataset.key)).toEqual(['t1', 't2']);
    expect(visibleText(screen.getByTestId('mm-chip'))).toBe('Done5m 20s');
    expect(screen.getByTestId('mm-addendum').textContent).toBe('Added 1 late answer to the synthesis');
    const scrolls: unknown[] = [];
    const record = (event: Event) => scrolls.push((event as CustomEvent).detail);
    window.addEventListener('michi:scroll-to-message', record);
    fireEvent.click(within(synthesis()).getByRole('button', { name: 'Synthesis below ↓' }));
    window.removeEventListener('michi:scroll-to-message', record);
    expect(scrolls).toEqual([{ nodeId: 'caller', messageId: 'self-caller-add' }]);
    after('failed', "Couldn't add the late answers: boom");
    expect(screen.getByTestId('mm-addendum').textContent).toBe("Couldn't add 1 late answer");
    expect(within(synthesis()).getByRole('button', { name: 'Retry' })).toBeTruthy();
    // Its Retry sits there, not again under the title.
    expect(screen.getByTestId('multi-model-card').querySelector('.mm-status')?.textContent).toBe("Couldn't add the late answers: boom");
  });

  it('a run whose reviews were all skipped shows each branch\'s answer, and says why in it', () => {
    const { card } = renderCard(run(view({
      phase: 'completed', startedAt: NOW - 60_000,
      threads: [
        sol({ steps: steps(['completed', 'skipped'], [{ summary: 'A' }, { error: 'Only one answer, nothing to review' }]) }),
        fable({ steps: steps(['failed', 'skipped'], [{ error: 'x' }, { error: 'Only one answer, nothing to review' }]) }),
      ],
      synthesis: { status: 'completed' },
    }), { status: 'completed', endedAt: NOW }));
    const columns = within(card).getAllByTestId('mm-col');
    expect(columns.map((column) => [column.dataset.step, column.dataset.mark, says(column), column.getAttribute('aria-expanded')])).toEqual([['0', 'done', 'A', 'false'], ['0', 'failed', 'x', 'false']]);
    fireEvent.click(columns[0]);
    expect(panel(columns[0]).textContent).toContain("Didn't take part: Only one answer, nothing to review");
    expect(foot(card, 'synthesis').textContent).toBe('Synthesis below');
  });

  it('an interrupted run says why and retries; Retry waits while turns settle', async () => {
    const detail = 'Interrupted: Michi restarted while this ran. Retry continues it.';
    const interrupted = view({ phase: 'interrupted', startedAt: NOW - 60_000, threads: [sol({ steps: steps(['interrupted', 'pending']) })] });
    const { card, rerender } = renderCard(run(interrupted, { status: 'cancelled', statusDetail: detail }));
    expect(visibleText(screen.getByTestId('mm-chip'))).toBe('Interrupted');
    expect(card.querySelector('.mm-status')?.textContent).toBe(`${detail}Retry`);
    fireEvent.click(within(card.querySelector('.mm-status') as HTMLElement).getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(calls().at(-1)?.slice(0, 2)).toEqual([`${base}/retry`, 'POST']));
    rerender(
      <WorkflowDomainProvider api={api()}>
        <MultiModelRunCard run={run({ ...interrupted, settling: true }, { status: 'cancelled', statusDetail: detail })} identity={identity} />
      </WorkflowDomainProvider>,
    );
    expect((within(screen.getByTestId('multi-model-card').querySelector('.mm-status') as HTMLElement).getByRole('button', { name: 'Retry' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("a row's Retry and Replace model wait while a stopped run's turns settle, not while it runs", () => {
    const rows = [sol({ childNodeId: 'c1', steps: steps(['failed'], [{ error: 'boom' }]) }), fable({ childNodeId: 'c2', steps: steps(['running']) })];
    const disabled = () => {
      const row = foot(screen.getByTestId('multi-model-card'), 't1');
      return ['Retry', 'Replace model'].map((name) => (within(row).getByRole('button', { name }) as HTMLButtonElement).disabled);
    };
    const { rerender } = renderCard(run(view({ phase: 'cancelled', startedAt: NOW - 60_000, reviewRounds: 0, settling: true, threads: rows }), { status: 'cancelled' }));
    expect(disabled()).toEqual([true, true]);
    rerender(
      <WorkflowDomainProvider api={api()}>
        <MultiModelRunCard run={run(view({ phase: 'running', startedAt: NOW - 60_000, reviewRounds: 0, settling: true, threads: rows }))} identity={identity} />
      </WorkflowDomainProvider>,
    );
    expect(disabled()).toEqual([false, false]);
  });

  it('a deleted branch offers only Replace model on its stopped review', () => {
    const { card } = renderCard(run(view({
      phase: 'running', startedAt: NOW - 60_000,
      threads: [
        sol({ childNodeId: 'c1', steps: steps(['completed', 'running']) }),
        fable({ childNodeId: 'c2', branchGone: true, steps: steps(['completed', 'stopped'], [{}, { error: 'Branch was deleted' }]) }),
      ],
    })));
    const row = screen.getAllByTestId('mm-row').find((element) => element.dataset.key === 't2' && element.dataset.step === '1') as HTMLElement;
    expect(says(row)).toBe('Branch was deleted');
    expect(labels(foot(card, 't2'))).toEqual(['Replace model']);
  });

  it('a failed synthesis says why on its seat and offers its Retry there', () => {
    const { card } = renderCard(run(view({
      phase: 'failed', startedAt: NOW - 60_000, reviewRounds: 0,
      threads: [sol({ steps: steps(['completed'], [{ summary: 'A' }]) })], synthesis: { status: 'failed', error: 'boom' },
    }), { status: 'failed', statusDetail: 'The synthesis failed' }));
    const synthesis = within(card).getByTestId('mm-synthesis');
    expect(synthesis.dataset.mark).toBe('failed');
    expect(says(synthesis)).toContain("Couldn't write the synthesis");
    expect(card.querySelector('.mm-status')?.textContent).toBe('The synthesis failed');
    expect(within(foot(card, 'synthesis')).getByRole('button', { name: 'Retry' })).toBeTruthy();
    // Every branch answered: their answers side by side, though the synthesis failed.
    expect(within(card).getAllByTestId('mm-col').map((column) => column.dataset.key)).toEqual(['t1']);
    expect(visibleText(screen.getByTestId('mm-chip'))).toBe('Failed');
  });

  it('a cancelled proposal is one line', () => {
    const { card } = renderCard(run(view({ phase: 'cancelled' }), { status: 'cancelled', statusDetail: 'Replaced by a newer plan' }));
    // The kind is the article's name and the icon's tip, not text.
    expect(card.textContent).toBe('Memory extraction timingReplaced by a newer plan');
    expect(card.getAttribute('aria-label')).toBe('Multi-model plan Memory extraction timing, replaced');
    expect(card.className).toContain('is-compact');
  });
});
