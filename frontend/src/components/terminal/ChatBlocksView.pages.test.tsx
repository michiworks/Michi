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

  const DISPLAY: MichiPageBlock[] = [
    { type: 'keyvalue', id: 'kv', title: 'This sync', items: [{ key: 'From', value: 'Laptop' }] },
    { type: 'progress', id: 'pr', title: 'Migration', actual: 0.62, expected: 0.8 },
    { type: 'milestones', id: 'ms', title: 'Plan', items: [
      { label: 'Read both files', date: '2020-12-21', done: true }, { label: 'Turn it on', date: 'Q3', done: false, tone: 'danger', note: 'No reviewer' },
    ] },
    { type: 'pros-cons', id: 'pc', title: 'Newest wins', pros: ['Nobody has to answer'], cons: ['Overwrites a choice'] },
    { type: 'leaderboard', id: 'lb', title: 'Changed most', items: [{ name: 'Fonts', value: 12 }, { name: 'Theme', value: 48 }, { name: 'Lost', value: -4 }] },
    { type: 'stepper', id: 'st', title: 'Rollout', steps: [{ label: 'Build' }, { label: 'Canary' }], current: 1 },
    { type: 'code', id: 'co', code: 'const x = 1;' },
    { type: 'nonsense', id: 'no', title: 'Odd one' },
  ];

  it('gives each display block a ground and the rows of the conversation in a reply, and none of it on a page', () => {
    const chat = render(<ChatBlocksView messageId="a-1" blocks={[{ id: 'a-1-b-0', kind: 'blocks', fallbackText: '', blocks: DISPLAY }]} />).container;
    const block = (id: string) => chat.querySelector<HTMLElement>(`[data-block-id="${id}"]`)!;
    const grounds = [...chat.querySelectorAll('.chat-ground')].map((el) => el.getAttribute('data-block-id'));
    // Code is a surface of its own; a type nobody knows still says what it is.
    expect(grounds).toEqual(['kv', 'pr', 'ms', 'pc', 'lb', 'st', 'no']);
    expect(block('no').textContent).toContain('Odd one');
    expect(block('pr').querySelector('.t-db-aside')?.textContent).toBe('62%, plan says 80%');
    expect(within(block('pr')).getByRole('progressbar', { name: 'Migration' }).getAttribute('aria-valuetext')).toBe('actual 62% · plan by now 80%');
    expect([...block('ms').querySelectorAll('.work-row')].map((row) => [row.getAttribute('data-mark'), row.querySelector('.work-row__end')?.textContent]))
      .toEqual([['done', 'Dec 21, 2020'], ['pending', 'Q3']]);
    expect(block('ms').querySelector('.work-row__second')?.getAttribute('data-tone')).toBe('failed');
    expect(within(block('pc')).getByRole('heading', { name: 'Cons' }).className).toBe('sr-only');
    expect([...block('lb').querySelectorAll('li')].map((li) => [li.querySelector('.t-db-board__name')?.textContent, li.querySelector('i')?.style.width]))
      .toEqual([['Theme', '100%'], ['Fonts', '25%'], ['Lost', '0%']]);
    expect(block('st').querySelector('[aria-current="step"] .work-row')?.getAttribute('data-mark')).toBe('running');
    cleanup();

    const page = render(<>{DISPLAY.map((item) => <MichiBlock key={item.id as string} block={item} ctx={{ depth: 0 }} />)}</>).container;
    expect(page.querySelector('.chat-ground, .work-row, [class*="t-db-"]')).toBeNull();
    for (const own of ['.michi-doc-kv', '.michi-doc-progress__legend', '.michi-doc-track', '.michi-doc-pc h4.michi-doc-label', '.desk-lb']) {
      expect(page.querySelector(own), own).not.toBeNull();
    }
  });

  it('says a stat’s change in words, with an arrow only where the words leave the direction out', () => {
    const { container } = render(<ChatBlocksView messageId="a-1" blocks={[{ id: 'a-1-b-0', kind: 'blocks', fallbackText: '', blocks: [
      { type: 'stat', id: 's1', label: 'Settings', value: '214', delta: '+12' }, { type: 'stat', id: 's2', label: 'Focus', value: '128 h', delta: '18%', deltaTone: 'up' },
    ] }]} />);
    expect([...container.querySelectorAll('.t-cb-stat__delta')].map((el) => el.textContent)).toEqual(['+12', '↑ 18%']);
  });
});
