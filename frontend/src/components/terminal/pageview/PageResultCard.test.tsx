import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PageDirectoryEntry } from 'michi-shared';
import type { ArtifactEntry, ToolCallState } from '../../../state/chatTypes';
import { resetPageDirectoryForTests } from '../../../state/pages/pageDirectory';
import { resetPageReceiptInvalidationForTests } from '../PageReceipt';

const state = vi.hoisted(() => ({ supported: true, artifacts: [] as ArtifactEntry[], workspaceId: 'ws-r' }));
const openPagePane = vi.hoisted(() => vi.fn());
const listPageDirectory = vi.hoisted(() => vi.fn());

vi.mock('../../../state/unifiedPages', () => ({ useUnifiedPages: (connectionId: string | null | undefined) => !!connectionId && state.supported }));
vi.mock('../../../state/chatStore', () => ({
  useOptionalChatActions: () => ({ openPagePane }),
  useOptionalChatProjects: () => ({ projects: [{ id: state.workspaceId, artifacts: state.artifacts }] }),
}));
vi.mock('../../../services/api/pages', () => ({ listPageDirectory }));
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
  it('shows as a card of the page, read lazily, and opens beside the chat', async () => {
    renderReceipts([saveArtifact('t1', 'launch_review')]);
    expect(cards()).toHaveLength(1);
    // Off screen: the Artifact names it, nothing is read or run.
    expect(cards()[0]!.textContent).toContain('Saved as a page');
    expect(cards()[0]!.textContent).toContain('launch_review');
    expect(screen.queryByTestId('thumb')).toBeNull();
    expect(listPageDirectory).not.toHaveBeenCalled();
    act(() => showCards());
    await waitFor(() => expect(cards()[0]!.textContent).toContain('Launch review'));
    expect(cards()[0]!.textContent).toContain('HTML');
    expect(cards()[0]!.textContent).toContain('launch.html · 2 notes');
    expect(screen.getByTestId('thumb').textContent).toBe('reports/launch.html');
    expect(ledgerRows()).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: /Saved as a page/ }));
    expect(openPagePane).toHaveBeenCalledWith({ pageId: 'pg-ctx-c1', workspaceId: state.workspaceId, backendConnectionId: 'local', title: 'Launch review' });
  });

  it('quotes the note a reply added to a saved page, and folds a save and its notes into one card', async () => {
    const { unmount } = renderReceipts([editPage('t2', 'pg-ctx-c1', 'Ship it on Friday')]);
    expect(cards()).toHaveLength(1);
    expect(cards()[0]!.textContent).toContain('Added 1 note');
    expect(cards()[0]!.querySelector('.pg-card__quote')?.textContent).toBe('Ship it on Friday');
    expect(ledgerRows()).toEqual([]);
    unmount();

    renderReceipts([saveArtifact('t3', 'launch_review'), editPage('t4', 'pg-ctx-c1', 'First note')]);
    expect(cards()).toHaveLength(1);
    expect(cards()[0]!.textContent).toContain('Saved as a page, 1 note added');
  });

  it('knows a saved page by its id when this window holds no Artifact for it', () => {
    state.artifacts = [];
    renderReceipts([editPage('t5', 'pg-ctx-gone', 'Kept note')]);
    expect(cards()).toHaveLength(1);
    expect(cards()[0]!.textContent).toContain('Added 1 note');
  });

  it("falls back to the tool's own pageId line for an Artifact this window does not hold yet", () => {
    state.artifacts = [];
    renderReceipts([{ ...saveArtifact('t12', 'fresh'), output: 'Saved @fresh\npageId: pg-ctx-c9' } as ToolCallState]);
    expect(cards()).toHaveLength(1);
    expect(cards()[0]!.textContent).toContain('fresh');
    fireEvent.click(screen.getByRole('button', { name: /Saved as a page/ }));
    expect(openPagePane).toHaveBeenCalledWith(expect.objectContaining({ pageId: 'pg-ctx-c9' }));
  });

  it('keeps native page writes as rows, and leaves an Artifact without a page alone', () => {
    state.artifacts = [artifact({ id: 'c2', name: 'old_doc' })];
    renderReceipts([saveArtifact('t6', 'old_doc'), editPage('t7', 'page-native', 'A plan')]);
    expect(cards()).toEqual([]);
    expect(ledgerRows()).toEqual(['Updated Launch review 1 place View']);
  });

  it('runs one HTML thumbnail per reply', async () => {
    state.artifacts = [artifact({ pageId: 'pg-ctx-c1' }), artifact({ id: 'c3', name: 'deck', filePath: 'deck.html', pageId: 'pg-ctx-c3' })];
    listPageDirectory.mockImplementation(async () => ({ items: [entry({ workspaceId: state.workspaceId }), entry({ id: 'pg-ctx-c3', title: 'Deck', path: 'deck.html', workspaceId: state.workspaceId })], nextCursor: null }));
    renderReceipts([saveArtifact('t8', 'launch_review'), saveArtifact('t9', 'deck', 'update_artifact')]);
    act(() => showCards());
    await waitFor(() => expect(cards()[1]!.textContent).toContain('Deck'));
    expect(screen.getAllByTestId('thumb').map((thumb) => thumb.textContent)).toEqual(['reports/launch.html']);
    expect(cards()[1]!.textContent).toContain('Updated');
    expect(cards()[1]!.querySelector('.pg-card__glyph svg')).toBeTruthy();
  });
});

describe('on a backend without unified pages', () => {
  it('keeps the receipt row and shows no card', () => {
    state.supported = false;
    renderReceipts([saveArtifact('t10', 'launch_review'), editPage('t11', 'pg-ctx-c1', 'A note')]);
    expect(cards()).toEqual([]);
    expect(ledgerRows()).toEqual(['Updated Launch review 1 place View']);
    expect(listPageDirectory).not.toHaveBeenCalled();
  });
});
