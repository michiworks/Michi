import { useEffect, useReducer, useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { INITIAL_BOT_ROUTE, botRouteReducer, type BotRouteAction, type BotRouteState } from '../../../state/bots/botRoute';
import { PrefsProvider } from '../../../state/prefs';
import { BotMode, type BotModeSlots } from './BotMode';

const unmounted = vi.fn();
/** A Bot's conversation with a draft of its own, as the composer keeps one. */
function Chat({ botId }: { botId: string }) {
  const [draft, setDraft] = useState('');
  useEffect(() => () => unmounted(botId), [botId]);
  return <label>Chat of {botId}<input value={draft} onChange={(event) => setDraft(event.target.value)} /></label>;
}
const slots: BotModeSlots = {
  list: <div>Bot list</div>,
  main: (botId) => <Chat botId={botId} />,
  side: (page) => <div>{page.kind === 'task' ? `Task ${page.taskId} at ${page.stepId}` : page.kind === 'conversation' ? `Conversation ${page.nodeId}` : 'About'}</div>,
  newBot: <div>New Bot form</div>,
  empty: 'No Bots yet',
};

const run = (...actions: BotRouteAction[]) => actions.reduce(botRouteReducer, INITIAL_BOT_ROUTE);
const BUILDER: BotRouteAction = { type: 'bot', botId: 'builder' };
const TASK: BotRouteAction = { type: 'task', taskId: 'a', stepId: 's1', botId: 'builder' };
const RAW: BotRouteAction = { type: 'over', page: { kind: 'conversation', nodeId: 'n1' } };

let dispatch: (action: BotRouteAction) => void = () => {};
const send = (action: BotRouteAction) => act(() => dispatch(action));
function Harness({ initial, phone = false, reduceMotion = false }: { initial: BotRouteState; phone?: boolean; reduceMotion?: boolean }) {
  const [route, next] = useReducer(botRouteReducer, initial);
  dispatch = next;
  return <BotMode route={route} phone={phone} reduceMotion={reduceMotion} slots={slots} />;
}
const draft = () => screen.getByLabelText('Chat of builder') as HTMLInputElement;
const at = (kind: string) => document.querySelector<HTMLElement>(`[data-bot-page="${kind}"], [data-bot-panel="${kind}"]`);
const hidden = (element: HTMLElement | null) => !!element && !element.hasAttribute('data-shown') && element.hasAttribute('inert') && element.getAttribute('aria-hidden') === 'true';
const shown = () => [...document.querySelectorAll<HTMLElement>('[data-shown]')].map((element) => element.dataset.botPage ?? element.dataset.botPanel);

beforeEach(() => { unmounted.mockClear(); });

describe('BotMode on a desktop', () => {
  it('says there is no Bot before one is chosen, with no list of its own', () => {
    render(<Harness initial={INITIAL_BOT_ROUTE} />);
    expect(screen.getByText('No Bots yet')).toBeTruthy();
    expect(screen.queryByText('Bot list')).toBeNull();
  });

  it('shows a Bot’s conversation alone, and a task beside it', () => {
    render(<Harness initial={run(BUILDER)} />);
    expect(screen.getByRole('region', { name: 'Main chat' })).toBeTruthy();
    expect(screen.queryByRole('complementary')).toBeNull();
    send(TASK);
    expect(within(screen.getByRole('complementary', { name: 'Details' })).getByText('Task a at s1')).toBeTruthy();
    expect(draft()).toBeTruthy();
  });

  it('lays a conversation over the task’s page, which stays as it was left for Back', () => {
    render(<Harness initial={run(TASK)} />);
    const task = at('task');
    send(RAW);
    expect(shown()).toEqual(['conversation']);
    expect(at('task')).toBe(task);
    expect(hidden(task)).toBe(true);
    send({ type: 'back' });
    expect(shown()).toEqual(['task']);
    expect(at('task')).toBe(task);
    expect(at('conversation')).toBeNull();
  });

  it('keeps the conversation mounted, its draft too, as the right column opens and closes', () => {
    render(<Harness initial={run(BUILDER)} />);
    fireEvent.change(draft(), { target: { value: 'half a thought' } });
    const input = draft();
    send(TASK);
    send(RAW);
    send({ type: 'close' });
    expect(screen.queryByRole('complementary')).toBeNull();
    expect(draft()).toBe(input);
    expect(draft().value).toBe('half a thought');
    expect(unmounted).not.toHaveBeenCalled();
  });

  it('keeps one width for whatever is on the right, half until its edge is moved', () => {
    render(<PrefsProvider><Harness initial={run(TASK)} /></PrefsProvider>);
    const side = screen.getByRole('complementary', { name: 'Details' });
    vi.spyOn(side, 'getBoundingClientRect').mockReturnValue({ width: 600 } as DOMRect);
    vi.spyOn(side.parentElement!, 'clientWidth', 'get').mockReturnValue(1200);
    const edge = screen.getByRole('separator', { name: 'Resize details' });
    expect(side.style.width).toBe('');
    fireEvent.keyDown(edge, { key: 'ArrowLeft' });
    expect(side.style.width).toBe('624px');
    send(RAW);
    expect(screen.getByRole('complementary', { name: 'Details' }).style.width).toBe('624px');
    fireEvent.doubleClick(edge);
    expect(side.style.width).toBe('');
  });

  it('zooms a page to read over the conversation, which stays mounted and out of reach until it is put back', () => {
    render(<PrefsProvider><Harness initial={run(TASK, RAW)} /></PrefsProvider>);
    fireEvent.change(draft(), { target: { value: 'half a thought' } });
    const input = draft();
    const main = document.querySelector('[data-bot-pane="main"]')!;
    send({ type: 'zoom', on: true });
    expect(main.hasAttribute('inert')).toBe(true);
    expect(screen.queryByRole('separator')).toBeNull();
    // Back leads to the task, which is not one to zoom.
    send({ type: 'back' });
    expect(main.hasAttribute('inert')).toBe(false);
    expect(draft()).toBe(input);
    expect(draft().value).toBe('half a thought');
  });

  it('gives New Bot the whole area', () => {
    render(<Harness initial={run(TASK, { type: 'new' })} />);
    expect(screen.getByText('New Bot form')).toBeTruthy();
    expect(screen.queryByRole('complementary')).toBeNull();
    expect(screen.queryByText(/^Chat of/)).toBeNull();
  });

  it('fades in what arrives after the first render, and nothing under reduced motion', () => {
    const animate = vi.fn(() => ({}) as Animation);
    HTMLElement.prototype.animate = animate;
    try {
      const view = render(<Harness initial={run(BUILDER)} />);
      expect(animate, 'what is there at mount renders settled').not.toHaveBeenCalled();
      send(TASK);
      expect(animate.mock.contexts).toEqual([at('task')]);
      view.unmount();
      animate.mockClear();
      render(<Harness initial={run(BUILDER)} reduceMotion />);
      send(TASK);
      expect(animate).not.toHaveBeenCalled();
    } finally {
      delete (HTMLElement.prototype as { animate?: unknown }).animate;
    }
  });
});

describe('BotMode on a phone', () => {
  it('starts on the list, not on an empty area', () => {
    render(<Harness phone initial={INITIAL_BOT_ROUTE} />);
    expect(shown()).toEqual(['list']);
    expect(screen.queryByText('No Bots yet')).toBeNull();
  });

  it('steps back one page at a time: conversation, task, chat, list, each as it was left', () => {
    render(<Harness phone initial={run(BUILDER)} />);
    fireEvent.change(draft(), { target: { value: 'half a thought' } });
    send(TASK);
    send(RAW);
    const [chat, task] = [at('chat'), at('task')];
    expect(document.querySelector('[data-bot-pane]')).toBeNull();
    expect([hidden(at('list')), hidden(chat), hidden(task)]).toEqual([true, true, true]);
    const walked = [shown()];
    for (let i = 0; i < 3; i += 1) {
      send({ type: 'back' });
      walked.push(shown());
      if (i === 0) expect(at('task')).toBe(task);
      if (i === 1) expect([at('chat'), draft().value]).toEqual([chat, 'half a thought']);
    }
    expect(walked).toEqual([['conversation'], ['task'], ['chat'], ['list']]);
  });

  it('puts New Bot over the page it was opened from', () => {
    render(<Harness phone initial={run(BUILDER, { type: 'new' })} />);
    expect(shown()).toEqual(['new']);
    send({ type: 'back' });
    expect(shown()).toEqual(['chat']);
  });
});
