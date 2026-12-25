import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { AnswerUiNode } from 'michi-shared';
import { AnswerUiView } from './AnswerUiView';

const el = (t: string, p: Record<string, unknown> = {}, ...c: AnswerUiNode[]) => ({ t, p, c }) as unknown as AnswerUiNode;

describe('AnswerUiView', () => {
  it('draws a side-by-side comparison from layout and data components', () => {
    const { container } = render(<AnswerUiView send={vi.fn()} nodes={[
      el('Grid', { columns: 2 },
        el('Card', { title: 'Seattle' }, el('Stat', { label: 'High', value: '53°F' }), el('Badge', { tone: 'muted' }, 'Fog → Sun')),
        el('Card', { title: 'Portland', tone: 'accent' }, el('Stat', { label: 'High', value: '56°F' }))),
      el('Table', { columns: ['City', 'Low'], rows: [['Seattle', 38], ['Portland', '39°F']] }),
    ]} />);
    expect(screen.getByRole('heading', { name: 'Portland' })).toBeTruthy();
    // A card carries no colour: an accent border means "running" elsewhere in Michi.
    expect(container.querySelector('.aui-card[data-tone]')).toBeNull();
    expect(screen.getByText('56°F').className).toBe('aui-stat__value');
    // A column of numbers aligns right; a column of words does not.
    const cells = [...container.querySelectorAll('tbody tr:first-child td')];
    expect(cells.map((td) => td.hasAttribute('data-num'))).toEqual([false, true]);
  });

  it('reads each prop by its kind and puts nothing from the sandbox on an element unread', () => {
    const { container } = render(<AnswerUiView send={vi.fn()} nodes={[
      el('Text', { style: 'background:url(https://x.invalid)', className: 'evil', onClick: 'alert(1)', tone: 'nope' }, 'plain'),
      el('Svg', { width: 100, height: 50 },
        el('Path', { d: 'M0 0 L10 10' }),
        el('Path', { d: 'javascript:alert(1)' }),
        el('Label', { x: 5, y: 5, href: 'https://x.invalid' }, 'A')),
    ]} />);
    const text = screen.getByText('plain');
    expect(text.getAttribute('style')).toBeNull();
    expect(text.className).toBe('aui-text');
    expect(text.hasAttribute('data-tone')).toBe(false);
    expect(container.querySelectorAll('path')).toHaveLength(1);
    expect(container.innerHTML).not.toMatch(/x\.invalid|alert/);
  });

  it('sends a slider move at once and shows it before the program answers', () => {
    const send = vi.fn();
    const slider = (value: number) => [el('Slider', { label: 'Bagels', value, min: 1, max: 12, onChange: { $fn: 4 } })];
    const { rerender } = render(<AnswerUiView send={send} nodes={slider(3)} />);
    // The bridge leaves the settled state as the event goes out.
    send.mockImplementation(() => rerender(<AnswerUiView send={send} nodes={slider(3)} settled={false} />));
    const input = screen.getByLabelText('Bagels') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '7' } });
    expect(send).toHaveBeenCalledWith(4, [7]);
    expect(input.value).toBe('7');
    expect(screen.getByText('7')).toBeTruthy();
    // A tree from before the move does not pull it back, even one with a new value; the answer to the move does.
    rerender(<AnswerUiView send={send} nodes={slider(5)} settled={false} />);
    expect(input.value).toBe('7');
    rerender(<AnswerUiView send={send} nodes={slider(9)} />);
    expect(input.value).toBe('9');
    // A program that turns the move down puts the control back.
    fireEvent.change(input, { target: { value: '11' } });
    expect(input.value).toBe('11');
    rerender(<AnswerUiView send={send} nodes={slider(9)} />);
    expect(input.value).toBe('9');
  });

  it('names a slider value as the program says, a choice by its label and a chart by its title', () => {
    render(<AnswerUiView send={vi.fn()} nodes={[
      el('Slider', { label: 'Month', value: 6, min: 1, max: 12, display: 'June', onChange: { $fn: 1 } }),
      el('Segmented', { label: 'Units', options: ['°F', '°C'], value: '°C', onChange: { $fn: 2 } }),
      el('Chart', { title: 'Hourly temperature', kind: 'line', data: [{ label: '9', value: 7 }, { label: '12', value: 11 }] }),
    ]} />);
    expect(screen.getByText('June').tagName).toBe('OUTPUT');
    expect(screen.getByRole('radiogroup', { name: 'Units' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Hourly temperature' })).toBeTruthy();
  });

  it('keeps the name the program gave a slider value while the program answers a move', () => {
    const month = (value: number, display: string) => [el('Slider', { label: 'Month', value, min: 1, max: 12, display, onChange: { $fn: 1 } })];
    const { rerender } = render(<AnswerUiView send={vi.fn()} nodes={month(6, 'Jun')} settled={false} />);
    fireEvent.change(screen.getByLabelText('Month'), { target: { value: '7' } });
    // The thumb moves at once; the label waits a frame for the program's name instead of flashing "7".
    expect((screen.getByLabelText('Month') as HTMLInputElement).value).toBe('7');
    expect(screen.getByText('Jun').tagName).toBe('OUTPUT');
    expect(screen.queryByText('7')).toBeNull();
    rerender(<AnswerUiView send={vi.fn()} nodes={month(7, 'Jul')} />);
    expect(screen.getByText('Jul').tagName).toBe('OUTPUT');
  });

  it('moves a slider between whole numbers in whole steps unless the program sets step', () => {
    render(<AnswerUiView send={vi.fn()} nodes={[
      el('Slider', { label: 'Step', value: 1, min: 1, max: 4, onChange: { $fn: 1 } }),
      el('Slider', { label: 'Rate', value: 0.5, min: 0, max: 1, onChange: { $fn: 2 } }),
      el('Slider', { label: 'Fine', value: 2, min: 1, max: 4, step: 0.25, onChange: { $fn: 3 } }),
    ]} />);
    expect((screen.getByLabelText('Step') as HTMLInputElement).step).toBe('1');
    expect((screen.getByLabelText('Rate') as HTMLInputElement).step).toBe('any');
    expect((screen.getByLabelText('Fine') as HTMLInputElement).step).toBe('0.25');
  });

  it('keeps a control and its state when the tree grows after it', () => {
    const head = el('Toggle', { label: 'Metric', checked: false, onChange: { $fn: 1 } });
    const { rerender } = render(<AnswerUiView send={vi.fn()} nodes={[head]} settled={false} />);
    const toggle = screen.getByRole('switch', { name: 'Metric' });
    fireEvent.click(toggle);
    rerender(<AnswerUiView send={vi.fn()} nodes={[head, el('Text', {}, 'More arrives')]} settled={false} />);
    expect(screen.getByRole('switch', { name: 'Metric' })).toBe(toggle);
    expect(toggle.getAttribute('aria-checked')).toBe('true');
  });

  it('offers a select when there are more choices than a segmented control holds', () => {
    const send = vi.fn();
    render(<AnswerUiView send={send} nodes={[el('Segmented', { options: ['a', 'b', 'c', 'd', 'e', 'f'], value: 'b', onChange: { $fn: 2 } })]} />);
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'f' } });
    expect(send).toHaveBeenCalledWith(2, ['f']);
  });

  it('draws a control without a handler as disabled', () => {
    render(<AnswerUiView send={vi.fn()} nodes={[el('Button', {}, 'Go')]} />);
    expect((screen.getByRole('button', { name: 'Go' }) as HTMLButtonElement).disabled).toBe(true);
  });
});
