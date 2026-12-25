import { HoverTip } from './Popover';
import React from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion, useIsPresent, useMotionValue, usePresence, type Transition, type Variants } from 'motion/react';
import { cssBezier, DUR, EASE, TRANSITION } from '../../motion/tokens';
import { canZoom, CENTRE, holdOrigin, moveFrom, openClip, originBox, panelFrom, radiusOf, shifted, whenDone, ZOOM } from '../../motion/zoomFromOrigin';
import { useOverlayFocus } from './useOverlayFocus';
import { useFrozenGlass } from './useFrozenGlass';
import { getElectron } from '../../lib/electronBridge';
import { useBackLayer } from '../../lib/backStack';
import { isImeComposing } from '../../lib/ime';
import { CloseIcon } from '../terminal/icons';
import './OverlaySurface.css';
import './ModalShell.css';

/**
 * Shared centered modal shell. Every dialog (New Workspace, Move Thread, Create
 * Digest, Command Palette, Confirm) renders through this so they share one
 * scrim, one z-index rung, the frosted `.term-glass` surface, the enter/exit
 * motion, portal-to-body (escapes the sidebar's clipping stacking context),
 * window-level Escape, focus trap + restore, and
 * `role="dialog"`/`aria-modal`/`aria-labelledby`.
 *
 * Before this, four dialogs copy-pasted identical SCRIM/PANE/TAB_BAR/X_BTN
 * constants (on the legacy `--surface` token family), Escape was scoped to a
 * single input (broke when focus moved), only one had a dialog role, and z-index
 * ranged 50→9000 arbitrarily.
 */
export interface ModalShellProps {
  open: boolean;
  onClose: () => void;
  /** Set while the modal shows a level inside it: Back (the phone's back
   *  swipe, the system Back) steps back one level instead of closing it. */
  onBack?: () => void;
  /** Header title, as written. Omit for a chrome-less modal. */
  title?: React.ReactNode;
  /** A picture that says whose dialog it is (a Bot's avatar), before the title. Not for decoration: a title is plain words. */
  titleGlyph?: React.ReactNode;
  /** 'close' (default) is the trailing ×. 'none' for a question its own buttons answer (Confirm); Escape and the scrim still dismiss. */
  closeControl?: 'close' | 'none';
  /** Panel width in px. Default 480. */
  width?: number;
  /** Panel height cap. Default comes from .ui-modal-positioner (min(70vh, 640px));
   *  viewers (diff, table) pass a taller cap. */
  maxHeight?: string;
  /** Consume Escape in the capture phase so no other window listener sees it.
   *  For viewers opened over pages whose shell also binds Escape (clear
   *  selection, leave Map/Digest). Leave off when the modal hosts nested
   *  overlays that handle Escape themselves. */
  captureEscape?: boolean;
  /** center (default), or 'top' for launchers (command/search palettes): the
   *  top edge stays where a panel at its cap would be centered. */
  anchor?: 'center' | 'top';
  /** Click-scrim / Escape dismiss. Default true. */
  dismissible?: boolean;
  /** 'window' for a modal that hosts menus and popovers of its own (Settings):
   *  it sits below them instead of above. Default 'modal'. */
  layer?: 'modal' | 'window';
  /** 'standard' (default) fades + scales in and out. 'enter' fades + scales in
   *  and closes on the spot (⌘K: dismissed straight into what was picked).
   *  'none' opens and closes on the spot. 'zoom', for a viewer of something on
   *  the page (a diagram, a table): the panel grows out of `zoomFrom` and
   *  shrinks back into it; 'standard' when that is off screen or motion is reduced. */
  motion?: 'standard' | 'enter' | 'none' | 'zoom';
  /** With motion 'zoom': what the panel grows from. */
  zoomFrom?: ZoomFrom;
  /** Desktop defaults to 'frozen': one blurred window capture, with an opaque
   *  fallback on failure/resize. Web defaults to 'live'. The modal waits at
   *  most 150ms for capture before showing the fallback. */
  glass?: 'live' | 'frozen';
  /** Extra header content on the trailing side (e.g. a subtitle chip). */
  headerTrailing?: React.ReactNode;
  'aria-label'?: string;
  children: React.ReactNode;
}

/**
 * The thing on the page a 'zoom' modal shows larger. The panel opens out of
 * `frame`'s box; `content`, hidden while the modal is open, travels to the
 * panel's `[data-zoom-content]` element, scaled by width when `scale` (the same
 * drawing at another size). Content laid out again (a table, wider here) names
 * its `parts` instead: each travels to the same part of the target (its cells
 * to the same cells), while the target itself stays.
 */
export interface ZoomFrom { frame: HTMLElement | null; content?: HTMLElement | SVGElement | null; scale?: boolean; parts?: string }

/** More parts than this travel as one block instead. */
const MAX_ZOOM_PARTS = 400;

/** What travels: the content as a whole, or its parts one by one. */
function zoomMovers(zoom: ZoomFrom, target: HTMLElement | SVGElement | null): { from: Element; to: HTMLElement | SVGElement; scale: boolean }[] {
  if (!target || !zoom.content?.isConnected) return [];
  if (zoom.parts) {
    const from = [...zoom.content.querySelectorAll(zoom.parts)];
    const to = [...target.querySelectorAll<HTMLElement | SVGElement>(zoom.parts)];
    if (from.length > 0 && from.length === to.length && to.length <= MAX_ZOOM_PARTS) return to.map((el, i) => ({ from: from[i], to: el, scale: false }));
  }
  return [{ from: zoom.content, to: target, scale: !!zoom.scale }];
}

let modalTitleSeq = 0;

// Entry keeps the feel of the CSS it replaces (fadeIn + scaleIn at --t-enter);
// the exit is shorter and settles toward the panel rather than away from it.
const SCRIM_IN: Transition = { duration: DUR.enter, ease: 'easeOut' };
const PANEL_IN_CURVE: [number, number, number, number] = [0.2, 0.8, 0.2, 1];
const PANEL_IN: Transition = { duration: DUR.enter, ease: PANEL_IN_CURVE };

/**
 * Modals that hand over to one another (first-run Setup → key → New
 * workspace; a job's detail → its editor) read as one window: the incoming
 * scrim takes over at full strength from the one fading out, so the page never
 * brightens in between, and the incoming card waits for the outgoing one to
 * clear before it settles in.
 */
interface ModalOnScreen { leaving: boolean; takingOver: boolean; openedAt: number; scrim: HTMLElement | null; takeOver: () => void }
const modalsOnScreen = new Set<ModalOnScreen>();
/** Opened this recently, a modal is the one taking over from a modal closing now. */
const SAME_MOMENT_MS = 50;
const PANEL_SWAP_IN: Transition = { delay: 0.06, duration: 0.16, ease: PANEL_IN_CURVE };

/**
 * Hand-overs are found in layout effects, after the incoming modal rendered
 * but before anything paints: the incoming scrim is set to full strength in
 * the same frame the outgoing one is hidden. The panel's entrance starts in a
 * passive effect, after every layout effect of the commit, so its variant
 * reads the hand-over through `custom` when it resolves.
 */
const PANEL_VARIANTS: Variants = {
  closed: { opacity: 0, scale: 0.96 },
  open: (screen?: React.RefObject<ModalOnScreen | null>) => ({
    opacity: 1,
    scale: 1,
    transition: screen?.current?.takingOver ? PANEL_SWAP_IN : PANEL_IN,
  }),
  leaving: { opacity: 0, scale: 0.98, transition: TRANSITION.exit },
};

function handOver(from: ModalOnScreen, to: ModalOnScreen) {
  to.takeOver();
  if (from.scrim) from.scrim.style.visibility = 'hidden';
}

export function ModalShell({
  open,
  onClose,
  onBack,
  title,
  titleGlyph,
  closeControl = 'close',
  width = 480,
  maxHeight,
  captureEscape = false,
  anchor = 'center',
  dismissible = true,
  layer = 'modal',
  motion: motionMode = 'standard',
  zoomFrom,
  glass = getElectron() ? 'frozen' : 'live',
  headerTrailing,
  children,
  ...rest
}: ModalShellProps) {
  const ariaLabel = rest['aria-label'];
  const paneRef = React.useRef<HTMLDivElement>(null);
  const titleId = React.useMemo(() => `modal-title-${++modalTitleSeq}`, []);
  // A dialog its caller mounts only while open closes the same way when the
  // caller renders it inside <AnimatePresence>: removing it closes the modal,
  // which lets go once its own fade-out is done.
  const [present, safeToRemove] = usePresence();
  const shown = open && present;
  const animated = motionMode !== 'none';
  const animatedExit = motionMode === 'standard' || motionMode === 'zoom';
  // Focus returns as soon as the modal closes, while a closing panel may still
  // be fading out (inert) below.
  useOverlayFocus({ open: shown, panelRef: paneRef, initialFocus: 'first', deferInitialFocus: true, restore: 'always' });

  const release = React.useRef({ present, safeToRemove });
  release.current = { present, safeToRemove };
  React.useEffect(() => {
    // Nothing of ours fades out: let the caller's AnimatePresence go on.
    if (!present && (!open || !animatedExit)) safeToRemove?.();
  }, [present, open, animatedExit, safeToRemove]);

  // Keep the latest onClose/dismissible in refs so the focus/trap effects below
  // depend ONLY on `open`. Call sites pass fresh inline `onClose` arrows, so a
  // parent re-render (e.g. a background chat stream re-rendering TerminalShell
  // while a modal is open) would otherwise re-run those effects — tearing down
  // and re-capturing focus mid-open, bouncing focus and clobbering the restore
  // target with an in-modal node.
  const onCloseRef = React.useRef(onClose);
  onCloseRef.current = onClose;
  const dismissibleRef = React.useRef(dismissible);
  dismissibleRef.current = dismissible;

  // Dismissal reads the latest callback without resetting focus.
  React.useEffect(() => {
    if (!shown) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && dismissibleRef.current && !isImeComposing(e)) {
        e.preventDefault();
        // stopImmediatePropagation, not stopPropagation: the shell's listener
        // is registered on the same window target.
        if (captureEscape) e.stopImmediatePropagation();
        onCloseRef.current();
        return;
      }
    };
    window.addEventListener('keydown', onKey, { capture: captureEscape });
    return () => window.removeEventListener('keydown', onKey, { capture: captureEscape });
  }, [shown, captureEscape]);
  // Back closes it as Escape does; one that cannot be dismissed keeps Back
  // from the page under it (backStack.ts modalOpen).
  useBackLayer(shown && dismissible, { back: () => (onBack ?? onCloseRef.current)() });

  const layers = shown ? (
    <ModalLayers
      key="modal"
      animated={animated}
      frozenGlass={glass === 'frozen'}
      paneRef={paneRef}
      titleId={titleId}
      onClose={onClose}
      title={title}
      titleGlyph={titleGlyph}
      closeControl={closeControl}
      width={width}
      maxHeight={maxHeight}
      anchor={anchor}
      dismissible={dismissible}
      layer={layer}
      headerTrailing={headerTrailing}
      ariaLabel={ariaLabel}
      zoomFrom={motionMode === 'zoom' ? zoomFrom : undefined}
    >
      {children}
    </ModalLayers>
  ) : null;

  // Without an exit the modal unmounts with `open`. Otherwise the closed modal
  // stays a moment as an inert ghost while it fades out; AnimatePresence keeps
  // rendering it with the props it last had open.
  if (!animatedExit) return layers ? createPortal(layers, document.body) : null;
  return createPortal(
    <AnimatePresence onExitComplete={() => { if (!release.current.present) release.current.safeToRemove?.(); }}>
      {layers}
    </AnimatePresence>,
    document.body,
  );
}

interface ModalLayersProps {
  animated: boolean;
  frozenGlass: boolean;
  paneRef: React.RefObject<HTMLDivElement | null>;
  titleId: string;
  onClose: () => void;
  title?: React.ReactNode;
  titleGlyph?: React.ReactNode;
  closeControl: 'close' | 'none';
  width: number;
  maxHeight?: string;
  anchor: 'center' | 'top';
  dismissible: boolean;
  layer: 'modal' | 'window';
  headerTrailing?: React.ReactNode;
  ariaLabel?: string;
  zoomFrom?: ZoomFrom;
  children: React.ReactNode;
}

/** A 'zoom' modal whose frame is gone enters and leaves like a 'standard' one, on these. */
const PANEL_IN_EASE = cssBezier(PANEL_IN_CURVE);
const SCRIM_ZOOM_OUT: Transition = { duration: DUR.scrimExit, ease: EASE.out };

function ModalLayers({
  animated,
  frozenGlass,
  paneRef,
  titleId,
  onClose,
  title,
  titleGlyph,
  closeControl,
  width,
  maxHeight,
  anchor,
  dismissible,
  layer,
  headerTrailing,
  ariaLabel,
  zoomFrom,
  children,
}: ModalLayersProps) {
  // A closing modal is no longer a layer: hidden from assistive tech and Esc
  // routing (escapeLayers matches dialog roles), inert, and click-through.
  const leaving = !useIsPresent();
  // Chosen once, when it opens: what it shows is on screen and motion plays.
  const [zoom] = React.useState(() => (zoomFrom && canZoom() && originBox(zoomFrom.frame) ? zoomFrom : null));
  // A zooming modal holds its removal until it is back in place.
  const [, releasePresence] = usePresence(zoom !== null);
  const dismiss = dismissible && !leaving ? onClose : undefined;
  // A stacked/replacement modal must appear immediately. Capturing here
  // would bake the old dialog into its background and leave a blank frame
  // when the hand-over below hides the retiring scrim. Choose once per open.
  const [allowCapture] = React.useState(() => modalsOnScreen.size === 0);
  const glass = useFrozenGlass(paneRef, frozenGlass, allowCapture);
  // While frozen glass captures the window, neither scrim nor panel is drawn
  // (the capture is the page as it was); the entrance plays once it is done.
  const holding = glass.phase === 'capturing';

  const scrimRef = React.useRef<HTMLDivElement>(null);
  const scrimOpacity = useMotionValue(animated ? 0 : 1);
  const onScreen = React.useRef<ModalOnScreen | null>(null);
  React.useLayoutEffect(() => {
    if (!animated) return;
    const self: ModalOnScreen = {
      leaving: false,
      takingOver: false,
      openedAt: performance.now(),
      scrim: scrimRef.current,
      takeOver: () => {
        self.takingOver = true;
        // jump() stops a running fade-in and is what motion renders from; the
        // style write covers the frame before its next render.
        scrimOpacity.jump(1);
        if (scrimRef.current) scrimRef.current.style.opacity = '1';
      },
    };
    onScreen.current = self;
    for (const other of modalsOnScreen) if (other.leaving) handOver(other, self);
    modalsOnScreen.add(self);
    return () => { modalsOnScreen.delete(self); };
  }, [animated, scrimOpacity]);
  React.useLayoutEffect(() => {
    const self = onScreen.current;
    if (!self) return;
    if (!leaving) {
      // Reopened while fading out.
      self.leaving = false;
      if (scrimRef.current) scrimRef.current.style.visibility = '';
      return;
    }
    self.leaving = true;
    const now = performance.now();
    for (const other of modalsOnScreen) {
      if (!other.leaving && now - other.openedAt < SAME_MOMENT_MS) handOver(self, other);
    }
  }, [leaving]);

  useZoomPanel(zoom, paneRef, holding, leaving, releasePresence);

  return (
    <>
      {/* Dim scrim — a SIBLING of the panel, never its ancestor. If the glass
          panel were nested inside this (translucent, opacity-fading) element,
          its backdrop-filter would sample the scrim's flat fill instead of the
          real app content and render clear. Keeping them siblings lets the panel
          frost through to the page exactly like the drawer does. */}
      <motion.div
        ref={scrimRef}
        className="ui-scrim ui-scrim--modal"
        data-layer={layer === 'window' ? 'window' : undefined}
        data-glass={holding ? 'capturing' : undefined}
        aria-hidden={leaving || undefined}
        style={{ pointerEvents: leaving ? 'none' : undefined, opacity: scrimOpacity }}
        initial={animated ? { opacity: 0 } : false}
        animate={animated && holding ? { opacity: 0 } : { opacity: 1, transition: SCRIM_IN }}
        exit={{ opacity: 0, transition: zoom ? SCRIM_ZOOM_OUT : TRANSITION.exit }}
        onMouseDown={dismiss}
      />
      {/* Transparent, un-animated centering layer (no bg/opacity/transform, so it
          doesn't isolate the panel's backdrop). Clicks on its empty area dismiss. */}
      <div
        className="ui-modal-positioner"
        data-anchor={anchor}
        data-layer={layer === 'window' ? 'window' : undefined}
        aria-hidden={leaving || undefined}
        inert={leaving}
        style={{
          pointerEvents: leaving ? 'none' : undefined,
          ...(maxHeight ? { '--ui-modal-cap': maxHeight } : null),
        } as React.CSSProperties}
        onMouseDown={dismiss}
      >
        <motion.div
          ref={paneRef}
          className="ui-modal-panel ui-overlay-surface term-glass"
          data-glass={glass.phase === 'live' ? undefined : glass.phase}
          tabIndex={-1}
          role={leaving ? undefined : 'dialog'}
          aria-modal={leaving ? undefined : 'true'}
          // An explicit aria-label wins over the visible (terse)
          // title, e.g. the diff viewer names itself by file path.
          aria-labelledby={title && !ariaLabel ? titleId : undefined}
          aria-label={ariaLabel}
          style={{ width }}
          variants={PANEL_VARIANTS}
          custom={onScreen}
          // A zooming panel's motion is useZoomPanel's: it waits, hidden, while the glass captures.
          initial={animated && !zoom ? 'closed' : false}
          animate={zoom ? (holding ? { opacity: 0 } : { opacity: 1, transition: { duration: 0 } }) : animated && holding ? 'closed' : 'open'}
          exit={zoom ? undefined : 'leaving'}
          onMouseDown={(e) => e.stopPropagation()}
        >
        {glass.layer}
        {title && (
          <div className="ui-overlay-header" data-close={closeControl}>
            {titleGlyph ? <span aria-hidden className="ui-overlay-glyph">{titleGlyph}</span> : null}
            <span className="ui-overlay-title" id={titleId}>{title}</span>
            <span className="ui-overlay-trailing">
              {headerTrailing}
              {dismissible && closeControl === 'close' && (
                <HoverTip label="Close" kbd="Esc">
                  <button
                    type="button"
                    className="ui-overlay-close"
                    onClick={onClose}
                    aria-label="Close"
                  >
                    <CloseIcon aria-hidden="true" />
                  </button>
                </HoverTip>
              )}
            </span>
          </div>
        )}
        {children}
        </motion.div>
      </div>
    </>
  );
}

/** `exits` counts the ways back, so a late end of one that a reopen cut short is ignored. */
type ZoomState = { started: boolean; zoomed: boolean; leaving: boolean; exits: number; release: (() => void) | null };
const freshZoom = (): ZoomState => ({ started: false, zoomed: false, leaving: false, exits: 0, release: null });

/**
 * A 'zoom' modal's way in and out (motion.md MO-10): the panel's clip opens
 * from the frame's box while the content travels from where it sat; the
 * header, which only the modal has, fades in once the travel is half done.
 * Closing runs the same way back from wherever the way in had got to, then
 * lets AnimatePresence remove the modal. When the frame has gone off screen
 * meanwhile, the panel leaves as a 'standard' modal does.
 */
function useZoomPanel(
  zoom: ZoomFrom | null,
  paneRef: React.RefObject<HTMLDivElement | null>,
  holding: boolean,
  leaving: boolean,
  releasePresence: (() => void) | null | undefined,
) {
  const state = React.useRef<ZoomState>(freshZoom());
  // Unmounted (StrictMode's rehearsal included, which mounts it again and replays the way in).
  React.useLayoutEffect(() => () => {
    const s = state.current;
    s.release?.();
    state.current = freshZoom();
  }, []);

  React.useLayoutEffect(() => {
    const panel = paneRef.current;
    const s = state.current;
    // Reopened on its way back (AnimatePresence brings the same modal back): it opens again.
    if (!zoom || !panel || holding || leaving || (s.started && !s.leaving)) return;
    s.started = true;
    s.leaving = false;
    // A replay (StrictMode's) or a reopen starts over from rest.
    const target = panel.querySelector<HTMLElement | SVGElement>('[data-zoom-content]');
    const movers = zoomMovers(zoom, target);
    for (const el of [panel, target, ...movers.map(m => m.to), ...panel.querySelectorAll(':scope > .ui-overlay-header')]) el?.getAnimations().forEach(a => a.cancel());
    const frame = originBox(zoom.frame);
    if (!frame || !zoom.frame) {
      panel.animate([{ opacity: 0, transform: 'scale(0.96)' }, { opacity: 1, transform: 'none' }], { duration: DUR.enter * 1000, easing: PANEL_IN_EASE });
      return;
    }
    s.zoomed = true;
    // Boxes at rest, read before anything moves. The panel starts moved by
    // `shift`, and what travels inside it with it.
    const start = panelFrom(panel.getBoundingClientRect(), frame, radiusOf(zoom.frame));
    const boxes = movers.map(m => ({ from: m.from.getBoundingClientRect(), to: shifted(m.to.getBoundingClientRect(), start.shift) }));
    panel.animate([{ transform: start.transform, clipPath: start.clipPath }, { transform: 'none', clipPath: openClip(radiusOf(panel)) }],
      { duration: ZOOM.open, easing: ZOOM.ease });
    movers.forEach((m, i) => m.to.animate([{ transform: moveFrom(boxes[i].from, boxes[i].to, m.scale), transformOrigin: CENTRE }, { transform: 'none', transformOrigin: CENTRE }],
      { duration: ZOOM.open, easing: ZOOM.ease }));
    if (movers.length && zoom.content) s.release = holdOrigin(zoom.content);
    panel.querySelectorAll<HTMLElement>(':scope > .ui-overlay-header').forEach(el => el.animate([{ opacity: 0 }, { opacity: 1 }],
      { duration: ZOOM.chromeIn, delay: ZOOM.chromeDelay, easing: ZOOM.fade, fill: 'backwards' }));
  }, [zoom, paneRef, holding, leaving]);

  React.useLayoutEffect(() => {
    const panel = paneRef.current;
    const s = state.current;
    // Once per way back, even if AnimatePresence hands over a new release meanwhile.
    if (!zoom || !leaving || s.leaving) return;
    s.leaving = true;
    const exit = ++s.exits;
    const release = s.release;
    s.release = null;
    // Unless it was reopened meanwhile, which holds what it shows again.
    const done = () => { release?.(); if (s.leaving && s.exits === exit) releasePresence?.(); };
    if (!panel || !s.started) { done(); return; }
    // Where the way in has got to, read before its animations stop.
    const style = getComputedStyle(panel);
    const target = panel.querySelector<HTMLElement | SVGElement>('[data-zoom-content]');
    const movers = zoomMovers(zoom, target);
    const headers = [...panel.querySelectorAll<HTMLElement>(':scope > .ui-overlay-header')];
    const now = {
      clip: style.clipPath === 'none' ? openClip(radiusOf(panel)) : style.clipPath,
      opacity: style.opacity,
      transform: style.transform,
      movers: movers.map(m => getComputedStyle(m.to).transform),
      header: headers.map(el => getComputedStyle(el).opacity),
    };
    for (const el of [panel, target, ...movers.map(m => m.to), ...headers]) el?.getAnimations().forEach(a => a.cancel());
    const frame = s.zoomed && canZoom() ? originBox(zoom.frame) : null;
    if (!frame || !zoom.frame) {
      const fade = panel.animate([{ opacity: now.opacity, transform: now.transform === 'none' ? 'none' : now.transform }, { opacity: 0, transform: 'scale(0.98)' }],
        { duration: DUR.exit * 1000, easing: cssBezier(EASE.sticky), fill: 'forwards' });
      whenDone(fade, DUR.exit * 1000, done);
      return;
    }
    const end = panelFrom(panel.getBoundingClientRect(), frame, radiusOf(zoom.frame));
    const boxes = movers.map(m => ({ from: m.from.getBoundingClientRect(), to: shifted(m.to.getBoundingClientRect(), end.shift) }));
    const travel = panel.animate([{ transform: now.transform, clipPath: now.clip }, { transform: end.transform, clipPath: end.clipPath }],
      { duration: ZOOM.close, easing: ZOOM.ease, fill: 'forwards' });
    movers.forEach((m, i) => m.to.animate([{ transform: now.movers[i], transformOrigin: CENTRE }, { transform: moveFrom(boxes[i].from, boxes[i].to, m.scale), transformOrigin: CENTRE }],
      { duration: ZOOM.close, easing: ZOOM.ease, fill: 'forwards' }));
    headers.forEach((el, i) => el.animate([{ opacity: now.header[i] }, { opacity: 0 }],
      { duration: ZOOM.chromeOut, easing: ZOOM.fade, fill: 'forwards' }));
    whenDone(travel, ZOOM.close, done);
  }, [zoom, paneRef, leaving, releasePresence]);
}
