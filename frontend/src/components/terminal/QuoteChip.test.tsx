import { afterEach, describe, expect, it } from 'vitest';
import { render, fireEvent } from '@testing-library/react';
import { QuoteChip } from './QuoteChip';
import { AssistantScopeContext } from './assistant/assistantScope';
import { ATTACHED_QUOTE_SOURCE } from '../../lib/quoteFormat';

/** jsdom lays nothing out, so a row only cuts text when we say it does. */
const measured: Array<'scrollWidth' | 'clientWidth'> = [];
function withClippedText(clipped: boolean) {
  for (const [prop, value] of [['scrollWidth', clipped ? 400 : 100], ['clientWidth', 100]] as const) {
    Object.defineProperty(HTMLElement.prototype, prop, { configurable: true, get: () => value });
    measured.push(prop);
  }
}

afterEach(() => {
  for (const prop of measured.splice(0)) delete (HTMLElement.prototype as Partial<HTMLElement>)[prop];
});

describe('QuoteChip', () => {
  it('unfolds the passage, and the toggle reports it is open', () => {
    withClippedText(true);
    const { getByRole, getByTestId, container } = render(<QuoteChip text="hello" />);
    const toggle = getByRole('button', { name: 'Show full quote' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(container.querySelector('.t-ctx')!.className).toContain('is-expanded');
    expect(document.getElementById(toggle.getAttribute('aria-controls')!)?.contains(getByTestId('quote-preview'))).toBe(true);
  });

  it('offers no toggle when the whole passage already shows', () => {
    withClippedText(false);
    const { queryByRole } = render(<QuoteChip text="short" />);
    expect(queryByRole('button')).toBeNull();
  });

  it('shows attached context as the composer’s chips, and a selection sent with it as the reply', () => {
    const chips = (container: HTMLElement) => [...container.querySelectorAll('.assistant-attach')].map((chip) => chip.textContent);
    const label = (container: HTMLElement) => container.querySelector('.t-ctx-label')?.textContent ?? null;
    // A reply to a selection.
    expect(label(render(<QuoteChip text="the passage" />).container)).toBe('Replying to selection');
    // The ⌘J assistant's page line and chips alone: chips, not their wire lines.
    const page = 'On screen: Home\n- companion_item: Email from issues@example.org (cmi-1) — Scan history failing';
    const alone = render(<QuoteChip text={page} source={ATTACHED_QUOTE_SOURCE} />).container;
    expect(chips(alone)).toEqual(['Home', 'Today · Email from issues@example.org']);
    expect(alone.textContent).not.toContain('companion_item');
    expect(label(alone)).toBeNull();
    // The context and a selection together: the selection is what it replies to.
    const both = render(<QuoteChip text={`${page}\n\nthe passage`} source={ATTACHED_QUOTE_SOURCE} />).container;
    expect(chips(both)).toEqual(['Home', 'Today · Email from issues@example.org']);
    expect(label(both)).toBe('Replying to selection');
    expect(both.querySelector('[data-testid="quote-preview"]')!.textContent).toBe('the passage');
  });

  it('reads an assistant message’s context from the quote itself after a reload', () => {
    const { container } = render(
      <AssistantScopeContext.Provider value>
        <QuoteChip text="On screen: Home" />
      </AssistantScopeContext.Provider>,
    );
    expect(container.querySelector('.assistant-attach')!.textContent).toBe('Home');
    // Outside the assistant, a quote is a selection, whatever it says.
    const other = render(<QuoteChip text="On screen: Home" />);
    expect(other.container.querySelector('.t-ctx-label')!.textContent).toBe('Replying to selection');
  });
});
