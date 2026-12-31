import { usePaneVisibilityTransition } from './paneStatusMotion';
import './mobile.css';
import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent,
  type ReactNode,
} from 'react';
import { usePhoneLayout } from '../../hooks/usePhoneLayout';
import { useKeyboardDismiss } from '../../hooks/useKeyboardDismiss';
import { onScreenKeyboardUp } from '../../hooks/useKeyboardInset';
import { useKeyboardLift } from '../../hooks/useKeyboardLift';
import { isIOS, keyboardSlideOffset } from '../../motion/keyboardSlide';
import { DUR, EASE, KEYBOARD_MOVE } from '../../motion/tokens';
import { boxOf, composerGhost, type Box, composerMotionAllowed, morphComposer, snapshotComposer, type ComposerSnapshot } from './composerMorph';

export type ComposerShellPosition = 'absolute' | 'static';

export interface ComposerShellProps {
  /** absolute = floats over scroll area (TPane). static = inline (Home). */
  position?: ComposerShellPosition;
  /** TPane only: clamp width + center via auto margins. Ignored when position=static. */
  contentMaxWidth?: number | null;
  /** Render outline highlight while a drag-and-drop file hovers the composer. */
  dragHover?: boolean;

  /** Pre-blocks above the caret row: queued, comments, quote, attachments. */
  preBlocks?: ReactNode;
  /** Floating popups anchored to the input (SlashPopup, AtMentionPopup). */
  caretAdornments?: ReactNode;
  /** The MentionEditor (or any input). Caller owns the ref + key handlers. */
  input: ReactNode;
  /** Left side of the toolbar row (chips). */
  toolbarLeft?: ReactNode;
  /** Right side of the toolbar row (action buttons). */
  toolbarRight?: ReactNode;

  /** Optional ref to the inner toolbar wrapper, used by TPane for ResizeObserver. */
  toolbarRef?: React.Ref<HTMLDivElement>;

  /**
   * On a phone, rest as one row (attach, field, send/stop) until the user
   * engages it; tapping outside settles it again.
   */
  collapsible?: boolean;
  /** The draft has text, so the full composer stays open. */
  hasContent?: boolean;
  /** A toolbar menu is open, so the chip that opened it must stay in place. */
  holdOpen?: boolean;
  /** Muted placeholder for the empty field. On a phone it stands in for ›_. */
  collapsedHint?: string;
  /**
   * When the enclosing pane is unfocused and dimmed, pass its receded surface
   * so the composer sinks with the pane instead of popping as a bright card
   * over a dimmed ground.
   */
  recededSurface?: string;

  onDragEnter?: (e: DragEvent<HTMLDivElement>) => void;
  onDragOver?: (e: DragEvent<HTMLDivElement>) => void;
  onDragLeave?: (e: DragEvent<HTMLDivElement>) => void;
  onDrop?: (e: DragEvent<HTMLDivElement>) => void;
  /** TPane only: how far a phone keyboard lifts the floating card, so the transcript keeps room under it. */
  onKeyboardLift?: (px: number) => void;
  /** Focus or input in the message field, including a field that was already focused. */
  onInputActivity?: () => void;
}

export interface ComposerShellHandle {
  /** Underlying root <div>. TPane's ResizeObserver watches this. */
  el: HTMLDivElement | null;
  /**
   * After a send on a phone: leave the field, which lowers the keyboard, and
   * rest as one row again. Where the composer cannot collapse, focus stays
   * put; the card's height settles to the emptied field instead of snapping
   * (settleComposerHeight). Call it from the send itself, before the
   * emptied field reaches the screen.
   *
   * Returns whether it lowered the on-screen keyboard. The composer then
   * rests on the keyboard's own curve (KEYBOARD_MOVE), and the caller moves
   * what the send adds on that curve too.
   */
  settle: () => boolean;
}

/**
 * What moves down with the frame's top edge after a send: the pre-blocks
 * (queued messages, quotes, attachments) and the caret row, whose emptied
 * field's first line sits where the frame's top lands.
 */
const PRE_BLOCKS = ':scope > .composer-pre-blocks-scroll';
const CARET_ROW = '.terminal-composer__input';
/**
 * How long a send waits for the emptied field to land. The draft store
 * commits on the next frame and the editor syncs in an effect after that,
 * so the field shrinks a frame or two after the send itself.
 */
const SEND_SETTLE_WINDOW_MS = 400;
/** The floating card's distance from the pane's bottom, and from the top of the screen while the keyboard lifts it. */
const COMPOSER_EDGE_GAP = 12;
/** The field's cap while the keyboard lifts the card (index.css). */
const FIELD_ROOM_VAR = '--composer-field-room';
/** A lifted field still shows two lines. */
const MIN_FIELD_ROOM = 48;

/** A rest after a send that lowers the keyboard, timed like the keyboard (composerMorph's override). */
const KEYBOARD_REST = {
  duration: KEYBOARD_MOVE.duration * 1000,
  easing: `cubic-bezier(${KEYBOARD_MOVE.ease.join(', ')})`,
};

interface PreBlocksBox {
  /** Its top, from the composer's bottom edge (which stays put). */
  top: number | null;
  height: number;
  /** Identity also catches an addition that replaces a departing row under the height cap. */
  elements: Set<Element>;
  rows: Map<HTMLElement, Box>;
}

interface SettleStart {
  height: number;
  /** The caret row's top, from the composer's bottom edge. */
  caretTop: number | null;
  pre: PreBlocksBox;
}

function measurePreBlocks(root: HTMLElement, origin: DOMRect): PreBlocksBox {
  const pre = root.querySelector(PRE_BLOCKS);
  const rows = new Map<HTMLElement, Box>();
  for (const row of pre?.children ?? []) {
    if (!(row instanceof HTMLElement)) continue;
    const box = boxOf(row, origin);
    if (box) rows.set(row, box);
  }
  const rect = pre?.getBoundingClientRect();
  return { top: rect ? rect.top - origin.bottom : null, height: rect?.height ?? 0,
    elements: new Set(pre?.querySelectorAll('*')), rows };
}

function measureSettleStart(root: HTMLElement): SettleStart {
  const box = root.getBoundingClientRect();
  const caretRow = root.querySelector(CARET_ROW);
  return {
    height: box.height,
    caretTop: caretRow ? caretRow.getBoundingClientRect().top - box.bottom : null,
    pre: measurePreBlocks(root, box),
  };
}

/**
 * Pre-blocks were added since the send: a queued message (Send next) can
 * land in the commit that empties the field, and rows sliding down from
 * their old places would cross it. Such a send snaps.
 */
function preBlocksAdded(root: HTMLElement, from: SettleStart): boolean {
  const pre = root.querySelector(PRE_BLOCKS);
  return Array.from(pre?.querySelectorAll('*') ?? []).some(el => !from.pre.elements.has(el));
}

/**
 * A send empties a multi-line field, so the card shrinks at once. Its box
 * takes the new height in one step (TPane re-measures once and the
 * transcript's clearance moves once); only the drawing settles. As in the
 * phone composer's morph (composerMorph.ts, whose stand-in frame and
 * data-morphing styles this borrows from mobile.css), the frame's top edge
 * moves from the old height to the new one and the rows above the toolbar
 * (pre-blocks, caret row) slide with it. Returns a function that ends it at
 * once; `onDone` runs when it finishes.
 */
function settleComposerHeight(root: HTMLElement, frame: HTMLElement, from: SettleStart, onDone: () => void): () => void {
  const box = root.getBoundingClientRect();
  const style = getComputedStyle(root);
  const border = parseFloat(style.borderTopWidth) || 0;
  // Copy the look before data-morphing turns the composer's own frame off.
  Object.assign(frame.style, {
    left: `${-border}px`,
    right: `${-border}px`,
    bottom: `${-border}px`,
    top: `${-border}px`,
    borderStyle: style.borderTopStyle,
    borderWidth: style.borderTopWidth,
    borderColor: style.borderTopColor,
    borderRadius: style.borderRadius,
    backgroundColor: style.backgroundColor,
    boxShadow: style.boxShadow,
  });
  root.setAttribute('data-morphing', '');
  const timing: KeyframeAnimationOptions = { duration: DUR.enter * 1000, easing: `cubic-bezier(${EASE.out.join(', ')})` };
  const animations: Animation[] = [];
  const ghosts: HTMLElement[] = [];
  try {
    animations.push(frame.animate([{ top: `${box.height - from.height - border}px` }, { top: `${-border}px` }], timing));
    const slide = (el: HTMLElement | null, fromTop: number | null) => {
      if (!el || fromTop === null) return;
      const dy = fromTop - (el.getBoundingClientRect().top - box.bottom);
      if (Math.abs(dy) < 0.5) return;
      animations.push(el.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], timing));
    };
    if (from.pre.height > 0) slide(root.querySelector<HTMLElement>(PRE_BLOCKS), from.pre.top);
    slide(root.querySelector<HTMLElement>(CARET_ROW), from.caretTop);
    for (const [row, position] of from.pre.rows) {
      if (root.contains(row)) continue;
      const viewportTop = from.pre.top ?? position.y;
      const clippedTop = Math.max(0, viewportTop - position.y);
      const clippedBottom = Math.max(0, position.y + position.h - viewportTop - from.pre.height);
      if (clippedTop + clippedBottom >= position.h) continue;
      const ghost = composerGhost(root, row, position, box.height, border);
      if (clippedTop || clippedBottom) ghost.style.clipPath = `inset(${clippedTop}px 0 ${clippedBottom}px)`;
      ghosts.push(ghost);
      animations.push(ghost.animate([{ opacity: 1 }, { opacity: 0 }], {
        duration: DUR.enter * 1000 * 0.6, easing: timing.easing, fill: 'forwards',
      }));
    }
  } catch {
    // An easing the browser rejects: no animation rather than a broken one.
  }
  let done = false;
  const end = () => {
    if (done) return;
    done = true;
    for (const animation of animations) animation.cancel();
    ghosts.forEach(ghost => ghost.remove());
    // Hand the frame back without its colour transition replaying.
    const transition = root.style.transition;
    root.style.transition = 'none';
    root.removeAttribute('data-morphing');
    void getComputedStyle(root).backgroundColor;
    root.style.transition = transition;
    onDone();
  };
  const frameAnimation = animations[0];
  if (frameAnimation) {
    frameAnimation.addEventListener('finish', end);
    frameAnimation.addEventListener('cancel', end);
  } else {
    end();
  }
  return end;
}

/** The text field inside the caret row: the MentionEditor or a plain input. */
const FIELD = [
  '[contenteditable="true"]',
  'textarea',
  '[role="textbox"]',
].map((selector) => `.terminal-composer__input ${selector}`).join(', ');
/** A pressable composer control: chips (+, @, agent, model) and action buttons. */
const TOOLBAR_CONTROL = 'button, [role="button"], .t-toolbar-chip, .t-action-btn';

/** Safari reads the field's position at focus time to decide whether to pan. */
function holdFieldForFocus(el: HTMLElement): void {
  const box = el.getBoundingClientRect();
  const dy = Math.round(window.innerHeight / 4 - box.height / 2 - box.top);
  const transform = el.style.transform;
  el.style.transform = `translate(-9999px, ${dy}px)`;
  let timer = 0;
  const restore = () => {
    el.removeEventListener('focus', restore);
    window.clearTimeout(timer);
    el.style.transform = transform;
  };
  el.addEventListener('focus', restore);
  // A cancelled press may never focus. Restore before the next paint either way.
  timer = window.setTimeout(restore, 0);
}

/**
 * Pure-visual composer shell. Owns the card frame (border, shadow,
 * focus state) and the caret/toolbar row layout. Knows nothing about
 * drafts, nodes, agents, or sending — slots get filled by callers.
 */
export const ComposerShell = forwardRef<ComposerShellHandle, ComposerShellProps>(
  function ComposerShell(props, ref) {
    const {
      position = 'absolute',
      contentMaxWidth,
      dragHover = false,
      preBlocks,
      caretAdornments,
      input,
      toolbarLeft,
      toolbarRight,
      toolbarRef,
      collapsible = false,
      hasContent = false,
      holdOpen = false,
      collapsedHint,
      recededSurface,
      onDragEnter,
      onDragOver,
      onDragLeave,
      onDrop,
      onKeyboardLift,
    } = props;

    const animateDrag = usePaneVisibilityTransition(dragHover);
    const rootRef = useRef<HTMLDivElement | null>(null);
    const preBlocksRef = useRef<HTMLDivElement | null>(null);
    const [isFocused, setIsFocused] = useState(false);
    const phone = usePhoneLayout();
    const canCollapse = collapsible && phone;
    // The page stays still at focus; the card and its transcript clearance
    // rise together onto the keyboard and its bar.
    const { keyboard, liftForKeyboard } = useKeyboardLift(phone && isFocused && position === 'absolute', rootRef);
    const keyboardLift = keyboard?.bottom ?? 0;
    const onKeyboardLiftRef = useRef(onKeyboardLift);
    onKeyboardLiftRef.current = onKeyboardLift;
    useLayoutEffect(() => { onKeyboardLiftRef.current?.(keyboardLift); }, [keyboardLift]);
    useLayoutEffect(() => () => onKeyboardLiftRef.current?.(0), []);
    // Lifted, the card keeps its top on screen and below its pane's top: the
    // field scrolls inside the room left, less the card's own chrome
    // (index.css reads the var).
    useLayoutEffect(() => {
      const root = rootRef.current;
      if (!root || !keyboard) return;
      const fit = () => {
        const field = root.querySelector<HTMLElement>('.ProseMirror');
        if (!field) return;
        const top = Math.max(window.visualViewport?.offsetTop ?? 0, root.offsetParent?.getBoundingClientRect().top ?? 0) + COMPOSER_EDGE_GAP;
        const room = root.getBoundingClientRect().bottom - keyboardSlideOffset(root) - top;
        const chrome = root.offsetHeight - field.offsetHeight;
        root.style.setProperty(FIELD_ROOM_VAR, `${Math.max(MIN_FIELD_ROOM, Math.floor(room - chrome))}px`);
      };
      fit();
      const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(fit) : null;
      observer?.observe(root);
      return () => {
        observer?.disconnect();
        root.style.removeProperty(FIELD_ROOM_VAR);
      };
    }, [keyboard]);
    const [engaged, setEngaged] = useState(false);
    // Queued messages, quotes and attachments render here; never hide them.
    // A block marked data-composer-ambient (what the message will say about
    // the screen) still lets the composer rest; it shows again once it opens.
    const [hasPreBlocks, setHasPreBlocks] = useState(false);
    useLayoutEffect(() => {
      const blocks = preBlocksRef.current ? Array.from(preBlocksRef.current.children) : [];
      const filled = blocks.some((block) => !block.hasAttribute('data-composer-ambient'));
      if (filled !== hasPreBlocks) setHasPreBlocks(filled);
    }, [preBlocks, hasPreBlocks]);
    // Settle on a tap elsewhere, not on blur: Safari does not focus a tapped
    // button, so blurring on the way to a toolbar chip would hide the chip
    // before its click lands. Menus and pickers render in portals.
    useEffect(() => {
      if (!canCollapse || !engaged) return;
      const onPointerDown = (event: PointerEvent) => {
        const target = event.target as Element | null;
        if (!target || rootRef.current?.contains(target)) return;
        if (target.closest('[role="menu"], [role="dialog"], [role="listbox"]')) return;
        setEngaged(false);
      };
      document.addEventListener('pointerdown', onPointerDown, true);
      return () => document.removeEventListener('pointerdown', onPointerDown, true);
    }, [canCollapse, engaged]);
    // Whenever the keyboard goes down, rest as one row, even with a draft or
    // pre-blocks; the next engagement opens it again. Android's back key
    // lowers the keyboard but leaves focus in the field, so let go of it too.
    const [resting, setResting] = useState(false);
    useKeyboardDismiss(canCollapse, () => fieldHasFocus(), () => {
      const active = document.activeElement;
      if (active instanceof HTMLElement && rootRef.current?.contains(active)) active.blur();
      setEngaged(false);
      setResting(true);
    });
    const engage = () => {
      setEngaged(true);
      setResting(false);
    };
    // A menu opened from a chip still needs that chip; it rests once the menu closes.
    const collapsed = canCollapse && !holdOpen && (resting || (!engaged && !hasContent && !hasPreBlocks));
    const canCollapseRef = useRef(canCollapse);
    canCollapseRef.current = canCollapse;

    // Animate between the one-row rest and the open composer (composerMorph).
    // Each commit records the settled layout, so a change animates from what
    // was on screen. While an animation runs its transforms would skew the
    // record, so it is taken again when the animation ends.
    const frameRef = useRef<HTMLDivElement | null>(null);
    const settledRef = useRef<ComposerSnapshot | null>(null);
    const shownCollapsedRef = useRef(collapsed);
    const endMorphRef = useRef<(() => void) | null>(null);
    // A desktop send's height settle (armSendSettle below) shares the frame
    // and data-morphing: crossing into the phone layout ends it first, so
    // the morph below snapshots the composer's own look.
    const sendSettleRef = useRef<(() => void) | null>(null);
    useLayoutEffect(() => {
      if (canCollapse) sendSettleRef.current?.();
    }, [canCollapse]);
    // Until when the next rest belongs to a send that lowered the keyboard
    // (settle): the field empties a frame or two after the send itself.
    const keyboardRestUntilRef = useRef(0);
    useLayoutEffect(() => {
      const root = rootRef.current;
      const changed = shownCollapsedRef.current !== collapsed;
      shownCollapsedRef.current = collapsed;
      if (!canCollapse || !root) {
        endMorphRef.current?.();
        settledRef.current = null;
        return;
      }
      if (!changed && endMorphRef.current) return;
      const prev = settledRef.current;
      endMorphRef.current?.();
      const next = snapshotComposer(root);
      settledRef.current = next;
      const withKeyboard = changed && collapsed && performance.now() < keyboardRestUntilRef.current;
      if (changed) keyboardRestUntilRef.current = 0;
      const frame = frameRef.current;
      if (!changed || !prev || !frame || !composerMotionAllowed()) return;
      let end: (() => void) | null = null;
      let finished = false;
      end = morphComposer(root, frame, prev, next, () => {
        finished = true;
        if (endMorphRef.current === end) endMorphRef.current = null;
        if (rootRef.current) settledRef.current = snapshotComposer(rootRef.current);
      }, withKeyboard ? KEYBOARD_REST : undefined);
      if (!finished) endMorphRef.current = end;
    });
    useEffect(() => () => endMorphRef.current?.(), []);

    // Desktop: a send arms one height settle (settleComposerHeight) for the
    // field emptying a moment later. Typing, pasting and pre-blocks never arm
    // it, and growth ends it. A phone collapses after a send instead.
    const armSendSettle = useCallback(() => {
      sendSettleRef.current?.();
      const root = rootRef.current;
      const frame = frameRef.current;
      if (!root || !frame || typeof ResizeObserver === 'undefined' || !composerMotionAllowed()) return;
      const from = measureSettleStart(root);
      let endSettle: (() => void) | null = null;
      let timer = 0;
      let observer: ResizeObserver | null = null;
      const stop = () => {
        if (sendSettleRef.current !== stop) return;
        sendSettleRef.current = null;
        observer?.disconnect();
        window.clearTimeout(timer);
        endSettle?.();
      };
      observer = new ResizeObserver(() => {
        // Any later change (the next line typed) ends a running settle at once.
        if (endSettle) { stop(); return; }
        const height = root.getBoundingClientRect().height;
        if (Math.abs(height - from.height) < 1) return;
        if (height > from.height || preBlocksAdded(root, from)) { stop(); return; }
        window.clearTimeout(timer);
        endSettle = settleComposerHeight(root, frame, from, stop);
      });
      sendSettleRef.current = stop;
      observer.observe(root);
      timer = window.setTimeout(() => { if (!endSettle) stop(); }, SEND_SETTLE_WINDOW_MS);
    }, []);
    useEffect(() => () => sendSettleRef.current?.(), []);
    // An IME (Chinese, Japanese) holds text before the draft sees it.
    const [composing, setComposing] = useState(false);
    // On the phone the hint is the empty field's placeholder, in place of ›_.
    const hintAsPlaceholder = canCollapse && !!collapsedHint;
    const showHint = hintAsPlaceholder && !hasContent && !composing;

    const field = () =>
      rootRef.current?.querySelector<HTMLElement>(FIELD) ?? null;
    const fieldHasFocus = () => {
      const el = field();
      return !!el && el.contains(document.activeElement);
    };

    // Engage on the click, not on pointerdown: opening the composer moves the
    // field, so Safari's tap would otherwise land on the toolbar row and the
    // keyboard would not come up. A tap beside the text still focuses the
    // field inside the same gesture, which iOS requires to show the keyboard.
    const handleClickCapture = (e: React.MouseEvent<HTMLDivElement>) => {
      if (!canCollapse) return;
      if (collapsed) engage();
      const target = e.target as Element;
      // A pre-block owns its own clicks, also where it floats out of the
      // composer in a portal (data-composer-pre-block: the tray's card).
      if (target.closest(TOOLBAR_CONTROL) || target.closest('.composer-pre-blocks-scroll, [data-composer-pre-block]') || fieldHasFocus()) return;
      const el = field();
      if (!el) return;
      if (position === 'absolute' && isIOS()) {
        holdFieldForFocus(el);
        liftForKeyboard();
      }
      el.focus({ preventScroll: true });
      if (el instanceof HTMLTextAreaElement) {
        el.setSelectionRange(el.value.length, el.value.length);
      } else if (el.isContentEditable) {
        const range = document.createRange();
        range.selectNodeContents(el.lastElementChild ?? el);
        range.collapse(false);
        const selection = window.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
      }
    };

    const handleMouseDownCapture = (e: React.MouseEvent<HTMLDivElement>) => {
      if (position !== 'absolute' || !isIOS() || fieldHasFocus()) return;
      const el = field();
      if (!el?.contains(e.target as Node)) return;
      holdFieldForFocus(el);
      liftForKeyboard();
    };

    // Phone: pressing a toolbar control that does not open a menu (+, @,
    // send) leaves focus in the field, so iOS keeps the keyboard up. Menu
    // triggers still take the tap, as their menus expect.
    const handleMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
      if (!phone) return;
      const control = (e.target as Element).closest(TOOLBAR_CONTROL);
      if (!control || !control.closest('.terminal-composer__toolbar')) return;
      if (control.matches('[aria-haspopup]') || !fieldHasFocus()) return;
      e.preventDefault();
    };

    useImperativeHandle(ref, () => ({
      el: rootRef.current,
      settle: () => {
        if (!canCollapseRef.current) {
          armSendSettle();
          return false;
        }
        const active = document.activeElement;
        const ownsFocus = active instanceof HTMLElement && !!rootRef.current?.contains(active);
        // Leaving the field lowers a keyboard that is up for it.
        const lowersKeyboard = ownsFocus && onScreenKeyboardUp();
        keyboardRestUntilRef.current = lowersKeyboard ? performance.now() + SEND_SETTLE_WINDOW_MS : 0;
        if (ownsFocus) active.blur();
        setEngaged(false);
        return lowersKeyboard;
      },
    }), [armSendSettle]);

    const className =
      'terminal-composer' +
      (position === 'static' ? ' is-static' : '') +
      (dragHover ? ' is-drag-hover' : '');

    const positionStyle: CSSProperties =
      position === 'absolute'
        ? {
            position: 'absolute',
            // The pane's density scale (index.css).
            left: 'var(--composer-inset)',
            right: 'var(--composer-inset)',
            ...(contentMaxWidth != null
              ? { maxWidth: contentMaxWidth, marginLeft: 'auto', marginRight: 'auto' }
              : {}),
            bottom: COMPOSER_EDGE_GAP + keyboardLift,
            zIndex: 1,
          }
        : {};

    const handleBlur = (e: React.FocusEvent<HTMLDivElement>) => {
      if (rootRef.current?.contains(e.relatedTarget as Node | null)) return;
      setIsFocused(false);
      // Keyboard focus moved elsewhere (a tap elsewhere has no related target).
      if (e.relatedTarget) setEngaged(false);
    };

    return (
      <div
        ref={rootRef}
        className={className}
        // The shell's notice corner steps aside while the user works here (ShellNotices).
        data-notice-avoid
        data-collapsed={collapsed || undefined}
        onFocus={() => { setIsFocused(true); if (canCollapse) engage(); }}
        onClickCapture={canCollapse ? handleClickCapture : undefined}
        onMouseDownCapture={phone ? handleMouseDownCapture : undefined}
        onMouseDown={phone ? handleMouseDown : undefined}
        onCompositionStart={hintAsPlaceholder ? () => setComposing(true) : undefined}
        onCompositionEnd={hintAsPlaceholder ? () => setComposing(false) : undefined}
        onBlur={handleBlur}
        onDragEnter={onDragEnter}
        onDragOver={onDragOver}
        onDragLeave={onDragLeave}
        onDrop={onDrop}
        style={{
          ...positionStyle,
          background: recededSurface && !isFocused
            ? recededSurface
            : 'var(--term-composer-bg, var(--term-bg))',
          border: 'var(--term-composer-border)',
          borderRadius: 'var(--term-composer-radius, 0px)',
          // The desktop composer keeps its focused shadow at rest; the phone
          // family lifts on focus (mobile.css).
          boxShadow: recededSurface && !isFocused
            ? 'none'
            : isFocused || !phone
              ? 'var(--term-composer-shadow)'
              : 'var(--term-composer-shadow-muted)',
          transition: `background var(--t-soft) ease-out, border-color var(--t-soft) ease-out, box-shadow var(--t-soft) ease-out${animateDrag ? ', outline-color var(--t-quick) var(--t-ease)' : ''}`,
          // Shell chrome inherits this font size. Defaults to --fs-md; Home
          // overrides via --composer-chrome-size to scale the whole shell up
          // for its hero composer.
          fontSize: 'var(--composer-chrome-size, var(--fs-md))',
          display: 'flex',
          flexDirection: collapsed ? 'row' : 'column',
          alignItems: collapsed ? 'center' : undefined,
        }}
      >
        {/* Draws the frame while the open/close animation or a send's height
            settle runs (mobile.css). */}
        {(canCollapse || position === 'absolute') && <div ref={frameRef} className="terminal-composer__morph" aria-hidden="true" />}
        {preBlocks && (
          <div
            ref={preBlocksRef}
            onScroll={event => {
              if (!collapsed && settledRef.current) settledRef.current.preBlockScrollTop = event.currentTarget.scrollTop;
            }}
            className="composer-pre-blocks-scroll hide-sb"
            style={{
              maxHeight: 'var(--composer-pre-blocks-max-h, 260px)',
              overflowY: 'auto',
              overflowX: 'hidden',
            }}
          >
            {preBlocks}
          </div>
        )}
        <div
          className="terminal-composer__input"
          onFocus={props.onInputActivity}
          onInput={props.onInputActivity}
          style={{
            display: 'flex',
            alignItems: 'flex-start',
            gap: 8,
            position: 'relative',
          }}
        >
          {caretAdornments}
          {showHint && <span className="terminal-composer__hint" aria-hidden="true">{collapsedHint}</span>}
          {!hintAsPlaceholder && (
          // Its type and ink are index.css's (.terminal-composer__prompt): the phone keeps the draft's type.
          <span className="terminal-composer__prompt" aria-hidden="true">
            ›_
          </span>
          )}
          {input}
        </div>
        <div
          ref={toolbarRef}
          className="terminal-composer__toolbar"
          style={{
            // + starts where the input's first mark does (that inset less its glyph's
            // 8.75px edge), and send sits as far from the right as from the bottom.
            padding: 'var(--composer-toolbar-padding, 4px 8px 8px 3.25px)',
            // At rest its kept controls join the input row.
            display: collapsed ? 'contents' : 'flex',
            alignItems: 'center',
            gap: 4,
            minHeight: 34,
            // Deliberately NOT overflow:hidden — chip hover tooltips would clip.
            // Each chip owns its own ellipsis, action buttons are flex-shrink:0.
            minWidth: 0,
          }}
        >
          {toolbarLeft}
          {!collapsed && <span style={{ flex: 1, minWidth: 0 }} />}
          {toolbarRight}
        </div>
      </div>
    );
  },
);
