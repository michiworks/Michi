import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PageDirectoryEntry } from 'michi-shared';
import type { ArtifactEntry, ToolCallState } from '../../../state/chatTypes';
import { resetPageDirectoryForTests } from '../../../state/pages/pageDirectory';
import { resetPageReceiptInvalidationForTests } from '../PageReceipt';

const state = vi.hoisted(() => ({ supported: true, artifacts: [] as ArtifactEntry[], workspaceId: 'ws-r' }));
const openPagePane = vi.hoisted(() => vi.fn());
const listPageDirectory = vi.hoisted(() => vi.fn());
const fetchArtifactHead = vi.hoisted(() => vi.fn());

vi.mock('../../../state/unifiedPages', () => ({ useUnifiedPages: (connectionId: string | null | undefined) => !!connectionId && state.supported }));
vi.mock('../../../state/chatStore', () => ({
  useOptionalChatActions: () => ({ openPagePane }),
  useOptionalChatProjects: () => ({ projects: [{ id: state.workspaceId, artifacts: state.artifacts }] }),
}));
vi.mock('../../../services/api/pages', () => ({ listPageDirectory }));
vi.mock('../../../services/api/artifacts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../services/api/artifacts')>()),
  fetchArtifactHead,
}));
vi.mock('../../../state/pages/revealPageTarget', () => ({ revealPageTarget: vi.fn() }));
vi.mock('./ResourceBody', () => ({
  ResourceBody: ({ source, mode }: { source: { kind: string; path?: string }; mode: string }) =>
    <div data-testid="thumb" data-mode={mode}>{source.path}</div>,
}));

import { TurnReceipts } from '../TurnReceipts';

/** Cards come on screen when the test says so. */
let showCards: () => void = () => {};
class FakeIntersectionObserver {
  private readonly callback: IntersectionObserverCallback;
  private readonly targets: Element[] = [];
  constructor(callback: IntersectionObserverCallback) {
    this.callback = callback;
    const previous = showCards;
    showCards = () => { previous(); this.callback(this.targets.map((target) => ({ isIntersecting: true, target }) as IntersectionObserverEntry), this as unknown as IntersectionObserver); };
  }
  observe(target: Element) { this.targets.push(target); }
  disconnect() { this.targets.length = 0; }
  unobserve() {}
  takeRecords() { return []; }
}

const artifact = (over: Partial<ArtifactEntry>): ArtifactEntry => ({
  id: 'c1', name: 'launch_review', filePath: 'reports/launch.html', type: 'file', source: 'agent', kind: 'embedded', createdAt: 1, updatedAt: 1, ...over,
});
const entry = (over: Partial<PageDirectoryEntry>): PageDirectoryEntry => ({
  id: 'pg-ctx-c1', workspaceId: state.workspaceId, title: 'Launch review', kind: 'html', collection: 'saved', path: 'reports/launch.html',
  aliases: ['launch_review'], notesCount: 2, updatedAt: 1, ...over,
});

const saveArtifact = (id: string, name: string, toolName = 'save_artifact'): ToolCallState => ({
  id, title: `mcp____michi_internal____${toolName}`, status: 'completed', kind: 'other', inputJson: JSON.stringify({ name, path: 'x' }), output: 'Saved.',
} as ToolCallState);
const editPage = (id: string, pageId: string, label: string): ToolCallState => ({
  id, title: 'edit_page', status: 'completed', kind: 'other', inputJson: '{}',
  output: JSON.stringify({
    result: { resource: { kind: 'page', id: pageId }, applied: [{ id: `chg-${id}`, seq: 1, op: 'insert', after: { kind: 'block', exists: true, block: { type: 'markdown', text: label } } }], proposed: [], rejected: [] },
    michiPageWrite: { kind: 'michiPageWrite', resourceKind: 'page', resourceId: pageId, title: 'Launch review', appliedCount: 1, proposedCount: 0, affectedTargetIds: ['b9'] },
  }),
} as ToolCallState);

const cards = () => [...document.querySelectorAll('[data-receipt="page-card"]')];
/** One part of a card as it reads: its title, its @name or address (`ref`), or what the reply did (`state`). */
const part = (card: Element | undefined, name: 'title' | 'ref' | 'state') => card?.querySelector(`.pg-card__${name}`)?.textContent ?? null;
const ledgerRows = () => [...document.querySelectorAll('[data-receipt="page"]')].map((row) => row.textContent);

let seq = 0;
beforeEach(() => {
  seq += 1;
  state.workspaceId = `ws-r${seq}`;
  state.supported = true;
  state.artifacts = [artifact({ pageId: 'pg-ctx-c1' })];
  showCards = () => {};
  vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver);
  listPageDirectory.mockImplementation(async () => ({ items: [entry({ workspaceId: state.workspaceId })], nextCursor: null }));
  fetchArtifactHead.mockResolvedValue({ status: 'ok', text: '<!doctype html><title>What the file calls itself</title>' });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  resetPageDirectoryForTests();
  resetPageReceiptInvalidationForTests();
});

const renderReceipts = (tools: ToolCallState[]) => render(<TurnReceipts tools={tools} workspaceId={state.workspaceId} backendConnectionId="local" />);

describe('a page a reply saved', () => {
  it('shows as a row for the page, read lazily, and opens beside the chat', async () => {
    renderReceipts([saveArtifact('t1', 'launch_review')]);
    expect(cards()).toHaveLength(1);
    // Off screen: the Artifact names it, nothing is read or run.
    expect(part(cards()[0], 'title')).toBe('launch_review');
    expect(part(cards()[0], 'ref')).toBeNull();
    expect(part(cards()[0], 'state')).toBe('Saved');
    expect(screen.queryByTestId('thumb')).toBeNull();
    expect(listPageDirectory).not.toHaveBeenCalled();
    expect(fetchArtifactHead).not.toHaveBeenCalled();
    act(() => showCards());
    // A title the page was given stands, over what its file calls itself.
    await waitFor(() => expect(part(cards()[0], 'title')).toBe('Launch review'));
    await waitFor(() => expect(fetchArtifactHead).toHaveBeenCalled());
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(part(cards()[0], 'title')).toBe('Launch review');
    expect(cards()[0]!.querySelector('.pg-card__meta')?.textContent).toBe('@launch_review Saved');
    // Its kind and file name are not said again in words.
    expect(cards()[0]!.querySelector('.pg-card__text')?.textContent).toBe('Launch review@launch_review Saved');
    expect(screen.getByTestId('thumb').textContent).toBe('reports/launch.html');
    expect(ledgerRows()).toEqual([]);
    const open = screen.getByRole('button', { name: 'Launch review' });
    expect(open.getAttribute('aria-describedby')).toBe(cards()[0]!.querySelector('.pg-card__meta')?.id);
    fireEvent.click(open);
    expect(openPagePane).toHaveBeenCalledWith({ pageId: 'pg-ctx-c1', workspaceId: state.workspaceId, backendConnectionId: 'local', title: 'Launch review' });
  });

  it("is titled by what its file calls itself when the page is titled by its @name", async () => {
    state.artifacts = [artifact({ pageId: 'pg-ctx-c1', filePath: 'docs/launch.md' })];
    listPageDirectory.mockImplementation(async () => ({ items: [entry({ workspaceId: state.workspaceId, title: 'launch_review', kind: 'markdown', path: 'docs/launch.md' })], nextCursor: null }));
    fetchArtifactHead.mockResolvedValue({ status: 'ok', text: '# Launch review: the final design\n\nShip on Friday.' });
    renderReceipts([saveArtifact('t13', 'launch_review')]);
    act(() => showCards());
    await waitFor(() => expect(part(cards()[0], 'title')).toBe('Launch review: the final design'));
    expect(fetchArtifactHead).toHaveBeenCalledTimes(1);
    expect(fetchArtifactHead).toHaveBeenCalledWith(state.workspaceId, 'docs/launch.md');
    expect(part(cards()[0], 'ref')).toBe('@launch_review');
    // A document shows its kind, not a scaled copy of its words.
    expect(screen.queryByTestId('thumb')).toBeNull();
    expect(cards()[0]!.querySelector('.pg-card__glyph svg')).toBeTruthy();
    // The pane it opens keeps the page's own title.
    fireEvent.click(screen.getByRole('button', { name: 'Launch review: the final design' }));
    expect(openPagePane).toHaveBeenCalledWith(expect.objectContaining({ pageId: 'pg-ctx-c1', title: 'launch_review' }));
  });

  it('keeps the @name as the title of a file without a heading, and says when the file is gone', async () => {
    listPageDirectory.mockImplementation(async () => ({ items: [entry({ workspaceId: state.workspaceId, title: 'launch_review' })], nextCursor: null }));
    fetchArtifactHead.mockResolvedValue({ status: 'ok', text: '<!doctype html><body>No title here</body>' });
    const { unmount } = renderReceipts([saveArtifact('t14', 'launch_review')]);
    act(() => showCards());
    await waitFor(() => expect(fetchArtifactHead).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByTestId('thumb')).toBeTruthy());
    expect(part(cards()[0], 'title')).toBe('launch_review');
    expect(part(cards()[0], 'ref')).toBeNull();
    expect(part(cards()[0], 'state')).toBe('Saved');
    unmount();

    listPageDirectory.mockImplementation(async () => ({ items: [entry({ workspaceId: state.workspaceId, title: 'launch_review', updatedAt: 2 })], nextCursor: null }));
    fetchArtifactHead.mockResolvedValue({ status: 'missing' });
    resetPageDirectoryForTests();
    renderReceipts([saveArtifact('t15', 'launch_review')]);
    act(() => showCards());
    await waitFor(() => expect(part(cards()[0], 'state')).toBe('File missing'));
  });

  it('quotes the note a reply added to a saved page, and folds a save and its notes into one card', async () => {
    const { unmount } = renderReceipts([editPage('t2', 'pg-ctx-c1', 'Ship it on Friday')]);
    expect(cards()).toHaveLength(1);
    expect(part(cards()[0], 'state')).toBe('+1 note');
    expect(cards()[0]!.querySelector('.pg-card__quote')?.textContent).toBe('Ship it on Friday');
    expect(ledgerRows()).toEqual([]);
    unmount();

    renderReceipts([saveArtifact('t3', 'launch_review'), editPage('t4', 'pg-ctx-c1', 'First note')]);
    expect(cards()).toHaveLength(1);
    expect(part(cards()[0], 'state')).toBe('Saved · +1 note');
  });

  it('knows a saved page by its id when this window holds no Artifact for it', () => {
    state.artifacts = [];
    renderReceipts([editPage('t5', 'pg-ctx-gone', 'Kept note')]);
    expect(cards()).toHaveLength(1);
    expect(part(cards()[0], 'title')).toBe('Launch review');
    expect(part(cards()[0], 'state')).toBe('+1 note');
  });

  it("falls back to the tool's own pageId line for an Artifact this window does not hold yet", () => {
    state.artifacts = [];
    renderReceipts([{ ...saveArtifact('t12', 'fresh'), output: 'Saved @fresh\npageId: pg-ctx-c9' } as ToolCallState]);
    expect(cards()).toHaveLength(1);
    expect(part(cards()[0], 'title')).toBe('fresh');
    fireEvent.click(screen.getByRole('button', { name: 'fresh' }));
    expect(openPagePane).toHaveBeenCalledWith(expect.objectContaining({ pageId: 'pg-ctx-c9' }));
  });

  it('keeps native page writes as rows, and leaves an Artifact without a page alone', () => {
    state.artifacts = [artifact({ id: 'c2', name: 'old_doc' })];
    renderReceipts([saveArtifact('t6', 'old_doc'), editPage('t7', 'page-native', 'A plan')]);
    expect(cards()).toEqual([]);
    expect(ledgerRows()).toEqual(['Updated Launch review 1 change View']);
  });

  it('runs one HTML thumbnail per reply', async () => {
    state.artifacts = [artifact({ pageId: 'pg-ctx-c1' }), artifact({ id: 'c3', name: 'deck', filePath: 'deck.html', pageId: 'pg-ctx-c3' })];
    listPageDirectory.mockImplementation(async () => ({ items: [entry({ workspaceId: state.workspaceId }), entry({ id: 'pg-ctx-c3', title: 'Deck', path: 'deck.html', aliases: ['deck'], workspaceId: state.workspaceId })], nextCursor: null }));
    renderReceipts([saveArtifact('t8', 'launch_review'), saveArtifact('t9', 'deck', 'update_artifact')]);
    act(() => showCards());
    await waitFor(() => expect(part(cards()[1], 'title')).toBe('Deck'));
    expect(screen.getAllByTestId('thumb').map((thumb) => thumb.textContent)).toEqual(['reports/launch.html']);
    expect(cards()[1]!.querySelector('.pg-card__meta')?.textContent).toBe('@deck Updated');
    expect(cards()[1]!.querySelector('.pg-card__glyph svg')).toBeTruthy();
  });

  it('runs the first HTML page of a reply when a document comes before it, and names a page noted before it was saved', async () => {
    state.artifacts = [artifact({ id: 'c4', name: 'plan', filePath: 'docs/plan.md', pageId: 'pg-ctx-c4' }), artifact({ pageId: 'pg-ctx-c1' })];
    listPageDirectory.mockImplementation(async () => ({ items: [
      entry({ id: 'pg-ctx-c4', title: 'plan', kind: 'markdown', path: 'docs/plan.md', aliases: ['plan'], workspaceId: state.workspaceId }),
      entry({ workspaceId: state.workspaceId }),
    ], nextCursor: null }));
    renderReceipts([saveArtifact('t16', 'plan'), saveArtifact('t17', 'launch_review')]);
    act(() => showCards());
    await waitFor(() => expect(part(cards()[1], 'title')).toBe('Launch review'));
    expect(cards().map((card) => card.getAttribute('data-kind'))).toEqual(['markdown', 'html']);
    expect(cards()[0]!.querySelector('[data-testid="thumb"]')).toBeNull();
    expect(cards()[1]!.querySelector('[data-testid="thumb"]')?.textContent).toBe('reports/launch.html');
    cleanup();

    // The window holds no Artifact for it: the note's receipt comes first, the save that names it second.
    state.artifacts = [];
    renderReceipts([editPage('t18', 'pg-ctx-c9', 'A note'), { ...saveArtifact('t19', 'fresh'), output: 'Saved @fresh\npageId: pg-ctx-c9' } as ToolCallState]);
    expect(cards()).toHaveLength(1);
    expect(part(cards()[0], 'title')).toBe('Launch review');
    expect(cards()[0]!.querySelector('.pg-card__meta')?.textContent).toBe('@fresh Saved · +1 note');
  });
});

describe('on a backend without unified pages', () => {
  it('keeps the receipt row and shows no card', () => {
    state.supported = false;
    renderReceipts([saveArtifact('t10', 'launch_review'), editPage('t11', 'pg-ctx-c1', 'A note')]);
    expect(cards()).toEqual([]);
    expect(ledgerRows()).toEqual(['Updated Launch review 1 change View']);
    expect(listPageDirectory).not.toHaveBeenCalled();
  });
});
