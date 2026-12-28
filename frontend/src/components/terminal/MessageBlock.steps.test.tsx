import { describe, expect, it } from 'vitest';
import { fireEvent, render, within } from '@testing-library/react';
import { PaneReadingContext, type PaneReading } from './PaneReadingContext';
import { AwaitingApprovalContext } from './AgentLineBlocks';
import { MessageBlock } from './MessageBlock';
import type { AssistantBlock, ChatMessage, ToolCallState } from '../../state/chatTypes';

const ANSWER = 'The discount is in, and the release check needs a key.';
type Listed = [text: string, status: string, note?: string];

/** Entries in order: a list, a command by its purpose, or text. */
function message(entries: Array<Listed[] | { run: string; status?: string } | string>, streaming = false): ChatMessage {
  const blocks: AssistantBlock[] = [];
  const toolCalls: ToolCallState[] = [];
  let at = 0;
  entries.forEach((entry, k) => {
    if (typeof entry === 'string') {
      blocks.push({ id: `b${k}`, kind: 'answer', rawText: entry, startedAt: k * 1000, streaming: streaming && k === entries.length - 1 });
      at += entry.length;
      return;
    }
    const call = Array.isArray(entry)
      ? { title: 'mcp____michi_internal____steps', inputJson: JSON.stringify({ steps: entry.map(([text, status, note]) => ({ text, status, note })) }) }
      : { title: 'Bash', kind: 'bash', inputJson: JSON.stringify({ command: `do ${k}`, description: entry.run }) };
    toolCalls.push({ id: `t${k}`, status: (!Array.isArray(entry) && entry.status) || 'completed', startedAt: k * 1000, endedAt: k * 1000 + 900, ...call } as ToolCallState);
    blocks.push({ id: `b${k}`, kind: 'tool', toolCallId: `t${k}`, section: 'answer', rawOffset: at });
  });
  return { id: 'a1', role: 'assistant', text: '', toolCalls, blocks, streaming };
}

const START = [{ run: 'Read the cart' }, [['Add the discount', 'in_progress'], ['Update the docs', 'pending'], ['Release check', 'pending']] as Listed[], { run: 'Edit the cart' }, 'The total is rounded down.'];
const NEXT = [...START, [['Add the discount', 'completed'], ['Update the docs', 'in_progress'], ['Release check', 'pending']] as Listed[], { run: 'Edit the readme' }];
const END = [...NEXT, [['Add the discount', 'completed'], ['Update the docs', 'completed'], ['Release check', 'completed']] as Listed[], ANSWER];
const STUCK = [...NEXT, [['Add the discount', 'completed'], ['Update the docs', 'completed'], ['Release check', 'blocked', 'A signing key']] as Listed[], ANSWER];

function turn(m: ChatMessage, { showSteps = true, reading = null, awaiting = null, active = false }: { showSteps?: boolean; reading?: PaneReading | null; awaiting?: string | null; active?: boolean } = {}) {
  return (
    <PaneReadingContext.Provider value={reading}>
      <AwaitingApprovalContext.Provider value={awaiting}>
        <MessageBlock m={m} index={1} isDark={false} copyText={() => ''} showThoughts showSteps={showSteps} density="comfortable"
          usageInfo={m.streaming ? undefined : { durationMs: 64_900 }} hideActions={active} />
      </AwaitingApprovalContext.Provider>
    </PaneReadingContext.Provider>
  );
}

const words = (el: Element | null) => (el?.textContent ?? '').replace(/\u00A0/g, ' ');
const card = (root: HTMLElement) => root.querySelector('.steps-card') as HTMLElement;
const header = (root: HTMLElement) => card(root).querySelector('.agent-line') as HTMLElement;
const steps = (root: HTMLElement) => [...card(root).querySelectorAll<HTMLElement>('.steps-card__step[data-status]')];
const isOpen = (el: HTMLElement) => el.getAttribute('aria-expanded');

describe('MessageBlock — steps', () => {
  it('draws a reply that lists its steps as today while the setting is off', () => {
    const { container, getByRole, unmount } = render(turn(message(END), { showSteps: false }));
    expect(card(container)).toBeNull();
    fireEvent.click(getByRole('button', { name: /Worked for/ }));
    expect(words(container)).toContain('Updated the steps');
    unmount();
    const plain = render(turn(message([{ run: 'Read the cart' }, 'A note.', { run: 'Edit the cart' }, ANSWER])));
    expect(card(plain.container)).toBeNull();
    expect(plain.getByRole('button', { name: /Worked for/ })).toBeTruthy();
  });

  it('shows the steps while the reply works, and opens one in place, under its own row', () => {
    const { container, getByRole } = render(turn(message(NEXT, true)));
    expect(words(header(container))).toMatch(/^Working/);
    expect(words(header(container))).toContain('ran 3 commands');
    const [first, second, third] = steps(container);
    expect([first, second, third].map((el) => el.tagName)).toEqual(['BUTTON', 'BUTTON', 'DIV']);
    expect(words(second)).toContain('Edit the readme');
    expect(words(first)).not.toContain('Edit the cart');

    fireEvent.click(first);
    const part = first.closest('.steps-card__part') as HTMLElement;
    within(part).getByText('The total is rounded down.');
    within(part).getByRole('button', { name: /Edit the cart/ });
    expect(words(part)).not.toContain('Edit the readme');
    fireEvent.click(second);
    expect([isOpen(first), isOpen(second)], 'one does not shut another').toEqual(['true', 'true']);
    fireEvent.click(first);
    expect([isOpen(first), isOpen(second)]).toEqual(['false', 'true']);

    fireEvent.click(getByRole('button', { name: /Ran 1 command|Read the cart/ }));
    within(card(container)).getByRole('button', { name: /^Read the cart|Read the cart$/ });
  });

  it('has every step’s mark at the end of its line, after the time, and its status in words before it', () => {
    const { container } = render(turn(message(NEXT, true)));
    for (const step of steps(container)) {
      const line = [...step.children].filter((el) => !el.matches('.work-row__second')).map((el) => el.getAttribute('class')!.split(' ')[0]);
      expect(line).toEqual(['work-row__text', 'work-row__end', 'work-row__glyph', ...(step.tagName === 'BUTTON' ? ['work-row__chev'] : [])]);
    }
    expect(steps(container).map((el) => [el.dataset.mark, words(el.querySelector('.work-row__text'))])).toEqual([
      ['done', 'Done: Add the discount'], ['running', 'In progress: Update the docs'], ['pending', 'To do: Release check'],
    ]);
    // What came before the steps is none of them: it keeps its glyph in front.
    expect(card(container).querySelector('.steps-card__step--before')!.firstElementChild!.className).toBe('work-row__glyph');
  });

  it('keeps an opened step open as the reply goes on', () => {
    const { container, rerender } = render(turn(message(START, true)));
    fireEvent.click(steps(container)[0]);
    rerender(turn(message(NEXT, true)));
    expect(isOpen(steps(container)[0])).toBe('true');
    expect(steps(container).map((el) => el.dataset.status)).toEqual(['completed', 'in_progress', 'pending']);
  });

  it('folds to its line once the turn is over, with the answer under it', () => {
    const { container, rerender, getByText } = render(turn(message(END, true)));
    expect(isOpen(header(container))).toBe('true');
    expect(words(card(container)), 'the answer is no part of a step').not.toContain('The discount');
    rerender(turn(message(END), { active: true }));
    expect(isOpen(header(container)), 'the turn still runs').toBe('true');
    rerender(turn(message(END)));
    expect(isOpen(header(container))).toBe('false');
    expect(words(header(container))).toContain('Worked for 1m 5s');
    expect(card(container).contains(getByText(ANSWER))).toBe(false);
    fireEvent.click(header(container));
    expect(steps(container)).toHaveLength(3);
  });

  it('shows steps that were done together over one part, and either opens it', () => {
    const { container } = render(turn(message(END)));
    fireEvent.click(header(container));
    const [, second, third] = steps(container);
    expect(second.closest('.steps-card__part')).toBe(third.closest('.steps-card__part'));
    fireEvent.click(third);
    expect([isOpen(second), isOpen(third)]).toEqual(['true', 'true']);
  });

  it('stays open when a step is blocked, and says what it waits for', () => {
    const { container, rerender } = render(turn(message(STUCK, true)));
    rerender(turn(message(STUCK)));
    expect(isOpen(header(container))).toBe('true');
    expect(words(steps(container)[2])).toContain('A signing key');
    const opened = render(turn(message(STUCK)));
    expect(isOpen(header(opened.container)), 'and when it is read later').toBe('true');
  });

  it('does not fold under a reader who has a step open', () => {
    const { container, rerender } = render(turn(message(END, true)));
    fireEvent.click(steps(container)[0]);
    rerender(turn(message(END)));
    expect([isOpen(header(container)), isOpen(steps(container)[0])]).toEqual(['true', 'true']);
  });

  it('comes back as it was left in its pane, and shut in another', () => {
    const reading: PaneReading = { openFolds: new Set(), position: { current: null } };
    const first = render(turn(message(END), { reading }));
    expect(isOpen(header(first.container))).toBe('false');
    fireEvent.click(header(first.container));
    fireEvent.click(steps(first.container)[0]);
    first.unmount();
    const again = render(turn(message(END), { reading }));
    expect([isOpen(header(again.container)), isOpen(steps(again.container)[0])]).toEqual(['true', 'true']);
    expect(isOpen(header(render(turn(message(END))).container))).toBe('false');
  });

  it('says it waits for you while the step under way needs an approval', () => {
    const { container } = render(turn(message([...START, { run: 'Push it', status: 'in_progress' }], true), { awaiting: 't4' }));
    expect(words(header(container))).toContain('Waiting for you');
    expect(steps(container)[0].dataset.mark).toBe('waiting');
    const second = () => steps(container)[0].querySelector<HTMLElement>('.work-row__second')!;
    expect([words(second()), second().dataset.tone]).toEqual(['Waiting for you: Push it', 'waiting']);
    fireEvent.click(steps(container)[0]);
    expect(words(second()), 'opened, it still says so').toBe('Waiting for you: Push it');
    const other = render(turn(message(START, true), { awaiting: 'another call' }));
    expect(words(header(other.container))).toMatch(/^Working/);
  });

  it('a reply stopped halfway keeps its card, with no step still running', () => {
    const { container } = render(turn(message(NEXT)));
    expect(isOpen(header(container)), 'no answer to fold above').toBe('true');
    expect(container.querySelector('.steps-card__step[data-mark="running"]')).toBeNull();
  });
});
