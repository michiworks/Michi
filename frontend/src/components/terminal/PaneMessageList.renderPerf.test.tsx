import type React from 'react';
import { render } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PaneMessageList } from './PaneMessageList';
import type { ChatMessage, ChatNodeState } from '../../state/chatTypes';
import type { Prefs } from '../../state/prefs';
import { DEFAULT_PREFS } from '../../state/prefs';
import { STREAMING_MARKDOWN_BLOCKS_STORAGE_KEY } from './streamingMarkdownBlocksFlag';

const { markdownRenderSpy, chromeRenders, rendered } = vi.hoisted(() => {
  const chromeRenders = new Map<string, number>();
  const rendered = (name: string) => chromeRenders.set(name, (chromeRenders.get(name) ?? 0) + 1);
  return { markdownRenderSpy: vi.fn(), chromeRenders, rendered };
});

vi.mock('../MarkdownContent', () => ({
  default: ({ text }: { text: string }) => {
    markdownRenderSpy(text);
    return <span>{text}</span>;
  },
}));

// Each tail part calls one of these once per render, so their counts are the parts'.
vi.mock('../../hooks/useNow', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../hooks/useNow')>();
  return { useNow: (intervalMs: number, enabled?: boolean) => {
    rendered('activity row');
    return actual.useNow(intervalMs, enabled);
  } };
});
const { rowRenders } = vi.hoisted(() => ({ rowRenders: { count: 0 } }));
vi.mock('./WorkRow', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./WorkRow')>();
  return { ...actual, WorkFold: (props: Parameters<typeof actual.WorkFold>[0]) => { rowRenders.count += 1; return actual.WorkFold(props); } };
});
vi.mock('./icons', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./icons')>();
  const counted = <P,>(name: string, Icon: (props: P) => React.ReactNode) => (props: P) => {
    rendered(name);
    return Icon(props);
  };
  return {
    ...actual,
    MergeIcon: counted('merge notice', actual.MergeIcon),
    WarningIcon: counted('MCP error', actual.WarningIcon),
  };
});

function makeMsg(
  id: string,
  role: 'user' | 'assistant',
  text: string,
  streaming = false,
): ChatMessage {
  return { id, role, text, toolCalls: [], streaming };
}

function makeNode(messages: ChatMessage[]): ChatNodeState {
  return {
    nodeId: 'n1',
    kind: 'chat',
    chatId: null,
    projectId: 'p1',
    messages,
    followUps: [],
    status: 'streaming',
  } as ChatNodeState;
}

const prefs: Prefs = { ...DEFAULT_PREFS, showThoughts: true };
// Stable across renders, as TPane's handlers are.
const handlers = { onRetryTurn: vi.fn(), onContinueFollowUp: vi.fn(), onBranchFollowUp: vi.fn(), onMentionClick: vi.fn() };
// TPane hands the list its merge sources from a selector that keeps them while they look the same.
const mergeSources = [{ nodeId: 'n-source', title: 'Source', ask: null, messages: 2, gone: false }];

function renderList(node: ChatNodeState, onOpenBranch: (id: string) => void) {
  return (
    <PaneMessageList
      node={node}
      prefs={prefs}
      contentStyle={{}}
      streaming
      {...handlers}
      mergeSources={node.mergeSources ? mergeSources : undefined}
      anchorsByMessage={new Map()}
      onOpenBranch={onOpenBranch}
    />
  );
}

describe('PaneMessageList render performance', () => {
  beforeEach(() => {
    markdownRenderSpy.mockClear();
    window.localStorage.removeItem(STREAMING_MARKDOWN_BLOCKS_STORAGE_KEY);
  });

  it('skips the tail chrome on a streamed chunk', () => {
    chromeRenders.clear();
    const u1 = makeMsg('u1', 'user', 'question');
    const node: ChatNodeState = {
      ...makeNode([u1, makeMsg('a1', 'assistant', 'stream one', true)]),
      streamingStartedAt: 1,
      mergeSources: ['n-source'],
      mcpServerError: { serverName: 'treg', error: 'Connection refused' },
      followUpsGenerating: true,
    };
    const onOpenBranch = vi.fn();
    const { rerender } = render(renderList(node, onOpenBranch));
    const before = Object.fromEntries(chromeRenders);
    // Loading follow-ups now draw skeleton rows only (no spinner, the heading sits in the meta line), so they have no icon to count.
    expect(document.querySelector('.t-followup-skeleton')).not.toBeNull();
    expect(Object.keys(before).sort()).toEqual(['MCP error', 'activity row', 'merge notice']);

    // A chunk commit: a new node and messages array, every other field kept.
    rerender(renderList({ ...node, messages: [u1, makeMsg('a1', 'assistant', 'stream one two', true)] }, onOpenBranch));
    expect(Object.fromEntries(chromeRenders)).toEqual(before);
  });

  it.each(['its own', 'a later'])('renders no row of the agents at work on a chunk of %s reply', (which) => {
    const agent = {
      sessionId: 'w', sessionName: '', agentName: 'Explore', initialQuery: 'Check w', status: 'terminated' as const, background: true, group: '', dependsOn: [],
    };
    const u1 = makeMsg('u1', 'user', 'question');
    const launch = { ...makeMsg('a1', 'assistant', 'one', which === 'its own'), subagents: [agent] };
    const messages = (text: string) => (which === 'its own' ? [u1, { ...launch, text }] : [u1, launch, makeMsg('u2', 'user', 'more'), makeMsg('a2', 'assistant', text, true)]);
    const onOpenBranch = vi.fn();
    rowRenders.count = 0;
    chromeRenders.clear();
    const { rerender } = render(renderList(makeNode(messages('one')), onOpenBranch));
    // The card's clock reads useNow once per render of the card, as the activity row does.
    const before = { rows: rowRenders.count, clocks: chromeRenders.get('activity row') };
    expect(before.rows).toBeGreaterThan(0);
    rerender(renderList(makeNode(messages('one two')), onOpenBranch));
    expect({ rows: rowRenders.count, clocks: chromeRenders.get('activity row') }).toEqual(before);
  });

  it('does not re-render stable assistant markdown when only the streaming tail changes', () => {
    const u1 = makeMsg('u1', 'user', 'first question');
    const a1 = makeMsg('a1', 'assistant', 'stable answer');
    const u2 = makeMsg('u2', 'user', 'second question');
    const a2 = makeMsg('a2', 'assistant', 'stream one', true);
    const onOpenBranch = vi.fn();

    const { rerender } = render(renderList(makeNode([u1, a1, u2, a2]), onOpenBranch));
    rerender(renderList(makeNode([u1, a1, u2, { ...a2, text: 'stream two' }]), onOpenBranch));

    const renderedTexts = markdownRenderSpy.mock.calls.map((call) => call[0]);
    expect(renderedTexts.filter((text) => text === 'stable answer')).toHaveLength(1);
    expect(renderedTexts).toContain('stream one');
    expect(renderedTexts).toContain('stream two');
  });

  it('does not render while the draft gains words, and does for its quote or another field', () => {
    const node: ChatNodeState = {
      ...makeNode([makeMsg('u1', 'user', 'question'), makeMsg('a1', 'assistant', 'A long stable answer.')]), status: 'idle',
    };
    window.__MICHI_RENDER_COUNTERS__ = { enabled: true, counts: {}, componentCounts: {} };
    const renders = () => window.__MICHI_RENDER_COUNTERS__!.componentCounts.PaneMessageList;
    const props = { prefs, contentStyle: {}, streaming: false, ...handlers };
    const show = (next: ChatNodeState) => <PaneMessageList node={next} {...props} />;
    try {
      const { rerender, container } = render(show(node));
      const mounted = renders();
      const typed: ChatNodeState = { ...node, composerDraft: { value: 'h', mentions: [] } };
      rerender(show(typed));
      rerender(show({ ...typed, composerDraft: { value: 'hi', mentions: [] } }));
      rerender(show({ ...node }));
      expect(renders()).toBe(mounted);

      const quoted: ChatNodeState = { ...node, composerDraft: { value: 'hi', mentions: [], quotedText: 'stable answer' } };
      rerender(show(quoted));
      expect(renders()).toBeGreaterThan(mounted);
      const withQuote = renders();
      rerender(show({ ...quoted, composerDraft: { value: 'hi there', mentions: [], quotedText: 'stable answer' }, status: 'error', error: 'Connection lost' }));
      expect(renders()).toBeGreaterThan(withQuote);
      expect(container.textContent).toContain('Connection lost');
    } finally {
      delete window.__MICHI_RENDER_COUNTERS__;
    }
  });
});
