import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AskBar } from './AskBar';

afterEach(cleanup);

const field = () => screen.getByRole('textbox') as HTMLInputElement;
const sendButton = () => screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement;
const type = (text: string) => fireEvent.change(field(), { target: { value: text } });

// The one-line bar at the bottom of a page (owner 2026-12-23): the host gives the words and takes the line.
describe('AskBar', () => {
  it('takes its hint and its accessible name from the host', () => {
    render(<AskBar hint="What should run, and when?" label="Describe a new job" onSend={vi.fn()} />);
    expect(screen.getByRole('textbox', { name: 'Describe a new job' })).toBe(field());
    expect(field().placeholder).toBe('What should run, and when?');
    expect(field().value).toBe('');
  });

  it('Enter sends the line once, trimmed, then the field is empty and gives up focus', () => {
    const onSend = vi.fn();
    render(<AskBar hint="Say what to change" label="Say what to change" onSend={onSend} />);
    field().focus();
    type('  Make the summary shorter  ');
    fireEvent.keyDown(field(), { key: 'Enter' });
    expect(onSend.mock.calls).toEqual([['Make the summary shorter']]);
    expect(field().value).toBe('');
    // A phone's keyboard goes down with the focus.
    expect(document.activeElement).not.toBe(field());
    // A second Enter finds the field empty.
    fireEvent.keyDown(field(), { key: 'Enter' });
    expect(onSend).toHaveBeenCalledTimes(1);
  });

  it('the send button sends the line and is off while the line is empty', () => {
    const onSend = vi.fn();
    render(<AskBar hint="Say what to change" label="Say what to change" onSend={onSend} />);
    expect(sendButton().disabled).toBe(true);
    type('Add a risks section');
    expect(sendButton().disabled).toBe(false);
    fireEvent.click(sendButton());
    expect(onSend.mock.calls).toEqual([['Add a risks section']]);
    expect(field().value).toBe('');
    expect(sendButton().disabled).toBe(true);
  });

  it('an empty or blank line does not send', () => {
    const onSend = vi.fn();
    render(<AskBar hint="Say what to change" label="Say what to change" onSend={onSend} />);
    fireEvent.keyDown(field(), { key: 'Enter' });
    type('   ');
    fireEvent.keyDown(field(), { key: 'Enter' });
    expect(sendButton().disabled).toBe(true);
    expect(onSend).not.toHaveBeenCalled();
    // The blanks stay: nothing was sent, so nothing is cleared.
    expect(field().value).toBe('   ');
  });

  it('an input method’s Enter picks a candidate and does not send', () => {
    const onSend = vi.fn();
    render(<AskBar hint="Say what to change" label="Say what to change" onSend={onSend} />);
    type('把摘要改短');
    // Chromium flags the key; Safari sends it after compositionend as keyCode 229 (lib/ime).
    fireEvent.keyDown(field(), { key: 'Enter', isComposing: true });
    fireEvent.keyDown(field(), { key: 'Enter', keyCode: 229 });
    expect(onSend).not.toHaveBeenCalled();
    expect(field().value).toBe('把摘要改短');
    fireEvent.keyDown(field(), { key: 'Enter' });
    expect(onSend.mock.calls).toEqual([['把摘要改短']]);
  });

  it('Shift+Enter does not send', () => {
    const onSend = vi.fn();
    render(<AskBar hint="Say what to change" label="Say what to change" onSend={onSend} />);
    type('Not yet');
    fireEvent.keyDown(field(), { key: 'Enter', shiftKey: true });
    expect(onSend).not.toHaveBeenCalled();
  });

  it('a press beside the text puts the caret in the field', () => {
    render(<AskBar hint="Say what to change" label="Say what to change" onSend={vi.fn()} />);
    fireEvent.mouseDown(document.querySelector('.ask-bar__prompt')!);
    expect(document.activeElement).toBe(field());
  });

  it('carries the host’s class beside its own, for the page’s column', () => {
    render(<AskBar className="space-ask-bar" hint="Say what to change" label="Say what to change" onSend={vi.fn()} />);
    expect(document.querySelector('.ask-bar')!.className).toBe('ask-bar space-ask-bar');
  });
});
