import { describe, expect, it, vi } from 'vitest';
import { createMentionHighlighter } from './MessageBlock';

// Pre-optimization implementation: the output, including ordered chip rewrites, is the contract.
function mentionPattern(label: string): RegExp {
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|(?<=\\s))@(${escaped})(?=\\s|[,;:!?）)}\\]"]|$)`, 'giu');
}

function legacyHighlightMentions(
  text: string,
  contextNames: ReadonlySet<string>,
  nodeMentions?: ReadonlyArray<{ label: string; nodeId: string }>,
  pageMentions?: ReadonlyArray<{ label: string; pageId: string }>,
): string {
  if (contextNames.size === 0 && (!nodeMentions || nodeMentions.length === 0) && (!pageMentions || pageMentions.length === 0)) return text;
  let result = text;

  // Pages a message mentioned (unified pages): a chip that opens the page, as a chat's does.
  if (pageMentions && pageMentions.length > 0) {
    const sorted = [...pageMentions].sort((a, b) => b.label.length - a.label.length);
    for (const { label, pageId } of sorted) {
      const re = mentionPattern(label);
      result = result.replace(re, (_full, matched: string) => {
        const htmlEsc = matched.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
        const pageIdEsc = pageId.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
        return `<span class="mention-chip" data-mention="${htmlEsc}" data-mention-kind="page" data-page-id="${pageIdEsc}">@${htmlEsc}</span>`;
      });
    }
  }

  // Node mentions next (they carry unique nodeId for navigation)
  if (nodeMentions && nodeMentions.length > 0) {
    const sorted = [...nodeMentions].sort((a, b) => b.label.length - a.label.length);
    for (const { label, nodeId } of sorted) {
      const re = mentionPattern(label);
      result = result.replace(re, (_full, matched: string) => {
        const htmlEsc = matched.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
        const nodeIdEsc = nodeId.replace(/"/g, '&quot;');
        return `<span class="mention-chip" data-mention="${htmlEsc}" data-mention-kind="node" data-node-id="${nodeIdEsc}">@${htmlEsc}</span>`;
      });
    }
  }

  // Handle context mentions
  if (contextNames.size > 0) {
    const sorted = [...contextNames].sort((a, b) => b.length - a.length);
    for (const name of sorted) {
      const re = mentionPattern(name);
      result = result.replace(re, (_full, matched: string) => {
        const htmlEsc = matched.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
        return `<span class="mention-chip" data-mention="${htmlEsc}" data-mention-kind="context">@${htmlEsc}</span>`;
      });
    }
  }

  return result;
}

describe('mention highlighting equivalence', () => {
  const fixtures = [
    { text: 'No mentions here.', contexts: ['notes'] },
    { text: '@Plan B, @Plan; @notes! @unknown @Planned me@Plan (@Plan) @Plan.', contexts: ['notes'], nodes: ['Plan', 'Plan B'] },
    { text: '@计划 B 和 @计划， @计划! @研究笔记） @研究笔记', contexts: ['研究笔记'], nodes: ['计划', '计划 B'] },
    { text: '@a+b? @x.y @a[b] @a(b) @^$ @a|b @a\\b @a*b', contexts: ['a+b', 'x.y', 'a[b]', 'a(b)', '^$', 'a|b', 'a\\b', 'a*b'] },
    { text: '@<A&B> @A&amp;B @a"b @A&B', contexts: ['<A&B>', 'A&amp;B', 'a"b', 'A&B'] },
    { text: '@Plan B @PLAN @plan @notes', contexts: ['Plan B', 'Plan', 'notes'], nodes: ['Plan B', 'Plan', 'PLAN'], pages: ['Plan'] },
    { text: '@Kelvin @ſample @Σ @ς @İ @ı', contexts: ['kelvin', 'sample', 'σ', 'i'] },
    { text: '@ @x\n@x\t@x) @x] @x} @x" @x: @x?', contexts: ['', 'x'] },
    { text: '@Outer @Inner', contexts: ['Inner'], nodes: ['Outer @Inner'] },
    { text: '@Outer', contexts: ['Inner'], nodes: ['Outer'], id: 'id @Inner' },
    { text: '@Long @short and @Long @short', contexts: ['short'], pages: ['Long @short'], nodes: ['short'] },
  ];
  it.each(fixtures)('preserves legacy HTML for $text', ({ text, contexts, nodes = [], pages = [], id }) => {
    const names = new Set(contexts);
    const nodeMentions = nodes.map((label, i) => ({ label, nodeId: id ?? `node-&"-${i}` }));
    const pageMentions = pages.map((label, i) => ({ label, pageId: `page-&"-${i}` }));
    expect(createMentionHighlighter(names, nodeMentions, pageMentions)(text))
      .toBe(legacyHighlightMentions(text, names, nodeMentions, pageMentions));
  });

  it('uses one mention-regex replacement pass with a large catalog', () => {
    const names = new Set(Array.from({ length: 300 }, (_, i) => `Artifact ${i}`));
    const replace = vi.spyOn(String.prototype, 'replace');
    try {
      const html = createMentionHighlighter(names, [{ label: 'Plan B', nodeId: 'n1' }])('Read @Artifact 299, then @Plan B');
      expect(html).toContain('data-node-id="n1"');
      const passes = replace.mock.calls.filter(([pattern]) => pattern instanceof RegExp && pattern.flags === 'giu');
      expect(passes).toHaveLength(1);
    } finally {
      replace.mockRestore();
    }
  });
});
