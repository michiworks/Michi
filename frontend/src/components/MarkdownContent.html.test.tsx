import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import MarkdownContent from './MarkdownContent';

describe('MarkdownContent raw HTML safety', () => {
  it('still removes executable raw HTML', () => {
    const { container } = render(
      <MarkdownContent
        text={'<img src="x" onerror="window.__markdownPwned = true"><script>window.__markdownPwned = true</script>'}
      />,
    );

    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('img')?.getAttribute('onerror')).toBeNull();
    expect((window as typeof window & { __markdownPwned?: boolean }).__markdownPwned).toBeUndefined();
  });
});

describe('MarkdownContent literalHtml (a user message)', () => {
  const LITERAL = { literalHtml: true };

  it('shows tags as the text written, inline and as a block, keeping the block\'s lines', () => {
    const { container } = render(
      <MarkdownContent text={'Fix the <Button> in Array<string>, <b>now</b>.\n\n<div>  \nkept  \n</div>'} features={LITERAL} />,
    );
    const [inline, block] = [...container.querySelectorAll('p')];
    expect(inline.textContent).toBe('Fix the <Button> in Array<string>, <b>now</b>.');
    expect(inline.querySelector('b')).toBeNull();
    expect(block.innerHTML).toBe('&lt;div&gt;<br>\nkept<br>\n&lt;/div&gt;');
  });

  it('keeps the mention chips createMentionHighlighter writes, code, and autolinks as they render elsewhere', () => {
    const chip = '<span class="mention-chip" data-mention="Notes" data-mention-kind="node" data-node-id="n-1">@Notes</span>';
    const { container } = render(
      <MarkdownContent text={`Ask ${chip} about \`<T>\` and <https://example.com></span>`} features={LITERAL} />,
    );
    expect(container.querySelector('.mention-chip')?.getAttribute('data-node-id')).toBe('n-1');
    expect(container.querySelector('code')?.textContent).toBe('<T>');
    expect(container.querySelector('a')?.getAttribute('href')).toBe('https://example.com');
    expect(container.querySelector('p')?.textContent).toBe('Ask @Notes about <T> and https://example.com</span>');
  });
});
