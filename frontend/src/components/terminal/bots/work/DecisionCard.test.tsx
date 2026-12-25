import { act, fireEvent, render, screen } from '@testing-library/react';
import type { DecisionDto } from 'michi-shared';
import { describe, expect, it, vi } from 'vitest';
import { DecisionCard } from './DecisionCard';
import { NOW, decision, fixtureSnapshot } from './workFixtures';

const flight = fixtureSnapshot().decisions.find((one) => one.id === 'd-flight')!;
const steps = fixtureSnapshot().decisions.find((one) => one.id === 'd-steps')!;

function card(first: DecisionDto, onAnswer = vi.fn<(id: string, answer: object) => Promise<unknown>>(() => Promise.resolve())) {
  const onOpenConversation = vi.fn();
  const draw = (shown: DecisionDto) => <DecisionCard decision={shown} botName="Travel" onAnswer={onAnswer} onOpenConversation={onOpenConversation} />;
  const view = render(draw(first));
  return { onAnswer, onOpenConversation, show: (next: DecisionDto) => view.rerender(draw(next)) };
}
const radio = (name: RegExp) => screen.getByRole('radio', { name }) as HTMLInputElement;
const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;
const press = async (name: string) => { await act(async () => { fireEvent.click(button(name)); }); };

describe('DecisionCard', () => {
  it('names the Bot’s pick but chooses nothing when money is at stake', () => {
    card(flight);
    expect(radio(/10:20.*Travel would pick this/).checked).toBe(false);
    expect(button('Book it').disabled).toBe(true);
    fireEvent.click(radio(/07:15/));
    expect(button('Book it').disabled).toBe(false);
  });

  it('begins with the Bot’s pick when nothing is at stake', () => {
    card({ ...flight, stakes: 'none', act: null });
    expect(radio(/10:20/).checked).toBe(true);
    expect(button('Choose').disabled).toBe(false);
  });

  it('lines figures up beside the labels, and lets facts that are words run under them', () => {
    const laidOut = () => screen.getByRole('radiogroup').dataset.facts;
    const { show } = card(flight);
    expect(laidOut()).toBeUndefined();
    show({ ...flight, options: [{ label: 'Throw an error', facts: ['divide(1, 0) throws RangeError', 'The mistake shows at once'] }, { label: 'Return null' }] });
    expect(laidOut()).toBe('words');
  });

  it('answers once however often it is pressed, and stays busy until the answer is in the data', async () => {
    const { onAnswer, show } = card(flight);
    fireEvent.click(radio(/07:15/));
    await press('Book it');
    await press('Book it');
    expect(onAnswer.mock.calls).toEqual([['d-flight', { option: 1 }]]);
    expect(button('Book it').getAttribute('aria-busy')).toBe('true');
    show({ ...flight, status: 'answered', answeredBy: 'user', answer: '07:15 → 12:10', answeredAt: NOW });
    expect(screen.queryByRole('button', { name: 'Book it' })).toBeNull();
    expect(screen.queryByRole('radio')).toBeNull();
    expect(screen.getByText('07:15 → 12:10')).toBeTruthy();
    expect(screen.getByText('You chose this')).toBeTruthy();
  });

  it('keeps focus in the card when the answered question folds', async () => {
    const { show } = card(flight);
    fireEvent.click(radio(/07:15/));
    button('Book it').focus();
    await press('Book it');
    show({ ...flight, status: 'answered', answeredBy: 'user', answer: '07:15 → 12:10', answeredAt: NOW });
    expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Which flight home?' }));
  });

  it('keeps the choice and says why when the answer does not get through', async () => {
    const { onAnswer } = card(flight, vi.fn(() => Promise.reject(new Error('Michi is offline'))));
    fireEvent.click(radio(/07:15/));
    await press('Book it');
    expect(screen.getByRole('alert').textContent).toBe('Michi is offline');
    expect(radio(/07:15/).checked).toBe(true);
    await press('Book it');
    expect(onAnswer).toHaveBeenCalledTimes(2);
  });

  it('offers Change on what the Bot chose, and only there', async () => {
    const { onAnswer, show } = card(steps);
    expect(screen.getByText('Travel chose this')).toBeTruthy();
    fireEvent.click(button('Change'));
    expect(button('Choose').disabled).toBe(true);
    fireEvent.click(radio(/One step/));
    await press('Choose');
    expect(onAnswer).toHaveBeenCalledWith('d-steps', { option: 0 });
    show({ ...steps, answeredBy: 'user', answer: 'One step', answeredAt: NOW });
    expect(screen.queryByRole('radio')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Change' })).toBeNull();
  });

  it('says a card has expired and leaves nothing to press but its conversation', () => {
    card({ ...flight, source: 'card', status: 'expired' });
    expect(screen.getByText('This question has expired.')).toBeTruthy();
    expect(screen.queryByRole('radio')).toBeNull();
    expect(screen.getAllByRole('button').map((one) => one.textContent)).toEqual(['Open conversation']);
  });

  it('sends an approval to its card in the conversation', () => {
    const { onOpenConversation } = card(decision('d-run', 'travel', 'Run npm publish?', { source: 'approval', nodeId: 'n-run', options: [{ label: 'Allow' }] }));
    expect(screen.queryByRole('radio')).toBeNull();
    fireEvent.click(screen.getByRole('button'));
    expect(onOpenConversation).toHaveBeenCalledWith('n-run');
  });

  it('answers a question that has only a button with the button’s words', async () => {
    const { onAnswer } = card(decision('d-go', 'travel', 'Stopped here. Go on?', { act: 'Go on' }));
    await press('Go on');
    expect(onAnswer).toHaveBeenCalledWith('d-go', { text: 'Go on' });
  });
});
