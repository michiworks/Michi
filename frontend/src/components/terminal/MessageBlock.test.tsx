// Locks the role-differentiation styling contract for MessageBlock.
// User: right-aligned paper-card bubble with no role/time label; surface +
//   drop shadow + 72% max-width live in index.css (.terminal-message-user),
//   not inline. The time shows only in the hover action row.
// Assistant: flush-left, no border, no fill, no speaker line; one meta line
//   (copy / retry / branch, time · tokens) under it.
// Asserts on inline style strings because jsdom doesn't resolve var()/color-mix()/calc().
import { afterEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { act, render, fireEvent, screen, waitFor } from '@testing-library/react';
import { MessageBlock, TermThoughtBlock, userTextToMarkdown } from './MessageBlock';
import { kbd } from '../../lib/platform';
import { recordBackendObservation, resetBackendClocksForTest } from '../../services/backendClock';
import type { AssistantBlock, ChatMessage } from '../../state/chatTypes';
import { rememberRuntimeLabels, resetSkillCatalogs } from '../../state/skillCatalog';
import { MARKDOWN_REINTERPRET_HZ_STORAGE_KEY } from './markdownReinterpretationFlag';
import { contentLang } from '../../lib/contentLang';
import { setAgentRunOpener } from '../../state/agentRunNotifications';
import { setKnownBackendConnections } from '../../config/backendConnections';

vi.mock('../../lib/contentLang', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/contentLang')>();
  return { ...actual, contentLang: vi.fn(actual.contentLang) };
});

const baseMsg = {
  id: 'm1',
  role: 'user' as const,
  text: 'hello',
  toolCalls: [],
  streaming: false,
} satisfies Partial<ChatMessage> as ChatMessage;

const noop = () => {};

describe('transcript motion', () => {
  const props = { index: 0, isDark: false, copyText: () => '', density: 'comfortable' as const, showThoughts: true };
  const reply = { ...baseMsg, role: 'assistant' as const, text: '', streaming: true };

  it.each(['stopped', 'failed'] as const)('fades pending dots as the %s tail enters', (end) => {
    const { getByRole, rerender, getByText } = render(<MessageBlock {...props} m={reply} fresh />);
    const dots = getByRole('status', { name: 'Loading' });
    rerender(<MessageBlock {...props} fresh m={{ ...reply, streaming: false, turnEnd: end === 'stopped' ? end : undefined }}
      isErrorTail={end === 'failed'} errorMessage="Lost the connection" />);
    expect(dots.isConnected).toBe(true);
    expect(dots.closest('[aria-hidden="true"]')).toBeTruthy();
    const tail = getByText(end === 'stopped' ? 'Stopped' : 'Lost the connection');
    expect(tail.closest('[style*="opacity: 0"]')).toBeTruthy();
  });

  it('keeps the outgoing plan mark until the completed mark fades in', () => {
    const entry = { content: 'Check the result', priority: 'medium' as const, status: 'in_progress' as const };
    const { getByText, rerender } = render(<MessageBlock {...props} m={{ ...reply, plan: [entry] }} />);
    const mark = getByText('›');
    rerender(<MessageBlock {...props} m={{ ...reply, plan: [{ ...entry, status: 'completed' }] }} />);
    expect(mark.closest('[aria-hidden="true"]')).toBeTruthy();
    expect(getByText(entry.content).parentElement?.querySelector('svg')).toBeTruthy();
  });

  it('reveals the retry footer and gives focus back as soon as Escape closes it', () => {
    const { getByRole, queryByRole } = render(<MessageBlock {...props} m={baseMsg} hasLaterMessages onRetry={noop} />);
    fireEvent.click(getByRole('button', { name: /^Retry this turn/ }));
    const footer = getByRole('group', { name: 'Retry this turn' });
    expect(footer.parentElement?.style.opacity).toBe('0');
    fireEvent.keyDown(footer, { key: 'Escape' });
    expect(queryByRole('group', { name: 'Retry this turn' })).toBeNull();
    expect(document.activeElement).toBe(getByRole('button', { name: /^Retry this turn/ }));
  });

  it('reveals the run-again confirmation and removes it immediately when the result is kept', () => {
    const { getByRole, queryByRole } = render(<MessageBlock {...props} m={{ ...reply, streaming: false }}
      isErrorTail errorKind="turn_persistence_failed" onRetry={noop} onRunAgain={noop} />);
    // Run again is one of the other ways to recover, behind the ▾ beside Check original turn.
    fireEvent.click(getByRole('button', { name: 'More recovery actions' }));
    fireEvent.click(getByRole('menuitem', { name: 'Run again…' }));
    const footer = getByRole('group', { name: 'Confirm running again' });
    expect(footer.parentElement?.style.opacity).toBe('0');
    fireEvent.click(getByRole('button', { name: 'Keep current result' }));
    expect(queryByRole('group', { name: 'Confirm running again' })).toBeNull();
  });
});

function renderMessage(
  overrides: Partial<ChatMessage>,
  extraProps?: {
    isErrorTail?: boolean;
    onRetry?: () => void;
    errorMessage?: string;
    usageInfo?: React.ComponentProps<typeof MessageBlock>['usageInfo'];
  },
) {
  return render(
    <MessageBlock
      m={{ ...baseMsg, ...overrides }}
      index={0}
      isDark={false}
      // Only pass onRetry when explicitly provided so MessageActions doesn't
      // render its own hover-retry button in tests that only care about the
      // error-tail row.
      onRetry={extraProps?.onRetry}
      onEdit={noop}
      copyText={() => ''}
      showThoughts={false}
      density={'comfortable'}
      usageInfo={extraProps?.usageInfo}
      isErrorTail={extraProps?.isErrorTail}
      errorMessage={extraProps?.errorMessage}
    />,
  );
}

describe('MessageBlock — role styling', () => {
  it('makes the @mentions of a message that opens them buttons', () => {
    const onMentionClick = vi.fn();
    render(
      <MessageBlock
        m={{ ...baseMsg, text: 'Ask @Research notes first', mentions: [{ kind: 'node', refId: 'n-a', label: 'Research notes' }] }}
        index={0}
        isDark={false}
        onEdit={noop}
        copyText={() => ''}
        showThoughts={false}
        density={'comfortable'}
        onMentionClick={onMentionClick}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: '@Research notes' }));
    expect(onMentionClick).toHaveBeenCalledWith('Research notes', 'node', 'n-a');
  });

  it('shows a page a message mentioned as a chip that opens it (unified pages)', () => {
    const onMentionClick = vi.fn();
    render(
      <MessageBlock
        m={{ ...baseMsg, text: 'Compare @Launch review with @Research notes', mentions: [
          { kind: 'page', refId: 'remote:h:pg-ctx-c1', label: 'Launch review' },
          { kind: 'node', refId: 'n-a', label: 'Research notes' },
        ] }}
        index={0}
        isDark={false}
        onEdit={noop}
        copyText={() => ''}
        showThoughts={false}
        density={'comfortable'}
        onMentionClick={onMentionClick}
      />,
    );
    const chip = screen.getByRole('button', { name: '@Launch review' });
    expect(chip.getAttribute('data-mention-kind')).toBe('page');
    fireEvent.click(chip);
    expect(onMentionClick).toHaveBeenCalledWith('Launch review', 'page', 'remote:h:pg-ctx-c1');
    fireEvent.click(screen.getByRole('button', { name: '@Research notes' }));
    expect(onMentionClick).toHaveBeenLastCalledWith('Research notes', 'node', 'n-a');
  });

  it('marks a woken thread reply as the other thread\'s reply', () => {
    const { container } = renderMessage({
      text: 'The API section looks right.',
      threadMessage: { fromNodeId: 'n-b', fromTitle: 'Implementation', kind: 'reply', hop: 2 },
    });
    const marker = container.querySelector('.terminal-message-thread-source');
    expect(marker?.textContent).toBe('Reply from Implementation');
    expect(marker?.getAttribute('title')).toMatch(/answer to a message this thread sent/);
    expect(container.querySelector('.terminal-message-user')).toBeNull();
    expect(container.querySelector('.terminal-message-system')?.textContent).toContain('The API section looks right.');
  });

  it('folds a reply from a thread on another machine into one row that names the machine and the thread, and unfolds it', async () => {
    const { container, getByRole, queryByText } = renderMessage({
      text: 'Soak r4 passed: 0 leaks.',
      threadMessage: { fromNodeId: 'remote:conn-dev:n-dev-1', fromTitle: 'Soak test r4', kind: 'reply', hop: 2, fromMachine: 'devbox' },
    });
    expect(container.querySelector('.mm-plan-result__line')?.textContent).toBe('From devbox · “Soak test r4”');
    expect(container.querySelector('.terminal-message-thread-source')).toBeNull();
    expect(queryByText('Soak r4 passed: 0 leaks.')).toBeNull();
    fireEvent.click(getByRole('button', { name: 'From devbox · “Soak test r4”' }));
    await waitFor(() => expect(queryByText('Soak r4 passed: 0 leaks.')?.closest('.mm-plan-result__body')).toBeTruthy());
    // What the other machine asked a thread here to do starts open.
    const asked = renderMessage({
      text: 'Run the soak test r4.',
      threadMessage: { fromNodeId: 'peer:mac:n-mac-src', fromTitle: 'Release prep', hop: 1, fromMachine: 'Mac' },
    });
    expect(asked.container.querySelector('.mm-plan-result__line')?.textContent).toBe('From Mac · “Release prep”');
    expect(asked.getByText('Run the soak test r4.')).toBeTruthy();
    // So does the request for an Agent Run, in the thread that holds it.
    const run = renderMessage({
      text: 'Research the release.',
      threadMessage: { fromNodeId: 'peer:mac:n-mac-src', fromTitle: 'Release prep', hop: 1, fromMachine: 'Mac', about: 'agent_run' },
    });
    expect(run.container.querySelector('.mm-plan-result__line')?.textContent).toBe('From Mac · “Release prep”');
    expect(run.getByText('Research the release.')).toBeTruthy();
    const declined = renderMessage({
      text: 'The user on devbox declined it, so no thread was started there.',
      threadMessage: { fromNodeId: 'remote:conn-dev:ws-dev', fromTitle: 'Soak test r4', kind: 'reply', hop: 2, fromMachine: 'devbox', declined: true },
    });
    expect(declined.container.querySelector('.mm-plan-result__line')?.textContent).toBe('From devbox · “Soak test r4” · Declined');
  });

  it.each([
    ['completed', 'Done'], ['failed', 'Failed'], ['cancelled', 'Cancelled'],
    ['interrupted', 'Stopped'], ['not_started', "Didn't start"],
  ] as const)('labels a remote Run result %s and opens the thread holding the Run separately from unfolding its text', async (outcome, word) => {
    const opener = vi.fn();
    const detach = setAgentRunOpener(opener);
    setKnownBackendConnections([{ id: 'conn-dev', name: 'devbox', transport: 'ssh', sshHost: 'dev', hasToken: true, createdAt: 1, updatedAt: 1 }]);
    try {
      const { container, getByRole, queryByText } = renderMessage({
        text: 'Soak r3 result.',
        threadMessage: { fromNodeId: 'remote:conn-dev:n-holder', fromTitle: 'Soak test r3', kind: 'reply', fromMachine: 'devbox',
          about: 'agent_run', fromRunId: 'remote:conn-dev:run-3', outcome },
      });
      const caption = `From devbox · “Soak test r3” · ${word}`;
      expect(container.querySelector('.mm-plan-result__line')?.textContent).toBe(caption);
      expect(queryByText('Soak r3 result.')).toBeNull();
      fireEvent.click(getByRole('button', { name: 'Open Soak test r3 on devbox' }));
      expect(opener).toHaveBeenCalledWith({ backendConnectionId: 'conn-dev', id: 'run-3' }, undefined, 'remote:conn-dev:n-holder');
      expect(queryByText('Soak r3 result.')).toBeNull();
      fireEvent.click(getByRole('button', { name: caption }));
      await waitFor(() => expect(queryByText('Soak r3 result.')).toBeTruthy());
    } finally { detach(); setKnownBackendConnections([]); }
  });

  it('names a remote Run without a link when this window does not reach that machine', () => {
    const { container } = renderMessage({
      text: 'Soak r3 result.',
      threadMessage: { fromNodeId: 'remote:conn-dev:n-holder', fromTitle: 'Soak test r3', kind: 'reply', fromMachine: 'devbox',
        about: 'agent_run', fromRunId: 'remote:conn-dev:run-3', outcome: 'completed' },
    });
    expect(container.querySelector('.mm-plan-result__line')?.textContent).toBe('From devbox · “Soak test r3” · Done');
    expect(container.querySelector('.terminal-message-thread-link')).toBeNull();
  });

  it.each([
    ['agent_run', true, 'completed', 'Declined'],
    ['agent_run', false, 'not_started', "Didn't start"],
    ['scheduled_job', false, 'completed', 'Created'],
    ['scheduled_job', true, 'completed', 'Declined'],
    ['scheduled_job', false, 'failed', 'Failed'],
  ] as const)('keeps %s results without an available target as fold-only rows (%s, %s)', (about, declined, outcome, word) => {
    const { container, getByRole } = renderMessage({
      text: 'Request result.',
      threadMessage: { fromNodeId: 'remote:conn-dev:ws-dev', fromTitle: 'Check the build', kind: 'reply', fromMachine: 'devbox',
        about, ...(declined ? { declined: true } : {}), outcome },
    });
    expect(container.querySelector('.mm-plan-result__line')?.textContent).toBe(`From devbox · “Check the build” · ${word}`);
    expect(getByRole('button', { name: `From devbox · “Check the build” · ${word}` }).getAttribute('aria-expanded')).toBe('false');
    expect(container.querySelector('.terminal-message-thread-link')).toBeNull();
  });

  it('marks a message that ran a skill with where the skill came from, by the label its backend gave the runtime', () => {
    const { container } = renderMessage({
      text: '/review the diff',
      skill: { id: 'library:review', name: 'review', origin: 'library', args: 'the diff' },
    });
    const chip = container.querySelector('.terminal-message-skill');
    expect(chip?.textContent).toBe('Skill · Michi');
    expect(chip?.getAttribute('title')).toBe('Ran the review skill');
    expect(container.querySelector('.terminal-message-user')?.textContent).toContain('/review the diff');
    const builtin = renderMessage({ text: '/compare queues', skill: { id: 'builtin:compare', name: 'compare', origin: 'builtin', args: 'queues' } });
    expect(builtin.container.querySelector('.terminal-message-skill')?.textContent).toBe('Skill · Built-in');
    const runtime = renderMessage({ text: '/deploy', skill: { id: 'runtime:acme:user:deploy', name: 'deploy', origin: 'runtime', runtimeId: 'acme', args: '' } });
    const caption = () => runtime.container.querySelector('.terminal-message-skill')?.textContent;
    expect(caption()).toBe('Skill · acme');
    act(() => { rememberRuntimeLabels('local', [{ id: 'acme', label: 'Acme Agent' }]); });
    expect(caption()).toBe('Skill · Acme Agent');
    resetSkillCatalogs();
  });
});

describe('userTextToMarkdown', () => {
  it('keeps every line break outside code and leaves a nested code example untouched', () => {
    expect(userTextToMarkdown('one\ntwo\n````md\n```js\nx\n```\n````\nthree\nfour'))
      .toBe('one  \ntwo  \n````md\n```js\nx\n```\n````\nthree  \nfour');
  });

  it('leaves a code block indented inside a list item untouched', () => {
    expect(userTextToMarkdown('1. Run it:\n    ```sh\n    npm test\n    npm run build\n    ```\n2. Done'))
      .toBe('1. Run it:  \n    ```sh\n    npm test\n    npm run build\n    ```\n2. Done');
  });
});

describe('MessageBlock — answer meta line', () => {
  const answerProps = {
    index: 0, isDark: false, copyText: () => '', onRetry: noop, onBranch: noop, onEdit: noop, showThoughts: false,
    density: 'comfortable' as const,
  };
  const answer = { ...baseMsg, role: 'assistant' as const, text: 'The answer', createdAt: new Date(2026, 7, 18, 16, 35).getTime() };
  const actionsOf = (container: HTMLElement) => container.querySelector('.t-answer-meta .t-msg-actions') as HTMLElement;

  it('shows native Codex token usage on the line, with the breakdown in its tooltip', () => {
    const { getByTestId } = renderMessage(
      { role: 'assistant', text: 'done', streaming: false },
      {
        usageInfo: {
          durationMs: 9_700,
          credits: 0,
          totalTokens: 1_534,
          inputTokens: 1_234,
          cachedInputTokens: 800,
          outputTokens: 300,
          reasoningOutputTokens: 120,
          contextUsagePercentage: 12.5,
        },
      },
    );
    const usage = getByTestId('turn-usage');
    expect(usage.textContent).toBe('1.5k tokens');
    const title = (usage.closest('[title]') as HTMLElement).title;
    expect(title).toContain('Duration 9.7 seconds');
    expect(title).toContain('1,234 input tokens');
    expect(title).toContain('800 cached input tokens');
    expect(title).toContain('12.5% context used');
  });

  it('keeps the word "tokens" in a part of its own, which a phone leaves to screen readers', () => {
    const { getByTestId, rerender } = render(<MessageBlock {...answerProps} m={answer} usageInfo={{ totalTokens: 46_000 }} />);
    expect(getByTestId('turn-usage').querySelector('.t-answer-meta__unit')?.textContent).toBe(' tokens');
    rerender(<MessageBlock {...answerProps} m={answer} usageInfo={{ charge: { amount: 0.5, unit: 'USD', provenance: 'provider_reported' } }} />);
    expect(getByTestId('turn-usage').querySelector('.t-answer-meta__unit')).toBeNull();
  });

  it('is one 12px line: copy, retry and branch, then time · tokens, and no speaker line above the answer', () => {
    const { container, getByRole, queryByRole } = render(
      <MessageBlock {...answerProps} m={answer} usageInfo={{ totalTokens: 46_000 }} />,
    );
    expect(container.textContent).not.toContain('> michi');
    const root = container.firstElementChild!;
    expect(root.firstElementChild!.classList.contains('terminal-message-assistant')).toBe(true);
    const line = container.querySelector('.t-answer-meta')!;
    const buttons = [...line.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'));
    expect(buttons).toEqual(['Copy message: “The answer”', 'Retry this turn: “The answer”', 'Branch from here: “The answer”']);
    // Edit belongs to the user's message.
    expect(queryByRole('button', { name: /^Edit and resend:/ })).toBeNull();
    const parts = [...line.querySelectorAll('.t-answer-meta__part')].map((p) => p.textContent);
    expect(parts).toEqual([expect.stringMatching(/^(8\/18 )?16:35$/), '46k tokens']);
    expect(line.contains(getByRole('button', { name: /^Copy message:/ }))).toBe(true);
  });

  it('identifies each message in its action names and keeps the short tooltips', () => {
    const question: ChatMessage = { ...baseMsg, text: '@Research notes  **Check**\n[the logs](docs/logs)',
      mentions: [{ kind: 'node', refId: 'notes', label: 'Research notes' }] };
    render(<>
      <MessageBlock {...answerProps} m={question} />
      <MessageBlock {...answerProps} index={1} m={{ ...answer, id: 'a2', text: '# Results from the latest check' }} />
    </>);
    for (const action of ['Copy message', 'Retry this turn', 'Branch from here']) {
      for (const excerpt of ['Check the logs', 'Results from the latest…']) {
        const button = screen.getByRole('button', { name: `${action}: “${excerpt}”` });
        expect(button.hasAttribute('title')).toBe(false);
        fireEvent.keyDown(document, { key: 'Tab' });
        fireEvent.focus(button);
        expect(screen.getByRole('tooltip').textContent).toBe(action);
        fireEvent.blur(button);
      }
    }
    expect(screen.getByRole('button', { name: 'Edit and resend: “Check the logs”' }).hasAttribute('title')).toBe(false);
  });

  it('shows only what the answer has', () => {
    const { container } = render(<MessageBlock {...answerProps} m={{ ...answer, createdAt: undefined }} usageInfo={{ durationMs: 1_000 }} />);
    expect(container.querySelector('.t-answer-meta__text')).toBeNull();
    expect(container.querySelector('.t-answer-meta button[data-message-action="copy"]')).not.toBeNull();
  });

  it('stays shown under the latest answer and leaves earlier ones to the hover rule in CSS', () => {
    const latest = render(<MessageBlock {...answerProps} m={answer} pinned />);
    expect(latest.container.querySelector('.t-answer-meta')!.getAttribute('data-msg-actions')).toBe('pinned');
    latest.unmount();
    const earlier = render(<MessageBlock {...answerProps} m={answer} />);
    expect(earlier.container.querySelector('.t-answer-meta')!.hasAttribute('data-msg-actions')).toBe(false);
    // index.css shows the row on hover: a pointer over the message sets nothing.
    fireEvent.mouseOver(earlier.container.querySelector('.terminal-message-assistant')!);
    expect(actionsOf(earlier.container).getAttribute('style')).not.toMatch(/opacity|pointer-events/);
  });

  it('keeps its buttons in the tab order while hidden, so keyboard focus can reveal them (index.css :has(:focus-visible))', () => {
    const { container } = render(<MessageBlock {...answerProps} m={answer} />);
    for (const button of container.querySelectorAll<HTMLButtonElement>('.t-answer-meta button')) {
      expect(button.tabIndex).toBe(0);
      expect(button.disabled).toBe(false);
    }
  });

  it('shows no meta line while the answer streams', () => {
    const { container } = render(<MessageBlock {...answerProps} m={{ ...answer, streaming: true }} pinned />);
    expect(container.querySelector('.t-answer-meta')).toBeNull();
    const tail = render(<MessageBlock {...answerProps} m={answer} hideActions pinned />);
    expect(tail.container.querySelector('.t-answer-meta')).toBeNull();
  });
});

describe('MessageBlock — content language', () => {
  it('tags a reply by its whole text, so a kanji-only part after a tool call stays Japanese, and leaves the meta line untagged', () => {
    const m: ChatMessage = {
      ...baseMsg,
      role: 'assistant',
      text: 'これから調べます。完了。',
      toolCalls: [{ id: 't1', title: 'Read a.ts', kind: 'read', status: 'completed' }],
      blocks: [
        { id: 'b1', kind: 'answer', rawText: 'これから調べます。', streaming: false },
        { id: 'b2', kind: 'tool', toolCallId: 't1', section: 'answer', rawOffset: 9 },
        { id: 'b3', kind: 'answer', rawText: '完了。', streaming: false },
      ],
    };
    const { getByText, getByRole } = render(
      <MessageBlock m={m} index={0} isDark={false} copyText={() => ''} onRetry={noop} showThoughts={false} density="comfortable" />,
    );
    expect(getByText('完了。').closest('[lang]')?.getAttribute('lang')).toBe('ja');
    expect(getByRole('button', { name: /^Copy message:/ }).closest('[lang]')).toBeNull();
  });

  it('tags a Chinese question by its own words, not the English title of a thread it mentions', () => {
    const { container } = renderMessage({
      text: '看看 @Fix flaky e2e test for chat stream',
      mentions: [{ kind: 'node', refId: 'n-a', label: 'Fix flaky e2e test for chat stream' }],
    });
    expect(container.querySelector('.terminal-message-user')?.getAttribute('lang')).toBe('zh');
  });

  it('tags a reply by its shown thoughts until its answer starts', () => {
    const m: ChatMessage = {
      ...baseMsg,
      role: 'assistant',
      text: '',
      streaming: true,
      blocks: [{ id: 'b1', kind: 'thinking', rawText: 'まずファイルの構成を読みます。', streaming: true }],
    };
    const { container } = render(
      <MessageBlock m={m} index={0} isDark={false} copyText={() => ''} onRetry={noop} showThoughts density="comfortable" />,
    );
    expect(container.querySelector('.terminal-message-assistant')?.getAttribute('lang')).toBe('ja');
  });

  it('reads a streaming reply\'s language once its head is in, not its whole answer every frame', () => {
    const reply = (rawText: string): ChatMessage => ({
      ...baseMsg,
      role: 'assistant',
      text: '',
      streaming: true,
      blocks: [{ id: 'b1', kind: 'answer', rawText, streaming: true }],
    });
    const head = '我们先读一下这个文件的结构。'.repeat(700);
    const props = { index: 0, isDark: false, copyText: () => '', onRetry: noop, showThoughts: false, density: 'comfortable' as const };
    const { container, rerender } = render(<MessageBlock m={reply(head)} {...props} />);
    vi.mocked(contentLang).mockClear();
    rerender(<MessageBlock m={reply(`${head}然后改测试。`)} {...props} />);
    expect(contentLang).not.toHaveBeenCalled();
    expect(container.querySelector('.terminal-message-assistant')?.getAttribute('lang')).toBe('zh');
  });
});

describe('MessageBlock — actions at rest', () => {
  function renderReply(actionsAtRest: boolean) {
    return render(
      <MessageBlock
        m={{ ...baseMsg, role: 'assistant', text: 'done' }}
        index={0}
        isDark={false}
        onRetry={noop}
        copyText={() => ''}
        onBranch={noop}
        showThoughts={false}
        density={'comfortable'}
        actionsAtRest={actionsAtRest}
      />,
    );
  }

  it('marks only the latest reply for touch screens to show without a tap', () => {
    const latest = renderReply(true);
    const row = latest.container.querySelector('[data-msg-actions]');
    // Hidden for a mouse until hover; index.css reveals it on touch.
    expect(row?.getAttribute('data-msg-actions')).toBe('rest');
    latest.unmount();

    const older = renderReply(false);
    expect(older.container.querySelector('[data-msg-actions]')).toBeNull();
  });
});

describe('MessageBlock — error-tail row', () => {
  it('renders the friendly error message when provided', () => {
    const msg = 'Claude slots are busy. Stop a running reply or wait for one to finish, then retry.';
    const { getByText } = renderMessage(
      { role: 'assistant', text: '' },
      { isErrorTail: true, onRetry: noop, errorMessage: msg },
    );
    expect(getByText(msg)).not.toBeNull();
  });

  it('tells a Codex user without a login to run codex login, with Retry, Test connection behind its ▾, and no Resume', () => {
    const { container, getByTestId, getByRole, getAllByRole } = render(
      <MessageBlock
        m={{ ...baseMsg, role: 'assistant', text: 'Codex needs a login' }}
        index={0} isDark={false} onEdit={noop} copyText={() => ''} showThoughts={false}
        density="comfortable"
        isErrorTail errorKind="login_required" onRetry={noop} onTestConnection={async () => ({ ok: false })}
      />,
    );
    expect(container.textContent).toContain('run codex login');
    expect(container.textContent).not.toContain('credential refresh');
    expect(container.textContent).not.toMatch(/resume/i);
    expect(getByTestId('error-tail-retry').textContent).toBe('Retry');
    fireEvent.click(getByRole('button', { name: 'More recovery actions' }));
    expect(getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Test connection']);
  });

  it('makes Test connection the line\'s own button when nothing else can be done, and leaves no tint on it after a test', async () => {
    let finish!: (result: { ok: boolean }) => void;
    const { getByTestId } = render(
      <MessageBlock
        m={{ ...baseMsg, role: 'assistant', text: 'cannot connect' }}
        index={0} isDark={false} onEdit={noop} copyText={() => ''} showThoughts={false}
        density="comfortable"
        isErrorTail errorKind="connection"
        onTestConnection={() => new Promise((resolve) => { finish = resolve; })}
      />,
    );
    const button = getByTestId('error-tail-test-connection') as HTMLButtonElement;
    fireEvent.mouseEnter(button);
    fireEvent.click(button);
    fireEvent.mouseLeave(button);
    // One test at a time.
    expect(button.disabled).toBe(true);
    await act(async () => { finish({ ok: false }); });
    expect(button.disabled).toBe(false);
    expect(button.textContent).toBe('Test connection');
    // The shared Button: no danger outline, no inline tint.
    expect(button.className).toBe('ui-btn ui-btn--sm');
    expect(button.getAttribute('style')).toBeNull();
  });
});

describe('MessageBlock — highlight frame', () => {
  const props = {
    index: 0, isDark: false, onEdit: noop, copyText: () => '', onRetry: noop, showThoughts: false,
    density: 'comfortable' as const,
  };
  const reply = { ...baseMsg, role: 'assistant' as const, text: 'The cited reply' };
  const mark = <div data-testid="mark">Referenced by page</div>;

  it('frames the mark and the message, and keeps the hover actions under the frame', () => {
    const { container, getByTestId, getByRole } = render(<MessageBlock {...props} m={reply} highlight={mark} />);
    const frame = container.querySelector('.terminal-message-highlight')!;
    expect(frame.firstElementChild).toBe(getByTestId('mark'));
    expect(frame.textContent).toContain('The cited reply');
    const copy = getByRole('button', { name: /^Copy message:/ });
    // Nothing of the reserved actions row sits inside the frame, so its bottom is the message's.
    expect(frame.contains(copy)).toBe(false);
    expect(frame.lastElementChild!.classList.contains('terminal-message-assistant')).toBe(true);
  });

  it('leaves a message that is not highlighted as it was', () => {
    const { container, getByRole } = render(<MessageBlock {...props} m={reply} />);
    expect(container.querySelector('.terminal-message-highlight')).toBeNull();
    const root = container.firstElementChild!;
    expect(root.firstElementChild!.classList.contains('terminal-message-assistant')).toBe(true);
    expect(root.contains(getByRole('button', { name: /^Copy message:/ }))).toBe(true);
  });
});

describe('MessageBlock — copy', () => {
  const reply = { ...baseMsg, role: 'assistant' as const, text: 'The reply' };
  afterEach(() => { vi.unstubAllGlobals(); });
  const press = async (copyText: () => string) => {
    const view = render(
      <MessageBlock m={reply} index={0} isDark={false} copyText={copyText} showThoughts={false} density="comfortable" />,
    );
    const button = view.getByRole('button', { name: /^Copy message:/ });
    await act(async () => { fireEvent.click(button); });
    return { view, button };
  };

  it('ticks only once the text is on the clipboard', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    const { view, button } = await press(() => 'run text');
    expect(writeText).toHaveBeenCalledWith('run text');
    expect(button.querySelectorAll('svg')).toHaveLength(2);
    expect(button.querySelector('.copy-feedback-glyph')?.getAttribute('data-copied')).toBe('true');
    expect(view.getByRole('status').textContent).toBe('Copied');
  });

  it('says so instead of ticking when the browser has no clipboard here', async () => {
    vi.stubGlobal('navigator', {});
    const { view, button } = await press(() => 'run text');
    expect(button.querySelector('.copy-feedback-glyph')?.getAttribute('data-copied')).toBe('false');
    expect(view.getByRole('status').textContent).toMatch(/Couldn’t copy/);
  });
});

describe('MessageBlock — user modules', () => {
  it('renders one AttachmentPill per attachment', () => {
    const { container } = renderMessage({
      role: 'user',
      text: 'check these',
      attachments: [
        { name: 'a.tsx', absPath: '/a.tsx' },
        { name: 'b.tsx', absPath: '/b.tsx' },
      ],
    });
    expect(container.querySelectorAll('[data-testid="attachment-pill"]').length).toBe(2);
  });

  it('renders one CommentChip per comment', () => {
    const { container } = renderMessage({
      role: 'user',
      text: 'follow up',
      comments: [
        { id: 'c1', quotedText: 'q1', body: 'b1', createdAt: 0 },
        { id: 'c2', quotedText: 'q2', body: 'b2', createdAt: 0 },
      ],
    });
    expect(container.querySelectorAll('[data-testid="comment-quote"]').length).toBe(2);
  });

  it('floats its action row against the message', () => {
    const { container, getByRole } = renderMessage({ role: 'user', text: 'hello' });
    const root = container.firstElementChild as HTMLElement;
    const row = container.querySelector('.t-user-msg-actions') as HTMLElement;
    // Laid over the next message's first line, the row lets that line's
    // clicks through until it shows (index.css, messageActions.css.test.js).
    expect(root.style.position).toBe('relative');
    expect(row.contains(getByRole('button', { name: /^Edit and resend:/ }))).toBe(true);
  });

  it('floats the action row of a line from elsewhere too, at its left edge, so a folded result holds no empty row', () => {
    const { container } = renderMessage({
      role: 'user',
      text: 'Soak r3 result.',
      threadMessage: { fromNodeId: 'remote:conn-dev:n-holder', fromTitle: 'Soak test r3', kind: 'reply', fromMachine: 'devbox', about: 'agent_run', outcome: 'completed' },
    });
    const row = container.querySelector('[data-message-action="copy"]')?.closest('.t-user-msg-actions') as HTMLElement | null;
    expect(row?.classList.contains('t-user-msg-actions--start')).toBe(true);
    expect(row?.style.justifyContent).toBe('flex-start');
  });
});

describe('MessageBlock — editing a sent message', () => {
  it.each([{ isComposing: true }, { keyCode: 229 }])('leaves an Esc that ends an IME composition to it (%o)', (ime) => {
    const onEditCancel = vi.fn();
    const onEditSave = vi.fn();
    render(
      <MessageBlock
        m={baseMsg}
        index={0}
        isDark={false}
        onEdit={noop}
        copyText={() => ''}
        showThoughts={false}
        density={'comfortable'}
        editing
        onEditCancel={onEditCancel}
        onEditSave={onEditSave}
      />,
    );
    const area = screen.getByRole('textbox', { name: 'Edit message' }) as HTMLTextAreaElement;
    fireEvent.change(area, { target: { value: 'hello 修改' } });
    fireEvent.keyDown(area, { key: 'Escape', ...ime });
    expect(onEditCancel).not.toHaveBeenCalled();
    expect(area.value).toBe('hello 修改');
    fireEvent.keyDown(area, { key: 'Escape' });
    expect(onEditCancel).toHaveBeenCalledTimes(1);
    expect(onEditSave).not.toHaveBeenCalled();
  });

  it('hands the keyboard back to the message\'s Edit button when Esc or Cancel closes the edit', () => {
    function Editable() {
      const [editing, setEditing] = React.useState(true);
      return (
        <MessageBlock m={baseMsg} index={0} isDark={false} copyText={() => ''} showThoughts={false} density="comfortable"
          editing={editing} onEdit={editing ? undefined : () => setEditing(true)} onEditCancel={() => setEditing(false)} onEditSave={noop} />
      );
    }
    const { container } = render(<Editable />);
    const area = () => container.querySelector('textarea.user-edit-area') as HTMLTextAreaElement;
    area().focus();
    fireEvent.keyDown(area(), { key: 'Escape' });
    const edit = screen.getByRole('button', { name: /^Edit and resend:/ });
    expect(document.activeElement).toBe(edit);

    fireEvent.click(edit);
    const cancel = screen.getByRole('button', { name: /Cancel/ });
    cancel.focus();
    fireEvent.click(cancel);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: /^Edit and resend:/ }));
  });

  it('cross-fades the editor into the resent bubble in the same row, and mounts either one settled', async () => {
    const props = { index: 0, isDark: false, onEdit: noop, copyText: () => '', showThoughts: false, density: 'comfortable' as const, onEditCancel: noop, onEditSave: noop };
    const { container, rerender } = render(<MessageBlock m={baseMsg} {...props} editing />);
    // Whatever the row mounts with renders settled: the editor's layer is opaque from its first frame.
    const editorLayer = container.querySelector('textarea.user-edit-area')!.closest('.user-message-layer') as HTMLElement;
    expect(editorLayer.style.opacity).toBe('1');
    // Resend: the row keeps its block, the editor leaves inert while the new bubble fades in over it.
    rerender(<MessageBlock m={{ ...baseMsg, id: 'm1-resent', text: 'hello, edited' }} {...props} editing={false} />);
    expect(editorLayer.isConnected).toBe(true);
    expect(editorLayer.getAttribute('aria-hidden')).toBe('true');
    expect(editorLayer.hasAttribute('data-leaving')).toBe(true);
    expect(editorLayer.hasAttribute('inert')).toBe(true);
    const bubble = container.querySelector('.terminal-message-user') as HTMLElement;
    expect(bubble.textContent).toContain('hello, edited');
    expect(bubble.closest('[data-leaving]')).toBeNull();
    // The bubble enters from the editor: its layer starts transparent and fades in.
    const layer = bubble.closest('.user-message-layer') as HTMLElement;
    expect(layer.style.opacity).toBe('0');
    expect(layer.style.transform).toBe('');
    await waitFor(() => expect(editorLayer.isConnected).toBe(false));
  });

  it('labels Save with the key that saves', () => {
    const onEditSave = vi.fn();
    const { container } = render(
      <MessageBlock
        m={baseMsg}
        index={0}
        isDark={false}
        onEdit={noop}
        copyText={() => ''}
        showThoughts={false}
        density={'comfortable'}
        editing
        onEditCancel={noop}
        onEditSave={onEditSave}
      />,
    );
    const area = container.querySelector('textarea.user-edit-area') as HTMLTextAreaElement;
    fireEvent.change(area, { target: { value: 'hello again' } });
    fireEvent.keyDown(area, { key: 'Enter' });
    expect(onEditSave).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: /Resend/ }).querySelector('kbd')?.textContent).toBe(kbd('mod', 'enter'));
    fireEvent.keyDown(area, { key: 'Enter', ctrlKey: true });
    expect(onEditSave).toHaveBeenCalledWith('hello again');
  });
});

describe('MessageBlock — subagents forwarding', () => {
  it('renders the delegation line with its agent\'s current tool when matching subagents are passed', () => {
    const detail = JSON.stringify({ subagent_type: 'Explore', description: 'Explore Michi' });
    const subagentTool = {
      id: 't1',
      title: 'Agent',
      status: 'in_progress',
      kind: 'tool',
      detail,
    };
    const m = {
      ...baseMsg,
      role: 'assistant' as const,
      text: '',
      toolCalls: [subagentTool],
      blocks: [
        { id: 'a1', kind: 'answer' as const, rawText: '' },
        {
          id: 'b1',
          kind: 'tool' as const,
          toolCallId: 't1',
          section: 'answer' as const,
          rawOffset: 0,
        },
      ],
    } as ChatMessage;

    const { getByTestId, container } = render(
      <MessageBlock
        m={m}
        index={0}
        isDark={true}
        copyText={() => ''}
        showThoughts={true}
        density="comfortable"
        subagents={[
          {
            sessionId: 's1',
            sessionName: 's1',
            agentName: 'Explore',
            initialQuery: 'Explore Michi',
            status: 'working',
            group: 'g',
            dependsOn: [],
            currentTool: 'Glob',
          },
        ]}
      />,
    );
    expect(getByTestId('subagent-card')).toBeTruthy();
    expect(container.textContent).toContain('Running');
    expect(container.textContent).not.toContain('Glob');
  });
});

describe('MessageBlock — collapsed user text', () => {
  it('keeps the mask on the growing edge until the expansion finishes', async () => {
    const height = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(500);
    const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(400);
    try {
      const { container, getByRole } = renderMessage({ role: 'user', text: 'A long message that overflows the measured preview.' });
      const toggle = getByRole('button', { name: 'Show more' });
      const content = container.querySelector(`[id="${toggle.getAttribute('aria-controls')}"]`) as HTMLElement;
      expect(content.style.maxHeight).not.toBe('');
      expect(content.style.position).toBe('relative');
      // The bubble is a translucent lift over whatever it sits on, so there is
      // no one colour to fade into: the clamp masks the content out instead of
      // painting a gradient of the bubble's background over it.
      expect(content.style.maskImage).toContain('linear-gradient');
      expect(content.querySelector('[aria-hidden="true"]')).toBeNull();
      expect(content.contains(toggle)).toBe(false);
      expect(toggle.classList.contains('t-user-text-toggle')).toBe(true);
      expect(toggle.style.color).toBe('');
      expect(toggle.getAttribute('aria-expanded')).toBe('false');
      fireEvent.click(toggle);
      expect(getByRole('button', { name: 'Show less' }).getAttribute('aria-expanded')).toBe('true');
      expect(content.style.maskImage).toContain('linear-gradient');
      expect(toggle.querySelector('[aria-hidden="true"]')?.textContent).toBe('Show more');
      await waitFor(() => expect(content.style.maskImage).toBe(''));
      expect(content.style.maxHeight).toBe('');
      fireEvent.click(toggle);
      expect(content.style.maskImage).toContain('linear-gradient');
    } finally {
      height.mockRestore();
      width.mockRestore();
    }
  });

  it('opens and closes as a height disclosure that moves in the click’s own commit', async () => {
    const height = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(500);
    const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(400);
    try {
      const { container, getByRole } = renderMessage({ role: 'user', text: 'A long message that overflows the measured preview.' });
      const toggle = getByRole('button', { name: 'Show more' });
      const content = container.querySelector(`[id="${toggle.getAttribute('aria-controls')}"]`) as HTMLElement;
      const clamp = parseFloat(content.style.maxHeight);
      expect(clamp).toBeGreaterThan(0);
      let shown = clamp;
      const box = vi.spyOn(content, 'getBoundingClientRect').mockImplementation(
        () => ({ height: shown, width: 400, top: 0, left: 0, right: 400, bottom: shown, x: 0, y: 0, toJSON() {} }) as DOMRect,
      );
      const probe = document.createElement('div');
      const heights = new MutationObserver(() => {});
      heights.observe(content, { attributes: true, attributeFilter: ['style'], attributeOldValue: true });
      const heightsSoFar = () => heights.takeRecords().flatMap((r) => {
        probe.setAttribute('style', r.oldValue ?? '');
        return [probe.style.height, content.style.height].filter(Boolean);
      });

      fireEvent.click(toggle);
      // The first frame is already 1px taller than the clamp: TPane sees the
      // transcript change in this commit and leaves follow mode.
      expect(heightsSoFar()).toContain(`${clamp + 1}px`);
      expect(content.style.maxHeight).toBe('');
      await waitFor(() => expect(content.style.height).toBe(''));

      shown = 500;
      fireEvent.click(getByRole('button', { name: 'Show less' }));
      expect(heightsSoFar()).toContain('499px');
      // Clamped again once the height has come down.
      await waitFor(() => expect(content.style.maxHeight).toBe(`${clamp}px`));
      expect(content.style.height).toBe('');
      heights.disconnect();
      box.mockRestore();
    } finally {
      height.mockRestore();
      width.mockRestore();
    }
  });

  it('does not clamp while the pane has no width yet', () => {
    const height = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(500);
    try {
      const { queryByRole } = renderMessage({ role: 'user', text: 'A short message in a pane that is still opening.' });
      expect(queryByRole('button', { name: 'Show more' })).toBeNull();
    } finally {
      height.mockRestore();
    }
  });
});

describe('MessageBlock — branch anchors motion', () => {
  const reply = { ...baseMsg, id: 'a1', role: 'assistant' as const, text: 'An answer' };
  const anchor = (childNodeId: string, createdAt: number) =>
    ({ childNodeId, title: `Branch ${childNodeId}`, messageCount: 1, createdAt, status: 'idle' as const });
  const block = (anchors: ReturnType<typeof anchor>[]) => (
    <MessageBlock
      m={reply} index={0} isDark={false} onEdit={noop} copyText={() => ''} showThoughts={false}
      density="comfortable" turnAnchors={anchors} onOpenBranch={noop}
    />
  );
  const sectionOf = (container: HTMLElement) =>
    container.querySelector('section[aria-label="Branches from this reply"]') as HTMLElement;
  const grows = (el: HTMLElement | null) => el?.parentElement?.style.display === 'flow-root';

  it('renders branches made earlier settled', () => {
    const { container } = render(block([anchor('b1', Date.now() - 60_000)]));
    expect(grows(sectionOf(container))).toBe(false);
  });

  it('grows the list in when its first branch was made just now', () => {
    const { container } = render(block([anchor('b1', Date.now())]));
    expect(grows(sectionOf(container))).toBe(true);
    // One entrance: the row inside the growing list does not grow again.
    expect(grows(sectionOf(container).querySelector('.t-branch-anchor-row'))).toBe(false);
  });

  it('a new branch on an existing list grows in as its own row', () => {
    const { container, rerender } = render(block([anchor('b1', Date.now() - 60_000)]));
    rerender(block([anchor('b1', Date.now() - 60_000), anchor('b2', Date.now())]));
    const rows = sectionOf(container).querySelectorAll<HTMLElement>('.t-branch-anchor-row');
    expect(grows(sectionOf(container))).toBe(false);
    expect(grows(rows[0])).toBe(false);
    expect(grows(rows[1])).toBe(true);
    expect(sectionOf(container).querySelector('h3')?.textContent).toBe('Branches 2');
  });
});

describe('MessageBlock — user message markdown', () => {
  it('renders inline markdown instead of literal markers', () => {
    const { container } = renderMessage({ role: 'user', text: 'This is **bold** and `code`' });
    const strong = container.querySelector('.terminal-message-user strong');
    expect(strong?.textContent).toBe('bold');
    const code = container.querySelector('.terminal-message-user code');
    expect(code?.textContent).toBe('code');
    expect(container.textContent).not.toContain('**');
  });

  it('preserves single newlines as hard breaks', () => {
    const { container } = renderMessage({ role: 'user', text: 'line1\nline2' });
    expect(container.querySelector('.terminal-message-user br')).toBeTruthy();
    expect(container.textContent).toContain('line1');
    expect(container.textContent).toContain('line2');
  });

  it('renders fenced code blocks without mangling their content', () => {
    const { container } = renderMessage({ role: 'user', text: '```\nconst x = 1;\n```' });
    const pre = container.querySelector('.terminal-message-user pre');
    expect(pre?.textContent).toContain('const x = 1;');
  });
});

describe('MessageBlock — live thought Markdown', () => {
  afterEach(() => {
    vi.useRealTimers();
    window.localStorage.removeItem(MARKDOWN_REINTERPRET_HZ_STORAGE_KEY);
  });

  it('re-parses a streaming thought segment no faster than the reinterpretation rate', async () => {
    window.localStorage.setItem(MARKDOWN_REINTERPRET_HZ_STORAGE_KEY, '1');
    // Loaded up front, so the lazy chunk resolves within one act.
    await import('./StreamingMarkdownContent');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const view = (text: string, streaming = true) => (
      <TermThoughtBlock streaming={streaming} phase="thinking" segments={[{ key: 't0', kind: 'text', text }]} />
    );
    const { container, rerender } = render(view('Plan:'));
    fireEvent.click(container.querySelector('button.agent-line')!);
    // The lazily loaded streaming renderer replaces its fallback.
    await act(async () => {});
    expect(container.querySelector('[data-markdown-reinterpret-hz="1"]')).not.toBeNull();

    rerender(view('Plan:\n\n- read the logs\n- rerun the tests'));
    expect(container.textContent).toContain('rerun the tests');
    act(() => { vi.advanceTimersByTime(900); });
    expect(container.querySelectorAll('li')).toHaveLength(0);
    act(() => { vi.advanceTimersByTime(100); });
    expect(container.querySelectorAll('li')).toHaveLength(2);

    // The finished segment is one full parse, at once.
    rerender(view('Plan:\n\n- read the logs\n- rerun the tests\n- ship it', false));
    expect(container.querySelectorAll('li')).toHaveLength(3);
  });
});

describe('MessageBlock — thought activity sync', () => {
  function renderTurn(m: ChatMessage) {
    return render(
      <MessageBlock
        m={m}
        index={0}
        isDark={false}
        copyText={() => ''}
        showThoughts
        density="comfortable"
      />,
    );
  }

  it('keeps the latest thought block working during a between-steps gap', () => {
    const m: ChatMessage = {
      ...baseMsg,
      role: 'assistant',
      text: '',
      streaming: true,
      toolCalls: [{
        id: 't1',
        title: 'bash',
        status: 'completed',
        startedAt: 100,
        endedAt: 500,
      }],
      blocks: [
        { id: 'b1', kind: 'thinking', rawText: 'Assessing options', streaming: false },
        { id: 'b2', kind: 'tool', toolCallId: 't1', section: 'thinking', rawOffset: 17 },
      ],
    };

    const { getByText, queryByText } = renderTurn(m);

    expect(getByText('Working…')).not.toBeNull();
    expect(queryByText(/Thought for/)).toBeNull();
  });

  it('leaves the thought block completed once a visible answer starts streaming', () => {
    const m: ChatMessage = {
      ...baseMsg,
      role: 'assistant',
      text: 'Here is the answer',
      streaming: true,
      toolCalls: [{
        id: 't1',
        title: 'bash',
        status: 'in_progress',
        startedAt: 100,
      }],
      blocks: [
        { id: 'b1', kind: 'thinking', rawText: 'Assessing options', streaming: false },
        { id: 'b2', kind: 'tool', toolCallId: 't1', section: 'thinking', rawOffset: 17 },
        { id: 'b3', kind: 'answer', rawText: 'Here is the answer', streaming: true },
      ],
    };

    const { container, queryByText } = renderTurn(m);

    expect(container.querySelector('.agent-line-run--thought')).not.toBeNull();
    expect(container.querySelector('.agent-line-run[data-live]')).toBeNull();
    expect(queryByText('Working…')).toBeNull();
  });

  it('moves tools that close a prose run into the thought block that follows', () => {
    const m: ChatMessage = {
      ...baseMsg,
      role: 'assistant',
      text: 'Checking first:',
      streaming: false,
      toolCalls: [
        { id: 't1', title: 'Bash npm test', kind: 'bash', status: 'completed' },
        { id: 't2', title: 'Read a.ts', kind: 'read', status: 'completed' },
        { id: 't3', title: 'Edit a.ts', kind: 'edit', status: 'completed' },
      ],
      blocks: [
        { id: 'b1', kind: 'answer', rawText: 'Checking first:', streaming: false },
        { id: 'b2', kind: 'tool', toolCallId: 't1', section: 'answer', rawOffset: 15 },
        { id: 'b3', kind: 'tool', toolCallId: 't2', section: 'answer', rawOffset: 15 },
        { id: 'b4', kind: 'thinking', rawText: 'Deciding', streaming: false },
        { id: 'b5', kind: 'tool', toolCallId: 't3', section: 'thinking', rawOffset: 8 },
      ],
    };

    const { container, getByText } = renderTurn(m);

    expect(getByText('Checking first:')).not.toBeNull();
    // No tool group of its own under the prose: all three calls are the thought run's.
    expect(container.querySelectorAll('.agent-line-run--group')).toHaveLength(0);
    fireEvent.click(container.querySelector('.agent-line-run--thought button.agent-line')!);
    expect(container.querySelectorAll('.agent-line-run--thought .agent-line-steps > li:not(.agent-line-steps__thought)')).toHaveLength(3);
  });

  it('moves tools that open a prose run into the thought block before it', () => {
    const m: ChatMessage = {
      ...baseMsg,
      role: 'assistant',
      text: 'Done',
      streaming: false,
      toolCalls: [
        { id: 't1', title: 'Read a.ts', kind: 'read', status: 'completed' },
        { id: 't2', title: 'Bash npm test', kind: 'bash', status: 'completed' },
      ],
      blocks: [
        { id: 'b1', kind: 'thinking', rawText: 'Deciding', streaming: false },
        { id: 'b2', kind: 'tool', toolCallId: 't1', section: 'thinking', rawOffset: 8 },
        { id: 'b3', kind: 'tool', toolCallId: 't2', section: 'answer', rawOffset: 0 },
        { id: 'b4', kind: 'answer', rawText: 'Done', streaming: false },
      ],
    };

    const { container, getByText } = renderTurn(m);

    expect(getByText('Done')).not.toBeNull();
    expect(container.querySelectorAll('.agent-line-run--group')).toHaveLength(0);
    fireEvent.click(container.querySelector('.agent-line-run--thought button.agent-line')!);
    expect(container.querySelectorAll('.agent-line-run--thought .agent-line-steps > li:not(.agent-line-steps__thought)')).toHaveLength(2);
  });

  it('leaves hidden metadata tools with the prose run', () => {
    const m: ChatMessage = {
      ...baseMsg,
      role: 'assistant',
      text: 'Done',
      streaming: false,
      toolCalls: [{ id: 't1', title: 'set_branch_overview', status: 'completed' }],
      blocks: [
        { id: 'b1', kind: 'thinking', rawText: 'Wrapping up', streaming: false },
        { id: 'b2', kind: 'tool', toolCallId: 't1', section: 'answer', rawOffset: 0 },
        { id: 'b3', kind: 'answer', rawText: 'Done', streaming: false },
      ],
    };

    const { getByText, queryByText } = renderTurn(m);

    expect(getByText(/^Thoughts$/)).not.toBeNull();
    expect(queryByText(/Worked/)).toBeNull();
  });

  it('labels a completed thought-only block as Thoughts when duration is unknown', () => {
    const m: ChatMessage = {
      ...baseMsg,
      role: 'assistant',
      text: '',
      streaming: false,
      blocks: [
        { id: 'b1', kind: 'thinking', rawText: 'Just reasoning', streaming: false },
      ],
    };

    const { getByText, queryByText } = renderTurn(m);

    expect(getByText(/^Thoughts$/)).not.toBeNull();
    expect(queryByText(/Worked/)).toBeNull();
  });
});


it('renders durable answered and skipped cards without pending node state', () => {
  const { getByText } = renderMessage({ role: 'assistant', text: '', blocks: [
    { id: 'first', kind: 'user-input', requestId: 1, section: 'answer', rawOffset: 0,
      interaction: { interactionId: 't:1', requestId: 1, status: 'answered', questions: [{ id: 'q1', question: 'Color?', options: [], multiSelect: false }], answers: [{ id: 'q1', question: 'Color?', answer: 'Blue' }] } },
    { id: 'second', kind: 'user-input', requestId: 2, section: 'answer', rawOffset: 0,
      interaction: { interactionId: 't:2', requestId: 2, status: 'skipped', questions: [{ id: 'q2', question: 'Continue?', options: [], multiSelect: false }], answers: [] } },
  ] });
  expect(getByText('Color?')).not.toBeNull();
  expect(getByText('Blue')).not.toBeNull();
  expect(getByText('Continue?')).not.toBeNull();
  expect(getByText('Skipped')).not.toBeNull();
});

it('labels estimated USD costs with their unit and provenance', () => {
  const { getByTestId } = renderMessage({ role: 'assistant', text: 'done' }, { usageInfo: { charge: { amount: 0.0123, unit: 'USD', provenance: 'sdk_estimate' } } });
  expect(getByTestId('turn-usage').textContent).toBe('estimated 0.0123 USD');
  expect((getByTestId('turn-usage').closest('[title]') as HTMLElement).title).toContain('sdk estimate');
});

describe('MessageBlock — durable agent timer', () => {
  afterEach(() => {
    vi.useRealTimers();
    resetBackendClocksForTest();
  });

  function renderTurn(m: ChatMessage) {
    return render(
      <MessageBlock m={m} index={0} isDark={false} copyText={() => ''} showThoughts density="comfortable" />,
    );
  }

  // Backend-clock times; the cluster started at 50s, its tool ran 60s-99s.
  function workingMessage(id: string, extraBlocks: AssistantBlock[] = []): ChatMessage {
    return {
      ...baseMsg,
      id,
      role: 'assistant',
      text: '',
      streaming: true,
      toolCalls: [{ id: 't1', title: 'bash', status: 'completed', startedAt: 60_000, endedAt: 99_000 }],
      blocks: [
        { id: `${id}-b-0`, kind: 'thinking', rawText: 'Checking disks', streaming: false, startedAt: 50_000, endedAt: 60_000 },
        { id: `${id}-b-1`, kind: 'tool', toolCallId: 't1', section: 'thinking', rawOffset: 14 },
        ...extraBlocks,
      ],
    };
  }

  it('resumes the Working… count from the durable start after a remount', () => {
    vi.useFakeTimers();
    vi.setSystemTime(100_000);
    const m = workingMessage('a-live');

    const first = renderTurn(m);
    expect(first.getByText('Working…')).not.toBeNull();
    expect(first.getByText('50s')).not.toBeNull();
    first.unmount();

    vi.setSystemTime(106_000);
    const second = renderTurn(m);
    expect(second.getByText('56s')).not.toBeNull();
    act(() => { vi.advanceTimersByTime(1_010); });
    expect(second.getByText('57s')).not.toBeNull();
  });

  it('counts on the backend clock once its offset is confirmed', () => {
    vi.useFakeTimers();
    vi.setSystemTime(160_000);
    // The renderer runs 60s ahead of the backend that stamped the blocks.
    recordBackendObservation('a-remote', 99_000, 159_000);
    recordBackendObservation('a-remote', 100_000, 160_000);

    const { getByText, queryByText } = renderTurn(workingMessage('a-remote'));
    expect(getByText('50s')).not.toBeNull();
    expect(queryByText('110s')).toBeNull();
  });

  it('labels a finished cluster with its durable window, ending when the answer opened', () => {
    vi.useFakeTimers();
    vi.setSystemTime(200_000);
    const m = workingMessage('a-done', [
      { id: 'a-done-b-2', kind: 'answer', rawText: 'Here is the answer', streaming: true, startedAt: 104_000 },
    ]);

    const { container, getByText, queryByText } = renderTurn(m);
    expect(container.querySelector('.agent-line-run[data-live]')).toBeNull();
    expect(getByText('54s')).not.toBeNull();
    expect(queryByText('Working…')).toBeNull();
  });
});
