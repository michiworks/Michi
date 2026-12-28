import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Seat, SeatFold, SeatGrid, SeatMore } from './Seat';

const wide = (tracks: string) => {
  const real = window.getComputedStyle;
  vi.spyOn(window, 'getComputedStyle').mockImplementation((el, pseudo) => {
    const style = real(el, pseudo);
    return el.classList.contains('seat-grid') ? new Proxy(style, { get: (target, key) => (key === 'gridTemplateColumns' ? tracks : Reflect.get(target, key)) }) : style;
  });
};
afterEach(() => { vi.restoreAllMocks(); });

const seats = (names: string[]) => names.map((name) => <SeatFold key={name} foldKey={name} mark="running" body={<p>{name} body</p>}>{name}</SeatFold>);
const seat = (name: string) => screen.getByRole('button', { name: new RegExp(`: ${name}$`) });
const bodies = () => screen.queryAllByText(/ body$/).map((el) => el.textContent);
const spans = () => [...document.querySelectorAll<HTMLElement>('.seat')].map((el) => el.style.getPropertyValue('--seat-span'));

describe('Seat', () => {
  it('says its status before its name, and is a button only when a click does something', () => {
    render(<Seat mark="waiting" second="Waiting for you: npm test" secondTone="waiting">Fix checkout</Seat>);
    expect(document.querySelector('.seat__name')!.textContent).toBe('Waiting for you: Fix checkout');
    expect(document.querySelector('.seat__second')!.getAttribute('data-tone')).toBe('waiting');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('shares the width of a last row that is not full', () => {
    const view = render(<SeatGrid>{seats(['a', 'b', 'c'])}</SeatGrid>);
    expect(spans()).toEqual(['3', '3', '6']);
    view.rerender(<SeatGrid columns={3}>{seats(['a', 'b', 'c', 'd', 'e'])}</SeatGrid>);
    expect(spans()).toEqual(['2', '2', '2', '3', '3']);
    // The line of the rest is no seat.
    view.rerender(<SeatGrid>{[...seats(['a']), <SeatMore key="more" button={{}}>9 done</SeatMore>]}</SeatGrid>);
    expect(spans()).toEqual(['6']);
  });

  it('keeps one panel under a row of seats, and leaves other rows open', () => {
    wide('1fr 1fr 1fr 1fr 1fr 1fr');
    render(<SeatGrid label="Agents">{seats(['a', 'b', 'c'])}</SeatGrid>);
    fireEvent.click(seat('a'));
    fireEvent.click(seat('c'));
    expect(bodies()).toEqual(['a body', 'c body']);
    fireEvent.click(seat('b'));
    expect(bodies()).toEqual(['b body', 'c body']);
    expect(seat('a').getAttribute('aria-expanded')).toBe('false');
  });

  it('opens several in one column', () => {
    wide('300px');
    render(<SeatGrid>{seats(['a', 'b'])}</SeatGrid>);
    fireEvent.click(seat('a'));
    fireEvent.click(seat('b'));
    expect(bodies()).toEqual(['a body', 'b body']);
  });

  it('puts the rest in one line across the card', () => {
    const show = vi.fn();
    render(<SeatGrid>{[...seats(['a']), <SeatMore key="more" button={{ onClick: show }}>9 done</SeatMore>]}</SeatGrid>);
    fireEvent.click(screen.getByRole('button', { name: '9 done' }));
    expect(show).toHaveBeenCalledOnce();
  });
});
