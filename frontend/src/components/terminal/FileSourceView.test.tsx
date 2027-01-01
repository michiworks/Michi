import { describe, expect, it } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import FileSourceView from './FileSourceView';
import { collectFileRanges } from './paneFindMatches';
import { rangeToOffsets } from '../../lib/textSelector';

const draw = (content: string, more: Partial<React.ComponentProps<typeof FileSourceView>> = {}) =>
  <FileSourceView content={content} language="ts" wrap={false} surface="transparent" targetLine={null} {...more} />;
const linesOf = (root: HTMLElement) => Array.from(root.querySelectorAll<HTMLElement>('.file-line'));

describe('FileSourceView', () => {
  it('numbers each line, and its text is the file exactly, line endings included, before and after it has colours', async () => {
    const content = 'const a = 1;\r\n\r\n\t// note\r\nexport default a;\n';
    const { container } = render(draw(content));
    const pre = container.querySelector('pre')!;
    expect(pre.textContent).toBe(content);
    expect(linesOf(container).map((line) => line.dataset.line)).toEqual(['1', '2', '3', '4', '5']);
    await waitFor(() => expect(container.querySelectorAll('.michi-code-token').length).toBeGreaterThan(3));
    expect(pre.textContent).toBe(content);
    // A passage selected in it maps back to the file.
    const range = document.createRange();
    range.selectNodeContents(linesOf(container)[2]);
    expect(rangeToOffsets(range, pre, content)).toEqual({ startOffset: 16, endOffset: 26 });
  });

  it('marks the line a link opened', () => {
    const { container } = render(draw('a\nb\nc', { targetLine: 2 }));
    expect(linesOf(container).map((line) => line.hasAttribute('data-target'))).toEqual([false, true, false]);
  });

  it('keeps the colours of the lines a new version left alone while it is read for colours', async () => {
    const before = 'const one = 1;\nconst two = 2;\nconst three = 3;';
    const { container, rerender } = render(draw(before));
    await waitFor(() => expect(linesOf(container)[2].querySelector('.michi-code-token')).not.toBeNull());
    rerender(draw('const one = 1;\nconst changed = 2;\nconst added = 0;\nconst three = 3;'));
    const coloured = () => linesOf(container).map((line) => line.querySelector('.michi-code-token') !== null);
    expect(coloured()).toEqual([true, false, false, true]);
    await waitFor(() => expect(coloured()).toEqual([true, true, true, true]));
  });

  it('is found across the pieces its colours split a line into, and not across lines', async () => {
    const { container } = render(draw('const total = sum(a, b);\nconst next = 1;'));
    await waitFor(() => expect(container.querySelectorAll('.michi-code-token').length).toBeGreaterThan(6));
    expect(collectFileRanges(container, 'total = sum(').map(String)).toEqual(['total = sum(']);
    expect(collectFileRanges(container, 'const').length).toBe(2);
    expect(collectFileRanges(container, ';const')).toEqual([]);
  });
});
