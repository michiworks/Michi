import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MichiPageBlock } from 'michi-shared';
import { MichiBlock } from './content/page/MichiBlock';
import { ChatBlocksHostContext, ChatBlocksView } from './ChatBlocksView';

afterEach(cleanup);

const BLOCKS: MichiPageBlock[] = [
  { type: 'form', id: 'f', title: 'Details', prompt: 'Plan my trip', fields: [{ key: 'city', label: 'City', type: 'text', required: true }] },
  { type: 'poll', id: 'p', question: 'Which day?', options: ['Monday', 'Tuesday'] },
  { type: 'choice', id: 'c', question: 'Seat?', options: ['Window', 'Aisle'] },
  { type: 'actions', id: 'a', buttons: [{ label: 'Book it', prompt: 'Book the trip' }] },
  { type: 'stat', id: 's', label: 'Budget left', value: '$420' },
];

/**
 * The chat cards (direction A) are the chat's alone: a page draws the
 * same blocks with its own renderers, as it did before them.
 */
describe('the same blocks on a page', () => {
  it('keep the page renderers: Mantine fields and buttons, the choice fieldset, the framed stat', () => {
    const { container } = render(<>{BLOCKS.map((block) => (
      <MichiBlock key={block.id as string} block={block} ctx={{ depth: 0, requestAssistant: vi.fn(() => true) }} />
    ))}</>);
    const form = container.querySelector('[data-michi-block="form"]')!;
    expect(form.querySelector('form.desk-form')).not.toBeNull();
    expect(form.querySelector('.mantine-TextInput-root')).not.toBeNull();
    // A page still marks what it needs.
    expect(form.querySelector('.mantine-InputWrapper-required')?.textContent).toContain('*');
    expect(within(form as HTMLElement).getByRole('heading', { name: 'Details' })).toBeTruthy();
    expect(container.querySelectorAll('[data-michi-block="poll"] .mantine-Radio-root')).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Vote' })).toBeTruthy();
    expect(container.querySelector('fieldset.michi-doc-choice')).not.toBeNull();
    expect(screen.getByRole('button', { name: 'Aisle' }).getAttribute('aria-pressed')).toBe('false');
    expect(container.querySelector('[data-michi-block="actions"] .desk-actions')).not.toBeNull();
    expect(container.querySelector('.michi-doc-metric[data-michi-block="stat"]')).not.toBeNull();
    // None of the chat's card chrome.
    expect(container.querySelector('.t-cb-card, .t-cb-stats, .t-cb-dot')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Skip' })).toBeNull();
  });

  it('while a chat reply draws them as its cards', () => {
    const { container } = render(
      <ChatBlocksHostContext.Provider value={{ nodeId: 'n', send: () => true }}>
        <ChatBlocksView messageId="a-1" blocks={[{ id: 'a-1-b-0', kind: 'blocks', title: 'Trip', fallbackText: 'Trip', blocks: BLOCKS }]} />
      </ChatBlocksHostContext.Provider>,
    );
    expect(container.querySelectorAll('.t-cb-card')).toHaveLength(4);
    expect(container.querySelector('.t-cb-stats [data-michi-block="stat"]')).not.toBeNull();
    expect(container.querySelector('.desk-form, .mantine-Radio-root, fieldset.michi-doc-choice, .michi-doc-metric')).toBeNull();
  });
});
