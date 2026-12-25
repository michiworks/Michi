/**
 * The viewer of a saved page (docs/features/unified-pages.md): the Artifact's
 * file fills the pane as that file (HTML runs, Markdown reads, an image shows
 * whole, a link or any other file offers its action), under a slim bar with
 * its kind, where it lives, Markdown's Source switch, Pin, Notes and full
 * screen. PagePane renders it for pages in the `saved` collection; every
 * other page keeps PagePane's document (plan D8).
 *
 * Notes never take the file's room: the list opens over it from Notes, and
 * pinned notes sit on the file itself ("Pinned notes"). Pin, where the
 * backend keeps anchors, pins the next note to an element of an HTML page or
 * a point of an image; a Markdown selection takes a note from the button
 * beside it, or at once while Pin is on.
 *
 * On a page a Bot made (pageBot.ts) a saved note is said to the Bot at once,
 * and the places it changed take their versions.
 *
 * Full screen lays the same viewer over the whole window in one frame, as a
 * pane zoom swaps tracks (TR-41: a view switch), so a running HTML page keeps
 * its state. While it is up the viewer acts modal (TR-43): focus stays in it,
 * Esc or the bar's button ends it, and the window layer (--z-window) keeps
 * its tooltips, menus, dialogs and toasts above it. Phones have no full
 * screen: the viewer already fills theirs.
 */
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { noteAnchorKey, pageKindOf, savedPageSource, type NoteAnchor, type PageDto, type PageKind } from 'michi-shared';
import type { PagePaneItem } from '../../../state/paneItems';
import type { UsePageResult } from '../../../state/pages/usePage';
import { useChatActions, useChatNodesSnapshot, useChatPanes, useChatProjects } from '../../../state/chatStore';
import { leaveOverlaysEvent } from '../../../state/appEvents';
import { usePinnedNotes } from '../../../state/unifiedPages';
import { usePhoneLayout } from '../../../hooks/usePhoneLayout';
import { getElectron } from '../../../lib/electronBridge';
import { isImeComposing } from '../../../lib/ime';
import { containerText, describeTextAnchor, textOffsetOf, textSha256 } from '../../../lib/noteAnchors';
import { useOverlayFocus } from '../../ui/useOverlayFocus';
import { HoverTip, PopoverSurface } from '../../ui/Popover';
import { BottomSheet } from '../../ui/BottomSheet';
import { MENU_LAYER_SELECTOR } from '../escapeLayers';
import PanePath from '../PanePath';
import { MaximizeIcon, MinimizeIcon, PinIcon } from '../icons';
import { ResourceBody } from './ResourceBody';
import { PageNotes } from './PageNotes';
import { NotePins, type PinDraft } from './NotePins';
import { isAgentNote, isDone, moveNotes, noteAnchor, noteText, openSpots, savedPageNotes, spotsWithEdits } from './noteModel';
import { notesChatTarget, notesForChat } from './notesToChat';
import { useNoteSpots, type PinnableKind } from './useNoteSpots';
import { useNoteWriter } from './useNoteWriter';
import { usePageBot } from './pageBot';
import { useEditPreview } from './useEditPreview';
import './pageview.css';

const PAGE_KIND_LABEL: Record<PageKind, string> = {
  html: 'HTML', markdown: 'Markdown', image: 'Image', file: 'File', link: 'Link', page: 'Page',
};

const PIN_HINT: Record<PinnableKind, string> = {
  html: 'Click where the note goes',
  image: 'Click where the note goes',
  markdown: 'Select the text the note is about',
};
const REPIN_HINT: Record<PinnableKind, string> = {
  html: 'Click the note’s new spot',
  image: 'Click the note’s new spot',
  markdown: 'Select the note’s new text',
};

const LIST_WIDTH = 340;

export default function PageView({ item, page, state, readOnlyReason, hosted = false }: {
  item: PagePaneItem;
  /** The loaded saved page. */
  page: PageDto;
  /** The pane's usePage(), which PagePane read the page with. */
  state: Pick<UsePageResult, 'apply' | 'error'>;
  /** Why the page cannot be written here, worded as PagePane words it; null when it can. */
  readOnlyReason: string | null;
  /** The host's row over this one has its own way to a larger view, so this bar has none. */
  hosted?: boolean;
}) {
  const nodes = useChatNodesSnapshot();
  const { projects } = useChatProjects();
  const { openPanes } = useChatPanes();
  const { addPendingComment, focusPane } = useChatActions();
  const phone = usePhoneLayout();
  const viewRef = useRef<HTMLElement>(null);
  const notesButtonRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const notesId = useId();
  const [listAt, setListAt] = useState<{ top: number; right: number } | null>(null);
  const [markdownSource, setMarkdownSource] = useState(false);
  const [missing, setMissing] = useState(false);
  const [fullscreenOn, setFullscreen] = useState(false);
  const fullscreen = fullscreenOn && !phone;
  const [picking, setPicking] = useState(false);
  /** The lost spot whose notes the next pick pins again. */
  const [repin, setRepin] = useState<string | null>(null);
  const [active, setActive] = useState<string | null>(null);
  const [draft, setDraft] = useState<PinDraft | null>(null);
  const [selection, setSelection] = useState<{ draft: PinDraft; x: number; y: number } | null>(null);
  const [body, setBody] = useState<HTMLDivElement | null>(null);
  const [doc, setDoc] = useState<HTMLDivElement | null>(null);
  const [frame, setFrame] = useState<HTMLIFrameElement | null>(null);
  const [image, setImage] = useState<HTMLImageElement | null>(null);
  const [frameLoads, setFrameLoads] = useState(0);
  const [fileHash, setFileHash] = useState<string | undefined>(undefined);

  useOverlayFocus({ open: fullscreen, panelRef: viewRef });
  // A notification's click opens its target where this lies.
  useEffect(() => (fullscreen ? leaveOverlaysEvent.subscribe(() => setFullscreen(false)) : undefined), [fullscreen]);
  useEffect(() => {
    if (!fullscreen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || isImeComposing(event)) return;
      const view = viewRef.current;
      const target = event.target instanceof Node ? event.target : null;
      if (!view || (target && target !== document.body && !view.contains(target))) return;
      // A menu, list or dialog open over the viewer takes its Esc first (escapeLayers.ts).
      if (Array.from(document.querySelectorAll(MENU_LAYER_SELECTOR)).some((layer) => layer !== view)) return;
      event.preventDefault();
      setFullscreen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [fullscreen]);

  const conversationTitle = useCallback((nodeId: string) => nodes[nodeId]?.title, [nodes]);
  const source = savedPageSource(page);
  const kind = pageKindOf(page);
  const notes = useMemo(() => savedPageNotes(page), [page]);
  const bot = usePageBot();
  const [fileText, setFileText] = useState<string | null>(null);
  const { draw, ...versions } = useEditPreview(bot, fileText, notes);
  const { edits } = versions;
  const spots = useMemo(() => spotsWithEdits(openSpots(notes), edits, notes), [notes, edits]);
  const openCount = notes.filter((note) => !isDone(note)).length;
  const title = page.title || 'Untitled page';
  const readOnly = readOnlyReason !== null;
  const write = useNoteWriter(page, state.apply, readOnly);
  const anchorsSupported = usePinnedNotes(item.backendConnectionId);
  const pinKind: PinnableKind | null = anchorsSupported && !missing && (kind === 'html' || kind === 'image' || (kind === 'markdown' && !markdownSource)) ? kind : null;
  const canPin = !!pinKind && !readOnly;

  const fileTextRef = useRef<string | null>(null);
  const onText = useCallback((text: string) => {
    fileTextRef.current = text;
    setFileText(text);
    void textSha256(text).then((hash) => { if (fileTextRef.current === text) setFileHash(hash); });
  }, []);
  const onFrameLoad = useCallback(() => setFrameLoads((count) => count + 1), []);
  const resourceNotes = useMemo(() => ({ frameRef: setFrame, docRef: setDoc, imageRef: setImage, onText, onFrameLoad, draw }), [onText, onFrameLoad, draw]);

  // The page's own id for a saved note comes with the page read after it: then it is said to the Bot.
  const [toSay, setToSay] = useState<ReadonlyArray<{ text: string; key: string | null }>>([]);
  useEffect(() => {
    if (!bot || !toSay.length) return;
    const left = toSay.filter(({ text, key }) => {
      const note = notes.findLast((one) => {
        const anchor = noteAnchor(one);
        return !isAgentNote(one) && noteText(one).trim() === text.trim() && (anchor ? noteAnchorKey(anchor) : null) === key && !bot.standing.has(one.id);
      });
      if (!note) return true;
      void bot.comment(note.id).then((said) => { if (!said && key) setActive(key); });
      return false;
    });
    if (left.length !== toSay.length) setToSay(left);
  }, [bot, notes, toSay]);
  const onAdded = useCallback((text: string, anchor?: NoteAnchor) => {
    if (bot) setToSay((was) => [...was, { text, key: anchor ? noteAnchorKey(anchor) : null }]);
  }, [bot]);

  const stopPicking = useCallback(() => { setPicking(false); setRepin(null); }, []);
  /** Where a pick lands: a new pin's first note, or the new place of a lost spot's notes. */
  const placeAnchor = (anchor: NoteAnchor, at: { x: number; y: number }) => {
    setPicking(false);
    if (!repin) { setDraft({ anchor, at }); return; }
    const key = repin;
    setRepin(null);
    void write(moveNotes(new Map([[key, anchor]]))).then((result) => { if (result === 'ok') setActive(noteAnchorKey(anchor)); });
  };
  const { places, reveal, refits } = useNoteSpots({
    kind: pinKind, spots, active, body, doc, frame, image, frameLoads, hash: fileHash, picking: picking && canPin,
    onPicked: (anchor, at) => placeAnchor({ ...anchor, ...(fileHash ? { hash: fileHash } : {}) }, at),
    onEscape: stopPicking,
  });

  // A spot found exactly at a new place keeps it: saved quietly, off the undo history, once per page and file.
  const refitTried = useRef('');
  useEffect(() => {
    if (!refits.size || readOnly || !anchorsSupported) return;
    const signature = `${page.revision}:${fileHash ?? ''}:${[...refits.keys()].join('|')}`;
    if (refitTried.current === signature) return;
    refitTried.current = signature;
    const moved = new Map(refits);
    void write(moveNotes(moved), { quiet: true }).then((result) => {
      if (result === 'ok') setActive((key) => (key && moved.has(key) ? noteAnchorKey(moved.get(key)!) : key));
    });
  }, [refits, readOnly, anchorsSupported, page.revision, fileHash, write]);

  useEffect(() => { if (!canPin) { setPicking(false); setRepin(null); } }, [canPin]);
  // Pin ends on Esc before anything else hears it (a full-screen viewer stays up).
  useEffect(() => {
    if (!picking) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || isImeComposing(event)) return;
      event.preventDefault();
      event.stopPropagation();
      setPicking(false);
      setRepin(null);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [picking]);

  // An image takes a point while Pin is on.
  const onBodyClick = (event: React.MouseEvent) => {
    if (!picking || pinKind !== 'image' || !(event.target instanceof HTMLImageElement)) return;
    const box = event.target.getBoundingClientRect();
    if (!box.width || !box.height) return;
    const clamp = (value: number) => Math.max(0, Math.min(1, value));
    placeAnchor({ kind: 'point', x: clamp((event.clientX - box.left) / box.width), y: clamp((event.clientY - box.top) / box.height) }, { x: event.clientX, y: event.clientY });
  };

  const placeAnchorRef = useRef(placeAnchor);
  placeAnchorRef.current = placeAnchor;
  // A Markdown selection: its button, or at once while Pin is on.
  useEffect(() => {
    if (pinKind !== 'markdown' || !doc || readOnly) { setSelection(null); return undefined; }
    const read = () => {
      const selected = window.getSelection();
      if (!selected || selected.isCollapsed || selected.rangeCount === 0) { setSelection(null); return; }
      const range = selected.getRangeAt(0);
      const start = textOffsetOf(doc, range.startContainer, range.startOffset);
      const end = textOffsetOf(doc, range.endContainer, range.endOffset);
      const anchor = start === null || end === null ? null : describeTextAnchor(containerText(doc), start, end, fileHash);
      if (!anchor) { setSelection(null); return; }
      const rects = range.getClientRects?.();
      const last = rects && rects.length > 0 ? rects[rects.length - 1]! : range.getBoundingClientRect?.();
      const at = { x: last?.right ?? 0, y: last?.bottom ?? 0 };
      if (picking) {
        setSelection(null);
        placeAnchorRef.current(anchor, at);
      } else {
        setSelection({ draft: { anchor, at }, x: at.x, y: at.y });
      }
    };
    const onUp = () => window.setTimeout(read, 0);
    const onChange = () => { if (window.getSelection()?.isCollapsed) setSelection(null); };
    doc.addEventListener('mouseup', onUp);
    doc.addEventListener('keyup', onUp);
    document.addEventListener('selectionchange', onChange);
    return () => { doc.removeEventListener('mouseup', onUp); doc.removeEventListener('keyup', onUp); document.removeEventListener('selectionchange', onChange); };
  }, [pinKind, doc, readOnly, picking, fileHash]);

  // ── The Notes list ─────────────────────────────────────────────────────
  const placeList = useCallback(() => {
    const box = notesButtonRef.current?.getBoundingClientRect();
    if (box) setListAt({ top: box.bottom + 6, right: Math.max(8, window.innerWidth - box.right) });
    else setListAt({ top: 0, right: 0 });
  }, []);
  const listOpen = listAt !== null;
  const closeList = useCallback((refocus = true) => {
    setListAt(null);
    // The list's × goes with the list; focus returns to what opened it (TR-03).
    if (refocus) notesButtonRef.current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    // A phone's sheet closes itself.
    if (!listOpen || phone) return undefined;
    const onPointer = (event: PointerEvent) => {
      const target = event.target instanceof Node ? event.target : null;
      if (!target || listRef.current?.contains(target) || notesButtonRef.current?.contains(target)) return;
      if (target instanceof Element && target.closest('.ui-overlay-surface')) return;
      closeList(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || isImeComposing(event)) return;
      event.preventDefault();
      closeList();
    };
    document.addEventListener('pointerdown', onPointer, true);
    window.addEventListener('keydown', onKey);
    window.addEventListener('resize', placeList);
    return () => { document.removeEventListener('pointerdown', onPointer, true); window.removeEventListener('keydown', onKey); window.removeEventListener('resize', placeList); };
  }, [listOpen, phone, closeList, placeList]);

  const openSpot = useCallback((key: string | null) => {
    setActive(key);
    // A phone's sheet covers the lower half: the place it is about goes above it.
    if (key && phone && spots.some((spot) => spot.key === key && spot.edits)) reveal(key);
  }, [phone, reveal, spots]);
  const showSpot = useCallback((key: string) => {
    closeList(false);
    setActive(key);
    reveal(key);
  }, [closeList, reveal]);
  const repinSpot = useCallback((key: string) => {
    closeList(false);
    setDraft(null);
    setActive(null);
    setRepin(key);
    setPicking(true);
  }, [closeList]);

  // The person's open notes, for the composer of the conversation beside the page. A Bot has its own already.
  const chat = listOpen && source && !bot ? notesChatTarget(item, openPanes, projects, nodes) : null;
  const chatNode = chat ? nodes[chat.nodeId] : undefined;
  const forChat = chatNode && source ? notesForChat(notes, { name: title, filePath: source.kind === 'file' ? source.path : source.url }, chatNode) : [];
  const toChat = chat && chatNode && forChat.length > 0 ? {
    count: forChat.length,
    title: chatNode.title || 'Untitled thread',
    add: () => {
      for (const note of forChat) addPendingComment(chat.nodeId, note.quotedText, note.body, note.source, chat);
      closeList(false);
      setFullscreen(false);
      focusPane(chat.nodeId);
    },
  } : undefined;

  return (
    <section
      ref={viewRef}
      className="pv-view"
      aria-label={title}
      {...(fullscreen ? { role: 'dialog', 'aria-modal': true } : {})}
      data-kind={kind}
      data-fullscreen={fullscreen || undefined}
      data-window-inset={fullscreen && getElectron() !== null ? '' : undefined}
      data-native-page-pane=""
      data-saved-page=""
      data-page-id={item.pageId}
      data-workspace-id={item.workspaceId}
      data-backend-connection-id={item.backendConnectionId}
    >
      <header className="pv-bar">
        <span className="pv-kind" data-kind={kind}>{PAGE_KIND_LABEL[kind]}</span>
        {fullscreen && <strong className="pv-bar__title" title={title}>{title}</strong>}
        {source?.kind === 'file' ? <PanePath path={source.path} />
          : <span className="pv-bar__where" title={source?.url}>{source?.url}</span>}
        {kind === 'markdown' && !missing && (
          <button type="button" className={`t-text-btn${markdownSource ? ' is-active' : ''}`} aria-pressed={markdownSource}
            onClick={() => setMarkdownSource((on) => !on)}>Source</button>
        )}
        {canPin && (
          <HoverTip label={picking ? 'Stop pinning' : 'Pin a note on the file'} kbd={picking ? 'Esc' : undefined}>
            <button type="button" className={`t-text-btn pv-bar__pin${picking ? ' is-active' : ''}`} aria-pressed={picking}
              onClick={() => { setDraft(null); setActive(null); setRepin(null); setPicking((on) => !on); }}>
              <PinIcon size="sm" />Pin
            </button>
          </HoverTip>
        )}
        <button ref={notesButtonRef} type="button" className={`t-text-btn${listOpen ? ' is-active' : ''}`} aria-expanded={listOpen}
          aria-controls={listOpen ? notesId : undefined} onClick={() => (listOpen ? closeList() : placeList())}>
          Notes{openCount > 0 && <>{' '}<span className="pv-bar__count">{openCount}</span></>}
        </button>
        {!phone && !hosted && (
          <HoverTip label={fullscreen ? 'Exit full screen' : 'Full screen'} kbd={fullscreen ? 'Esc' : undefined}>
            <button type="button" className="t-icon-btn" aria-label={fullscreen ? 'Exit full screen' : 'Full screen'}
              onClick={() => setFullscreen((on) => !on)}>
              {fullscreen ? <MinimizeIcon /> : <MaximizeIcon />}
            </button>
          </HoverTip>
        )}
      </header>
      {readOnlyReason && <p className="pv-notice" role="status">{readOnlyReason}</p>}
      {state.error && <p className="pv-notice" role="alert">{state.error}</p>}
      <div className="pv-main">
        <div ref={setBody} className="pv-body" data-missing={missing || undefined} data-picking={picking || undefined} data-pins={pinKind ?? undefined} data-bot={bot ? '' : undefined} onClick={onBodyClick}>
          {source
            ? <ResourceBody workspaceId={item.workspaceId} source={source} mode="full" markdownSource={markdownSource} onMissing={setMissing}
                notes={pinKind || bot ? resourceNotes : undefined} />
            : (
              <div className="pv-state" role="status">
                <strong>Nothing to show</strong>
                <p>This saved page no longer names a file or a link. Its notes are kept.</p>
              </div>
            )}
          {pinKind && (
            <NotePins spots={spots} places={places} body={body} active={active} onActive={openSpot}
              bot={bot} notes={notes} versions={versions} onAdded={onAdded}
              draft={draft} onDraftDone={(key) => { setDraft(null); if (key) setActive(key); }}
              selection={selection} onPinSelection={() => { if (selection) { setDraft(selection.draft); setSelection(null); } }}
              readOnly={readOnly} conversationTitle={conversationTitle} write={write} phone={phone} />
          )}
          {picking && pinKind && <p className="pv-pickhint" role="status">{(repin ? REPIN_HINT : PIN_HINT)[pinKind]}<span>Esc</span></p>}
        </div>
      </div>
      {phone ? (
        <BottomSheet open={listOpen} onClose={() => closeList(false)} aria-label="Notes">
          <PageNotes id={notesId} notes={notes} readOnly={readOnly} pinnable={canPin} places={pinKind ? places : null} sheet
            conversationTitle={conversationTitle} write={write} onReveal={showSpot} onRepin={canPin ? repinSpot : undefined} toChat={toChat} bot={bot} versions={versions} onAdded={onAdded} onClose={() => closeList(false)} />
        </BottomSheet>
      ) : listAt && (
        <PopoverSurface ref={listRef} top={listAt.top} right={listAt.right} width={LIST_WIDTH}
          maxHeight={`min(560px, calc(100vh - ${listAt.top + 12}px))`} escapeLayer="over" className="pv-listpop">
          <PageNotes id={notesId} notes={notes} readOnly={readOnly} pinnable={canPin} places={pinKind ? places : null}
            conversationTitle={conversationTitle} write={write} onReveal={showSpot} onRepin={canPin ? repinSpot : undefined} toChat={toChat} bot={bot} versions={versions} onAdded={onAdded} onClose={() => closeList()} />
        </PopoverSurface>
      )}
    </section>
  );
}
