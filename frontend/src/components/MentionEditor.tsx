import { openPreferredUrl } from '../services/openUrl';
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from 'react';
import { useEditor, EditorContent, type Editor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Link from '@tiptap/extension-link';
import Mention from '@tiptap/extension-mention';
import type { SuggestionProps, SuggestionKeyDownProps } from '@tiptap/suggestion';
import { exitSuggestion } from '@tiptap/suggestion';
import type { EditorState } from '@tiptap/pm/state';
import type { EditorView } from '@tiptap/pm/view';
import type { ArtifactEntry } from '../state/chatStore';
import type { SessionMode } from '../services/api';
import { keepsSlashPick, type SlashEntry } from '../state/slashEntries';
import type { MentionRecord } from '../lib/mentions';
import { buildAtMentionItems, NO_MENTION_CANDIDATES, type AtMentionItem, type MentionCandidates } from './mentionItems';
import {
  matchSlashContext,
  buildSlashItems,
  buildAgentItems,
  type SlashItem,
} from './slashItems';
import { PopoverSurface, MenuItem, type PopoverSurfaceProps } from './ui/Popover';
import { pickMenuSide, useAnchoredPosition } from './ui/useAnchoredPosition';
import { composerMenusOpenBelow } from './terminal/PaneComposerToolbarLeft';
import { useMenuConfirm } from './ui/useMenuConfirm';
import { docToDraft, draftToDoc } from './mentionDoc';
import { MentionEnter, markMentionEnter } from './mentionEnter';
import { markComposerEscape } from './composerEscape';
import { ChatIcon, DocIcon, FileIcon, ImageIcon, LinkIcon } from './terminal/icons';
import { PageKindGlyph } from './terminal/pageview/PageKindGlyph';
import { useUnifiedPages } from '../state/unifiedPages';
import { ensurePageDirectory, pageDirectoryKey, readPageDirectory } from '../state/pages/pageDirectory';
import { useResource } from '../state/pages/resourceCache';
import { usePhoneLayout } from '../hooks/usePhoneLayout';
import { prefersReducedMotion } from '../hooks/useReducedMotion';
import { EASE } from '../motion/tokens';
import { isImeComposing } from '../lib/ime';
import { spaceBeforeMention } from './mentionSpacing';

/**
 * An Enter or Tab the composer's input method still owns. Not isImeComposing:
 * ProseMirror already drops the Enter that ends a composition in Safari, and
 * keyCode 229 would cost Android keyboards a second Enter to send.
 */
function composerComposing(view: EditorView, event: KeyboardEvent): boolean {
  // eslint-disable-next-line no-restricted-properties -- the reason is above
  return view.composing || event.isComposing;
}

/**
 * ProseMirror reads a selection made outside its own commands (by script:
 * automation, assistive tech, extensions) on the next `selectionchange`
 * task, but the browser runs input ahead of queued tasks while the main
 * thread is busy, for instance with an animation frame. A Backspace or
 * Delete arriving first would act on the old caret and delete nothing.
 * While ProseMirror still holds a caret and the browser a range inside the
 * editor, deliver that `selectionchange` now: ProseMirror's own listener
 * reads the range (however the browser anchors it, the editor root
 * included) before the key is handled.
 */
function adoptPendingDomSelection(view: EditorView): void {
  if (!view.state.selection.empty) return;
  const doc = view.dom.ownerDocument;
  const dom = doc.getSelection();
  if (!dom || dom.isCollapsed || !dom.anchorNode || !dom.focusNode) return;
  if (!view.dom.contains(dom.anchorNode) || !view.dom.contains(dom.focusNode)) return;
  doc.dispatchEvent(new Event('selectionchange'));
}

/** Line glyph for a mention row: chat bubble for nodes, per-kind icon for pages, per-type icon for artifacts. */
function MentionGlyph({ item }: { item: AtMentionItem }) {
  if (item.kind === 'node') return <ChatIcon />;
  if (item.kind === 'page') return <PageKindGlyph kind={item.pageKind ?? 'page'} />;
  switch (item.artifactType) {
    case 'file': return <FileIcon />;
    case 'image': return <ImageIcon />;
    case 'link': return <LinkIcon />;
    default: return <DocIcon />;
  }
}

/**
 * TipTap-backed replacement for MentionTextarea. Presents the SAME controlled
 * `{ value, mentions }` contract (so the store / submit / queue / expandMentions
 * are untouched) but renders an atomic-mention contenteditable instead of a
 * transparent-textarea + overlay. Owns BOTH composer popups that used to be
 * textarea-coupled siblings: @-mention (AtMentionPopup) and /-command (SlashPopup).
 */

export interface MentionEditorHandle {
  focus: () => void;
  /** Type an `@` at the caret (or the end), spaced so the @ picker opens on it. */
  startMention: (at?: 'caret' | 'end') => void;
  /** Underlying TipTap editor, for callers that need imperative access. */
  editor: Editor | null;
}

export interface MentionEditorProps {
  value: string;
  mentions: MentionRecord[];
  onChange: (next: { value: string; mentions: MentionRecord[] }) => void;
  disabled?: boolean;
  className?: string;
  placeholder?: string;
  'data-testid'?: string;

  /** @-mention suggestion data source (was AtMentionPopup's props). */
  artifacts: ArtifactEntry[];
  currentNodeId: string;
  /**
   * The workspace whose pages the @ menu lists, on a backend with unified
   * pages (docs/features/unified-pages.md): its page directory, inserted as
   * `@page:` mentions. Elsewhere, and without one, the menu lists artifacts.
   */
  pageScope?: { backendConnectionId: string; workspaceId: string } | null;
  /**
   * The conversations the @ menu lists, asked for each time the menu builds
   * its rows (useMentionCandidates), never on render. None when absent.
   */
  getMentionCandidates?: () => MentionCandidates;

  /** /-command data sources (were SlashPopup's props): the chat's commands and
   *  skills (buildSlashEntries), the composer's own commands when absent. */
  slashEntries?: readonly SlashEntry[];
  /** The / menu opened; the host may refresh what feeds slashEntries. */
  onSlashOpen?: () => void;
  /**
   * A / menu row was picked, so the message's `/name` runs that entry; null
   * once the text no longer starts with its `/name`.
   */
  onSlashPick?: (entry: SlashEntry | null) => void;
  availableModes?: SessionMode[];
  currentModeId?: string | null;
  onSwitchAgent?: (modeId: string) => void;
  /** Enable `/` autocomplete. Default true. */
  enableSlash?: boolean;

  /** Enter (no Shift) submits, except in a code block (enterInCodeBlock); `branch` is true for Mod+Enter, `steer` for Alt+Enter. Replaces TPane's onKeyDown. */
  onSubmit?: (opts: { branch: boolean; steer?: boolean }) => void;
  /** Native paste passthrough (image paste handling lives in the host). */
  onPaste?: (e: ClipboardEvent) => void;
}

// The composer's StarterKit subset. Inline marks AND block nodes (heading,
// lists, blockquote, codeBlock) are enabled: input rules consume the typed
// markdown syntax (`**bold**` → bold mark, `- ` → list item), and docToDraft
// re-emits the equivalent markdown on serialize, so the submitted value keeps
// what the user typed while the composer renders it WYSIWYG.
// horizontalRule stays off (nobody types `---` in chat; easy to mistrigger).
// trailingNode stays off: it would keep an empty paragraph after a trailing
// code block / list at all times. A code block is left the way the user asks
// instead: Enter on its empty last line (enterInCodeBlock), or codeBlock's
// exitOnArrowDown; docToDraft writes the empty paragraph either leaves behind
// as nothing, so no `\n` reaches the wire value. exitOnTripleEnter never fires:
// handleKeyDown owns Enter in a code block before the extension's keymap.
// Exported so tests can drive a real editor with the exact production config.
//
// Link replaces StarterKit's copy: TipTap makes the link mark inclusive while
// autolink is on, so text typed right after a pasted URL joined the link.
// Don't open links on a plain click — the composer is an editing surface, so a
// bare click should place the caret, not navigate away. Cmd/Ctrl+click opens
// (see the click handler in editorProps.handleDOMEvents).
const ComposerLink = Link.extend({ inclusive: false }).configure({ openOnClick: false });

export const composerStarterKit = StarterKit.extend({
  addExtensions() {
    return [...(this.parent?.() ?? []), ComposerLink];
  },
}).configure({
  horizontalRule: false,
  trailingNode: false,
  link: false,
});

/**
 * Whether the selection sits inside a formatted block (code block, list item,
 * blockquote, heading). Plain Enter submits from all of them but a code block
 * (chat convention; see enterInCodeBlock), and Shift+Enter inside one runs the
 * block-native Enter instead of the default hardBreak: next list item, newline
 * in code, new paragraph in a quote, body paragraph after a heading.
 */
export function enterContinuesBlock(state: EditorState): boolean {
  const { $from } = state.selection;
  if ($from.parent.type.name === 'heading') return true;
  for (let d = $from.depth; d > 0; d -= 1) {
    const name = $from.node(d).type.name;
    if (name === 'codeBlock' || name === 'listItem' || name === 'blockquote') return true;
  }
  return false;
}

/**
 * Plain Enter with the selection inside one code block: a new line, so a
 * half-written snippet is not sent. On the block's empty last line Enter
 * leaves it instead: that line goes and the caret moves to a new paragraph
 * after the block, where the next Enter sends. A block that held nothing but
 * that line turns back into a paragraph rather than staying behind empty.
 * Shift+Enter and a touch screen's return keep adding lines (newlineInCode).
 * False, changing nothing, when the selection is not inside a code block.
 */
export function enterInCodeBlock(editor: Editor): boolean {
  const { $from, $to, empty } = editor.state.selection;
  const block = $from.parent;
  if (block.type.name !== 'codeBlock' || !$from.sameParent($to)) return false;
  const text = block.textContent;
  const onEmptyLastLine = empty && $from.parentOffset === block.content.size
    && (text === '' || text.endsWith('\n'));
  if (!onEmptyLastLine) return editor.commands.newlineInCode();
  if (text.length <= 1) {
    return editor.chain()
      .command(({ tr }) => { tr.delete($from.start(), $from.end()); return true; })
      .setParagraph()
      .run();
  }
  return editor.chain()
    .command(({ tr }) => { tr.delete($from.pos - 1, $from.pos); return true; })
    .exitCode()
    .run();
}

// Mention node extended to carry our MentionRecord fields (refId + kind) on top
// of the default label. Defaults render a `<span class="mention-chip">@label</span>`.
const MentionNode = Mention.extend({
  addAttributes() {
    return {
      refId: {
        default: null,
        parseHTML: (el) => el.getAttribute('data-ref-id'),
        renderHTML: (attrs) => (attrs.refId ? { 'data-ref-id': attrs.refId } : {}),
      },
      label: {
        default: null,
        parseHTML: (el) => el.getAttribute('data-label'),
        renderHTML: (attrs) => (attrs.label ? { 'data-label': attrs.label } : {}),
      },
      kind: {
        default: 'context',
        parseHTML: (el) => el.getAttribute('data-kind') || 'context',
        renderHTML: (attrs) => ({ 'data-kind': attrs.kind }),
      },
    };
  },
});

const serialize = (value: string, mentions: MentionRecord[]) =>
  JSON.stringify({ value, mentions });

// ---- @-mention suggestion popup (replaces AtMentionPopup's list rendering).

type PopupState = {
  items: AtMentionItem[];
  command: (item: AtMentionItem) => void;
  rect: DOMRect | null;
  /** One per `@`: filtering keeps it, a new `@` starts the next. */
  session: number;
};

/** Rows ride up into the room the ones above them left (a FLIP on transform). */
const ROW_SETTLE = { duration: 160, easing: `cubic-bezier(${EASE.drawer.join(', ')})` } as const;

/**
 * How a composer menu's list moves while one query filters it (the @ and the
 * / menus). The list holds the tallest it has been in this `session`, so the
 * menu keeps both edges: it sits on the composer, and a top edge that followed
 * the match count would jump on every key. The height is measured as rendered
 * (after the list's own cap and the room beside the composer), before paint; a
 * new session starts from its natural height. Rows that stop matching leave;
 * the ones below ride up into their room instead of snapping there. Positions
 * are visual (scroll taken off), keyed by `keyOf`, and forgotten when the menu
 * closes. Returns the list's held content height in px (0: none).
 */
function useFilterMotion<T>(
  listRef: RefObject<HTMLUListElement | null>,
  items: readonly T[] | null,
  keyOf: (item: T) => string,
  session: number,
): number {
  const [held, setHeld] = useState({ session: -1, px: 0 });
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list || !items) return;
    const px = list.offsetHeight;
    if (held.session !== session || px > held.px) setHeld({ session, px });
  }, [listRef, items, session, held]);

  const tops = useRef(new Map<string, number>());
  useLayoutEffect(() => {
    const list = listRef.current;
    const next = new Map<string, number>();
    if (list && items) {
      const still = prefersReducedMotion();
      items.forEach((it, i) => {
        const el = list.children[i] as HTMLElement | undefined;
        if (!el) return;
        const key = keyOf(it);
        const top = el.offsetTop - list.scrollTop;
        const was = tops.current.get(key);
        if (!still && was !== undefined && was !== top && typeof el.animate === 'function') {
          el.animate([{ transform: `translateY(${was - top}px)` }, { transform: 'none' }], ROW_SETTLE);
        }
        next.set(key, top);
      });
    }
    tops.current = next;
  }, [listRef, items, keyOf]);

  return held.session === session ? held.px : 0;
}

const mentionItemKey = (it: AtMentionItem) => it.id;

function ComposerSuggestionSurface({ anchor, ...props }: PopoverSurfaceProps & { anchor: HTMLElement }) {
  const surfaceRef = useRef<HTMLDivElement>(null);
  const frame = anchor.closest<HTMLElement>('[data-composer-tray="true"]')
    ?? anchor.closest<HTMLElement>('.terminal-composer') ?? anchor;
  useAnchoredPosition({ anchor: frame, surfaceRef, measure: () => {
    const surface = surfaceRef.current;
    if (!surface) return;
    const rect = frame.getBoundingClientRect();
    const viewport = window.visualViewport;
    const viewportTop = viewport?.offsetTop ?? 0;
    const top = viewportTop + 8;
    const bottom = viewportTop + (viewport?.height ?? window.innerHeight) - 8;
    const aboveEdge = Math.min(rect.top - 6, bottom);
    const belowEdge = Math.max(rect.bottom + 6, top);
    const aboveSpace = aboveEdge - top;
    const belowSpace = bottom - belowEdge;
    // Measure against the roomier side so a previously clipped list can flip
    // back when scrolling or resizing restores room on its preferred side.
    surface.style.maxHeight = `${Math.max(0, aboveSpace, belowSpace)}px`;
    const height = surface.getBoundingClientRect().height;
    const side = pickMenuSide({ aboveSpace, belowSpace, wanted: height, preferBelow: composerMenusOpenBelow(anchor) });
    surface.style.top = `${side === 'below' ? belowEdge : aboveEdge - height}px`;
  } });
  return <PopoverSurface ref={surfaceRef} role="listbox" style={{ overflow: 'hidden' }} {...props} />;
}

function SuggestionPopup({
  state,
  selected,
  anchor,
  onHover,
  onPick,
  blinkingId,
}: {
  state: PopupState | null;
  selected: number;
  anchor: HTMLElement | null;
  onHover: (i: number) => void;
  onPick: (i: number) => void;
  blinkingId: string | null;
}) {
  const listRef = useRef<HTMLUListElement>(null);
  useLayoutEffect(() => {
    listRef.current?.children[selected]?.scrollIntoView?.({ block: 'nearest' });
  }, [selected]);

  // One session per `@`: filtering keeps it, a new `@` starts the next.
  const heldPx = useFilterMotion(listRef, state?.items ?? null, mentionItemKey, state?.session ?? -1);

  if (!state || state.items.length === 0 || !anchor) return null;
  const { items, rect } = state;
  // Horizontal: anchor at the @ caret (the suggestion decoration's rect),
  // clamped so a near-right-edge @ doesn't push the popup off-screen.
  const POPUP_MAX = 420;
  const caretLeft = rect?.left ?? anchor.getBoundingClientRect().left;
  const left = Math.max(8, Math.min(caretLeft, window.innerWidth - POPUP_MAX - 8));
  return (
    <ComposerSuggestionSurface
      anchor={anchor}
      menuKind="mentions"
      className="michi-menu-autocomplete"
      left={left}
      minWidth="min(280px, calc(100vw - 16px))"
      maxWidth={`min(${POPUP_MAX}px, calc(100vw - 16px))`}
      aria-label="Mentions"
    >
      <ul ref={listRef} className="michi-menu-list" style={{ ['--held-list-height' as string]: `${heldPx}px` }}>
        {items.map((it, i) => (
          <MenuItem
            key={it.id}
            role="option"
            className={blinkingId === `mention-${it.id}` ? 'ui-menu-blink' : undefined}
            active={i === selected}
            aria-selected={i === selected}
            onMouseEnter={() => onHover(i)}
            onMouseDown={(e) => {
              e.preventDefault();
              onPick(i);
            }}
          >
            <span className="michi-menu-glyph" aria-hidden="true"><MentionGlyph item={it} /></span>
            <span className="michi-menu-label">
              {it.label}
            </span>
            {it.description && (
              <span className="michi-menu-badge">
                {it.description}
              </span>
            )}
          </MenuItem>
        ))}
      </ul>
      <div className="michi-menu-footer">
        ↑↓ navigate · ↵/⇥ accept · esc cancel
      </div>
    </ComposerSuggestionSurface>
  );
}

// ---- /-command popup.

/** A row's identity: a command and skills may share a name. */
const slashItemKey = (it: SlashItem) => `slash-${it.source}-${it.skill?.id ?? it.modeId ?? it.name}`;

/** Where `query` first occurs in `name`. */
function matchOf(name: string, query: string): readonly [number, number] | null {
  const at = query ? name.toLowerCase().indexOf(query.toLowerCase()) : -1;
  return at < 0 ? null : [at, at + query.length];
}

/** `name[from, to)`, with the part of it inside `match` emphasised. */
function NamePart({ name, from, to, match }: { name: string; from: number; to: number; match: readonly [number, number] | null }) {
  if (!match || match[1] <= from || match[0] >= to) return <>{name.slice(from, to)}</>;
  const start = Math.max(from, match[0]);
  const end = Math.min(to, match[1]);
  return (
    <>
      {name.slice(from, start)}
      <span className="michi-menu-match">{name.slice(start, end)}</span>
      {name.slice(end, to)}
    </>
  );
}

/**
 * A row's `/name` with the first occurrence of `query` emphasised. Of a
 * `plugin:skill` name the plugin part gives way first, so the skill part
 * stays readable in a narrow list; the slash always shows.
 */
function SlashName({ name, query }: { name: string; query: string }) {
  const full = `/${name}`;
  const match = matchOf(full, query);
  const colon = full.lastIndexOf(':');
  const leaf = <span className="michi-slash-leaf"><NamePart name={full} from={colon > 1 ? colon : 0} to={full.length} match={match} /></span>;
  return (
    <span className="michi-slash-name">
      {colon > 1 ? (
        <>
          <NamePart name={full} from={0} to={1} match={match} />
          <span className="michi-slash-plugin">
            <span className="michi-slash-prefix"><NamePart name={full} from={1} to={colon} match={match} /></span>
            {leaf}
          </span>
        </>
      ) : leaf}
    </span>
  );
}

const SLASH_MENU_WIDTH = 560;

/**
 * A touch screen, where a tap also fires the hover events: there the / menu
 * shows each row's description in the row and no panel that follows the
 * highlight, since WebKit drops a tap whose hover changes what is shown.
 */
const TOUCH_QUERY = '(hover: none) and (pointer: coarse)';
const subscribeTouch = (notify: () => void) => {
  const query = window.matchMedia?.(TOUCH_QUERY);
  query?.addEventListener?.('change', notify);
  return () => query?.removeEventListener?.('change', notify);
};
const isTouchScreen = () => window.matchMedia?.(TOUCH_QUERY).matches ?? false;

/**
 * The / menu, as Claude Code shows it: one list of `/name` rows, commands
 * before skills, and the highlighted row's name, arguments, kind and
 * description beside the list (under it on a narrow window). On a touch
 * screen each row carries its description instead. The /agent picker lists
 * agents with their descriptions inline.
 */
function SlashCommandPopup({
  items,
  query,
  session,
  selected,
  anchor,
  onHover,
  onPick,
  blinkingId,
}: {
  items: SlashItem[];
  query: string;
  /** One per opening of the menu (and of the /agent picker): filtering keeps it. */
  session: number;
  selected: number;
  anchor: HTMLElement | null;
  onHover: (i: number) => void;
  onPick: (i: number) => void;
  blinkingId: string | null;
}) {
  const listRef = useRef<HTMLUListElement>(null);
  const phone = usePhoneLayout();
  const touch = useSyncExternalStore(subscribeTouch, isTouchScreen, () => false);
  useLayoutEffect(() => {
    listRef.current?.children[selected]?.scrollIntoView?.({ block: 'nearest' });
  }, [selected]);
  const heldPx = useFilterMotion(listRef, items, slashItemKey, session);
  if (items.length === 0 || !anchor) return null;
  const rect = anchor.getBoundingClientRect();
  const agents = items[0].source === 'agent';
  const active = agents || touch ? undefined : items[selected];
  // A list with no panel beside it is as wide as its rows want.
  const width = phone || active ? Math.min(phone ? rect.width : SLASH_MENU_WIDTH, window.innerWidth - 16) : undefined;
  return (
    <ComposerSuggestionSurface
      anchor={anchor}
      menuKind="slash"
      className={touch ? 'michi-menu-autocomplete michi-slash-touch' : 'michi-menu-autocomplete'}
      left={Math.max(8, Math.min(rect.left, window.innerWidth - (width ?? 480) - 8))}
      {...(width !== undefined ? { width } : {
        minWidth: `min(${Math.max(320, Math.min(420, rect.width))}px, calc(100vw - 16px))`,
        maxWidth: 'min(480px, calc(100vw - 16px))',
      })}
      aria-label="Slash commands"
    >
      <div className="michi-slash-body">
        <ul ref={listRef} className="michi-menu-list" style={{ ['--held-list-height' as string]: `${heldPx}px` }}>
          {items.map((it, i) => {
            const name = <SlashName name={it.name} query={query} />;
            const tag = it.tag && <span className="michi-slash-tag">{it.tag}</span>;
            return (
              <MenuItem
                key={slashItemKey(it)}
                role="option"
                className={blinkingId === slashItemKey(it) ? 'ui-menu-blink' : undefined}
                active={i === selected}
                aria-selected={i === selected}
                onMouseEnter={touch ? undefined : () => onHover(i)}
                onMouseDown={(e) => {
                  e.preventDefault();
                  onPick(i);
                }}
              >
                {agents ? (
                  <>
                    <span className="michi-menu-command">
                      <NamePart name={it.name} from={0} to={it.name.length} match={matchOf(it.name, query)} />
                    </span>
                    {it.description && <span className="michi-menu-label michi-menu-caption">{it.description}</span>}
                  </>
                ) : touch ? (
                  <span className="michi-slash-row">
                    <span className="michi-slash-line">{name}{tag}</span>
                    {it.description && <span className="michi-slash-row-text">{it.description}</span>}
                  </span>
                ) : (
                  <>{name}{tag}</>
                )}
              </MenuItem>
            );
          })}
        </ul>
        {active && (
          <div className="michi-slash-detail" aria-live="polite">
            <div className="michi-slash-detail-title">
              /{active.name}{active.hint && <span className="michi-slash-detail-hint"> {active.hint}</span>}
            </div>
            <div className="michi-slash-detail-kind">{active.skill ? `Skill · ${active.sourceLabel}` : 'Command'}</div>
            {active.description && <div className="michi-slash-detail-text">{active.description}</div>}
          </div>
        )}
      </div>
      <div className="michi-menu-footer">
        ↑↓ navigate · ↵/⇥ accept · esc cancel
      </div>
    </ComposerSuggestionSurface>
  );
}

const MentionEditor = forwardRef<MentionEditorHandle, MentionEditorProps>(function MentionEditor(
  props,
  ref,
) {
  const {
    value,
    mentions,
    onChange,
    disabled,
    className,
    artifacts,
    currentNodeId,
    pageScope = null,
    getMentionCandidates,
    slashEntries,
    onSlashOpen,
    onSlashPick,
    availableModes,
    currentModeId,
    onSwitchAgent,
    enableSlash = true,
    onSubmit,
    onPaste,
  } = props;

  const hostRef = useRef<HTMLDivElement | null>(null);
  // Editor handle for the (mount-time) handleKeyDown closure — the Enter
  // paths need editor.commands, but `editor` doesn't exist when useEditor's
  // config object is built. Assigned right after useEditor returns.
  const editorRef = useRef<Editor | null>(null);

  // Refs the (mount-time) ProseMirror plugin callbacks read for fresh values.
  const contextsRef = useRef(artifacts);
  const mentionCandidatesRef = useRef(getMentionCandidates);
  const currentNodeIdRef = useRef(currentNodeId);
  const onSubmitRef = useRef(onSubmit);
  const onPasteRef = useRef(onPaste);
  const onSwitchAgentRef = useRef(onSwitchAgent);
  const onSlashOpenRef = useRef(onSlashOpen);
  const onSlashPickRef = useRef(onSlashPick);
  contextsRef.current = artifacts;
  // Pages, where the backend has them: the directory as held when the menu builds its rows.
  const unifiedPages = useUnifiedPages(pageScope?.backendConnectionId);
  const pageSource = unifiedPages && pageScope ? pageScope : null;
  const pageSourceRef = useRef(pageSource);
  pageSourceRef.current = pageSource;
  const readPagesRef = useRef(() => (pageSourceRef.current ? readPageDirectory(pageSourceRef.current.backendConnectionId, pageSourceRef.current.workspaceId) : null));
  const askPagesRef = useRef(() => { const source = pageSourceRef.current; if (source) void ensurePageDirectory(source.backendConnectionId, source.workspaceId); });
  const mentionQueryRef = useRef<string | null>(null);
  mentionCandidatesRef.current = getMentionCandidates;
  currentNodeIdRef.current = currentNodeId;
  onSubmitRef.current = onSubmit;
  onPasteRef.current = onPaste;
  onSwitchAgentRef.current = onSwitchAgent;
  onSlashOpenRef.current = onSlashOpen;
  onSlashPickRef.current = onSlashPick;

  // The last (value, mentions) WE produced or applied — used to distinguish an
  // echo of our own onChange (skip) from a genuine external change (re-sync).
  const lastSyncedRef = useRef(serialize(value, mentions));

  const [popup, setPopup] = useState<PopupState | null>(null);
  const [selected, setSelected] = useState(0);
  const selectedRef = useRef(0);
  const popupRef = useRef<PopupState | null>(null);
  const popupSessionRef = useRef(0);
  const suggestionOpenRef = useRef(false);
  const { blinkingId, confirm, cancel: cancelConfirmation } = useMenuConfirm();
  selectedRef.current = selected;
  popupRef.current = popup;
  const acceptMentionRef = useRef<(index: number) => void>(() => {});
  acceptMentionRef.current = (index) => {
    const current = popupRef.current;
    const item = current?.items[index];
    if (current && item) confirm(`mention-${item.id}`, () => current.command(item));
  };

  // ---- /-command state. Driven by the editor's value + caret (not a textarea).
  const [slashCtx, setSlashCtx] = useState<{ query: string; command?: string; session: number } | null>(null);
  // The menu that is open (bare `/` or the /agent picker); each opening is a
  // new session of its filter motion.
  const slashOpenedRef = useRef<{ command?: string } | null>(null);
  const slashSessionRef = useRef(0);
  const [slashSelected, setSlashSelected] = useState(0);
  const slashItems = useMemo<SlashItem[]>(() => {
    if (!enableSlash || !slashCtx) return [];
    if (slashCtx.command === 'agent') return buildAgentItems(availableModes, currentModeId, slashCtx.query);
    return buildSlashItems(slashEntries, slashCtx.query);
  }, [enableSlash, slashCtx, slashEntries, availableModes, currentModeId]);
  const commandMenuOpen = enableSlash && !!slashCtx && slashCtx.command !== 'agent';
  useEffect(() => {
    if (commandMenuOpen) onSlashOpenRef.current?.();
  }, [commandMenuOpen]);
  const slashItemsRef = useRef<SlashItem[]>([]);
  const slashSelectedRef = useRef(0);
  const slashOpenRef = useRef(false);
  slashItemsRef.current = slashItems;
  slashSelectedRef.current = slashSelected;
  slashOpenRef.current = !!slashCtx && slashItems.length > 0;

  // The row picked last, while the text still starts with its `/name`.
  const pickedSlashRef = useRef<SlashEntry | null>(null);
  const pickSlash = useCallback((entry: SlashEntry) => {
    pickedSlashRef.current = entry;
    onSlashPickRef.current?.(entry);
  }, []);

  // Imperative slash actions, rebound when `editor` becomes available so the
  // editor-creation keymap closure can reach them via refs.
  const acceptSlashRef = useRef<(idx: number) => void>(() => {});
  const escapeSlashRef = useRef<() => void>(() => {});

  // Memoize the extensions array so TipTap doesn't diff/setOptions() every render.
  // All dynamic data inside suggestion callbacks is accessed via refs, so [] deps is safe.
  const extensions = useMemo(
    () => [
      composerStarterKit,
      MentionNode.configure({
        HTMLAttributes: { class: 'mention-chip' },
        renderText: ({ node }) => `@${node.attrs.label ?? node.attrs.refId ?? ''}`,
        suggestion: {
          char: '@',
          items: ({ query }) => {
            mentionQueryRef.current = query;
            const { sameTree, crossTree } = mentionCandidatesRef.current?.() ?? NO_MENTION_CANDIDATES;
            return buildAtMentionItems(query, contextsRef.current, sameTree, currentNodeIdRef.current, crossTree, readPagesRef.current());
          },
          command: ({ editor: ed, range, props: picked }) => {
            const item = picked as unknown as AtMentionItem;
            const refId = item.kind === 'context' ? item.token : item.token.replace(/^(?:node|page):/, '');
            // The typed `@query` and its on-screen width, read before the
            // insert replaces them, so the chip can grow out of them.
            const typed = ed.state.doc.textBetween(range.from, range.to);
            const typedWidth = popupRef.current?.rect?.width ?? 0;
            ed
              .chain()
              .focus()
              .insertContentAt(range, [
                { type: 'mention', attrs: { refId, label: item.label, kind: item.kind } },
                { type: 'text', text: ' ' },
              ])
              .run();
            if (typed && typedWidth > 0) markMentionEnter(ed, range.from, typed, typedWidth);
          },
          render: () => ({
            onStart: (sp: SuggestionProps) => {
              cancelConfirmation();
              askPagesRef.current();
              suggestionOpenRef.current = true;
              setSelected(0);
              popupSessionRef.current += 1;
              setPopup({
                items: sp.items as AtMentionItem[],
                command: (it: AtMentionItem) => sp.command(it as unknown as Record<string, unknown>),
                rect: sp.clientRect?.() ?? null,
                session: popupSessionRef.current,
              });
            },
            onUpdate: (sp: SuggestionProps) => {
              cancelConfirmation();
              setSelected(0);
              setPopup({
                items: sp.items as AtMentionItem[],
                command: (it: AtMentionItem) => sp.command(it as unknown as Record<string, unknown>),
                rect: sp.clientRect?.() ?? null,
                session: popupSessionRef.current,
              });
            },
            onKeyDown: (sp: SuggestionKeyDownProps): boolean => {
              const cur = popupRef.current;
              if (!cur || cur.items.length === 0) return false;
              const n = cur.items.length;
              if (sp.event.key === 'ArrowDown') {
                cancelConfirmation();
                setSelected((i) => (i + 1) % n);
                return true;
              }
              if (sp.event.key === 'ArrowUp') {
                cancelConfirmation();
                setSelected((i) => (i - 1 + n) % n);
                return true;
              }
              if (sp.event.key === 'Enter' || sp.event.key === 'Tab') {
                if (composerComposing(sp.view, sp.event)) return false;
                acceptMentionRef.current(selectedRef.current);
                return true;
              }
              if (sp.event.key === 'Escape') {
                markComposerEscape(sp.event);
                cancelConfirmation();
                exitSuggestion(sp.view);
                return true;
              }
              return false;
            },
            onExit: () => {
              cancelConfirmation();
              suggestionOpenRef.current = false;
              mentionQueryRef.current = null;
              setPopup(null);
            },
          }),
        },
      }),
      MentionEnter,
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const editor = useEditor({
    extensions,
    content: draftToDoc(value, mentions),
    editable: !disabled,
    editorProps: {
      attributes: { role: 'textbox', 'aria-label': 'Message', 'aria-multiline': 'true' },
      handleKeyDown: (view, event) => {
        if (event.key === 'Backspace' || event.key === 'Delete') adoptPendingDomSelection(view);
        // The @-mention suggestion owns navigation/accept keys while open.
        if (suggestionOpenRef.current) return false;

        // The /-command popup owns ↑↓/Enter/Tab/Esc while open.
        if (slashOpenRef.current) {
          const n = slashItemsRef.current.length;
          if (event.key === 'ArrowDown') {
            cancelConfirmation();
            setSlashSelected((s) => (s + 1) % n);
            return true;
          }
          if (event.key === 'ArrowUp') {
            cancelConfirmation();
            setSlashSelected((s) => (s - 1 + n) % n);
            return true;
          }
          const highlighted = slashItemsRef.current[slashSelectedRef.current];
          // A row that takes nothing after it and is already the whole text
          // has nothing left to complete: Enter sends it.
          const complete = event.key === 'Enter' && highlighted && highlighted.source !== 'agent' && !highlighted.takesArgs
            && view.state.doc.textContent === `/${highlighted.name}`;
          if (complete) {
            cancelConfirmation();
            pickSlash(highlighted as SlashEntry);
          } else if (event.key === 'Enter' || event.key === 'Tab') {
            if (composerComposing(view, event)) return false;
            event.preventDefault();
            acceptSlashRef.current(slashSelectedRef.current);
            return true;
          }
          if (event.key === 'Escape') {
            markComposerEscape(event);
            event.preventDefault();
            escapeSlashRef.current();
            return true;
          }
        }

        if (event.key === 'Enter') {
          // IME guard: never submit mid-composition (matches the old textarea path).
          if (composerComposing(view, event)) return false;
          // ⇧⌘↩ belongs to the shell (zoom the pane): no newline, no send.
          if (event.shiftKey && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            return true;
          }
          const plain = !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey;
          // A touch screen's return key reads "return"/换行 and the composer
          // has a Send button there, so it breaks the line like Shift+Enter.
          const touchReturn = plain && isTouchScreen();
          const ed = editorRef.current;
          if (event.shiftKey || touchReturn) {
            // Shift+Enter inside a formatted block runs the block-native Enter
            // (next list item, newline in code, new paragraph in a quote) so
            // markdown drafting can continue; in a plain paragraph fall
            // through to the default hardBreak soft newline. In a code block
            // it only ever adds a line, even an empty last one.
            if (!enterContinuesBlock(view.state)) {
              if (!touchReturn || !ed) return false;
              event.preventDefault();
              return ed.commands.setHardBreak();
            }
            if (!ed) return false;
            event.preventDefault();
            return ed.commands.first(({ commands }) => [
              () => commands.newlineInCode(),
              () => commands.splitListItem('listItem'),
              () => commands.createParagraphNear(),
              () => commands.liftEmptyBlock(),
              () => commands.splitBlock(),
            ]);
          }
          // Plain Enter in a code block adds a line, or leaves the block from
          // its empty last line; lists, quotes and headings still send.
          // ⌘↵ / Ctrl+↵ (branch) and ⌥↵ (steer) send from inside one too.
          if (plain && ed && enterInCodeBlock(ed)) {
            event.preventDefault();
            return true;
          }
          const branch = event.metaKey || event.ctrlKey;
          event.preventDefault();
          onSubmitRef.current?.(event.altKey ? { branch, steer: true } : { branch });
          return true;
        }
        return false;
      },
      handleDOMEvents: {
        paste: (_view, event) => {
          onPasteRef.current?.(event as ClipboardEvent);
          // If the host handler called preventDefault (e.g. long-text→file),
          // tell ProseMirror to skip its default text insertion.
          return event.defaultPrevented;
        },
        // openOnClick is off (links are editable text); only Cmd/Ctrl+click
        // opens. Every other click on a link places the caret and must not
        // navigate natively (a disabled composer is not contenteditable).
        click: (_view, event) => {
          const href = (event.target as HTMLElement | null)?.closest('a[href]')?.getAttribute('href');
          if (!href) return false;
          event.preventDefault();
          if (event.metaKey || event.ctrlKey) openPreferredUrl(href);
          return true;
        },
        auxclick: (_view, event) => {
          if ((event.target as HTMLElement | null)?.closest('a[href]')) event.preventDefault();
          return false;
        },
      },
    },
    // The page directory is read (or found fresh) before the first @ needs it.
    onFocus: () => askPagesRef.current(),
    onUpdate: ({ editor: ed }) => {
      const draft = docToDraft(ed.getJSON() as Parameters<typeof docToDraft>[0]);
      const serialized = serialize(draft.value, draft.mentions);
      // TipTap can emit an unchanged document during initialization. Echoing
      // it can overwrite an external draft waiting for its next React render.
      if (serialized === lastSyncedRef.current) return;
      lastSyncedRef.current = serialized;
      onChange(draft);
      // hardBreak at the bottom of the scroll window doesn't auto-scroll; assert
      // it next frame. Guard isDestroyed: the editor may unmount between this
      // edit and the rAF (e.g. submit clears + the pane closes, fast nav).
      requestAnimationFrame(() => {
        if (!ed.isDestroyed) ed.commands.scrollIntoView();
      });
    },
  });
  editorRef.current = editor ?? null;

  // The directory answered while the @ menu is open: its rows take the pages, for the same query.
  const pageDirectory = useResource<unknown>(pageSource ? pageDirectoryKey(pageSource.backendConnectionId, pageSource.workspaceId) : '').data;
  useEffect(() => {
    const query = mentionQueryRef.current;
    if (!pageDirectory || query === null || !popupRef.current) return;
    const { sameTree, crossTree } = mentionCandidatesRef.current?.() ?? NO_MENTION_CANDIDATES;
    const items = buildAtMentionItems(query, contextsRef.current, sameTree, currentNodeIdRef.current, crossTree, readPagesRef.current());
    setSelected(0);
    setPopup((current) => (current ? { ...current, items } : current));
  }, [pageDirectory]);

  // External → editor: re-sync only when the incoming props differ from what we
  // last emitted/applied (draft restore, clear-on-send, history redo). Guard
  // prevents the onChange → setState → props → setContent feedback loop.
  useEffect(() => {
    if (!editor) return;
    const incoming = serialize(value, mentions);
    if (incoming === lastSyncedRef.current) return;
    lastSyncedRef.current = incoming;
    // The text a pick was made for is gone; the host gives the pick of a
    // restored draft itself (onSlashPick is not told).
    pickedSlashRef.current = null;
    editor.commands.setContent(draftToDoc(value, mentions), { emitUpdate: false });
  }, [editor, value, mentions]);

  useEffect(() => {
    if (disabled) cancelConfirmation();
    editor?.setEditable(!disabled);
  }, [editor, disabled, cancelConfirmation]);

  // Recompute /-command context from the editor's text + caret on every doc or
  // selection change. The caret's TEXT offset is derived with the same leaf
  // serialization docToDraft uses (mention → `@label`, hardBreak → `\n`) so it
  // lines up with `value`.
  useEffect(() => {
    if (!editor) return;
    const recompute = () => {
      cancelConfirmation();
      const v = docToDraft(editor.getJSON() as Parameters<typeof docToDraft>[0]).value;
      const before = editor.state.doc.textBetween(0, editor.state.selection.from, '\n', (node) =>
        node.type.name === 'mention'
          ? `@${node.attrs.label ?? node.attrs.refId ?? ''}`
          : node.type.name === 'hardBreak'
            ? '\n'
            : '',
      );
      const picked = pickedSlashRef.current;
      if (picked && !keepsSlashPick(v, picked.name)) {
        pickedSlashRef.current = null;
        onSlashPickRef.current?.(null);
      }
      const matched = matchSlashContext(v, before.length);
      // A skill picked by the name /agent takes arguments, not an agent.
      const ctx = matched?.command === 'agent' && pickedSlashRef.current?.source === 'skill' ? null : matched;
      const opened = slashOpenedRef.current;
      if (ctx && (!opened || opened.command !== ctx.command)) slashSessionRef.current += 1;
      slashOpenedRef.current = ctx;
      setSlashCtx(ctx && { ...ctx, session: slashSessionRef.current });
      setSlashSelected(0);
    };
    editor.on('update', recompute);
    editor.on('selectionUpdate', recompute);
    const blur = () => {
      cancelConfirmation();
      exitSuggestion(editor.view);
      slashOpenedRef.current = null;
      setSlashCtx(null);
    };
    editor.on('blur', blur);
    recompute();
    return () => {
      editor.off('update', recompute);
      editor.off('selectionUpdate', recompute);
      editor.off('blur', blur);
    };
  }, [editor, cancelConfirmation]);

  // An Escape that ends an IME composition belongs to it. ProseMirror skips
  // keys during a composition, so mark them in a capture listener on the
  // editor's own element, ahead of its handlers and without changing them.
  //
  // The editor may have no view here: useEditor can hand over an instance
  // its own scheduled destroy already took (a slow commit lets that 1ms
  // timer win; the replacement arrives next render), and TipTap's `view`
  // throws for `dom` until one is mounted. Listen whenever a view exists.
  useEffect(() => {
    if (!editor) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && (editor.view.composing || isImeComposing(event))) {
        markComposerEscape(event);
      }
    };
    let dom: HTMLElement | null = null;
    const detach = () => {
      dom?.removeEventListener('keydown', onKeyDown, true);
      dom = null;
    };
    const attach = () => {
      detach();
      // isDestroyed is also true while no view is mounted.
      if (editor.isDestroyed) return;
      dom = editor.view.dom;
      dom.addEventListener('keydown', onKeyDown, true);
    };
    attach();
    editor.on('mount', attach);
    editor.on('unmount', detach);
    return () => {
      editor.off('mount', attach);
      editor.off('unmount', detach);
      detach();
    };
  }, [editor]);

  // Links open only on Cmd/Ctrl+click, so they show the pointer only while one
  // of those keys is held: flag the host for the CSS.
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return undefined;
    const sync = (event: KeyboardEvent | MouseEvent) => {
      host.toggleAttribute('data-link-modifier', event.metaKey || event.ctrlKey);
    };
    const clear = () => host.removeAttribute('data-link-modifier');
    window.addEventListener('keydown', sync, true);
    window.addEventListener('keyup', sync, true);
    window.addEventListener('blur', clear);
    host.addEventListener('mousemove', sync);
    return () => {
      window.removeEventListener('keydown', sync, true);
      window.removeEventListener('keyup', sync, true);
      window.removeEventListener('blur', clear);
      host.removeEventListener('mousemove', sync);
      clear();
    };
  }, []);

  // Bind slash actions once the editor exists.
  useEffect(() => {
    acceptSlashRef.current = (idx: number) => {
      const it = slashItemsRef.current[idx];
      if (!it || !editor) return;
      confirm(slashItemKey(it), () => {
        // Agent picker: invoke the switch and clear the composer.
        if (it.source === 'agent') {
          if (it.modeId) onSwitchAgentRef.current?.(it.modeId);
          editor.commands.clearContent();
          editor.commands.focus('end');
          return;
        }
        // Replace the whole composer with `/<name> ` (slash is always at start).
        // Picked first, so the update the new text fires knows what it is for.
        pickSlash(it as SlashEntry);
        const text = `/${it.name}${it.takesArgs ? ' ' : ''}`;
        editor.commands.setContent(draftToDoc(text, []));
        editor.commands.focus('end');
      });
    };
    escapeSlashRef.current = () => {
      cancelConfirmation();
      editor?.commands.clearContent();
      editor?.commands.focus();
    };
  }, [editor, confirm, cancelConfirmation, pickSlash]);

  useImperativeHandle(
    ref,
    () => ({
      focus: () => editor?.commands.focus(),
      startMention: (at = 'caret') => {
        if (!editor || editor.isDestroyed) return;
        editor.commands.focus(at === 'end' ? 'end' : null);
        editor.commands.insertContent(`${spaceBeforeMention(editor)}@`);
      },
      editor: editor ?? null,
    }),
    [editor],
  );

  return (
    <div ref={hostRef} style={{ position: 'relative', flex: 1, minWidth: 0 }} className="mention-editor-host" data-handles-links="" data-empty={editor?.isEmpty ? 'true' : undefined} data-disabled={disabled || undefined}>
      {props.placeholder && <span className="mention-editor-placeholder" aria-hidden="true">{props.placeholder}</span>}
      <EditorContent editor={editor} className={className} data-testid={props['data-testid']} />
      <SuggestionPopup state={popup} selected={selected} anchor={hostRef.current} onHover={setSelected}
        onPick={(i) => acceptMentionRef.current(i)} blinkingId={blinkingId} />
      <SlashCommandPopup
        items={slashItems}
        query={slashCtx?.query ?? ''}
        session={slashCtx?.session ?? -1}
        selected={slashSelected}
        anchor={hostRef.current}
        onHover={setSlashSelected}
        onPick={(i) => acceptSlashRef.current(i)}
        blinkingId={blinkingId}
      />
    </div>
  );
});

export default MentionEditor;
