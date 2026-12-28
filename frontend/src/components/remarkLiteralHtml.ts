/**
 * remark plugin for a user message: raw HTML renders as the characters
 * written. CommonMark reads `<Button>`, `Array<string>` or a workflow step's
 * `<<michi-input step="draft" …>>` as tags, and the sanitizer drops the ones
 * it does not know, so the words vanished ("Fix the <Button> component" read
 * "Fix the  component"). The only HTML a user message carries on purpose is
 * the mention chips createMentionHighlighter writes; those stay. Code spans, code
 * blocks and `<https://…>` autolinks are not HTML to the parser, so nothing
 * here touches them.
 */

interface MdastNode {
  type: string;
  value?: string;
  children?: MdastNode[];
}

// createMentionHighlighter's chip, its attribute values escaped.
const MENTION_CHIP_OPEN = /^<span class="mention-chip" data-mention="[^"<>]*" data-mention-kind="(?:node|context|page)"(?: data-(?:node|page)-id="[^"<>]*")?>$/;
const SPAN_CLOSE = '</span>';
// Where an HTML block sits: its text becomes a paragraph there.
const FLOW_PARENTS = new Set(['root', 'blockquote', 'listItem', 'footnoteDefinition']);

/** The HTML as text, a line break where it had one; each line loses the hard-break spaces userTextToMarkdown gave it. */
function literal(value: string): MdastNode[] {
  const lines = value.split('\n');
  return lines.flatMap((line, i) => {
    const text = i < lines.length - 1 ? line.replace(/[ \t]+$/, '') : line;
    return [...(i > 0 ? [{ type: 'break' }] : []), ...(text ? [{ type: 'text', value: text }] : [])];
  });
}

function walk(node: MdastNode, chips: { open: number }): void {
  if (!Array.isArray(node.children)) return;
  node.children = node.children.flatMap((child) => {
    if (child.type !== 'html') {
      walk(child, chips);
      return [child];
    }
    const value = child.value ?? '';
    if (MENTION_CHIP_OPEN.test(value)) {
      chips.open += 1;
      return [child];
    }
    if (value === SPAN_CLOSE && chips.open > 0) {
      chips.open -= 1;
      return [child];
    }
    const text = literal(value);
    return FLOW_PARENTS.has(node.type) ? [{ type: 'paragraph', children: text }] : text;
  });
}

export function remarkLiteralHtml() {
  return (tree: MdastNode) => walk(tree, { open: 0 });
}
