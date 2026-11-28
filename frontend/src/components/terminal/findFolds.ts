import { createContext, useContext, useDeferredValue, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import type { ChatMessage, ToolCallState } from '../../state/chatTypes';

/**
 * ⌘F inside shut blocks. A pane's find reads the transcript's DOM
 * (paneFindMatches), and a shut disclosure renders no body. While find
 * searches, a shut body that may show the query mounts in place, hidden, so
 * find counts and paints exactly what it would show, in document order.
 * Whether it may is its probe's answer: a cheap test of the data it renders
 * (a call's input and output, a thought's text), so a long transcript's
 * tool output is tested as data and only bodies with a hit are rendered.
 * Visiting a match inside one opens it and every shut block around it, as
 * the browser does for hidden="until-found"; they stay open after find
 * closes. Bodies mounted only for find go when the query changes or find
 * closes.
 */

const SPECIAL = /[.*+?^${}()|[\]\\]/g;

function pattern(q: string): RegExp {
  // A run of spaces in the query matches any run the data has: rendering
  // folds a command's newlines, Markdown its soft breaks.
  return new RegExp(q.split(/\s+/).filter(Boolean).map((word) => word.replace(SPECIAL, '\\$&')).join('\\s+'), 'iu');
}

/**
 * The query find searches for, as shut bodies test it. A probe may say yes
 * to data that renders no hit (it costs a hidden mount), never no to one
 * that does. A call's answer is kept for the query's life, as nested bodies
 * test the same calls again; text is not, or a thought streaming while find
 * is open would keep every version of itself.
 */
class FindQuery {
  private readonly re: RegExp;
  /** The query as JSON writes it: a call's input is JSON, and its output often is. */
  private readonly escaped: RegExp | null;
  private readonly calls = new WeakMap<ToolCallState, boolean>();

  constructor(q: string) {
    this.re = pattern(q);
    const json = JSON.stringify(q).slice(1, -1);
    this.escaped = json === q ? null : pattern(json);
  }

  readonly text = (value: string | undefined): boolean =>
    !!value && (this.re.test(value) || !!this.escaped?.test(value));

  /** What a call's row and payload show come from these: its title, purpose, input and output. */
  readonly tool = (tool: ToolCallState): boolean => {
    let hit = this.calls.get(tool);
    if (hit === undefined) {
      hit = this.text(tool.title) || this.text(tool.detail) || this.text(tool.inputJson) || this.text(tool.output);
      this.calls.set(tool, hit);
    }
    return hit;
  };

  readonly message = (m: ChatMessage): boolean =>
    this.text(m.text) || this.text(m.quotedText)
    || (m.blocks ?? []).some((block) => (block.kind === 'answer' || block.kind === 'thinking') && this.text(block.rawText))
    || m.toolCalls.some(this.tool);
}

/** May a shut body show the query? */
export type FindProbe = (query: FindQuery) => boolean;

/** What the pane's find searches for while it searches. TPane provides it around the transcript. */
export const FindQueryContext = createContext<FindQuery | null>(null);

/**
 * Inside a body mounted only for find. It is not open, so it does nothing
 * opening would do (a call's payload reads its deferred output).
 */
export const FindHiddenContext = createContext(false);

/**
 * A pane's query for its transcript's shut bodies: PaneFind reports what it
 * searches (`onSearch`); `query` and `searched` follow it deferred, so typing
 * never waits on what the bodies mount, and find collects for `searched`
 * once they have.
 */
export function usePaneFindFolds(open: boolean): { query: FindQuery | null; searched: string; onSearch: (query: string) => void } {
  const [typed, setTyped] = useState('');
  const searched = useDeferredValue(open ? typed.trim().toLowerCase() : '');
  const query = useMemo(() => (searched ? new FindQuery(searched) : null), [searched]);
  return { query, searched, onSearch: setTyped };
}

/** True while find searches and a shut body's probe says it may show the query: mount it hidden. */
export function useFindFold(shut: boolean, probe: FindProbe | undefined): boolean {
  const query = useContext(FindQueryContext);
  return shut && !!query && !!probe && probe(query);
}

/** Opens a shut block for a visited match; false when there was nothing to open. */
type FindReveal = (range: Range) => boolean | void;

const reveals = new WeakMap<Element, FindReveal>();

/** While `active`, a visited match inside `ref` opens it with `reveal` (revealFindMatch). */
export function useFindReveal(ref: RefObject<Element | null>, active: boolean, reveal: FindReveal): void {
  const latest = useRef(reveal);
  useLayoutEffect(() => { latest.current = reveal; });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!active || !el) return undefined;
    const open: FindReveal = (range) => latest.current(range);
    reveals.set(el, open);
    return () => { if (reveals.get(el) === open) reveals.delete(el); };
  }, [ref, active]);
}

/**
 * Opens every shut block around `range` under `root`, in one commit, so the
 * match can be scrolled to at once. True when one opened.
 */
export function revealFindMatch(range: Range, root: Element): boolean {
  const opens: FindReveal[] = [];
  for (let el = range.startContainer.parentElement; el && el !== root; el = el.parentElement) {
    const open = reveals.get(el);
    if (open) opens.push(open);
  }
  if (opens.length === 0) return false;
  let opened = false;
  flushSync(() => {
    for (const open of opens) if (open(range) !== false) opened = true;
  });
  return opened;
}
