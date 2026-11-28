import type { MichiContextItem } from 'michi-shared';
import { namesRemoteEntity } from '../../config/backendIdentity';
import type { MichiAssistantPage } from '../content/assistantBridge';
import { ATTACHED_QUOTE_SOURCE, type AnyQuoteSource } from '../../lib/quoteFormat';

/** Where the assistant panel was opened from, resolved to what the user sees. */
export interface AssistantPageView extends MichiAssistantPage {
  /** Workspace document title / pane title, when known. */
  title?: string;
}

export const CONTEXT_TEXT_LIMIT = 600;
/** Chips shown before the rest collapse into `+N`. */
export const VISIBLE_ATTACHMENTS = 3;

const KIND_LABEL: Record<MichiContextItem['kind'], string> = {
  thread: 'Thread',
  node: 'Thread',
  block: 'Block',
  row: 'Row',
  companion_item: 'Today',
};

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function clip(text: string, limit: number): string {
  const glyphs = Array.from(text);
  return glyphs.length <= limit ? text : `${glyphs.slice(0, limit - 1).join('').trimEnd()}…`;
}

/** The chip's text: `Thread · S7 迁移 MCP`. */
export function attachmentChipLabel(item: MichiContextItem): string {
  return `${KIND_LABEL[item.kind]} · ${oneLine(item.title) || 'Untitled'}`;
}

/** Header caption after `ASSISTANT · ON …`; null when the page has no name worth showing. */
export function assistantPageCaption(page: AssistantPageView | null | undefined): string | null {
  switch (page?.kind) {
    case 'home': return 'Home';
    case 'page': return 'Workspace document';
    case 'threads': return 'All threads';
    case 'pane': return page.title ? oneLine(page.title) : null;
    default: return null;
  }
}

/** Stable identity of a page, to tell whether the assistant already heard about it. */
export function assistantPageKey(page: AssistantPageView | null | undefined): string | null {
  if (!page || page.kind === 'other') return null;
  return [page.kind, page.projectId ?? '', page.nodeId ?? ''].join(':');
}

/** What stands in for the link of a remote machine's thread or page: the assistant's tools read only this machine. */
const ON_REMOTE = "on a remote machine, which your tools can't read";

function pageLine(page: AssistantPageView): string | null {
  const title = page.title ? oneLine(page.title) : '';
  switch (page.kind) {
    case 'home': return 'On screen: Home';
    case 'threads': return 'On screen: All threads';
    case 'page': {
      const name = title ? `Workspace document “${title}”` : 'Workspace document';
      if (page.projectId && namesRemoteEntity(page.projectId)) return `On screen: ${name}, ${ON_REMOTE}`;
      return `On screen: ${name}${page.projectId ? ` (michi://page/${page.projectId})` : ''}`;
    }
    case 'pane': {
      const name = title ? `Michi thread “${title}”` : 'Michi thread';
      if (page.nodeId && namesRemoteEntity(page.nodeId)) return `On screen: ${name}, ${ON_REMOTE}`;
      return `On screen: ${name}${page.nodeId ? ` (michi://node/${page.nodeId})` : ''}`;
    }
    default: return null;
  }
}

/** A link the assistant can act on for each kind of item. */
function itemRef(item: MichiContextItem): string {
  if (namesRemoteEntity(item.id) || (item.projectId && namesRemoteEntity(item.projectId))) return ON_REMOTE;
  switch (item.kind) {
    case 'thread': return `michi://node/${item.id}`;
    case 'node': return `michi://node/${item.id}`;
    // A block opens where it sits in its document (the copy-link form).
    case 'block': return item.projectId ? `michi://page/${encodeURIComponent(item.projectId)}?block=${encodeURIComponent(item.id)}` : item.id;
    default: return item.projectId ? `${item.id} in michi://page/${item.projectId}` : item.id;
  }
}

function itemLine(item: MichiContextItem): string {
  const title = oneLine(item.title) || 'Untitled';
  const text = item.text ? clip(oneLine(item.text), CONTEXT_TEXT_LIMIT) : '';
  return `- ${item.kind}: ${title} (${itemRef(item)})${text ? ` — ${text}` : ''}`;
}

/**
 * The quoted context block a send carries: an `On screen:` line, then one line
 * per attached item. Null when there is nothing to say. It travels as the
 * message's quote, so the agent reads it as material, not as instructions.
 */
export function formatAssistantContext(
  page: AssistantPageView | null | undefined,
  attachments: readonly MichiContextItem[],
): string | null {
  const lines: string[] = [];
  const screen = page ? pageLine(page) : null;
  if (screen) lines.push(screen);
  for (const item of attachments) lines.push(itemLine(item));
  return lines.length > 0 ? lines.join('\n') : null;
}

/**
 * How formatAssistantContext opens its lines: the page, then one `- <kind>: `
 * per item, for every kind of item it writes (KIND_LABEL lists them all, so a
 * new kind, such as Today's companion_item, is never read as a selection).
 */
const CONTEXT_START = new RegExp(`^(On screen: |- (${Object.keys(KIND_LABEL).join('|')}): )`);

/**
 * The quote's framing on the wire when it is replayed from its text alone (a
 * queued send, a steer, a retry): attached context when it opens the way
 * formatAssistantContext writes it, else a selection from a reply.
 */
export function quoteSourceOf(quote: string | null | undefined): AnyQuoteSource | undefined {
  return quote && CONTEXT_START.test(quote.trimStart()) ? ATTACHED_QUOTE_SOURCE : undefined;
}

/** A sent message's attached item or screen, as the composer's chip named it. */
export interface SentContextChip {
  kind: MichiContextItem['kind'] | 'screen';
  label: string;
}

/** What an item line's `(ref)` and ` — text` leave of its title (itemLine's own shape, read back). */
const ITEM_LINE = /^(.*?) \([^()]*\)(?: — [\s\S]*)?$/;

/**
 * An attached-context quote read back for the sent bubble: a chip per line
 * formatAssistantContext wrote (`Today · <title>`, the screen's name), and
 * whatever selection follows them. The wire text stays the agent's; the user
 * sees what the composer's chips showed.
 */
export function sentContextChips(quote: string): { chips: SentContextChip[]; selection: string } {
  const lines = quote.trim().split('\n');
  const chips: SentContextChip[] = [];
  let i = 0;
  for (; i < lines.length && CONTEXT_START.test(lines[i]); i += 1) {
    const line = lines[i];
    if (line.startsWith('On screen: ')) {
      const label = line.slice('On screen: '.length).replace(/ \(michi:\/\/[^()]*\)$/, '').replace(`, ${ON_REMOTE}`, '');
      chips.push({ kind: 'screen', label });
      continue;
    }
    const kind = line.slice(2, line.indexOf(':')) as MichiContextItem['kind'];
    const rest = line.slice(line.indexOf(':') + 2);
    const title = ITEM_LINE.exec(rest)?.[1] ?? rest;
    chips.push({ kind, label: `${KIND_LABEL[kind]} · ${title || 'Untitled'}` });
  }
  return { chips, selection: lines.slice(i).join('\n').trim() };
}

/** Same id twice (e.g. two Ask presses on one block) stays one chip. */
export function mergeAttachments(
  current: readonly MichiContextItem[],
  added: readonly MichiContextItem[],
): MichiContextItem[] {
  const key = (item: MichiContextItem) => `${item.kind}:${item.id}`;
  const seen = new Set(current.map(key));
  const next = [...current];
  for (const item of added) {
    if (seen.has(key(item))) continue;
    seen.add(key(item));
    next.push(item);
  }
  return next;
}

/** Join attached context and a selection without losing either. */
export function mergeContextQuote(context: string | null | undefined, quote: string | null | undefined): string | null {
  const text = context?.trim() ?? '';
  if (!text) return quote ?? null;
  return quote?.trim() ? `${text}\n\n${quote}` : text;
}
