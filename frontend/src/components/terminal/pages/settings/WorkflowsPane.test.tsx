import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { WorkflowsPane } from './WorkflowsPane';
import { WorkflowLibraryContext, type WorkflowLibraryEntry, type WorkflowLibrarySource } from '../../workflows/workflowScriptCommands';

const ENTRIES: WorkflowLibraryEntry[] = [
  { name: 'compare-abc', description: 'GPT-6.1 sol, Gemini 3.1 Pro and Sonnet 5 answer, then this chat writes a synthesis', source: 'personal', trust: 'trusted', trustId: 'wt_1' },
  { name: 'compare', description: 'Several models answer, then this chat writes a synthesis', source: 'builtin', trust: 'untrusted' },
  { name: 'review-loop', description: 'Opus drafts, Codex and Kiro review until both approve', source: 'repo', trust: 'trusted', trustId: 'wt_2' },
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

function renderPane(library: WorkflowLibrarySource | null) {
  return render(
    <WorkflowLibraryContext.Provider value={library}>
      <WorkflowsPane workspaceId={expect.getState().currentTestName!} />
    </WorkflowLibraryContext.Provider>,
  );
}

describe('Settings › Workflows', () => {
  it('keeps the library visible during a reopen and the refresh after revoke', async () => {
    const list = vi.fn<WorkflowLibrarySource['list']>().mockResolvedValueOnce(ENTRIES).mockImplementation(() => new Promise(() => {}));
    const library = source({ list });
    const first = renderPane(library);
    await screen.findByTestId('workflow-library');
    first.unmount();
    renderPane(library);
    expect(list).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getAllByRole('button', { name: 'Revoke' })[0]);
    await waitFor(() => expect(list).toHaveBeenCalledTimes(3));
    expect(screen.getByText('compare-abc')).toBeTruthy();
    expect(screen.queryByRole('status', { name: 'Loading' })).toBeNull();
  });

  it('lists each template with where it comes from and whether it runs without a plan card', async () => {
    const library = source();
    renderPane(library);
    const rows = await screen.findAllByTestId('workflow-library-entry');
    expect(library.list).toHaveBeenCalledWith(expect.getState().currentTestName);
    expect(rows.map((row) => [row.querySelector('.wf-lib-name')?.textContent, row.getAttribute('data-source'), row.querySelector('.wf-lib-trust')?.textContent])).toEqual([
      ['compare-abc', 'personal', 'TrustedRevoke'],
      ['compare', 'builtin', 'Shows a plan card: the agent picks the models'],
      ['review-loop', 'repo', 'TrustedRevoke'],
      ['review-loop', 'personal', '—'],
      ['migrate-callers', 'personal', 'Changed since trustedReview changes'],
    ]);
    expect(rows[3].hasAttribute('data-shadowed')).toBe(true);
    expect(rows[3].textContent).toContain('Hidden by the repo version');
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
    const [first] = await screen.findAllByTestId('workflow-library-entry');
    fireEvent.click(within(first).getByRole('button', { name: 'Revoke' }));
    expect(revoke).toHaveBeenCalledWith(ENTRIES[0], expect.getState().currentTestName);
    expect((await within(first).findByRole('alert')).textContent).toBe('Couldn’t revoke trust');
    expect(first.querySelector('details pre')!.textContent).toBe('Only the Michi app can change trust');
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
