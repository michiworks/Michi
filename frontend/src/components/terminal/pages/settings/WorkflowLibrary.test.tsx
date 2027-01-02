import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { WorkflowTemplateShapeV1 } from 'michi-shared';
import { WorkflowScriptsMissingError, WorkflowScriptsOffError } from '../../../../services/api/workflowScripts';
import { useWorkflowLibrary, WorkflowDetailLevel, WorkflowGroup, workflowKey } from './WorkflowLibrary';
import { WorkflowLibraryContext, type WorkflowLibraryEntry, type WorkflowLibrarySource } from '../../workflows/workflowScriptCommands';

const agents = vi.hoisted(() => ({ on: true }));
vi.mock('../../../../state/workflowScriptsAvailability', () => ({ useWorkflowsSettingsShown: () => agents.on }));
beforeEach(() => { agents.on = true; });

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
const ENTRIES: WorkflowLibraryEntry[] = [
  { name: 'compare-abc', description: 'GPT-6.1 sol, Gemini 3.1 Pro and Sonnet 5 answer, then this chat writes a synthesis', source: 'personal', trust: 'trusted', trustId: 'wt_1', shape: COMPARE },
  { name: 'fanout-review', description: 'Splits a review into parts', whenToUse: 'A change too large for one review', source: 'builtin', trust: 'untrusted', relPath: 'fanout-review.js', shape: FANOUT },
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

/** The list and the level it opens, as Settings › Skills puts them on its page. */
function Library({ query = '' }: { query?: string }) {
  const library = useWorkflowLibrary(expect.getState().currentTestName!, 'local');
  const [open, setOpen] = useState<string | null>(null);
  if (!library) return <p>No workflows here</p>;
  const entry = library.entries?.find((item) => workflowKey(item) === open);
  return entry ? <WorkflowDetailLevel entry={entry} library={library} onBack={() => setOpen(null)} />
    : <WorkflowGroup library={library} query={query} onOpen={(item) => setOpen(workflowKey(item))} />;
}

function renderPane(library: WorkflowLibrarySource | null, query?: string) {
  return render(
    <WorkflowLibraryContext.Provider value={library}>
      <Library query={query} />
    </WorkflowLibraryContext.Provider>,
  );
}

async function card(name: string, at = 0) {
  const cards = (await screen.findAllByTestId('workflow-library-entry')).filter((item) => item.querySelector('.settings-history__title')?.textContent === `/${name}`);
  return cards[at];
}

async function openDetail(name: string) {
  fireEvent.click(within(await card(name)).getByRole('button', { name: `/${name}` }));
  return screen.findByTestId('workflow-detail');
}

describe('the workflows of Settings › Skills', () => {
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
      row.querySelector('.settings-history__title')?.textContent,
      row.getAttribute('data-source'),
      [...row.querySelectorAll('.wf-card-top .wf-lib-tag')].map((tag) => tag.textContent),
      [...row.querySelectorAll('.wf-card-end button')].map((button) => button.textContent),
    ])).toEqual([
      ['/compare-abc', 'personal', ['Personal', 'Trusted'], []],
      ['/fanout-review', 'builtin', ['Built-in'], []],
      ['/review-loop', 'repo', ['Repo', 'Trusted'], []],
      ['/review-loop', 'personal', ['Personal'], []],
      ['/migrate-callers', 'personal', ['Personal', 'Changed since trusted'], ['Review changes']],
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

  it('the detail draws the graph, with the command, limits and where the script lives', async () => {
    renderPane(source());
    const detail = await openDetail('fanout-review');
    expect(screen.getByRole('heading', { name: 'fanout-review' })).toBeTruthy();
    expect(screen.getByText('Built-in workflow')).toBeTruthy();
    expect(within(detail).getByText('A change too large for one review')).toBeTruthy();
    expect(detail.querySelector('.wf-detail-command code')!.textContent).toBe('/fanout-review <task>');
    const steps = within(detail).getByTestId('workflow-steps');
    expect([...steps.querySelectorAll('.wf-step-title')].map((title) => title.textContent)).toEqual(['Split', 'Review', 'Merge']);
    expect([...steps.querySelectorAll('.wf-step-role-runtime')].map((runtime) => runtime.textContent)).toEqual(['Claude', 'Codex', 'Claude']);
    expect(screen.getByText('3M tokens · 90 min · 14 agents')).toBeTruthy();
    expect(screen.getByText('Built into Michi')).toBeTruthy();
  });

  it('a role meta gives no runtime reads Chosen per run; a gate step reads You decide', async () => {
    renderPane(source());
    let detail = await openDetail('compare-abc');
    expect([...detail.querySelectorAll('.wf-step-role-runtime')].map((runtime) => runtime.textContent)).toEqual(['Chosen per run', 'Chosen per run', 'Chosen per run']);
    expect(screen.getByText('Personal workflow · Trusted: runs without a plan card')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Skills' }));
    detail = await openDetail('review-loop');
    expect(within(detail).getByText('You decide')).toBeTruthy();
    expect(screen.getByText('.michi/workflows/review-loop.js')).toBeTruthy();
  });

  it('marks the search in the names and lists only what matches', async () => {
    renderPane(source(), 'loop approve');
    expect((await screen.findAllByTestId('workflow-library-entry')).map((row) => row.querySelector('.settings-history__title')?.textContent)).toEqual(['/review-loop']);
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

  it('a failed load offers Retry in the group', async () => {
    const list = vi.fn<WorkflowLibrarySource['list']>().mockRejectedValueOnce(new Error('HTTP 500')).mockRejectedValueOnce('down').mockResolvedValue([]);
    const library = source({ list });
    renderPane(library);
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
  });

  it.each([
    ['agents are off', () => { agents.on = false; return source(); }],
    ['this window has no source', () => null],
    ['the backend has workflows off', () => source({ list: async () => { throw new WorkflowScriptsOffError(); } })],
    ['the backend is from before them', () => source({ list: async () => { throw new WorkflowScriptsMissingError(); } })],
  ])('shows nothing where %s', async (_case, library) => {
    renderPane(library());
    expect(await screen.findByText('No workflows here')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
