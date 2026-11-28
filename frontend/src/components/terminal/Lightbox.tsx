import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { animate, motion, MotionGlobalConfig } from 'motion/react';
import { toast } from 'sonner';
import { DUR, TRANSITION } from '../../motion/tokens';
import { useOverlayFocus } from '../ui/useOverlayFocus';
import { HoverTip } from '../ui/Popover';
import { useBackLayer } from '../../lib/backStack';
import { canCopyImage, copyImage } from '../../lib/clipboard';
import { downloadBlob } from '../../lib/download';
import { isImeComposing } from '../../lib/ime';
import { kbd } from '../../lib/platform';
import { leaveOverlaysEvent } from '../../state/appEvents';
import { formatBytes } from '../../lib/formatBytes';
import { backendFetch } from '../../services/api/backendRequest';
import { CheckIcon, CloseIcon, CopyIcon, ExportIcon, ZoomInIcon, ZoomOutIcon } from './icons';
import './Lightbox.css';

/**
 * Callers unmount the viewer from `onClose`, so it fades out as a copy: a
 * static snapshot that is no dialog and takes no clicks, keys or focus, and
 * leaves the next open (the same image tapped again, too) free to mount at once.
 */
function fadeOutCopy(viewer: HTMLElement, opacity: string) {
  const copy = viewer.cloneNode(true) as HTMLElement;
  copy.removeAttribute('role');
  copy.removeAttribute('aria-modal');
  copy.removeAttribute('tabindex');
  copy.setAttribute('aria-hidden', 'true');
  copy.setAttribute('inert', '');
  copy.style.pointerEvents = 'none';
  copy.style.opacity = opacity;
  document.body.appendChild(copy);
  const remove = () => copy.remove();
  // A hidden window never finishes the fade; the copy goes anyway.
  window.setTimeout(remove, DUR.exit * 1000 + 250);
  animate(copy, { opacity: 0 }, TRANSITION.exit).then(remove, remove);
}

export interface LightboxProps {
  src: string;
  /** Accessible name for the zoomed image (caption, if any). */
  alt?: string;
  /** Info-bar fields. */
  filename?: string;
  mimeType?: string;
  size?: number;
  caption?: string;
  onClose: () => void;
}

/** Zoom is a multiple of the fitted size: 1 is the image fitted to the window. */
const MIN_ZOOM = 0.25;
const ZOOM_STEP = 1.5;
const DOUBLE_CLICK_ZOOM = 2;
/** A press that moves less than this is a click, not a drag. */
const DRAG_SLOP_PX = 3;
const COPIED_MS = 1600;
/** The viewer sits over the tooltip layer, so its tips go above it. */
const TIP_Z = 'calc(var(--z-lightbox) + 1)';

const EXTENSIONS: Readonly<Record<string, string>> = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp',
  'image/svg+xml': 'svg', 'image/avif': 'avif', 'image/bmp': 'bmp',
};

type View = { s: number; x: number; y: number; /** A button or key step, which glides; wheel and drag follow at once. */ step: boolean };
const FITTED: View = { s: 1, x: 0, y: 0, step: false };

/** The file name a saved copy gets: the shown name, else the URL's, with an extension for its type. */
function saveName(filename: string | undefined, src: string, type: string): string {
  let name = filename?.trim() || '';
  if (!name && !/^(data|blob):/i.test(src)) {
    try { name = decodeURIComponent(new URL(src, window.location.href).pathname.split('/').pop() || ''); } catch { name = ''; }
  }
  name ||= 'image';
  const ext = EXTENSIONS[type];
  return ext && !/\.[a-z0-9]{2,5}$/i.test(name) ? `${name}.${ext}` : name;
}

function fetchImage(src: string): Promise<Blob> {
  const response = /^(data|blob):/i.test(src) ? fetch(src) : backendFetch(src);
  return response.then((r) => {
    if (!r.ok) throw new Error(`Could not load the image (${r.status})`);
    return r.blob();
  });
}

/**
 * How far a zoomed image may move on one axis. Larger than the window, its
 * edges stay outside the band around its fitted centre; smaller, it stays
 * centred. The band is symmetric about that centre, so the bound grows from 0
 * as the image outgrows it and zooming never jumps.
 */
function clampAxis(offset: number, center: number, size: number, scale: number, viewport: number): number {
  const band = 2 * Math.min(center, viewport - center);
  const slack = (size * scale - band) / 2;
  return slack <= 0 ? 0 : Math.min(slack, Math.max(-slack, offset));
}

/**
 * Full-screen image viewer: dark backdrop, large centered image, an info bar
 * (filename · dimensions · size · type, plus caption) and a toolbar to zoom,
 * copy and save. Wheel, pinch, double-click and + − 0 zoom; a zoomed image
 * drags. Closes on a backdrop click or Escape; clicks on the image, info bar
 * and toolbar are swallowed so they don't dismiss. Fades in on mount; on
 * unmount a static copy fades out over the page (see fadeOutCopy) while focus
 * returns to the opener at once.
 */
export function Lightbox({ src, alt, filename, mimeType, size, caption, onClose }: LightboxProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  useOverlayFocus({ open: true, panelRef, restore: 'always' });
  useBackLayer(true, { back: onClose });
  // A notification's click opens its target over the pane this sits on.
  useEffect(() => leaveOverlaysEvent.subscribe(() => onClose()), [onClose]);
  const [dims, setDims] = useState<{ w: number; h: number } | null>(null);

  // ── Zoom ──
  const [view, setView] = useState<View>(FITTED);
  const viewRef = useRef(view);
  /** The fitted size over the natural one, once the image has loaded. */
  const [fit, setFit] = useState<number | null>(null);
  const maxZoom = fit ? Math.max(8, 2 / fit) : 8;
  const maxZoomRef = useRef(maxZoom);
  maxZoomRef.current = maxZoom;

  const commit = useCallback((next: View) => {
    viewRef.current = next;
    setView(next);
  }, []);

  /** The image's fitted box (untransformed), in viewport px: the panel covers the viewport. */
  const box = useCallback(() => {
    const img = imgRef.current;
    const panel = panelRef.current;
    if (!img || !panel) return null;
    return {
      cx: img.offsetLeft + img.offsetWidth / 2, cy: img.offsetTop + img.offsetHeight / 2,
      w: img.offsetWidth, h: img.offsetHeight, vw: panel.clientWidth, vh: panel.clientHeight,
    };
  }, []);

  /** Zooms to `target`, keeping the point under `at` (default: the window's centre) where it is. */
  const zoomTo = useCallback((target: number, at?: { x: number; y: number }, step = false) => {
    const b = box();
    if (!b) return;
    const current = viewRef.current;
    const s = Math.min(maxZoomRef.current, Math.max(MIN_ZOOM, target));
    const p = at ?? { x: b.vw / 2, y: b.vh / 2 };
    const k = s / current.s;
    const x = p.x - b.cx - (p.x - b.cx - current.x) * k;
    const y = p.y - b.cy - (p.y - b.cy - current.y) * k;
    commit({ s, x: clampAxis(x, b.cx, b.w, s, b.vw), y: clampAxis(y, b.cy, b.h, s, b.vh), step });
  }, [box, commit]);

  const zoomIn = useCallback(() => zoomTo(viewRef.current.s * ZOOM_STEP, undefined, true), [zoomTo]);
  const zoomOut = useCallback(() => zoomTo(viewRef.current.s / ZOOM_STEP, undefined, true), [zoomTo]);
  const fitToWindow = useCallback(() => commit({ ...FITTED, step: true }), [commit]);

  const measureFit = useCallback(() => {
    const img = imgRef.current;
    if (img?.naturalWidth && img.offsetWidth) setFit(img.offsetWidth / img.naturalWidth);
  }, []);

  // A resized window refits the image; keep the zoom, re-bound the offset.
  useEffect(() => {
    const onResize = () => {
      measureFit();
      const b = box();
      const v = viewRef.current;
      if (b) commit({ ...v, x: clampAxis(v.x, b.cx, b.w, v.s, b.vw), y: clampAxis(v.y, b.cy, b.h, v.s, b.vh), step: false });
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [box, commit, measureFit]);

  // Wheel and trackpad pinch (a wheel with ctrlKey) zoom about the pointer.
  // Not React's onWheel: that listener is passive and cannot keep the page still.
  useEffect(() => {
    const panel = panelRef.current;
    if (!panel) return undefined;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? panel.clientHeight : 1;
      zoomTo(viewRef.current.s * Math.exp(-e.deltaY * unit * (e.ctrlKey ? 0.01 : 0.002)), { x: e.clientX, y: e.clientY });
    };
    panel.addEventListener('wheel', onWheel, { passive: false });
    return () => panel.removeEventListener('wheel', onWheel);
  }, [zoomTo]);

  // Drag pans a zoomed image; two fingers pinch. Window listeners follow a
  // press that leaves the image without capturing it, which would retarget its click.
  const gesture = useRef({ pointers: new Map<number, { x: number; y: number }>(), origin: { x: 0, y: 0 }, moved: false });
  const onPointerDown = (e: React.PointerEvent) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    // The toolbar, × and info bar keep their own clicks and text selection.
    if (e.target !== panelRef.current && e.target !== imgRef.current) return;
    const g = gesture.current;
    if (g.pointers.size === 0) { g.moved = false; g.origin = { x: e.clientX, y: e.clientY }; }
    g.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  };
  useEffect(() => {
    const g = gesture.current;
    const onMove = (e: PointerEvent) => {
      const prev = g.pointers.get(e.pointerId);
      if (!prev) return;
      const next = { x: e.clientX, y: e.clientY };
      g.pointers.set(e.pointerId, next);
      const other = [...g.pointers].find(([id]) => id !== e.pointerId)?.[1];
      if (other) {
        g.moved = true;
        const before = Math.hypot(prev.x - other.x, prev.y - other.y);
        const after = Math.hypot(next.x - other.x, next.y - other.y);
        if (before > 0) zoomTo(viewRef.current.s * (after / before), { x: (next.x + other.x) / 2, y: (next.y + other.y) / 2 });
        return;
      }
      if (!g.moved && Math.hypot(next.x - g.origin.x, next.y - g.origin.y) < DRAG_SLOP_PX) return;
      g.moved = true;
      const v = viewRef.current;
      const b = box();
      if (v.s <= 1 || !b) return;
      commit({
        ...v,
        x: clampAxis(v.x + next.x - prev.x, b.cx, b.w, v.s, b.vw),
        y: clampAxis(v.y + next.y - prev.y, b.cy, b.h, v.s, b.vh),
        step: false,
      });
    };
    const onUp = (e: PointerEvent) => { g.pointers.delete(e.pointerId); };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
  }, [box, commit, zoomTo]);

  // ── Copy and save ──
  const blobRef = useRef<{ src: string; blob: Promise<Blob> } | null>(null);
  const imageBlob = useCallback((): Promise<Blob> => {
    if (blobRef.current?.src === src) return blobRef.current.blob;
    const blob = fetchImage(src);
    blobRef.current = { src, blob };
    // A failed load is not kept: the next press tries again.
    blob.catch(() => { if (blobRef.current?.blob === blob) blobRef.current = null; });
    return blob;
  }, [src]);
  const [busy, setBusy] = useState<'copy' | 'save' | null>(null);
  const busyRef = useRef(busy);
  busyRef.current = busy;
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return undefined;
    const id = window.setTimeout(() => setCopied(false), COPIED_MS);
    return () => window.clearTimeout(id);
  }, [copied]);
  const canCopy = canCopyImage();

  const copy = useCallback(async () => {
    if (busyRef.current) return;
    setBusy('copy');
    const ok = await copyImage(imageBlob());
    setBusy(null);
    if (ok) setCopied(true);
    else toast.error('Couldn’t copy the image');
  }, [imageBlob]);

  const save = useCallback(async () => {
    if (busyRef.current) return;
    setBusy('save');
    try {
      const blob = await imageBlob();
      if (!downloadBlob(blob, saveName(filename, src, blob.type || mimeType || ''))) throw new Error('No page to save from');
    } catch {
      toast.error('Couldn’t save the image');
    } finally {
      setBusy(null);
    }
  }, [filename, imageBlob, mimeType, src]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        onClose();
        return;
      }
      if (isImeComposing(e) || e.altKey) return;
      const mod = e.metaKey || e.ctrlKey;
      let act: (() => void) | null = null;
      if (!mod) {
        if (e.key === '+' || e.key === '=') act = zoomIn;
        else if (e.key === '-' || e.key === '_') act = zoomOut;
        else if (e.key === '0') act = fitToWindow;
      } else if (!e.shiftKey) {
        const key = e.key.toLowerCase();
        // ⌘C copies selected caption text as usual; with nothing selected, the image.
        if (key === 'c' && canCopy && window.getSelection()?.isCollapsed !== false) act = () => { void copy(); };
        else if (key === 's') act = () => { void save(); };
      }
      if (!act) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      act();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [canCopy, copy, fitToWindow, onClose, save, zoomIn, zoomOut]);

  useLayoutEffect(() => {
    const viewer = panelRef.current;
    return () => {
      if (!viewer || MotionGlobalConfig.skipAnimations) return;
      // Read while it is still on screen, mid fade-in included.
      const opacity = getComputedStyle(viewer).opacity;
      // StrictMode's rehearsal unmount keeps the viewer in place: only a real
      // close (the viewer gone by now) fades.
      queueMicrotask(() => { if (!viewer.isConnected) fadeOutCopy(viewer, opacity); });
    };
  }, []);

  const meta = [
    dims ? `${dims.w}×${dims.h}` : null,
    formatBytes(size) || null,
    mimeType || null,
  ].filter(Boolean);
  const percent = fit ? `${Math.round(view.s * fit * 100)}%` : `${Math.round(view.s * 100)}%`;
  const swallow = (e: React.SyntheticEvent) => e.stopPropagation();

  // Portal to <body>: a pane ancestor sets `filter: brightness(...)` (focus
  // dim), which makes `position: fixed` resolve against the PANE, not the
  // viewport — trapping the overlay inside the pane. Rendering into body
  // escapes that containing block so the overlay covers the whole app.
  return createPortal(
    <motion.div
      ref={panelRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-label={filename || 'Image viewer'}
      className="lightbox"
      onPointerDown={onPointerDown}
      onClick={() => {
        // The end of a drag or pinch is not a click on the backdrop.
        if (gesture.current.moved) { gesture.current.moved = false; return; }
        onClose();
      }}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1, transition: TRANSITION.enter }}
      style={{
        position: 'fixed',
        inset: 0,
        // Media viewer, not a dialog card: keeps its near-black backdrop (the
        // standard for judging images) but joins the managed z ladder.
        zIndex: 'var(--z-lightbox)',
        background: 'rgba(0,0,0,0.88)',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 16,
      }}
    >
      <button
        type="button"
        aria-label="Close image viewer"
        onClick={(event) => { event.stopPropagation(); onClose(); }}
        className="ui-overlay-close lightbox-close"
        style={{ position: 'absolute', top: 16, right: 16, zIndex: 'var(--z-raised)' }}
      ><CloseIcon /></button>
      <img
        ref={imgRef}
        className="lightbox-image"
        src={src}
        alt={alt ?? ''}
        // Zoomed, a press drags the view, not the picture.
        draggable={view.s <= 1}
        data-pannable={view.s > 1 ? '' : undefined}
        data-zoom-step={view.step ? '' : undefined}
        onLoad={(e) => {
          setDims({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight });
          measureFit();
        }}
        onClick={swallow}
        onDoubleClick={(e) => {
          e.stopPropagation();
          if (viewRef.current.s !== 1) fitToWindow();
          else zoomTo(DOUBLE_CLICK_ZOOM, { x: e.clientX, y: e.clientY }, true);
        }}
        style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.s})` }}
      />
      <div className="lightbox-info" onClick={swallow}>
        {filename && (
          <div style={{ fontSize: 'var(--fs-lg)', fontWeight: 600, wordBreak: 'break-all' }}>{filename}</div>
        )}
        {meta.length > 0 && (
          <div style={{ fontSize: 'var(--fs-md)', opacity: 0.55 }}>{meta.join('  ·  ')}</div>
        )}
        {caption && (
          <div style={{ fontSize: 'var(--fs-md)', opacity: 0.8, fontStyle: 'italic', marginTop: 2 }}>{caption}</div>
        )}
      </div>
      <div className="lightbox-toolbar" role="group" aria-label="Image tools" onClick={swallow} onDoubleClick={swallow}>
        <HoverTip label="Zoom out" kbd="−" zIndex={TIP_Z}>
          <button
            type="button"
            className="lightbox-tool"
            aria-label="Zoom out"
            aria-disabled={view.s <= MIN_ZOOM || undefined}
            onClick={zoomOut}
          ><ZoomOutIcon size="lg" /></button>
        </HoverTip>
        <HoverTip label="Fit to window" kbd="0" zIndex={TIP_Z}>
          <button
            type="button"
            className="lightbox-tool lightbox-zoom-level"
            aria-label={`Fit to window, ${percent}`}
            onClick={fitToWindow}
          >{percent}</button>
        </HoverTip>
        <HoverTip label="Zoom in" kbd="+" zIndex={TIP_Z}>
          <button
            type="button"
            className="lightbox-tool"
            aria-label="Zoom in"
            aria-disabled={view.s >= maxZoom || undefined}
            onClick={zoomIn}
          ><ZoomInIcon size="lg" /></button>
        </HoverTip>
        <span className="lightbox-toolbar-sep" aria-hidden="true" />
        {canCopy && (
          <HoverTip label="Copy image" kbd={kbd('mod', 'C')} zIndex={TIP_Z}>
            <button
              type="button"
              className="lightbox-tool"
              aria-label="Copy image"
              aria-busy={busy === 'copy' || undefined}
              aria-disabled={busy !== null || undefined}
              onClick={() => { void copy(); }}
            >{copied ? <CheckIcon size="lg" /> : <CopyIcon size="lg" />}</button>
          </HoverTip>
        )}
        <HoverTip label="Save image" kbd={kbd('mod', 'S')} zIndex={TIP_Z}>
          <button
            type="button"
            className="lightbox-tool"
            aria-label="Save image"
            aria-busy={busy === 'save' || undefined}
            aria-disabled={busy !== null || undefined}
            onClick={() => { void save(); }}
          ><ExportIcon size="lg" /></button>
        </HoverTip>
        <span className="sr-only" role="status">{copied ? 'Copied' : ''}</span>
      </div>
    </motion.div>,
    document.body,
  );
}
