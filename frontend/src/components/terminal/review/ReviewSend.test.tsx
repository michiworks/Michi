import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReviewDraftRecord, ReviewSendPreview, ReviewSendResult } from 'michi-shared';
import { resetReviewDraftsForTests } from '../../../state/reviewDrafts';
import { ReviewSendButton } from './ReviewSend';

const api = vi.hoisted(() => ({
  fetchReviewDrafts: vi.fn(),
  addReviewDraft: vi.fn(),
  editReviewDraft: vi.fn(),
  removeReviewDraft: vi.fn(),
  prepareReviewSend: vi.fn(),
  sendReviewDrafts: vi.fn(),
  ackReviewHandoff: vi.fn(),
}));
vi.mock('../../../services/api/reviewDrafts', () => api);

const chat = vi.hoisted(() => ({ sendMessage: vi.fn(), queueMessage: vi.fn() }));
vi.mock('../../../state/chatStore', () => ({ useOptionalChatActions: () => chat }));

const CHAT = 'chat-1';
const anchor = { path: 'PkgA/src/time.ts', side: 'new' as const, startLine: 42, endLine: 42, lineText: 'x', contextBefore: [], contextAfter: [] };
const draft = (id: string, kind: ReviewDraftRecord['kind'], patch: Partial<ReviewDraftRecord> = {}): ReviewDraftRecord => ({
  id, kind, sourceKey: 'cr:CR-100:base..3', chatNodeId: CHAT, workspaceId: 'w', createdAt: 1, updatedAt: 1, state: 'pending', anchor, ...patch,
});

const preview = (patch: Partial<ReviewSendPreview> = {}): ReviewSendPreview => ({
  chatNodeId: CHAT,
  tray: [draft('d1', 'reply', { threadId: 'r2p6', text: 'Fixed in r3.' }), draft('d2', 'comment', { text: 'Old point.', sourceKey: 'cr:CR-100:base..2' }), draft('d3', 'fix', { threadId: 'r2p6' })],
  drops: [{ id: 'd2', reason: 'newer_revision' }],
  crs: [{ crId: 'CR-100', readable: true, merged: false, latestRevision: 3, reviewers: ['alex', 'sam'] }],
  foreign: [{ crId: 'CR-100', revision: 3, ref: 'r3p1', where: 'src/util.ts:12', text: '<b>Left in the browser.</b>' }],
  blocked: null,
  digest: 'abcdef0123456789',
  ...patch,
});

const handoff = { text: 'Review hand-off: one item…', display: '1. Fix · time.ts:42', ids: ['d3'], omitted: 0 };
const result = (patch: Partial<ReviewSendResult> = {}): ReviewSendResult => ({
  results: [{ id: 'd1', state: 'sent' }, { id: 'd2', state: 'failed', outcome: 'newer_revision' }, { id: 'd3', state: 'sending' }],
  stopped: null,
  handoff,
  ...patch,
});

beforeEach(() => {
  resetReviewDraftsForTests();
  api.fetchReviewDrafts.mockResolvedValue([]);
  api.ackReviewHandoff.mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
  vi.clearAllMocks();
});

describe('ReviewSendButton', () => {
  it('shows the exact list for approval, grouped by where it goes, and sends nothing until Send', async () => {
    api.prepareReviewSend.mockResolvedValue(preview());
    render(<ReviewSendButton chatNodeId={CHAT} count={3} streaming={false} />);
    fireEvent.click(screen.getByRole('button', { name: 'Send 3' }));
    const dialog = await screen.findByRole('dialog', { name: 'Send 2' });
    expect(api.prepareReviewSend).toHaveBeenCalledWith(CHAT);
    const cr = within(dialog).getByRole('region', { name: 'CR-100' });
    expect(within(cr).getByText('Fixed in r3.')).toBeTruthy();
    expect(within(cr).getByText('Seen by alex, sam')).toBeTruthy();
    expect(within(cr).getByText('AL')).toBeTruthy();
    // The stale comment stays listed, struck, with its reason in its tooltip.
    const stale = within(cr).getByText('Old point.').closest('li')!;
    expect(stale.hasAttribute('data-dropped')).toBe(true);
    expect(within(stale).getByText('A newer revision is out')).toBeTruthy();
    // What publishing takes along, as text.
    const also = within(dialog).getByRole('region', { name: 'Also goes out: drafts already in review service' });
    expect(within(also).getByText('<b>Left in the browser.</b>')).toBeTruthy();
    expect(also.querySelector('b')).toBeNull();
    expect(within(within(dialog).getByRole('region', { name: 'Michi' })).getByText('Let Michi fix')).toBeTruthy();
    expect(api.sendReviewDrafts).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Send 2' })).toBeNull());
    expect(api.sendReviewDrafts).not.toHaveBeenCalled();
  });

  it('Send sends the approved ids with the digest, then hands Michi its items as the chat\'s next message', async () => {
    api.prepareReviewSend.mockResolvedValue(preview());
    api.sendReviewDrafts.mockResolvedValue({ ok: true, result: result() });
    render(<ReviewSendButton chatNodeId={CHAT} count={3} streaming={false} />);
    fireEvent.click(screen.getByRole('button', { name: 'Send 3' }));
    const dialog = await screen.findByRole('dialog', { name: 'Send 2' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(api.sendReviewDrafts).toHaveBeenCalledWith({ chatNodeId: CHAT, ids: ['d1', 'd2', 'd3'], foreign: ['CR-100#r3p1'], digest: 'abcdef0123456789' }));
    await waitFor(() => expect(chat.sendMessage).toHaveBeenCalledWith(CHAT, handoff.text, expect.objectContaining({ displayText: handoff.display, keepDraft: true })));
    expect(api.ackReviewHandoff).toHaveBeenCalledWith({ chatNodeId: CHAT, ids: ['d3'], outcome: 'delivered' });
  });

  it('a tray that changed after the approval shows the list again instead of sending', async () => {
    api.prepareReviewSend.mockResolvedValueOnce(preview()).mockResolvedValueOnce(preview({ digest: 'fedcba9876543210', drops: [] }));
    api.sendReviewDrafts.mockResolvedValue({ ok: false, conflict: 'tray_changed' });
    render(<ReviewSendButton chatNodeId={CHAT} count={3} streaming={false} />);
    fireEvent.click(screen.getByRole('button', { name: 'Send 3' }));
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Send 2' })).getByRole('button', { name: 'Send' }));
    expect(await screen.findByRole('dialog', { name: 'Send 3' })).toBeTruthy();
    expect(api.prepareReviewSend).toHaveBeenCalledTimes(2);
    expect(chat.sendMessage).not.toHaveBeenCalled();
  });

  it('an unconfirmed earlier write blocks Send until a check reconciles it', async () => {
    api.prepareReviewSend.mockResolvedValue(preview({ blocked: 'unknown_outcome' }));
    render(<ReviewSendButton chatNodeId={CHAT} count={3} streaming={false} />);
    fireEvent.click(screen.getByRole('button', { name: 'Send 3' }));
    const dialog = await screen.findByRole('dialog', { name: 'Send 2' });
    expect(within(dialog).getByRole('status').textContent).toContain('An earlier write is unconfirmed');
    expect((within(dialog).getByRole('button', { name: 'Send' }) as HTMLButtonElement).disabled).toBe(true);
    api.prepareReviewSend.mockResolvedValue(preview());
    fireEvent.click(within(within(dialog).getByRole('status')).getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect((within(dialog).getByRole('button', { name: 'Send' }) as HTMLButtonElement).disabled).toBe(false));
  });

  it("only Michi's items: no dialog, and a running reply queues the hand-off", async () => {
    const michiOnly = preview({ tray: [draft('d3', 'fix', { threadId: 'r2p6' })], drops: [], foreign: [], crs: [] });
    api.prepareReviewSend.mockResolvedValue(michiOnly);
    api.sendReviewDrafts.mockResolvedValue({ ok: true, result: result({ results: [{ id: 'd3', state: 'sending' }] }) });
    render(<ReviewSendButton chatNodeId={CHAT} count={1} streaming />);
    fireEvent.click(screen.getByRole('button', { name: 'Send 1' }));
    await waitFor(() => expect(chat.queueMessage).toHaveBeenCalledWith(CHAT, expect.objectContaining({ value: handoff.text })));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(chat.sendMessage).not.toHaveBeenCalled();
  });
});
