import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReviewDraftInput, ReviewDraftRecord, ReviewRead, ReviewSource, ReviewThread } from 'michi-shared';
import { resetReviewDraftsForTests } from '../../../state/reviewDrafts';
import { useReviewPaneSlots, useReadingOrder } from './reviewSlots';

const drafts = vi.hoisted(() => ({
  fetchReviewDrafts: vi.fn(),
  addReviewDraft: vi.fn(),
  editReviewDraft: vi.fn(),
  removeReviewDraft: vi.fn(),
  prepareReviewSend: vi.fn(),
  sendReviewDrafts: vi.fn(),
}));
vi.mock('../../../services/api/reviewDrafts', () => drafts);
const reads = vi.hoisted(() => ({ fetchReviewRead: vi.fn(), startReviewRead: vi.fn() }));
vi.mock('../../../services/api/reviewReads', () => reads);

const CHAT = 'chat-1';
const CR_KEY = 'cr:CR-100:base..3';
const anchor = { path: 'PkgA/src/time.ts', side: 'new' as const, startLine: 42, endLine: 42, revision: 3, lineText: 'x', contextBefore: [], contextAfter: [] };
const thread: ReviewThread = { id: 'r2p6', resolved: false, anchor, comments: [{ id: 'r2p6', author: 'alex', createdAt: 1, body: 'Midnight?', published: true }] };
const SOURCE: ReviewSource = {
  ref: { kind: 'cr', crId: 'CR-100', pair: { from: 'base', to: 3 } },
  files: [{ path: 'PkgA/src/time.ts', status: 'M', additions: 1, deletions: 1 }],
  threads: [thread],
  cr: { crId: 'CR-100', title: 't', description: '', author: 'bo', revisions: [], latest: 3, reviewers: [], packages: [], checks: [], merged: false, viewer: 'bo' },
};

const READ: ReviewRead = {
  sourceKey: CR_KEY, revision: 3, createdAt: 1, mode: 'full',
  findings: [{ id: 'f1', path: anchor.path, anchor, severity: 'should', confidence: 'verified', title: 'Midnight maps to 1440', detail: 'd', draftComment: 'Midnight maps to 1440.' }],
  priorFeedback: [{ threadId: 'r2p6', label: 'midnight', fate: 'answered' }],
  brief: {
    purpose: { text: 'p', sources: [], confidence: 'verified' }, approach: { text: 'a' }, behavior: [], impact: [],
    risk: { level: 'low', text: 'r' }, tests: [], checked: [], notChecked: [],
    readingOrder: [{ path: 'PkgA/src/time.ts', note: 'first' }],
  },
};

const saved = (input: ReviewDraftInput): ReviewDraftRecord => ({ ...input, workspaceId: 'w', createdAt: 1, updatedAt: 1, state: 'pending' });

function Slots({ chatNodeId, sourceKey = CR_KEY, part }: { chatNodeId: string | null; sourceKey?: string; part: 'thread' | 'overview' | 'line' }) {
  const slots = useReviewPaneSlots();
  const order = useReadingOrder(slots, sourceKey);
  if (part === 'thread') return <>{slots.renderThreadActions?.({ thread, source: SOURCE, sourceKey, chatNodeId })}</>;
  if (part === 'line') return <>{slots.renderLineComposer?.({ anchor, chatNodeId: chatNodeId!, sourceKey, close: () => {} })}</>;
  return (
    <>
      <output data-testid="order">{order?.join(',') ?? ''}</output>
      {slots.renderOverview?.({ source: SOURCE, sourceKey, chatNodeId, openFile: () => {}, viewed: new Set() })}
    </>
  );
}

beforeEach(() => {
  resetReviewDraftsForTests();
  drafts.fetchReviewDrafts.mockResolvedValue([]);
  drafts.addReviewDraft.mockImplementation(async (input: ReviewDraftInput) => saved(input));
  reads.fetchReviewRead.mockResolvedValue({ sourceKey: CR_KEY, state: 'ready', read: READ });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('the Review pane\'s default slots', () => {
  it("a thread card's actions are the draft tray's, for a Review bound to a chat", async () => {
    const { unmount } = render(<Slots chatNodeId={CHAT} part="thread" />);
    const resolve = await screen.findByRole('button', { name: 'Resolve' });
    await waitFor(() => expect((resolve as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(resolve);
    await waitFor(() => expect(drafts.addReviewDraft).toHaveBeenCalledWith(expect.objectContaining({ kind: 'resolve', chatNodeId: CHAT, sourceKey: CR_KEY, threadId: 'r2p6' })));
    expect(screen.getByRole('textbox', { name: 'Ask Michi about this thread' }).getAttribute('placeholder')).toBeNull();
    unmount();
    const { container } = render(<Slots chatNodeId={null} part="thread" />);
    expect(container.textContent).toBe('');
  });

  it('a picked line on a CR becomes a comment draft, elsewhere a question to Michi', async () => {
    const { unmount } = render(<Slots chatNodeId={CHAT} part="line" />);
    const field = await screen.findByRole('textbox', { name: 'Comment on line 42' });
    await waitFor(() => expect((field as HTMLTextAreaElement).disabled).toBe(false));
    fireEvent.change(field, { target: { value: 'Wraps at midnight.' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    await waitFor(() => expect(drafts.addReviewDraft).toHaveBeenCalledWith(expect.objectContaining({ kind: 'comment', sourceKey: CR_KEY, anchor, text: 'Wraps at midnight.' })));
    unmount();
    render(<Slots chatNodeId={CHAT} sourceKey="worktree:ws-1:HEAD" part="line" />);
    expect(await screen.findByRole('textbox', { name: 'Ask Michi about line 42' })).toBeTruthy();
  });

  it("the Overview is Michi's read, with the tray's actions on its cards, and its reading order orders the files", async () => {
    render(<Slots chatNodeId={CHAT} part="overview" />);
    expect(await screen.findByText('Midnight maps to 1440')).toBeTruthy();
    expect(reads.fetchReviewRead).toHaveBeenCalledWith(SOURCE.ref, expect.anything());
    expect(screen.getByRole('textbox', { name: 'Ask Michi about this finding' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Post as comment' })).toBeTruthy();
    // The CR's own author reads it: alex's open thread waits on them.
    expect(screen.getByRole('heading', { name: /For you/ })).toBeTruthy();
    // A thread resolved with no code change.
    expect(screen.getByLabelText(/midnight: Resolved without a code change/)).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId('order').textContent).toBe('PkgA/src/time.ts'));
  });
});
