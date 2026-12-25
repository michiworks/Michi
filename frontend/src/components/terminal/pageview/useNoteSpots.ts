/**
 * Where the pins of a saved page's open spots go (docs/features/unified-pages.md,
 * "Pinned notes"), in the viewer body's box, kept in step as the file scrolls,
 * resizes or renders again:
 *
 * - Markdown: each passage is found in the rendered text (noteAnchors.ts); its
 *   pin sits in the right margin beside its first line, and the passage is
 *   highlighted through the CSS Custom Highlight API where the browser has it.
 * - HTML: the notes bridge in the frame (noteBridge.ts) finds the elements and
 *   reports their points; it also reports the element picked in pick mode.
 * - Image: a point is a fraction of the image's box.
 *
 * A spot a Bot changed is found by what it reads now (editText.ts), or by its
 * element alone, and gives its box too: its versions open under it.
 *
 * `places` stays null until the file has been looked at, so a spot is only
 * called lost once it was searched for. `refits` are the anchors of spots
 * found exactly but somewhere else (a passage with new surroundings, an
 * element moved in the page): the viewer saves them, so the next search
 * starts where the spot is now.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { NoteAnchor } from 'michi-shared';
import { containerText, describeTextAnchor, rangeAtOffsets, resolveTextAnchor } from '../../../lib/noteAnchors';
import { editedPassage } from './editText';
import { postBridge, readBridgeMessage, type BridgeSpot, type SpotBox, type ElementAnchor, type SpotFit } from './noteBridge';
import type { NoteSpot } from './noteModel';

export type { SpotFit };
/** A found spot: where its pin goes in the body's box, and whether that point is in view. */
export interface SpotPlace { fit: Exclude<SpotFit, 'lost'>; x: number; y: number; shown: boolean; box?: SpotBox }
export type SpotPlaces = ReadonlyMap<string, SpotPlace | { fit: 'lost' }>;

export type PinnableKind = 'html' | 'markdown' | 'image';

interface Options {
  kind: PinnableKind | null;
  spots: readonly NoteSpot[];
  /** The spot whose passage shows strongest. */
  active: string | null;
  body: HTMLElement | null;
  doc: HTMLElement | null;
  frame: HTMLIFrameElement | null;
  image: HTMLImageElement | null;
  /** Counts the frame's loads: each new document needs its anchors again. */
  frameLoads: number;
  /** The file's SHA-256, written into the anchors of refits. */
  hash?: string;
  picking: boolean;
  onPicked: (anchor: ElementAnchor, at: { x: number; y: number }) => void;
  onEscape: () => void;
}

const NO_REFITS: ReadonlyMap<string, NoteAnchor> = new Map();
const HIGHLIGHT = 'michi-note';
const HIGHLIGHT_ACTIVE = 'michi-note-active';
/** The pin of a passage sits this far right of the text, in the document's right margin (pageview.css). */
const MARGIN_PIN_OFFSET = 22;

type Highlights = { set: (name: string, value: unknown) => void; delete: (name: string) => void };
const highlightRegistry = (): Highlights | null => {
  const registry = (globalThis.CSS as unknown as { highlights?: Highlights } | undefined)?.highlights;
  return registry && typeof (globalThis as { Highlight?: unknown }).Highlight === 'function' ? registry : null;
};

function firstRect(range: Range): DOMRect | null {
  const rects = typeof range.getClientRects === 'function' ? range.getClientRects() : null;
  if (rects && rects.length > 0) return rects[0]!;
  return typeof range.getBoundingClientRect === 'function' ? range.getBoundingClientRect() : null;
}

const boxIn = (rect: SpotBox | null, body: DOMRect): SpotBox | undefined =>
  (rect ? { left: rect.left - body.left, top: rect.top - body.top, right: rect.right - body.left, bottom: rect.bottom - body.top } : undefined);

const scrollerOf = (element: Element | null, selector: string) => (element?.closest(selector) as HTMLElement | null) ?? null;

export function useNoteSpots({ kind, spots, active, body, doc, frame, image, frameLoads, hash, picking, onPicked, onEscape }: Options) {
  const [places, setPlaces] = useState<SpotPlaces | null>(null);
  const [refits, setRefits] = useState<ReadonlyMap<string, NoteAnchor>>(NO_REFITS);
  const hashRef = useRef(hash);
  hashRef.current = hash;
  const pickedRef = useRef(onPicked);
  pickedRef.current = onPicked;
  const escapeRef = useRef(onEscape);
  escapeRef.current = onEscape;
  const textSpots = useMemo(() => spots.filter((spot): spot is NoteSpot & { anchor: Extract<NoteAnchor, { kind: 'text' }> } => spot.anchor.kind === 'text'), [spots]);
  const elementSpots = useMemo(() => spots.filter((spot): spot is NoteSpot & { anchor: ElementAnchor } => spot.anchor.kind === 'element'), [spots]);
  const pointSpots = useMemo(() => spots.filter((spot) => spot.anchor.kind === 'point'), [spots]);

  // ── Markdown ──────────────────────────────────────────────────────────
  const [ranges, setRanges] = useState<Map<string, { range: Range; fit: Exclude<SpotFit, 'lost'> } | null> | null>(null);
  useEffect(() => {
    if (kind !== 'markdown' || !doc) { setRanges(null); return undefined; }
    const find = () => {
      const text = containerText(doc);
      const found = new Map<string, { range: Range; fit: Exclude<SpotFit, 'lost'> } | null>();
      const moved = new Map<string, NoteAnchor>();
      for (const spot of textSpots) {
        if (spot.edits) {
          const at = editedPassage(text, spot.anchor, spot.edits);
          const range = at && rangeAtOffsets(doc, at.start, at.end);
          found.set(spot.key, range ? { range, fit: 'pinned' } : null);
          continue;
        }
        const fit = resolveTextAnchor(text, spot.anchor);
        const range = fit ? rangeAtOffsets(doc, fit.start, fit.end) : null;
        found.set(spot.key, fit && range ? { range, fit: fit.fit } : null);
        // The passage itself, with new surroundings or at a new place: start from there next time.
        const now = fit?.fit === 'pinned' ? describeTextAnchor(text, fit.start, fit.end, hashRef.current) : null;
        if (now && now.exact === spot.anchor.exact && (now.start !== spot.anchor.start
          || (now.prefix ?? '') !== (spot.anchor.prefix ?? '') || (now.suffix ?? '') !== (spot.anchor.suffix ?? ''))) moved.set(spot.key, now);
      }
      setRanges(found);
      setRefits(moved.size ? moved : NO_REFITS);
    };
    find();
    let timer = 0;
    const observer = typeof MutationObserver === 'function' ? new MutationObserver(() => { window.clearTimeout(timer); timer = window.setTimeout(find, 150); }) : null;
    observer?.observe(doc, { subtree: true, childList: true, characterData: true });
    return () => { observer?.disconnect(); window.clearTimeout(timer); };
  }, [kind, doc, textSpots]);

  useEffect(() => {
    const registry = highlightRegistry();
    if (!registry || kind !== 'markdown' || !ranges) return undefined;
    const HighlightClass = (globalThis as unknown as { Highlight: new (...ranges: Range[]) => unknown }).Highlight;
    const all = [...ranges.entries()].filter(([key, value]) => value && key !== active).map(([, value]) => value!.range);
    const current = active ? ranges.get(active)?.range : undefined;
    registry.set(HIGHLIGHT, new HighlightClass(...all));
    if (current) registry.set(HIGHLIGHT_ACTIVE, new HighlightClass(current));
    else registry.delete(HIGHLIGHT_ACTIVE);
    return () => { registry.delete(HIGHLIGHT); registry.delete(HIGHLIGHT_ACTIVE); };
  }, [kind, ranges, active]);

  // ── Measuring Markdown and image spots ─────────────────────────────────
  const edited = useMemo(() => new Set(spots.filter((spot) => spot.edits).map((spot) => spot.key)), [spots]);
  const measure = useCallback(() => {
    if (!body) return;
    const box = body.getBoundingClientRect();
    if (kind === 'markdown' && doc && ranges) {
      const text = doc.getBoundingClientRect();
      const next = new Map<string, SpotPlace | { fit: 'lost' }>();
      for (const [key, value] of ranges) {
        if (!value) { next.set(key, { fit: 'lost' }); continue; }
        const rect = firstRect(value.range);
        const y = rect ? rect.top - box.top + rect.height / 2 : 0;
        next.set(key, { fit: value.fit, x: text.right - box.left + MARGIN_PIN_OFFSET, y, shown: !!rect && rect.height > 0 && y >= 0 && y <= box.height,
          ...(edited.has(key) ? { box: boxIn(value.range.getBoundingClientRect?.() ?? rect, box) } : {}) });
      }
      setPlaces(next);
    } else if (kind === 'image' && image) {
      const picture = image.getBoundingClientRect();
      const next = new Map<string, SpotPlace>();
      for (const spot of pointSpots) {
        if (spot.anchor.kind !== 'point') continue;
        const x = picture.left - box.left + spot.anchor.x * picture.width;
        const y = picture.top - box.top + spot.anchor.y * picture.height;
        next.set(spot.key, { fit: 'pinned', x, y, shown: picture.width > 0 && x >= 0 && y >= 0 && x <= box.width && y <= box.height });
      }
      setPlaces(next);
    }
  }, [body, kind, doc, ranges, image, pointSpots, edited]);

  useEffect(() => {
    if (kind !== 'markdown' && kind !== 'image') return undefined;
    let frameId = 0;
    const schedule = () => { if (!frameId) frameId = window.requestAnimationFrame(() => { frameId = 0; measure(); }); };
    measure();
    const scroller = kind === 'markdown' ? scrollerOf(doc, '.pv-doc') : scrollerOf(image, '.pv-image');
    scroller?.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    image?.addEventListener('load', schedule);
    const resize = typeof ResizeObserver === 'function' && body ? new ResizeObserver(schedule) : null;
    if (body) resize?.observe(body);
    return () => {
      if (frameId) window.cancelAnimationFrame(frameId);
      scroller?.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      image?.removeEventListener('load', schedule);
      resize?.disconnect();
    };
  }, [kind, measure, doc, image, body]);

  // ── HTML, through the bridge ──────────────────────────────────────────
  const bridgeAnchors = useMemo(() => elementSpots.map((spot) => ({
    key: spot.key, selector: spot.anchor.selector, tag: spot.anchor.tag, x: spot.anchor.x, y: spot.anchor.y,
    ...(spot.anchor.text ? { text: spot.anchor.text } : {}), ...(spot.edits ? { edited: true as const } : {}),
  })), [elementSpots]);
  const bridgeAnchorsRef = useRef(bridgeAnchors);
  bridgeAnchorsRef.current = bridgeAnchors;
  const elementAnchorsRef = useRef(new Map<string, ElementAnchor>());
  elementAnchorsRef.current = new Map(elementSpots.map((spot) => [spot.key, spot.anchor]));
  const editedRef = useRef(edited);
  editedRef.current = edited;
  const pickingRef = useRef(picking);
  pickingRef.current = picking;

  useEffect(() => {
    if (kind !== 'html' || !frame) return undefined;
    const place = (spots: BridgeSpot[]) => {
      const box = body?.getBoundingClientRect();
      const view = frame.getBoundingClientRect();
      const dx = box ? view.left - box.left : 0;
      const dy = box ? view.top - box.top : 0;
      setPlaces(new Map(spots.map((spot) => [spot.key, spot.fit === 'lost'
        ? { fit: 'lost' as const }
        : { fit: spot.fit, x: dx + spot.x!, y: dy + spot.y!, shown: spot.shown === true,
          ...(spot.box ? { box: { left: dx + spot.box.left, top: dy + spot.box.top, right: dx + spot.box.right, bottom: dy + spot.box.bottom } } : {}) }])));
      const moved = new Map<string, NoteAnchor>();
      for (const spot of spots) {
        const anchor = elementAnchorsRef.current.get(spot.key);
        if (anchor && !editedRef.current.has(spot.key) && spot.moved && spot.moved !== anchor.selector) {
          moved.set(spot.key, { ...anchor, selector: spot.moved, ...(hashRef.current ? { hash: hashRef.current } : {}) });
        }
      }
      setRefits(moved.size ? moved : NO_REFITS);
    };
    const onMessage = (event: MessageEvent) => {
      if (event.source !== frame.contentWindow) return;
      const message = readBridgeMessage(event.data);
      if (!message) return;
      if (message.type === 'ready') {
        postBridge(frame, { type: 'anchors', anchors: bridgeAnchorsRef.current });
        postBridge(frame, { type: 'pick', on: pickingRef.current });
      } else if (message.type === 'spots') {
        place(message.spots);
      } else if (message.type === 'picked') {
        const view = frame.getBoundingClientRect();
        pickedRef.current(message.anchor, { x: view.left + message.x, y: view.top + message.y });
      } else if (message.type === 'escape') {
        escapeRef.current();
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [kind, frame, body]);

  useEffect(() => {
    if (kind === 'html' && frame) postBridge(frame, { type: 'anchors', anchors: bridgeAnchors });
    if (kind === 'html' && bridgeAnchors.length === 0) setPlaces(new Map());
  }, [kind, frame, frameLoads, bridgeAnchors]);
  useEffect(() => {
    if (kind === 'html' && frame) postBridge(frame, { type: 'pick', on: picking });
  }, [kind, frame, frameLoads, picking]);

  const outlined = active && edited.has(active) ? active : null;
  useEffect(() => {
    if (kind !== 'html' || !frame || !outlined) return undefined;
    postBridge(frame, { type: 'outline', key: outlined });
    return () => postBridge(frame, { type: 'outline', key: null });
  }, [kind, frame, frameLoads, bridgeAnchors, outlined]);

  useEffect(() => { if (!kind) setPlaces(null); }, [kind]);

  const reveal = useCallback((key: string) => {
    if (kind === 'html') { postBridge(frame, { type: 'reveal', key }); return; }
    if (kind === 'markdown') {
      const range = ranges?.get(key)?.range;
      const element = range?.startContainer.parentElement;
      if (element && typeof element.scrollIntoView === 'function') element.scrollIntoView({ block: 'center', behavior: 'smooth' });
      return;
    }
    const spot = pointSpots.find((candidate) => candidate.key === key);
    const scroller = scrollerOf(image, '.pv-image');
    if (spot?.anchor.kind === 'point' && image && scroller) {
      scroller.scrollTo({ top: image.offsetTop + spot.anchor.y * image.clientHeight - scroller.clientHeight / 2, behavior: 'smooth' });
    }
  }, [kind, frame, ranges, pointSpots, image]);

  return { places, reveal, refits };
}
