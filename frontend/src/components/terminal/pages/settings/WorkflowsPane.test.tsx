import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { WorkflowTemplateLastRunV1, WorkflowTemplateShapeV1 } from 'michi-shared';
import { WorkflowsPane } from './WorkflowsPane';
import { runsShown } from './WorkflowShape';
import { WorkflowLibraryContext, type WorkflowLibraryEntry, type WorkflowLibrarySource } from '../../workflows/workflowScriptCommands';

const chat = vi.hoisted(() => ({ revealNode: vi.fn((_nodeId: string, _opts?: { workspaceId?: string }) => true), selectProject: vi.fn() }));
vi.mock('../../../../state/chatStore', () => ({ useOptionalChatActions: () => chat }));

const FANOUT: WorkflowTemplateShapeV1 = {
  phases: [{ title: 'Split', agents: ['planner'] }, { title: 'Review', agents: ['reviewer'] }, { title: 'Merge', agents: ['editor'] }],
  roles: { planner: { runtime: 'claude' }, reviewer: { runtime: 'codex' }, editor: { runtime: 'claude' } },
  uses: [],
  limits: { tokens: 3_000_000, wallMin: 90, agents: 14 },
  args: ['task'],
};
const LOOP: WorkflowTemplateShapeV1 = {
  phases: [{ title: 'Draft', agents: ['author'] }, { title: 'Review', agents: ['codexRev', 'kiroRev'] }, { title: 'Decide', agents: [] }],
  roles: { author: { runtime: 'claude' }, codexRev: { runtime: 'codex' }, kiroRev: { runtime: 'kiro' } },
  uses: ['loop', 'gate'],
  args: ['task'],
};
const COMPARE: WorkflowTemplateShapeV1 = {
  phases: [{ title: 'Answer', agents: ['t1', 't2'] }, { title: 'Synthesize', agents: ['synth'] }],
  roles: { t1: {}, t2: {}, synth: {} },
  uses: [],
  args: ['question'],
};
const NOW = Date.now();
const RUN: WorkflowTemplateLastRunV1 = {
  runId: 'wr_1', workspaceId: 'ws-1', nodeId: 'n-run', status: 'completed', startedAt: NOW - 3 * 3_600_000 - 4 * 60_000, endedAt: NOW - 3 * 3_600_000,
  phases: [{ title: 'Split', status: 'completed', agents: 1 }, { title: 'Review', status: 'completed', agents: 12 }, { title: 'Merge', status: 'completed', agents: 1 }],
};

const ENTRIES: WorkflowLibraryEntry[] = [
  { name: 'compare-abc', description: 'GPT-6.1 sol, Gemini 3.1 Pro and Sonnet 5 answer, then this chat writes a synthesis', source: 'personal', trust: 'trusted', trustId: 'wt_1', shape: COMPARE },
  { name: 'fanout-review', description: 'Splits a review into parts', whenToUse: 'A change too large for one review', source: 'builtin', trust: 'untrusted', relPath: 'fanout-review.js', shape: FANOUT, lastRun: RUN },
  { name: 'review-loop', description: 'Opus drafts, Codex and Kiro review until both approve', source: 'repo', trust: 'trusted', trustId: 'wt_2', relPath: 'review-loop.js', shape: LOOP },
  { name: 'review-loop', description: 'An older copy', source: 'personal', trust: 'untrusted', shadowed: true },
  { name: 'migrate-callers', description: 'Find callers, change each in a worktree, verify', source: 'personal', trust: 'changed', trustId: 'wt_3', sha256: 'a'.repeat(64) },
];

function source(patch: Partial<WorkflowLibrarySource> = {}) {
  return {
    list: vi.fn<WorkflowLibrarySource['list']>(async () => ENTRIES),
    review: vi.fn<WorkflowLibrarySource['review']>(async () => ({ diff: '--- a/migrate-callers.js\n+++ b/migrate-callers.js\n-  limits: { tokens: 2000000 },\n+  limits: { tokens: 3000000 },', sha256: 'b'.repeat(64) })),
    trust: vi.fn<WorkflowLibrarySource['trust']>(async () => {}),
    revoke: vi.fn<WorkflowLibrarySource['revoke']>(async () => {}),
    ...patch,
  };
}

function renderPane(library: WorkflowLibrarySource | null, onNav = vi.fn()) {
  return render(
    <WorkflowLibraryContext.Provider value={library}>
      <WorkflowsPane workspaceId={expect.getState().currentTestName!} onNav={onNav} />
    </WorkflowLibraryContext.Provider>,
  );
}

async function card(name: string, at = 0) {
  const cards = (await screen.findAllByTestId('workflow-library-entry')).filter((item) => item.querySelector('.wf-lib-name')?.textContent === name);
  return cards[at];
}

async function openDetail(name: string) {
  fireEvent.click(within(await card(name)).getByRole('button', { name }));
  return screen.findByTestId('workflow-detail');
}

beforeEach(() => {
  chat.revealNode.mockClear();
  chat.selectProject.mockClear();
});

describe('Settings › Workflows', () => {
  it('keeps the library visible during a reopen and the refresh after revoke', async () => {
    const list = vi.fn<WorkflowLibrarySource['list']>().mockResolvedValueOnce(ENTRIES).mockImplementation(() => new Promise(() => {}));
    const library = source({ list });
    const first = renderPane(library);
    await screen.findByTestId('workflow-library');
    first.unmount();
    renderPane(library);
    expect(list).toHaveBeenCalledTimes(2);
    await openDetail('compare-abc');
    fireEvent.click(screen.getByRole('button', { name: 'Revoke' }));
    await waitFor(() => expect(list).toHaveBeenCalledTimes(3));
    expect(screen.getByText('compare-abc')).toBeTruthy();
    expect(screen.queryByRole('status', { name: 'Loading' })).toBeNull();
  });

  it('lists each template with where it comes from; only repo and personal ones say whether they are trusted', async () => {
    const library = source();
    renderPane(library);
    const rows = await screen.findAllByTestId('workflow-library-entry');
    expect(library.list).toHaveBeenCalledWith(expect.getState().currentTestName);
    expect(rows.map((row) => [
      row.querySelector('.wf-lib-name')?.textContent,
      row.getAttribute('data-source'),
      [...row.querySelectorAll('.wf-card-top .wf-lib-tag')].map((tag) => tag.textContent),
      [...row.querySelectorAll('.wf-card-end button')].map((button) => button.textContent),
    ])).toEqual([
      ['compare-abc', 'personal', ['Personal', 'Trusted'], []],
      ['fanout-review', 'builtin', ['Built-in'], []],
      ['review-loop', 'repo', ['Repo', 'Trusted'], []],
      ['review-loop', 'personal', [], []],
      ['migrate-callers', 'personal', ['Personal', 'Changed since trusted'], ['Review changes']],
    ]);
    expect(rows[3].hasAttribute('data-shadowed')).toBe(true);
    expect(rows[3].textContent).toContain('Hidden by the repo version');
    expect(within(rows[3]).queryByRole('button')).toBeNull();
  });

  it('draws each card’s steps from meta: a runtime letter per role, a ring where the run chooses, You where you decide', async () => {
    renderPane(source());
    const strip = (await card('review-loop')).querySelector('[data-testid="workflow-shape"]')!;
    expect([...strip.querySelectorAll('.wf-shape-title')].map((title) => title.textContent)).toEqual(['Draft', 'Review', 'You']);
    expect([...strip.querySelectorAll('.wf-shape-step')].map((step) => [...step.querySelectorAll('.mm-avatar')].map((mark) => mark.textContent))).toEqual([['C'], ['X', 'K'], []]);
    expect(strip.querySelectorAll('.wf-gate')).toHaveLength(1);
    expect(within(await card('review-loop')).getByLabelText('Loops')).toBeTruthy();
    const compare = (await card('compare-abc')).querySelector('[data-testid="workflow-shape"]')!;
    expect(compare.querySelectorAll('.mm-avatar')).toHaveLength(0);
    expect(compare.querySelectorAll('.wf-role-open')).toHaveLength(3);
    // Without a shape (meta not a plain literal), the card says what it does instead.
    expect((await card('migrate-callers')).querySelector('[data-testid="workflow-shape"]')).toBeNull();
    expect((await card('migrate-callers')).textContent).toContain('Find callers, change each in a worktree, verify');
  });

  it('a card shows how its last ended run went, and one that never ran shows nothing', async () => {
    renderPane(source());
    expect((await card('fanout-review')).querySelector('.wf-run')!.textContent).toBe('Done· 3h ago');
    expect((await card('review-loop')).querySelector('.wf-run')).toBeNull();
  });

  it('names every workflow that runs at the top with how its last run ended, in words', async () => {
    const failed: WorkflowTemplateLastRunV1 = { ...RUN, status: 'failed' };
    renderPane(source({ list: vi.fn(async () => ENTRIES.map((entry) => entry.name === 'compare-abc' ? { ...entry, lastRun: failed } : entry)) }));
    const top = await screen.findByRole('region', { name: 'Last runs' });
    // The hidden copy of review-loop does not count.
    expect(top.textContent).toContain('4 workflows');
    expect(within(top).getAllByRole('listitem').map((item) => [item.getAttribute('data-outcome'), item.textContent])).toEqual([
      ['failed', 'compare-abcFailed'], ['completed', 'fanout-reviewDone'], ['none', 'review-loopNot run'], ['none', 'migrate-callersNot run'],
    ]);
  });

  it('gives the last place at the top to how many more there are', () => {
    const names = (count: number) => Array.from({ length: count }, (_, index) => index);
    expect(runsShown(names(8))).toEqual({ shown: names(8), more: 0 });
    expect(runsShown(names(12))).toEqual({ shown: names(7), more: 5 });
  });

  it('the detail draws the graph with the last run on its steps; Open run opens the chat it ran in', async () => {
    const onNav = vi.fn();
    renderPane(source(), onNav);
    const detail = await openDetail('fanout-review');
    expect(screen.getByRole('heading', { name: 'fanout-review' })).toBeTruthy();
    expect(screen.getByText('Built-in workflow · Shows a plan card')).toBeTruthy();
    expect(within(detail).getByText('A change too large for one review')).toBeTruthy();
    expect(detail.querySelector('.wf-detail-command code')!.textContent).toBe('/fanout-review <task>');
    const steps = within(detail).getByTestId('workflow-steps');
    expect([...steps.querySelectorAll('.wf-step')].map((step) => [step.querySelector('.wf-step-title')?.textContent, step.querySelector('.wf-step-outcome .sr-only')?.textContent])).toEqual([
      ['Split', 'Done, 1 agent'],
      ['Review', 'Done, 12 agents'],
      ['Merge', 'Done, 1 agent'],
    ]);
    expect([...steps.querySelectorAll('.wf-step-role-runtime')].map((runtime) => runtime.textContent)).toEqual(['Claude', 'Codex', 'Claude']);
    expect(detail.querySelector('.wf-detail-run .wf-run')!.textContent).toBe('Done· 3h ago · 4m 00s');
    expect(screen.getByText('3M tokens · 90 min · 14 agents')).toBeTruthy();
    expect(screen.getByText('Built into Michi')).toBeTruthy();
    fireEvent.click(within(detail).getByRole('button', { name: 'Open run' }));
    expect(chat.revealNode).toHaveBeenCalledWith('n-run', { workspaceId: expect.getState().currentTestName });
    expect(onNav).toHaveBeenCalledWith('dashboard');
  });

  it('a role meta gives no runtime reads Chosen per run; a gate step reads You decide', async () => {
    renderPane(source());
    let detail = await openDetail('compare-abc');
    expect([...detail.querySelectorAll('.wf-step-role-runtime')].map((runtime) => runtime.textContent)).toEqual(['Chosen per run', 'Chosen per run', 'Chosen per run']);
    expect(screen.getByText('Personal workflow · Trusted: runs without a plan card')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Workflows' }));
    detail = await openDetail('review-loop');
    expect(within(detail).getByText('You decide')).toBeTruthy();
    expect(within(detail).queryByRole('button', { name: 'Open run' })).toBeNull();
    expect(screen.getByText('.michi/workflows/review-loop.js')).toBeTruthy();
  });

  it('Back returns to the list with focus on the card it opened', async () => {
    renderPane(source());
    await openDetail('review-loop');
    fireEvent.click(screen.getByRole('button', { name: 'Workflows' }));
    await screen.findByTestId('workflow-library');
    await waitFor(() => expect(document.activeElement?.textContent).toBe('review-loop'));
    expect(screen.queryByTestId('workflow-detail')).toBeNull();
  });

  it('View script shows the whole script without Trust', async () => {
    const library = source({ review: vi.fn<WorkflowLibrarySource['review']>(async () => ({ diff: '+export const meta = {}', sha256: 'c'.repeat(64), whole: true })) });
    renderPane(library);
    await openDetail('fanout-review');
    fireEvent.click(screen.getByRole('button', { name: 'View script' }));
    const dialog = await screen.findByRole('dialog', { name: '/fanout-review' });
    await waitFor(() => expect(within(dialog).getByTestId('workflow-review-diff').textContent).toContain('export const meta = {}'));
    expect(within(dialog).queryByRole('button', { name: 'Trust this version' })).toBeNull();
    expect(library.review).toHaveBeenCalledWith(ENTRIES[1], expect.getState().currentTestName);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(dialog.closest('.ui-modal-positioner[inert]')?.isConnected).toBe(true);
  });

  it('Review changes shows the diff; Trust this version trusts the version reviewed and reloads', async () => {
    const library = source();
    renderPane(library);
    fireEvent.click(await screen.findByRole('button', { name: 'Review changes' }));
    const dialog = await screen.findByRole('dialog', { name: 'Review /migrate-callers' });
    await waitFor(() => expect(within(dialog).getByTestId('workflow-review-diff').textContent).toContain('+  limits: { tokens: 3000000 },'));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Trust this version' }));
    await waitFor(() => expect(library.trust).toHaveBeenCalledWith(ENTRIES[4], expect.getState().currentTestName, 'b'.repeat(64)));
    await waitFor(() => expect(library.list).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Review /migrate-callers' })).toBeNull());
  });

  it('Revoke drops trust and reloads; a refusal says so, with the reason under Details', async () => {
    const revoke = vi.fn<WorkflowLibrarySource['revoke']>(async () => { throw new Error('Only the Michi app can change trust'); });
    const library = source({ revoke });
    renderPane(library);
    await openDetail('compare-abc');
    fireEvent.click(screen.getByRole('button', { name: 'Revoke' }));
    expect(revoke).toHaveBeenCalledWith(ENTRIES[0], expect.getState().currentTestName);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe('Couldn’t revoke trust');
    expect(alert.parentElement!.querySelector('details pre')!.textContent).toBe('Only the Michi app can change trust');
  });

  it('retries the selected workflow when its review fails', async () => {
    const review = vi.fn<WorkflowLibrarySource['review']>()
      .mockRejectedValueOnce(new Error('Review unavailable'))
      .mockResolvedValue({ diff: '+export const meta = {}', sha256: 'b'.repeat(64) });
    const library = source({ review });
    renderPane(library);
    fireEvent.click(await screen.findByRole('button', { name: 'Review changes' }));
    const dialog = screen.getByRole('dialog', { name: 'Review /migrate-callers' });
    const alert = await within(dialog).findByRole('alert');
    expect(alert.textContent).toBe('Couldn’t load the script');
    expect(alert.parentElement!.querySelector('details pre')!.textContent).toBe('Review unavailable');
    fireEvent.click(within(alert.parentElement!).getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(within(dialog).queryByRole('alert')).toBeNull());
    expect(review).toHaveBeenCalledTimes(2);
    expect(library.review).toHaveBeenLastCalledWith(ENTRIES[4], expect.getState().currentTestName);
  });

  it('a review of the whole file says so', async () => {
    const library = source({ review: vi.fn<WorkflowLibrarySource['review']>(async () => ({ diff: '+export const meta = {}', sha256: 'c'.repeat(64), whole: true })) });
    renderPane(library);
    fireEvent.click(await screen.findByRole('button', { name: 'Review changes' }));
    const dialog = await screen.findByRole('dialog', { name: 'Review /migrate-callers' });
    expect((await within(dialog).findByText(/This is the whole script as it is now/)).textContent).toContain('It changed since you trusted it.');
  });

  it('a failed load offers Retry; no source says the backend has not loaded its workflows', async () => {
    const list = vi.fn<WorkflowLibrarySource['list']>().mockRejectedValueOnce(new Error('HTTP 500')).mockRejectedValueOnce('down').mockResolvedValue([]);
    const library = source({ list });
    const { unmount } = renderPane(library);
    let alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe('Couldn’t load the workflows');
    expect(alert.parentElement!.querySelector('details pre')!.textContent).toBe('HTTP 500');
    fireEvent.click(within(alert.parentElement!).getByRole('button', { name: 'Retry' }));
    // A failure with no words of its own has no Details, and no stand-in for them.
    alert = await screen.findByRole('alert');
    expect(alert.querySelector('span')!.textContent).toBe('Couldn’t load the workflows');
    expect(alert.querySelector('details')).toBeNull();
    fireEvent.click(within(alert).getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText(/No workflows yet/)).toBeTruthy();
    unmount();
    renderPane(null);
    expect(screen.getByRole('button', { name: /Experimental/ })).toBeTruthy();
  });
});
