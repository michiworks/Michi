import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MotionConfig, MotionGlobalConfig } from 'motion/react';
import type { ChatNodeState } from '../../state/chatTypes';
import { buildSlashEntries, type SlashEntry } from '../../state/slashEntries';
import { API_BASE_URL } from '../../config/env';
import { PaneComposerPreBlocks } from './PaneComposerPreBlocks';

// The shell's active workspace; a pane's attachments live in the pane's own one.
vi.mock('../../state/chatStore', () => ({
  useChatProjects: () => ({ activeProject: { id: 'ws-user' } }),
}));

function renderQueue(overrides: Partial<React.ComponentProps<typeof PaneComposerPreBlocks>> = {}) {
  const node: ChatNodeState = {
    nodeId: 'n1',
    kind: 'chat',
    chatId: 'chat-1',
    projectId: 'p1',
    messages: [],
    followUps: [],
    status: 'streaming',
    pendingQueued: [{
      id: 'q1',
      value: 'Refine the running turn',
      mentions: [],
      attachments: [],
      queuedAt: 1,
    }],
  };
  const props: React.ComponentProps<typeof PaneComposerPreBlocks> = {
    node,
    quoteMaxLines: 2,
    quotedText: null,
    pendingAttachments: [],
    canSteerQueued: true,
    steeringQueued: false,
    onSteerQueued: vi.fn(),
    onRestoreQueued: vi.fn(),
    onSendQueuedNow: vi.fn(),
    onEditPendingComment: vi.fn(),
    onRemovePendingComment: vi.fn(),
    onDismissQuote: vi.fn(),
    onRemovePendingAttachment: vi.fn(),
    ...overrides,
  };
  render(<PaneComposerPreBlocks {...props} />);
  return props;
}

describe('PaneComposerPreBlocks queue', () => {
  const nodeWith = (rest: Partial<ChatNodeState>): ChatNodeState => ({ nodeId: 'n1', kind: 'chat', chatId: 'chat-1', projectId: 'p1', messages: [], followUps: [], status: 'streaming', ...rest });
  const queuedEntry = (id: string, value: string) => ({ id, value, mentions: [], attachments: [], queuedAt: 1 });
  const caption = () => document.querySelector('.t-queue-cap > span')!.textContent;
  const lines = () => within(screen.getByRole('list', { name: 'Queued messages' })).getAllByRole('button');

  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('keeps the message queued and offers an explicit Steer now action', () => {
    const props = renderQueue();
    expect(caption()).toBe('Queued · sends when the reply ends');
    fireEvent.click(screen.getByRole('button', { name: 'Steer now' }));
    expect(props.onSteerQueued).toHaveBeenCalledWith(['q1']);
  });

  it('says once that several messages go as one, and steers them together', () => {
    const props = renderQueue({ node: nodeWith({ pendingQueued: [queuedEntry('q1', 'first'), queuedEntry('q2', 'second')] }) });
    expect(caption()).toBe('2 queued · sent as one message when the reply ends');
    expect(lines().map((line) => line.getAttribute('aria-label'))).toEqual(['Edit queued message: first', 'Edit queued message: second']);
    expect(screen.getAllByRole('button', { name: /^(Steer|Send) now$/ })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Steer now' }));
    expect(props.onSteerQueued).toHaveBeenCalledWith(['q1', 'q2']);
  });

  it('a queue a skill splits goes in order, and Steer now takes only what goes next', () => {
    const slashEntries = buildSlashEntries({ runtimeId: 'kiro', catalog: { commands: [], skills: [
      { id: 'library:review', name: 'review', description: 'Review', origin: 'library', userInvocable: true, modelInvocable: true, enabled: true },
    ] } });
    const props = renderQueue({ slashEntries, node: nodeWith({ runtimeId: 'kiro', pendingQueued: [
      queuedEntry('q1', 'first'), queuedEntry('q2', 'second'), queuedEntry('q3', '/review the diff'), queuedEntry('q4', 'last'),
    ] }) });
    expect(caption()).toBe('4 queued · sent in order as replies end');
    fireEvent.click(screen.getByRole('button', { name: 'Steer now' }));
    expect(props.onSteerQueued).toHaveBeenCalledWith(['q1', 'q2']);
  });

  it('a queue a Stop paused says so and offers Send now', () => {
    const props = renderQueue({ node: nodeWith({
      status: 'idle', queueErrored: true, queueStopped: true,
      pendingQueued: [queuedEntry('q1', 'then push it')],
    }) });
    expect(caption()).toBe('Paused after Stop');
    expect(document.querySelector('.t-queue')!.getAttribute('data-tone')).toBe('stopped');
    fireEvent.click(screen.getByRole('button', { name: 'Send now' }));
    expect(props.onSendQueuedNow).toHaveBeenCalled();
  });

  it('a queue a failed reply paused says so, and is neither steered nor sent while a turn runs', () => {
    renderQueue({ node: nodeWith({
      queueErrored: true,
      pendingQueued: [queuedEntry('q1', 'first'), queuedEntry('q2', 'second')],
    }) });
    expect(caption()).toBe('Paused · the reply failed · 2 queued');
    expect(document.querySelector('.t-queue')!.getAttribute('data-tone')).toBe('failed');
    expect(screen.queryByRole('button', { name: /^(Steer|Send) now$/ })).toBeNull();
  });

  it.each([
    ['its request is sent', { steeringQueued: true }, {}],
    ['the store marks its entries', {}, { steering: true }],
  ])('while a steer is on its way (%s) the action is busy and the lines wait', (_when, flag, mark) => {
    const props = renderQueue({ ...flag, node: nodeWith({ pendingQueued: [{ ...queuedEntry('q1', 'first'), ...mark }] }) });
    const steer = screen.getByRole('button', { name: 'Steering…' });
    expect(steer.getAttribute('aria-busy')).toBe('true');
    fireEvent.click(steer);
    expect(props.onSteerQueued).not.toHaveBeenCalled();
    const [line] = lines();
    expect(line.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(line);
    expect(props.onRestoreQueued).not.toHaveBeenCalled();
    // It no longer waits for the reply's end.
    expect(caption()).toBe('Queued');
  });

  it('while a steer takes part of the queue, the caption does not say the rest goes with it', () => {
    renderQueue({ node: nodeWith({ pendingQueued: [
      { ...queuedEntry('q1', 'first'), steering: true }, { ...queuedEntry('q2', 'second'), steering: true }, queuedEntry('q3', 'later'),
    ] }) });
    expect(caption()).toBe('3 queued');
    expect(lines().map((line) => line.getAttribute('aria-disabled'))).toEqual(['true', 'true', 'true']);
  });

  it('a line shows what its message carries, and names a message that is only files by them', () => {
    const file = (name: string) => ({ name, absPath: `/w/.attachments/${name}` });
    renderQueue({ node: nodeWith({ pendingQueued: [
      { ...queuedEntry('q1', 'see\n  the log'), attachments: [file('build.log')] },
      { ...queuedEntry('q2', ''), attachments: [file('a.png'), file('b.png')] },
    ] }) });
    const [first, second] = lines();
    expect(first.querySelector('.t-queue-text')!.textContent).toBe('see the log');
    expect(first.querySelector('.t-queue-att')!.textContent).toBe('build.log');
    expect(second.getAttribute('aria-label')).toBe('Edit queued message: 2 files');
    expect(second.querySelector('.t-queue-att')!.getAttribute('title')).toBe('a.png\nb.png');
    expect(second.querySelector('.t-queue-text')!.hasAttribute('data-stand-in')).toBe(false);
  });

  it('a message that is only comments is a line that says so', () => {
    const comment = (id: string) => ({ id, quotedText: `passage ${id}`, body: `reply ${id}`, createdAt: 1 });
    renderQueue({ node: nodeWith({ pendingQueued: [
      { ...queuedEntry('q1', ''), comments: [comment('c1'), comment('c2')], commentBlock: 'two comments' },
      { ...queuedEntry('q2', ''), comments: [comment('c3')], commentBlock: 'one comment', attachments: [{ name: 'build.log', absPath: '/w/.attachments/build.log' }] },
      { ...queuedEntry('q3', 'with words'), comments: [comment('c4')], commentBlock: 'one comment' },
    ] }) });
    const [onlyComments, commentAndFile, withWords] = lines();
    expect(onlyComments.getAttribute('aria-label')).toBe('Edit queued message: 2 comments');
    expect(onlyComments.querySelector('.t-queue-text')!.textContent).toBe('2 comments');
    expect(onlyComments.querySelector('.t-queue-text')!.hasAttribute('data-stand-in')).toBe(true);
    expect(commentAndFile.getAttribute('aria-label')).toBe('Edit queued message: 1 comment, build.log');
    // Its own words name a message that has them.
    expect(withWords.getAttribute('aria-label')).toBe('Edit queued message: with words');
    expect(withWords.querySelector('.t-queue-text')!.hasAttribute('data-stand-in')).toBe(false);
  });
});

describe('PaneComposerPreBlocks queue leaving', () => {
  const queuedNode = (pendingQueued: ChatNodeState['pendingQueued'], nodeId = 'n1', runtimeId?: string): ChatNodeState => ({
    nodeId,
    kind: 'chat',
    chatId: 'chat-1',
    projectId: 'p1',
    ...(runtimeId ? { runtimeId } : {}),
    messages: [],
    followUps: [],
    status: 'streaming',
    pendingQueued,
  });
  const queuedEntry = (id: string, value: string) => ({ id, value, mentions: [], attachments: [], queuedAt: 1 });
  const entry = queuedEntry('q1', 'Refine the running turn');

  function mount(entries = [entry], nodeId = 'n1', chat: { runtimeId?: string; slashEntries?: readonly SlashEntry[]; reducedMotion?: boolean } = {}) {
    const onRestoreQueued = vi.fn();
    const props = (node: ChatNodeState): React.ComponentProps<typeof PaneComposerPreBlocks> => ({
      node,
      quoteMaxLines: 2,
      quotedText: null,
      pendingAttachments: [],
      canSteerQueued: true,
      slashEntries: chat.slashEntries,
      steeringQueued: false,
      onSteerQueued: vi.fn(),
      onRestoreQueued,
      onSendQueuedNow: vi.fn(),
      onEditPendingComment: vi.fn(),
      onRemovePendingComment: vi.fn(),
      onDismissQuote: vi.fn(),
      onRemovePendingAttachment: vi.fn(),
    });
    const ui = (node: ChatNodeState) => (chat.reducedMotion
      ? <MotionConfig reducedMotion="always"><PaneComposerPreBlocks {...props(node)} /></MotionConfig>
      : <PaneComposerPreBlocks {...props(node)} />);
    const view = render(ui(queuedNode(entries, nodeId, chat.runtimeId)));
    return {
      drain: (left: ChatNodeState['pendingQueued'] = []) => view.rerender(ui(queuedNode(left, nodeId, chat.runtimeId))),
      onRestoreQueued,
      container: view.container,
    };
  }

  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('a drained queue folds away out of reach', async () => {
    const { drain } = mount();
    const block = screen.getByText('Refine the running turn').closest('.t-queue') as HTMLElement;
    drain();
    // Still on screen while it folds away, but not reachable.
    expect(block.getAttribute('aria-hidden')).toBe('true');
    expect(block.hasAttribute('inert')).toBe(true);
    await waitFor(() => expect(block.isConnected).toBe(false));
  });

  it('a line that left folds away out of reach, and the queue stays for the rest', async () => {
    const rest = queuedEntry('q2', 'And then the tests');
    const { drain } = mount([entry, rest]);
    const block = document.querySelector('.t-queue') as HTMLElement;
    const line = screen.getByText('Refine the running turn').closest('li') as HTMLElement;
    drain([rest]);
    expect(line.getAttribute('aria-hidden')).toBe('true');
    expect(line.hasAttribute('inert')).toBe(true);
    await waitFor(() => expect(line.isConnected).toBe(false));
    expect(block.isConnected).toBe(true);
    expect(block.hasAttribute('inert')).toBe(false);
    expect(document.querySelector('.t-queue-cap > span')!.textContent).toBe('Queued · sends when the reply ends');
  });

  it.each([
    ['the queue', '.t-queue', []],
    ['a line', 'li', [queuedEntry('q2', 'And then the tests')]],
  ])('under reduced motion %s only fades: its height, margin and padding never move', async (_what, selector, rest) => {
    MotionGlobalConfig.skipAnimations = false;
    try {
      const { drain } = mount([entry, ...rest], 'n1', { reducedMotion: true });
      const block = screen.getByText('Refine the running turn').closest(selector) as HTMLElement;
      const styles: string[] = [];
      const observer = new MutationObserver(() => styles.push(block.getAttribute('style') ?? ''));
      observer.observe(block, { attributes: true, attributeFilter: ['style'] });
      drain(rest);
      await waitFor(() => expect(block.isConnected).toBe(false));
      observer.disconnect();
      expect(styles.join(';')).not.toMatch(/height|margin|padding/);
    } finally {
      MotionGlobalConfig.skipAnimations = true;
    }
  });

  it('a queued skill is a turn of its own: never steered', () => {
    const slashEntries = buildSlashEntries({ runtimeId: 'kiro', catalog: { commands: [], skills: [
      { id: 'library:review', name: 'review', description: 'Review', origin: 'library', userInvocable: true, modelInvocable: true, enabled: true },
    ] } });
    const { container } = mount([queuedEntry('q1', '/review the diff')], 'n-skill', { runtimeId: 'kiro', slashEntries });
    expect(within(container).queryByRole('button', { name: 'Steer now' })).toBeNull();
  });

  it('a line takes its message back into the composer, with a pencil its hover or focus reveals', () => {
    const { onRestoreQueued } = mount();
    const line = screen.getByRole('button', { name: 'Edit queued message: Refine the running turn' });
    // A native button: Enter and Space restore as a click does.
    expect(line.tagName).toBe('BUTTON');
    expect(line.classList.contains('t-reveal-host')).toBe(true);
    expect(line.querySelector('svg.t-queue-edit')!.classList.contains('t-reveal')).toBe(true);
    fireEvent.click(line);
    expect(onRestoreQueued).toHaveBeenCalledWith('q1');
  });
});

describe('PaneComposerPreBlocks entrance', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('mounts what the composer opens with settled and fades in only blocks created while it shows', () => {
    const queued = (id: string, queuedAt: number) => ({ id, value: `queued ${id}`, mentions: [], attachments: [], queuedAt });
    const comment = (id: string, createdAt: number) => ({ id, quotedText: `passage ${id}`, body: `reply ${id}`, createdAt });
    const props = (node: Partial<ChatNodeState>, quotedText: string | null): React.ComponentProps<typeof PaneComposerPreBlocks> => ({
      node: { nodeId: 'n1', kind: 'chat', chatId: 'chat-1', projectId: 'p1', messages: [], followUps: [], status: 'streaming', ...node },
      quoteMaxLines: 2,
      quotedText,
      pendingAttachments: [],
      canSteerQueued: false,
      steeringQueued: false,
      onSteerQueued: vi.fn(),
      onRestoreQueued: vi.fn(),
      onSendQueuedNow: vi.fn(),
      onEditPendingComment: vi.fn(),
      onRemovePendingComment: vi.fn(),
      onDismissQuote: vi.fn(),
      onRemovePendingAttachment: vi.fn(),
    });
    const restored = { pendingQueued: [queued('q1', 1)], pendingComments: [comment('c1', 1)] };
    const { container, rerender } = render(<PaneComposerPreBlocks {...props(restored, 'restored quote')} />);
    const blocks = '.t-queue-line, .t-ctx-chip';
    const fresh = () => [...container.querySelectorAll(blocks)].filter((el) => el.hasAttribute('data-fresh')).map((el) => el.textContent);
    expect(container.querySelectorAll(blocks)).toHaveLength(3);
    expect(fresh()).toEqual([]);

    const now = Date.now();
    const added = { pendingQueued: [queued('q1', 1), queued('q2', now)], pendingComments: [comment('c1', 1), comment('c2', now)] };
    rerender(<PaneComposerPreBlocks {...props(added, null)} />);
    rerender(<PaneComposerPreBlocks {...props(added, 'picked later')} />);
    expect(fresh()).toEqual([
      expect.stringContaining('queued q2'),
      expect.stringContaining('reply c2'),
      expect.stringContaining('picked later'),
    ]);
  });
});

describe('PaneComposerPreBlocks pending comment edit', () => {
  afterEach(() => {
    // Unmount first: the tray's card is portaled to <body>.
    cleanup();
    document.body.innerHTML = '';
  });

  it.each([
    ['saved with ⌘↵', { key: 'Enter', metaKey: true }],
    ['cancelled with Esc', { key: 'Escape' }],
  ])('hands the keyboard back to the comment reply when the edit is %s', (_how, key) => {
    const onEditPendingComment = vi.fn();
    const node: ChatNodeState = {
      nodeId: 'n1', kind: 'chat', chatId: 'chat-1', projectId: 'p1', messages: [], followUps: [], status: 'idle',
      pendingComments: [{ id: 'c1', quotedText: 'the passage', body: 'first reply', createdAt: 1 }],
    };
    render(
      <div className="terminal-pane">
        <div className="terminal-composer">
          <PaneComposerPreBlocks node={node} quoteMaxLines={2} quotedText={null} pendingAttachments={[]} canSteerQueued={false}
            steeringQueued={false} onSteerQueued={vi.fn()} onRestoreQueued={vi.fn()} onSendQueuedNow={vi.fn()} onEditPendingComment={onEditPendingComment}
            onRemovePendingComment={vi.fn()} onDismissQuote={vi.fn()} onRemovePendingAttachment={vi.fn()} />
          <div role="textbox" aria-label="Message" contentEditable suppressContentEditableWarning tabIndex={0} />
        </div>
      </div>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Comment: first reply' }));
    const field = screen.getByRole('textbox', { name: 'Edit comment' });
    expect(document.activeElement).toBe(field);
    fireEvent.change(field, { target: { value: 'second reply' } });
    fireEvent.keyDown(field, key);
    expect(screen.queryByRole('textbox', { name: 'Edit comment' })).toBeNull();
    if (key.key === 'Enter') expect(onEditPendingComment).toHaveBeenCalledExactlyOnceWith('c1', 'second reply');
    else expect(onEditPendingComment).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Edit comment: first reply' }));
  });
});

describe('PaneComposerPreBlocks pending attachments', () => {
  const diagram = {
    id: 'a1', name: 'diagram.png',
    absPath: '/data/assistant/.michi/.attachments/diagram.png', relPath: '.attachments/diagram.png',
  };

  afterEach(() => {
    document.body.innerHTML = '';
  });

  it.each([
    ['ws-assistant', `${API_BASE_URL}/files/ws-assistant/.attachments/diagram.png`],
    ['remote:c1:ws', `${API_BASE_URL}/backend-connections/c1/proxy/files/ws/.attachments/diagram.png`],
  ])('builds the thumbnail from the workspace the pane uploaded to (%s), not the shell\'s', (workspaceId, src) => {
    renderQueue({ workspaceId, pendingAttachments: [diagram] });
    expect(screen.getByRole('img', { name: 'diagram.png' }).getAttribute('src')).toBe(src);
  });

  it('falls back to a file chip when the thumbnail fails to load', () => {
    renderQueue({ workspaceId: 'ws-assistant', pendingAttachments: [diagram] });
    fireEvent.error(screen.getByRole('img', { name: 'diagram.png' }));
    expect(screen.queryByRole('img')).toBeNull();
    expect(screen.getByTitle(diagram.absPath).textContent).toContain('diagram.png');
  });

  it('treats a name without an extension as a file, not an image', () => {
    renderQueue({ workspaceId: 'ws-assistant', pendingAttachments: [{ ...diagram, name: 'png' }] });
    expect(screen.queryByRole('img')).toBeNull();
    expect(screen.getByTitle(diagram.absPath).textContent).toContain('png');
  });

  it.each([
    ['an image', { id: 'a1', name: 'diagram.png', absPath: '/w/.attachments/diagram.png', relPath: '.attachments/diagram.png' }],
    ['a file', { id: 'a1', name: 'notes.txt', absPath: '/w/.attachments/notes.txt', relPath: '.attachments/notes.txt' }],
  ])('removes %s with a named button the keyboard reaches, revealed by its row', (_kind, attachment) => {
    const props = renderQueue({ node: { nodeId: 'n1', kind: 'chat', chatId: 'chat-1', projectId: 'ws1', messages: [], followUps: [], status: 'idle' }, workspaceId: 'ws1', pendingAttachments: [attachment] });
    const remove = screen.getByRole('button', { name: `Remove ${attachment.name}` });
    expect(remove.tabIndex).toBe(0);
    expect(remove.classList.contains('t-reveal')).toBe(true);
    expect(remove.closest('.t-att-pending-item')?.classList.contains('t-reveal-host')).toBe(true);
    fireEvent.click(remove);
    expect(props.onRemovePendingAttachment).toHaveBeenCalledWith('a1');
  });
});

describe('PaneComposerPreBlocks comments and quote', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('carries the pending comments and the quote in one tray row, above the attachments', () => {
    renderQueue({
      node: {
        nodeId: 'n1', kind: 'chat', chatId: 'chat-1', projectId: 'p1', messages: [], followUps: [], status: 'idle',
        pendingComments: [{ id: 'c1', quotedText: 'the passage', body: 'tighten this', createdAt: 1 }],
        composerDraft: { value: '', mentions: [], quotedText: 'a warm cache', quoteSource: { type: 'artifact', filePath: 'docs/notes.md', name: 'notes.md' } },
      },
      quotedText: 'a warm cache',
      pendingAttachments: [{ id: 'att1', name: 'log.txt', absPath: '/tmp/log.txt' }],
    });
    const tray = screen.getByRole('group', { name: 'Sent with your message' });
    expect([...tray.querySelectorAll('.t-ctx-chip')].map((el) => el.getAttribute('data-ctx-key'))).toEqual(['c1', 'quote']);
    expect(tray.querySelector('.t-ctx-chip.is-quote .t-ctx-chip-label')!.textContent).toBe('Replying to · notes.md');
    // The stacked rows are gone from the composer itself.
    expect(document.querySelector('.terminal-composer .t-ctx, .t-ctx-list')).toBeNull();
    expect(tray.compareDocumentPosition(document.querySelector('.t-att-pending-row')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});
