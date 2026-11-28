import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReviewDraftInput, ReviewDraftRecord } from 'michi-shared';
import { resetReviewDraftsForTests } from '../../../state/reviewDrafts';
import { ReviewAskInput, ReviewCardActions, ReviewLineDraftInput } from './ReviewCardActions';

const api = vi.hoisted(() => ({
  fetchReviewDrafts: vi.fn(),
  addReviewDraft: vi.fn(),
  editReviewDraft: vi.fn(),
  removeReviewDraft: vi.fn(),
  prepareReviewSend: vi.fn(),
  sendReviewDrafts: vi.fn(),
}));
vi.mock('../../../services/api/reviewDrafts', () => api);

const CHAT = 'chat-1';
const SOURCE = 'cr:CR-100:base..3';
const anchor = { path: 'PkgA/src/time.ts', side: 'new' as const, startLine: 42, endLine: 42, lineText: 'x', contextBefore: [], contextAfter: [] };
const thread = { id: 'r2p6', resolved: false, anchor, author: 'alex', michiReply: 'Fixed in r3: midnight is 0.' };
const finding = { id: 'f1', anchor, title: 'Midnight maps to 1440', suggestion: { del: ['return h * 60 + m;'], add: ['return (h % 24) * 60 + m;'] }, draftComment: 'Midnight maps to 1440.' };

const saved = (input: ReviewDraftInput): ReviewDraftRecord => ({ ...input, workspaceId: 'w', createdAt: Date.now(), updatedAt: Date.now(), state: 'pending' });

beforeEach(() => {
  resetReviewDraftsForTests();
  api.fetchReviewDrafts.mockResolvedValue([]);
  api.addReviewDraft.mockImplementation(async (input: ReviewDraftInput) => saved(input));
  api.removeReviewDraft.mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

async function ready() {
  await waitFor(() => expect(api.fetchReviewDrafts).toHaveBeenCalled());
  await waitFor(() => expect(screen.getAllByRole('button').every((b) => !(b as HTMLButtonElement).disabled)).toBe(true));
}

describe('ReviewCardActions', () => {
  it("a CR thread's actions: Michi's reply, Reply, Let Michi fix, Resolve, each a draft until Send", async () => {
    render(<ReviewCardActions chatNodeId={CHAT} sourceKey={SOURCE} thread={thread} />);
    await ready();
    const group = screen.getByRole('group', { name: 'Review actions' });
    expect([...group.querySelectorAll('button')].map((b) => b.textContent)).toEqual(["Use Michi's reply", 'Reply', 'Let Michi fix', 'Resolve']);

    const resolve = screen.getByRole('button', { name: 'Resolve' });
    expect(resolve.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(resolve);
    await waitFor(() => expect(resolve.getAttribute('aria-pressed')).toBe('true'));
    expect(api.addReviewDraft).toHaveBeenCalledWith(expect.objectContaining({ kind: 'resolve', chatNodeId: CHAT, sourceKey: SOURCE, threadId: 'r2p6' }));
    // Pressed again, the draft goes.
    fireEvent.click(resolve);
    await waitFor(() => expect(resolve.getAttribute('aria-pressed')).toBe('false'));
    expect(api.removeReviewDraft).toHaveBeenCalledTimes(1);

    const useMichi = screen.getByRole('button', { name: "Use Michi's reply" });
    fireEvent.click(useMichi);
    await waitFor(() => expect(useMichi.getAttribute('aria-pressed')).toBe('true'));
    expect(api.addReviewDraft).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'reply', text: thread.michiReply, fromMichiDraft: true }));
    // Nothing here sends: no prepare, no Send.
    expect(api.prepareReviewSend).not.toHaveBeenCalled();
    expect(api.sendReviewDrafts).not.toHaveBeenCalled();
  });

  it('Reply opens a field without a placeholder; Enter adds the reply, an IME pick does not', async () => {
    render(<ReviewCardActions chatNodeId={CHAT} sourceKey={SOURCE} thread={thread} />);
    await ready();
    const reply = screen.getByRole('button', { name: 'Reply' });
    fireEvent.click(reply);
    expect(reply.getAttribute('aria-expanded')).toBe('true');
    const field = screen.getByRole('textbox', { name: 'Reply to alex' });
    expect(field.getAttribute('placeholder')).toBeNull();
    expect(document.activeElement).toBe(field);
    fireEvent.change(field, { target: { value: '午夜是 0' } });
    fireEvent.keyDown(field, { key: 'Enter', isComposing: true });
    fireEvent.keyDown(field, { key: 'Enter', keyCode: 229 });
    expect(api.addReviewDraft).not.toHaveBeenCalled();
    fireEvent.keyDown(field, { key: 'Enter' });
    await waitFor(() => expect(api.addReviewDraft).toHaveBeenCalledWith(expect.objectContaining({ kind: 'reply', threadId: 'r2p6', text: '午夜是 0' })));
    expect(screen.queryByRole('textbox', { name: 'Reply to alex' })).toBeNull();
    expect(document.activeElement).toBe(reply);
    // The reply waits on the card as a row of its own, removable.
    const row = await screen.findByRole('button', { name: 'Remove Reply: 午夜是 0' });
    fireEvent.click(row);
    await waitFor(() => expect(api.removeReviewDraft).toHaveBeenCalled());
  });

  it("a finding's actions: Apply suggestion, Let Michi fix, Post as comment, Dismiss", async () => {
    render(<ReviewCardActions chatNodeId={CHAT} sourceKey={SOURCE} finding={finding} />);
    await ready();
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Apply suggestion', 'Let Michi fix', 'Post as comment', 'Dismiss']);
    fireEvent.click(screen.getByRole('button', { name: 'Post as comment' }));
    await waitFor(() => expect(api.addReviewDraft).toHaveBeenCalledWith(expect.objectContaining({ kind: 'post', findingId: 'f1', text: 'Midnight maps to 1440.' })));
    fireEvent.click(screen.getByRole('button', { name: 'Apply suggestion' }));
    await waitFor(() => expect(api.addReviewDraft).toHaveBeenLastCalledWith(expect.objectContaining({
      kind: 'apply', text: '- return h * 60 + m;\n+ return (h % 24) * 60 + m;',
    })));
  });

  it('off a CR there is nothing to post or resolve; a resolved thread offers Reopen; a description card offers its update', async () => {
    const { unmount } = render(<ReviewCardActions chatNodeId={CHAT} sourceKey="worktree:w:HEAD" finding={finding} />);
    await ready();
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Apply suggestion', 'Let Michi fix', 'Dismiss']);
    unmount();
    const second = render(<ReviewCardActions chatNodeId={CHAT} sourceKey={SOURCE} thread={{ ...thread, resolved: true }} />);
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Reopen']);
    second.unmount();
    render(<ReviewCardActions chatNodeId={CHAT} sourceKey={SOURCE} description={{ proposed: 'Impact, risk and rollback.' }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Update description' }));
    await waitFor(() => expect(api.addReviewDraft).toHaveBeenCalledWith(expect.objectContaining({ kind: 'desc', text: 'Impact, risk and rollback.', fromMichiDraft: true })));
  });

  it('a merged CR takes no writes: a thread has no actions, a finding only Dismiss', async () => {
    const { container, unmount } = render(<ReviewCardActions chatNodeId={CHAT} sourceKey={SOURCE} thread={thread} readOnly />);
    await waitFor(() => expect(api.fetchReviewDrafts).toHaveBeenCalled());
    expect(container.textContent).toBe('');
    unmount();
    render(<ReviewCardActions chatNodeId={CHAT} sourceKey={SOURCE} finding={finding} readOnly />);
    await ready();
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Dismiss']);
  });

  it('a backend without the tray leaves the actions disabled', async () => {
    api.fetchReviewDrafts.mockResolvedValue('unsupported');
    render(<ReviewCardActions chatNodeId={CHAT} sourceKey={SOURCE} thread={thread} />);
    await waitFor(() => expect(api.fetchReviewDrafts).toHaveBeenCalled());
    await act(async () => {});
    expect(screen.getAllByRole('button').every((b) => (b as HTMLButtonElement).disabled)).toBe(true);
  });
});

describe('ReviewAskInput', () => {
  it('has no placeholder; Enter adds an ask draft and empties the field; an IME pick does not', async () => {
    render(<ReviewAskInput chatNodeId={CHAT} sourceKey={SOURCE} threadId="r2p6" anchor={anchor} />);
    const field = screen.getByRole('textbox', { name: 'Ask Michi' }) as HTMLInputElement;
    await waitFor(() => expect(field.disabled).toBe(false));
    expect(field.getAttribute('placeholder')).toBeNull();
    fireEvent.change(field, { target: { value: '24:00 合法吗' } });
    fireEvent.keyDown(field, { key: 'Enter', isComposing: true });
    expect(api.addReviewDraft).not.toHaveBeenCalled();
    expect(field.value).toBe('24:00 合法吗');
    fireEvent.keyDown(field, { key: 'Enter' });
    await waitFor(() => expect(api.addReviewDraft).toHaveBeenCalledWith(expect.objectContaining({ kind: 'ask', threadId: 'r2p6', text: '24:00 合法吗', chatNodeId: CHAT })));
    expect(field.value).toBe('');
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(api.addReviewDraft).toHaveBeenCalledTimes(1);
  });
});

describe('ReviewLineDraftInput', () => {
  it('on a CR a picked range is a comment, on a merged CR a question to Michi', async () => {
    const done = vi.fn();
    const { unmount } = render(<ReviewLineDraftInput chatNodeId={CHAT} sourceKey={SOURCE} anchor={anchor} onDone={done} />);
    expect(screen.getByRole('textbox', { name: 'Comment on line 42' })).toBeTruthy();
    unmount();
    render(<ReviewLineDraftInput chatNodeId={CHAT} sourceKey={SOURCE} anchor={anchor} onDone={done} readOnly />);
    const field = screen.getByRole('textbox', { name: 'Ask Michi about line 42' }) as HTMLTextAreaElement;
    await waitFor(() => expect(field.disabled).toBe(false));
    fireEvent.change(field, { target: { value: 'why 24?' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    await waitFor(() => expect(api.addReviewDraft).toHaveBeenCalledWith(expect.objectContaining({ kind: 'ask', text: 'why 24?', anchor })));
    expect(done).toHaveBeenCalledTimes(1);
  });
});
