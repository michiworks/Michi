import { createRef } from 'react';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import MentionEditor, { type MentionEditorHandle } from './MentionEditor';

afterEach(() => { vi.unstubAllGlobals(); });

function stubTouch(touch: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: touch && query.includes('pointer: coarse'), media: query,
    addEventListener() {}, removeEventListener() {} }));
}

async function openEditor(text: string) {
  const ref = createRef<MentionEditorHandle>();
  const onSubmit = vi.fn();
  const onChange = vi.fn();
  render(<MentionEditor ref={ref} value="" mentions={[]} onChange={onChange} currentNodeId="current"
    artifacts={[]} onSubmit={onSubmit} />);
  await waitFor(() => expect(ref.current?.editor).toBeTruthy());
  const editor = ref.current!.editor!;
  await act(async () => { editor.commands.insertContent(text); });
  return { editor, onSubmit, onChange };
}

describe('Enter in the composer', () => {
  it('breaks the line on a touch screen instead of sending', async () => {
    stubTouch(true);
    const { editor, onSubmit, onChange } = await openEditor('first');
    fireEvent.keyDown(editor.view.dom, { key: 'Enter' });
    expect(onSubmit).not.toHaveBeenCalled();
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ value: 'first\n' }));
  });

  it('continues a list on a touch screen', async () => {
    stubTouch(true);
    const { editor, onSubmit } = await openEditor('- item');
    fireEvent.keyDown(editor.view.dom, { key: 'Enter' });
    expect(onSubmit).not.toHaveBeenCalled();
    expect(editor.getJSON().content?.[0]?.content).toHaveLength(2);
  });

  it('still sends with a pointer and keyboard', async () => {
    stubTouch(false);
    const { editor, onSubmit } = await openEditor('first');
    fireEvent.keyDown(editor.view.dom, { key: 'Enter' });
    expect(onSubmit).toHaveBeenCalledWith({ branch: false });
  });
});

describe('Enter in a code block', () => {
  async function openDraft(value: string) {
    stubTouch(false);
    const ref = createRef<MentionEditorHandle>();
    const onSubmit = vi.fn();
    const onChange = vi.fn();
    render(<MentionEditor ref={ref} value={value} mentions={[]} onChange={onChange} currentNodeId="current"
      artifacts={[]} onSubmit={onSubmit} />);
    await waitFor(() => expect(ref.current?.editor).toBeTruthy());
    const editor = ref.current!.editor!;
    // The caret at the very end, inside the last block.
    act(() => { editor.commands.setTextSelection(editor.state.doc.content.size - 1); });
    const press = (init: Partial<KeyboardEventInit> = {}) => fireEvent.keyDown(editor.view.dom, { key: 'Enter', ...init });
    const caretBlock = () => editor.state.selection.$from.parent.type.name;
    const lastValue = () => onChange.mock.lastCall?.[0]?.value as string | undefined;
    return { editor, onSubmit, press, caretBlock, lastValue };
  }

  it('adds a line instead of sending a half-written snippet', async () => {
    const { onSubmit, press, caretBlock, lastValue } = await openDraft('```\nconst x = 1\n```');
    press();
    expect(onSubmit).not.toHaveBeenCalled();
    expect(caretBlock()).toBe('codeBlock');
    expect(lastValue()).toBe('```\nconst x = 1\n\n```');
  });

  it('splits the line at a caret in the middle of the code', async () => {
    const { editor, onSubmit, press, lastValue } = await openDraft('```\nab\n```');
    act(() => { editor.commands.setTextSelection(2); });
    press();
    expect(onSubmit).not.toHaveBeenCalled();
    expect(lastValue()).toBe('```\na\nb\n```');
  });

  it('leaves the block from its empty last line without sending, and the next Enter sends', async () => {
    const { editor, onSubmit, press, caretBlock, lastValue } = await openDraft('```\nconst x = 1\n```');
    press();
    press();
    expect(onSubmit).not.toHaveBeenCalled();
    expect(caretBlock()).toBe('paragraph');
    expect(editor.getJSON().content?.map((n) => n.type)).toEqual(['codeBlock', 'paragraph']);
    // The empty line is gone and the paragraph the caret sits in adds no newline.
    expect(lastValue()).toBe('```\nconst x = 1\n```');
    press();
    expect(onSubmit).toHaveBeenCalledWith({ branch: false });
    expect(lastValue()).toBe('```\nconst x = 1\n```');
  });

  it('turns a block holding only its empty line back into a paragraph', async () => {
    const { editor, onSubmit, press, caretBlock } = await openDraft('```\n\n```');
    expect(caretBlock()).toBe('codeBlock');
    press();
    expect(onSubmit).not.toHaveBeenCalled();
    expect(caretBlock()).toBe('paragraph');
    expect(editor.getJSON().content?.map((n) => n.type)).toEqual(['paragraph']);
  });

  it('keeps sending with ⌘↵, Ctrl+↵ and ⌥↵, adding no line', async () => {
    const { onSubmit, press, caretBlock, lastValue } = await openDraft('```\nconst x = 1\n```');
    press({ metaKey: true });
    expect(onSubmit).toHaveBeenLastCalledWith({ branch: true });
    press({ ctrlKey: true });
    expect(onSubmit).toHaveBeenLastCalledWith({ branch: true });
    press({ altKey: true });
    expect(onSubmit).toHaveBeenLastCalledWith({ branch: false, steer: true });
    expect(caretBlock()).toBe('codeBlock');
    expect(lastValue()).toBeUndefined();
  });

  it('adds a line with Shift+Enter even on the empty last line', async () => {
    const { onSubmit, press, caretBlock, lastValue } = await openDraft('```\nx\n```');
    press();
    press({ shiftKey: true });
    expect(onSubmit).not.toHaveBeenCalled();
    expect(caretBlock()).toBe('codeBlock');
    expect(lastValue()).toBe('```\nx\n\n\n```');
  });

  it('adds a line with a touch screen’s return even on the empty last line', async () => {
    const { press, onSubmit, caretBlock, lastValue } = await openDraft('```\nx\n```');
    stubTouch(true);
    press();
    press();
    expect(onSubmit).not.toHaveBeenCalled();
    expect(caretBlock()).toBe('codeBlock');
    expect(lastValue()).toBe('```\nx\n\n\n```');
  });

  it('leaves lists, quotes, headings and plain text sending on Enter', async () => {
    for (const value of ['- item', '> quote', '# title', 'hello']) {
      const { onSubmit, press, lastValue } = await openDraft(value);
      press();
      expect(onSubmit, value).toHaveBeenCalledWith({ branch: false });
      expect(lastValue(), value).toBeUndefined();
      cleanup();
    }
  });

  it('still continues a list with Shift+Enter', async () => {
    const { editor, onSubmit, press } = await openDraft('- item');
    press({ shiftKey: true });
    expect(onSubmit).not.toHaveBeenCalled();
    expect(editor.getJSON().content?.[0]?.content).toHaveLength(2);
  });
});
