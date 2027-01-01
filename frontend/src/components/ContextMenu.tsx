import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AnimatePresence, useIsPresent } from 'motion/react';
import { PopoverSurface, MenuItem as MenuRow, measureSurface } from './ui/Popover';
import { useMenuConfirm } from './ui/useMenuConfirm';
import { useMenuEscape } from './ui/useMenuEscape';
import { pickMenuSide } from './ui/useAnchoredPosition';
import { PhoneContextMenu } from './ui/PhoneContextMenu';
import { usePhoneLayout } from '../hooks/usePhoneLayout';
import { contextMenuAnchor } from '../lib/touchContextMenu';
import { isImeComposing } from '../lib/ime';
import { ChevronRightIcon } from './terminal/icons';

export interface MenuItem {
  id: string;
  label: string;
  /** Optional secondary text, rendered muted after the label. */
  sublabel?: string;
  /** A house icon (or a short text mark) shown in the menu's glyph slot. */
  glyph?: React.ReactNode;
  keys?: string;
  danger?: boolean;
  disabled?: boolean;
  run: () => void;
  /**
   * Entries that open beside this row, over the menu rather than in its place:
   * on hover, a click, → or Enter. The row then runs nothing itself.
   */
  submenu?: MenuSection[];
}

export interface MenuSection {
  /** Items rendered in order; a divider line separates sections. */
  items: MenuItem[];
  /** Optional small uppercase header rendered above the items. */
  label?: string;
  /**
   * Where to render an item's glyph. Defaults to `true` — glyphs sit on the
   * right edge (state-indicator style) and the leading icon gutter is
   * dropped so labels flush-left. Pass `false` to keep classic leading
   * action icons.
   */
  trailingGlyph?: boolean;
  /**
   * When true, the section is always visible regardless of the search filter.
   * Useful for action rows like "New workspace" that should stay pinned at the
   * bottom.
   */
  pinned?: boolean;
}

export interface ContextMenuProps {
  /** Screen-space anchor (usually the MouseEvent's clientX / clientY). With
   *  `anchorBottom`, `y` is where the menu's top goes when it flips BELOW its
   *  trigger (the trigger's bottom edge + gap). */
  x: number;
  y: number;
  sections: MenuSection[];
  onClose: () => void;
  menuKind?: 'context' | 'workspace' | 'agents';
  /** Optional fixed width in px. */
  width?: number;
  /** Optional max-height in px; overflows scroll. */
  maxHeight?: number;
  /** Show a filter input at the top. */
  searchable?: boolean;
  /** Placeholder text for the search input. Defaults to "filter…". */
  searchPlaceholder?: string;
  /**
   * If set, place the menu so its bottom edge sits at this y coordinate
   * (i.e. anchor the menu ABOVE this y, useful for toolbar chips at the
   * bottom of the pane). Overrides the default below-cursor placement. When
   * there is clearly more room below, the menu flips to start at `y`; either
   * way its height is capped to that side so it never covers the trigger.
   */
  anchorBottom?: number;
  /** With `anchorBottom`: prefer below the trigger instead, flipping above
   *  when there is clearly more room there. For triggers under the composer
   *  (its tray), whose menus would otherwise cover what is being written. */
  preferBelow?: boolean;
  /** The element that opened the menu. Presses on it are not "outside" clicks,
   *  so the trigger's own click can toggle the menu closed instead of the menu
   *  closing on mousedown and reopening on click. */
  trigger?: HTMLElement | null;
  /** Extra class on the menu surface, for a caller's own row details. */
  className?: string;
  /** Plain lines under the last row: what the menu is about, not a choice. The desktop menu's only. */
  foot?: React.ReactNode;
  /** The element this menu belongs to, for the phone's lifted menu. Without
   *  one it is the `[data-context-target]` the opening press went down on. */
  anchor?: HTMLElement | null;
}

/**
 * Full text of a row whose description is clamped (agent descriptions run to a
 * paragraph). Sits beside the menu at the hovered row, flipping to the left when
 * the right side has no room. Pointer-transparent so it never steals the hover.
 */
function MenuDetailCard({ menuRef, rowTop, title, text, layer }: {
  menuRef: React.RefObject<HTMLDivElement | null>;
  rowTop: number;
  title: string;
  text: string;
  /** The menu's z-index rung; the card sits one above it. */
  layer: string;
}) {
  const cardRef = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const card = cardRef.current;
    const menu = menuRef.current;
    if (!card || !menu) return;
    const m = menu.getBoundingClientRect();
    const c = card.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let left = m.right + 6;
    if (left + c.width > vw - 8) left = m.left - 6 - c.width;
    left = Math.max(8, Math.min(left, vw - c.width - 8));
    const top = Math.max(8, Math.min(rowTop, vh - c.height - 8));
    setPlace((prev) => (prev && prev.left === left && prev.top === top ? prev : { left, top }));
  }, [menuRef, rowTop, title, text]);
  return (
    <PopoverSurface
      ref={cardRef}
      menuKind="detail"
      role="tooltip"
      left={place?.left ?? -9999}
      top={place?.top ?? 0}
      width="var(--m-width)"
      maxWidth="calc(100vw - 16px)"
      zIndex={`calc(${layer} + 1)`}
      style={{ pointerEvents: 'none', visibility: place ? 'visible' : 'hidden' }}
    >
      <div className="michi-menu-detail-title">{title}</div>
      <div className="michi-menu-detail-body">{text}</div>
    </PopoverSurface>
  );
}

const DETAIL_DELAY_MS = 250;
/** Below this many rows a touch menu is scanned, not filtered. */
const TOUCH_FILTER_MIN_ITEMS = 8;

const openKeys = new WeakMap<object, number>();
let openKeySeq = 0;
/**
 * The AnimatePresence key for one opening of a menu, from the anchor object
 * its opener creates each time. A menu reopened during its fade-out then
 * mounts afresh (focus, search, page) beside the fading one instead of
 * reviving it with what it last showed.
 */
export function menuOpenKey(anchor: object): number {
  let key = openKeys.get(anchor);
  if (key === undefined) {
    key = ++openKeySeq;
    openKeys.set(anchor, key);
  }
  return key;
}

/**
 * AnimatePresence for the menu of one row in a long list: mounted the first
 * time the menu opens and kept for its fade-outs, so rows that never open one
 * carry none of its hooks and effects.
 */
export function MenuPresence({ children }: { children: React.ReactNode }) {
  const [used, setUsed] = useState(false);
  if (!used && children) setUsed(true);
  return used ? <AnimatePresence>{children}</AnimatePresence> : null;
}

/**
 * Shell-neutral right-click menu. On a phone, a menu that belongs to a
 * `[data-context-target]` element (opened by a long press or the row's ⋯)
 * lifts that element and opens beside it (PhoneContextMenu). Anywhere else
 * it is the desktop menu below.
 */
export default function ContextMenu(props: ContextMenuProps) {
  const phone = usePhoneLayout();
  // Decided once per opening: a menu does not change kind while it is up.
  const [anchor] = useState<HTMLElement | null>(() => {
    const kind = props.menuKind ?? 'context';
    if (!phone || kind !== 'context' || props.anchorBottom !== undefined || props.searchable) return null;
    return props.anchor ?? contextMenuAnchor(props.x, props.y);
  });
  if (anchor) {
    return <PhoneContextMenu anchor={anchor} x={props.x} y={props.y} sections={inlineSubmenus(props.sections)} onClose={props.onClose} />;
  }
  return <DesktopContextMenu {...props} />;
}

/**
 * A phone's menu has no room beside it: a submenu's entries follow in place
 * of the row that opened it, under that row's name.
 */
function inlineSubmenus(sections: MenuSection[]): MenuSection[] {
  if (!sections.some((section) => section.items.some((item) => item.submenu))) return sections;
  const out: MenuSection[] = [];
  for (const section of sections) {
    let current: MenuSection = { ...section, items: [] };
    out.push(current);
    for (const item of section.items) {
      if (!item.submenu) { current.items.push(item); continue; }
      inlineSubmenus(item.submenu).forEach((inner, index) => out.push(index === 0 && !inner.label ? { ...inner, label: item.label } : inner));
      current = { ...section, label: undefined, items: [] };
      out.push(current);
    }
  }
  return out.filter((section) => section.items.length > 0);
}

/** One open submenu: which row of the panel before it opened it, and whether its first row takes focus (a key opened it). */
interface SubStep { id: string; row: HTMLElement; focus: boolean }
type Point = { x: number; y: number };

/** The sections the panel at `level` shows: the menu's own at 0, then each open submenu's in turn. */
function sectionsAt(sections: MenuSection[], path: readonly SubStep[], level: number): MenuSection[] | null {
  let current = sections;
  for (let index = 0; index < level; index++) {
    const step = path[index];
    const item = step && current.flatMap((section) => section.items).find((candidate) => candidate.id === step.id);
    if (!item?.submenu) return null;
    current = item.submenu;
  }
  return current;
}

/** An entry anywhere in the menu, inside its submenus too. */
function findItem(sections: readonly MenuSection[], id: string): MenuItem | undefined {
  for (const section of sections) {
    for (const item of section.items) {
      if (item.id === id) return item;
      const inner = item.submenu && findItem(item.submenu, id);
      if (inner) return inner;
    }
  }
  return undefined;
}

function insidePolygon(point: Point, polygon: readonly Point[]): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i];
    const b = polygon[j];
    if ((a.y > point.y) !== (b.y > point.y) && point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/** A hovered row opens its submenu after this long, so a pointer crossing it on the way elsewhere opens nothing. */
const SUBMENU_OPEN_MS = 100;
/**
 * How long the pointer may travel from a row toward its open submenu over
 * other rows before they take the hover back (Radix's pointer grace, Amazon's
 * menu-aim): the diagonal to the submenu does not close it on the way.
 */
const SUBMENU_GRACE_MS = 300;
/** How far a submenu tucks over the menu it opens from, as macOS's do. */
const SUBMENU_OVERLAP = 4;
const SUBMENU_EDGE = 8;

/**
 * A submenu beside the row that opened it, its first row level with that row,
 * flipping to the other side when this one has no room. It registers itself
 * while present, so a fading one is no longer the menu's.
 */
function SubmenuPanel({ level, label, trigger, parent, className, layer, autoFocus, register, children }: {
  level: number;
  label: string;
  trigger: HTMLElement;
  /** The panel at a level: 0 the menu, then each submenu. */
  parent: (level: number) => HTMLElement | null;
  className?: string;
  layer: string;
  autoFocus: boolean;
  register(level: number, node: HTMLDivElement | null, previous?: HTMLDivElement): void;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const present = useIsPresent();
  const [place, setPlace] = useState<{ left?: number; right?: number; top: number } | null>(null);
  const [focusFirst] = useState(autoFocus);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node || !present) return;
    register(level, node);
    return () => register(level, null, node);
  }, [present, level, register]);
  useLayoutEffect(() => {
    const node = ref.current;
    const from = parent(level - 1);
    if (!node || !from) return;
    const { box, width, height, scaleY } = measureSurface(node);
    const menu = from.getBoundingClientRect();
    const row = trigger.getBoundingClientRect();
    const first = node.querySelector('[role="menuitem"]');
    const inset = first ? (first.getBoundingClientRect().top - box.top) / scaleY : 0;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const top = Math.max(SUBMENU_EDGE, Math.min(row.top - inset, vh - SUBMENU_EDGE - height));
    const fitsRight = menu.right - SUBMENU_OVERLAP + width <= vw - SUBMENU_EDGE;
    const fitsLeft = menu.left + SUBMENU_OVERLAP - width >= SUBMENU_EDGE;
    const next = fitsRight || !fitsLeft
      ? { left: Math.max(SUBMENU_EDGE, Math.min(menu.right - SUBMENU_OVERLAP, vw - SUBMENU_EDGE - width)), top }
      : { right: vw - (menu.left + SUBMENU_OVERLAP), top };
    setPlace((prev) => (prev && prev.left === next.left && prev.right === next.right && prev.top === next.top ? prev : next));
  }, [parent, trigger, level]);
  useLayoutEffect(() => {
    if (place && focusFirst && present) enabledRows(ref.current)[0]?.focus({ preventScroll: true });
    // Once, when it is first placed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [place !== null]);
  return (
    <PopoverSurface
      ref={ref}
      menuKind="context"
      className={className}
      role="menu"
      aria-label={label}
      left={place ? place.left : -9999}
      right={place?.right}
      top={place?.top ?? 0}
      width="max-content"
      minWidth={200}
      maxWidth="min(320px, calc(100vw - 16px))"
      maxHeight="calc(100dvh - 16px)"
      zIndex={`calc(${layer} + ${level})`}
      onContextMenu={(e) => e.preventDefault()}
      style={{ display: 'flex', flexDirection: 'column', overflow: 'hidden', userSelect: 'none' }}
    >
      {children}
    </PopoverSurface>
  );
}

/**
 * A menu's height without a cap: its chrome (filter, padding) plus its list
 * up to the list's own max height. A filterable list counts at that height,
 * as the model picker's does, so typing cannot move the menu.
 */
function wantedHeight(surface: HTMLElement, box: DOMRect, filterable: boolean): number {
  const list = surface.querySelector<HTMLElement>('.michi-menu-list');
  if (!list) return box.height;
  const chrome = box.height - list.getBoundingClientRect().height;
  const listCap = parseFloat(getComputedStyle(list).maxHeight);
  if (!Number.isFinite(listCap)) return chrome + list.scrollHeight;
  return chrome + (filterable ? listCap : Math.min(listCap, list.scrollHeight));
}

/** The rows ↑/↓/Home/End move focus between: the enabled ones, in order. */
function enabledRows(menu: HTMLElement | null): HTMLElement[] {
  return Array.from(menu?.querySelectorAll<HTMLElement>('[role="menuitem"]:not([aria-disabled="true"])') ?? []);
}

/**
 * The desktop right-click menu. Positions itself at the cursor, flips
 * when it would overflow the viewport, closes on any outside click or
 * Escape. A row with a submenu opens it beside the menu (SubmenuPanel):
 * after a beat under the pointer, which may then cross other rows on its
 * way there, or on a click, → or Enter; ← and Esc go back a level. Visual shell (bg/border/radius/shadow) comes from
 * PopoverSurface; rows render through the shared MenuRow so hover and
 * danger/disabled states stay consistent with every other popover in
 * the app.
 */
function DesktopContextMenu({
  x,
  y,
  sections,
  onClose,
  menuKind = 'context',
  width,
  maxHeight,
  searchable,
  searchPlaceholder,
  anchorBottom,
  preferBelow = false,
  trigger,
  className,
  foot,
}: ContextMenuProps) {
  const ref = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  // Inside the caller's <AnimatePresence> a closed menu fades out for a moment
  // (PopoverSurface); meanwhile it takes no clicks, keys or confirmations.
  const present = useIsPresent();
  // On a touch screen a focused field raises the keyboard over the list (and
  // iOS zooms into it), so a short list shows no filter and none takes focus.
  const [touch] = useState(() => typeof window !== 'undefined' && !!window.matchMedia?.('(hover: none) and (pointer: coarse)').matches);
  const itemCount = sections.reduce((count, section) => count + (section.pinned ? 0 : section.items.length), 0);
  const showSearch = !!searchable && !(touch && itemCount <= TOUCH_FILTER_MIN_ITEMS);
  // cap: max height when anchored to a toolbar trigger (space on the chosen side).
  const [pos, setPos] = useState<{ x: number; y: number; cap?: number }>({ x, y });
  // Hovered (or arrow-selected) row whose clamped description is shown in full.
  const [detail, setDetail] = useState<{ id: string; rowTop: number } | null>(null);
  const detailTimer = useRef<number | undefined>(undefined);
  const detailShownRef = useRef(false);
  detailShownRef.current = detail !== null;
  const [filter, setFilter] = useState('');
  // Keyboard-navigable active index for searchable menus (-1 = nothing highlighted).
  const [activeIdx, setActiveIdx] = useState(-1);
  const { blinkingId, confirm, cancel } = useMenuConfirm();
  // A choice blinking in a submenu keeps it open under a pointer that moves on.
  const blinkingRef = useRef(blinkingId);
  blinkingRef.current = blinkingId;

  // The open submenus, outermost first; each panel registers while present.
  const [subPath, setSubPathState] = useState<SubStep[]>([]);
  const subPathRef = useRef<SubStep[]>([]);
  const setSubPath = useCallback((next: SubStep[]) => { subPathRef.current = next; setSubPathState(next); }, []);
  const subPanels = useRef<Array<HTMLDivElement | null>>([]);
  const registerPanel = useCallback((level: number, node: HTMLDivElement | null, previous?: HTMLDivElement) => {
    if (node || subPanels.current[level - 1] === previous) subPanels.current[level - 1] = node;
  }, []);
  const panelAt = useCallback((level: number) => (level === 0 ? ref.current : subPanels.current[level - 1] ?? null), []);
  const openTimer = useRef<{ id: string; timer: number } | null>(null);
  const grace = useRef<{ level: number; area: Point[]; timer: number } | null>(null);
  const pointer = useRef<Point | null>(null);

  // --- Stable refs for values used inside the dismiss effect ---
  // React 18 flushes discrete-event state updates synchronously, which means
  // a parent re-render during a mousedown can cause useEffect cleanup to run
  // *while the native event is still bubbling*. If `onClose` or `sections`
  // sit in the dependency array the cleanup removes the document listener and
  // the rAF-delayed re-registration leaves a 1-frame gap where outside clicks
  // are silently dropped. Refs let the listener always call the latest
  // callback without re-cycling the effect.
  const onCloseRef = useRef(onClose);
  useLayoutEffect(() => { onCloseRef.current = onClose; }, [onClose]);
  const triggerRef = useRef(trigger);
  useLayoutEffect(() => { triggerRef.current = trigger; }, [trigger]);
  const sectionsRef = useRef(sections);
  useLayoutEffect(() => { sectionsRef.current = sections; }, [sections]);
  const dismiss = useCallback(() => {
    cancel();
    onCloseRef.current();
  }, [cancel]);
  // Esc, Tab and a choice hand focus back before the menu closes, as
  // ActionMenu does: to the trigger, else to what held focus as it opened
  // (most callers pass no trigger).
  const openerRef = useRef<Element | null | undefined>(undefined);
  const returnFocus = useCallback(() => {
    const opener = openerRef.current;
    const target = triggerRef.current ?? (opener instanceof HTMLElement ? opener : null);
    if (target?.isConnected && target !== document.body) target.focus({ preventScroll: true });
  }, []);
  const closeReturningFocus = useCallback(() => {
    returnFocus();
    dismiss();
  }, [returnFocus, dismiss]);

  // Fire an item's action after a short macOS-style confirm blink, then close.
  // Guards against double-fire (ignores clicks while a blink is already in
  // flight) and honors prefers-reduced-motion by running immediately.
  const fireWithBlink = useCallback(
    (item: MenuItem, level = 0) => {
      if (item.disabled) return;
      confirm(item.id, () => {
        const current = sectionsAt(sectionsRef.current, subPathRef.current, level)?.flatMap((section) => section.items)
          .find((candidate) => candidate.id === item.id) ?? findItem(sectionsRef.current, item.id);
        if (!current || current.disabled || current.submenu) return;
        // First, so what the action opens or focuses starts from there.
        returnFocus();
        current.run();
        onCloseRef.current();
      });
    },
    [confirm, returnFocus],
  );

  const cancelOpen = useCallback(() => {
    if (openTimer.current) window.clearTimeout(openTimer.current.timer);
    openTimer.current = null;
  }, []);
  const clearGrace = useCallback(() => {
    if (grace.current) window.clearTimeout(grace.current.timer);
    grace.current = null;
  }, []);
  /** Keeps the panels up to `level` (0: the menu alone) and closes those past it. */
  const closeSubs = useCallback((level: number) => {
    cancelOpen();
    if (subPathRef.current.length > level) setSubPath(subPathRef.current.slice(0, level));
  }, [cancelOpen, setSubPath]);
  const openSub = useCallback((level: number, id: string, row: HTMLElement, focus: boolean) => {
    cancelOpen();
    clearGrace();
    const path = subPathRef.current;
    if (path[level]?.id === id) {
      if (path.length > level + 1) setSubPath(path.slice(0, level + 1));
      if (focus) enabledRows(subPanels.current[level] ?? null)[0]?.focus({ preventScroll: true });
      return;
    }
    setSubPath([...path.slice(0, level), { id, row, focus }]);
  }, [cancelOpen, clearGrace, setSubPath]);
  /**
   * The pointer is over a row of the panel at `level`: a row with a submenu
   * opens it after a beat (the one open at that level closes at once); any
   * other row closes what is open past its panel.
   */
  const hoverRow = useCallback((level: number, item: MenuItem, row: HTMLElement) => {
    if (blinkingRef.current) return;
    const path = subPathRef.current;
    if (!item.submenu || item.disabled) { closeSubs(level); return; }
    if (path[level]?.id === item.id) { closeSubs(level + 1); return; }
    if (path.length > level) setSubPath(path.slice(0, level));
    if (openTimer.current?.id === item.id) return;
    cancelOpen();
    openTimer.current = { id: item.id, timer: window.setTimeout(() => { openTimer.current = null; openSub(level, item.id, row, false); }, SUBMENU_OPEN_MS) };
  }, [cancelOpen, closeSubs, openSub, setSubPath]);
  /** The row under the pointer once its grace ends, as if it had just moved there. */
  const hoverUnderPointer = useCallback(() => {
    const at = pointer.current;
    const row = at ? document.elementFromPoint?.(at.x, at.y)?.closest<HTMLElement>('[data-menu-item]') : null;
    if (!row) return;
    const panels = [ref.current, ...subPanels.current.slice(0, subPathRef.current.length)];
    const level = panels.findIndex((panel) => panel?.contains(row));
    const item = level < 0 ? undefined : sectionsAt(sectionsRef.current, subPathRef.current, level)
      ?.flatMap((section) => section.items).find((candidate) => candidate.id === row.dataset.menuItem);
    if (item) hoverRow(level, item, row);
  }, [hoverRow]);
  /** The pointer left a row whose submenu is open: the way to that submenu is its grace area for a moment. */
  const startGrace = useCallback((level: number, from: Point) => {
    const panel = subPanels.current[level];
    if (!panel) return;
    clearGrace();
    const box = panel.getBoundingClientRect();
    const right = box.left + box.width / 2 > from.x;
    const near = right ? box.left : box.right;
    const far = right ? box.right : box.left;
    const area = [{ x: from.x + (right ? -5 : 5), y: from.y }, { x: near, y: box.top }, { x: far, y: box.top }, { x: far, y: box.bottom }, { x: near, y: box.bottom }];
    grace.current = { level, area, timer: window.setTimeout(() => { grace.current = null; hoverUnderPointer(); }, SUBMENU_GRACE_MS) };
  }, [clearGrace, hoverUnderPointer]);
  useEffect(() => () => { cancelOpen(); clearGrace(); }, [cancelOpen, clearGrace]);

  /** What a row does under a pointer: in a submenu's grace area, nothing; else it takes the hover. */
  const rowPointer = (level: number, item: MenuItem) => ({
    onPointerMove: (e: React.PointerEvent<HTMLLIElement>) => {
      if (e.pointerType === 'touch' || !present) return;
      const at = { x: e.clientX, y: e.clientY };
      pointer.current = at;
      const aim = grace.current;
      if (aim && aim.level < level) clearGrace();
      else if (aim && aim.level === level) {
        if (insidePolygon(at, aim.area)) return;
        clearGrace();
      }
      hoverRow(level, item, e.currentTarget);
    },
    onPointerLeave: (e: React.PointerEvent<HTMLLIElement>) => {
      if (e.pointerType === 'touch' || !present) return;
      if (openTimer.current?.id === item.id) cancelOpen();
      if (item.submenu && subPathRef.current[level]?.id === item.id) startGrace(level, { x: e.clientX, y: e.clientY });
    },
  });

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const reposition = () => {
      const rect = el.getBoundingClientRect();
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      let nx = x;
      if (nx + rect.width > vw - 8) nx = Math.max(8, vw - rect.width - 8);
      nx = Math.max(8, nx);
      let ny = y;
      let cap: number | undefined;
      if (anchorBottom !== undefined) {
        // Toolbar trigger: the model picker's side rule, for the height the
        // menu wants rather than its capped box, so the cap cannot flip it.
        // The cap makes a long list scroll instead of sliding over the trigger.
        const aboveSpace = Math.min(anchorBottom, vh) - 8;
        const belowSpace = vh - 8 - y;
        const above = pickMenuSide({ aboveSpace, belowSpace, wanted: wantedHeight(el, rect, showSearch), preferBelow }) === 'above';
        cap = Math.max(80, Math.min(above ? aboveSpace : belowSpace, vh - 16));
        const height = Math.min(rect.height, cap);
        ny = above ? anchorBottom - height : y;
        // Anchors are captured at open; if the viewport shrinks while the menu
        // is up they go stale, so still keep the whole menu on screen.
        ny = Math.max(8, Math.min(ny, vh - 8 - height));
      } else {
        if (ny + rect.height > vh - 8) ny = Math.max(8, vh - rect.height - 8);
        if (ny < 8) ny = 8;
      }
      setPos((prev) => (prev.x !== nx || prev.y !== ny || prev.cap !== cap ? { x: nx, y: ny, cap } : prev));
    };
    reposition();
    // Watch for content-driven height changes (e.g. async sections that
    // grow from a "Loading…" placeholder to the real list) so the menu
    // re-anchors to the chip instead of staying pinned to the original
    // small-content position.
    const ro = new ResizeObserver(reposition);
    ro.observe(el);
    window.addEventListener('resize', reposition);
    return () => { ro.disconnect(); window.removeEventListener('resize', reposition); };
  }, [x, y, anchorBottom, preferBelow, showSearch]);

  // A blink still running when the menu closes another way never fires.
  useEffect(() => {
    if (!present) cancel();
  }, [present, cancel]);

  useEffect(() => {
    if (!present) return;
    const onDocDown = (e: MouseEvent) => {
      if (!ref.current) return;
      if (e.target instanceof Node && ref.current.contains(e.target)) return;
      if (e.target instanceof Node && subPanels.current.some((panel) => panel?.contains(e.target as Node))) return;
      if (e.target instanceof Node && triggerRef.current?.contains(e.target)) return;
      dismiss();
    };
    // The rows take DOM focus (roving focus): ↑/↓/Home/End move it, Enter or
    // Space chooses the focused row, and Tab closes the menu. With the filter
    // shown, only Tab: the filter keeps the rest and its own highlight.
    const navigate = (e: KeyboardEvent): boolean => {
      if (e.key === 'Tab') {
        e.preventDefault();
        closeReturningFocus();
        return true;
      }
      if (showSearch) return false;
      // The keys move in the panel that holds focus, else the innermost open one.
      const path = subPathRef.current;
      const panels = [ref.current, ...subPanels.current.slice(0, path.length)];
      const held = panels.findIndex((panel) => panel?.contains(document.activeElement));
      const level = held >= 0 ? held : panels.length - 1;
      const rows = enabledRows(panels[level] ?? null);
      const at = rows.indexOf(document.activeElement as HTMLElement);
      const focused = at >= 0 ? rows[at] : null;
      const plain = !e.metaKey && !e.ctrlKey && !e.altKey;
      const item = focused && sectionsAt(sectionsRef.current, path, level)?.flatMap((section) => section.items)
        .find((candidate) => candidate.id === focused.dataset.menuItem);
      // A row's submenu opens on →, Enter or Space with its first row focused; ← goes back to that row.
      if (focused && item?.submenu && plain && (e.key === 'ArrowRight' || e.key === 'Enter' || e.key === ' ')) {
        e.preventDefault();
        openSub(level, item.id, focused, true);
        return true;
      }
      if (e.key === 'ArrowLeft' && level > 0 && plain) {
        e.preventDefault();
        const step = path[level - 1];
        closeSubs(level - 1);
        step.row.focus({ preventScroll: true });
        return true;
      }
      if (e.key === 'Enter' || e.key === ' ') {
        if (at < 0 || e.metaKey || e.ctrlKey || e.altKey) return false;
        e.preventDefault();
        rows[at].click();
        return true;
      }
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Home' && e.key !== 'End') return false;
      e.preventDefault();
      const down = e.key === 'ArrowDown';
      const next = e.key === 'Home' ? 0 : e.key === 'End' ? rows.length - 1
        : at < 0 ? (down ? 0 : rows.length - 1)
        : (at + (down ? 1 : -1) + rows.length) % rows.length;
      rows[next]?.focus({ preventScroll: true });
      rows[next]?.scrollIntoView?.({ block: 'nearest' });
      return true;
    };
    const onKey = (e: KeyboardEvent) => {
      // A key whose default is already taken (the one that opened the menu)
      // or that ends an IME composition is not the menu's.
      if (!e.defaultPrevented && !isImeComposing(e) && navigate(e)) return;
      // Single-letter accelerators (e.g. R/E/D/A). Skip while the filter input
      // owns the keystroke, and ignore when modifier keys are held so we don't
      // intercept browser shortcuts like ⌘R.
      if (showSearch) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key.length !== 1) return;
      const k = e.key.toUpperCase();
      // A letter belongs to the panel that holds focus.
      const path = subPathRef.current;
      const held = [ref.current, ...subPanels.current.slice(0, path.length)].findIndex((panel) => panel?.contains(document.activeElement));
      const level = Math.max(0, held);
      for (const section of sectionsAt(sectionsRef.current, path, level) ?? []) {
        for (const item of section.items) {
          if (item.disabled || !item.keys || item.submenu) continue;
          if (item.keys.toUpperCase() === k) {
            e.preventDefault();
            fireWithBlink(item, level);
            return;
          }
        }
      }
    };
    // mousedown (not click) so clicks on other right-clickable elements can
    // open a fresh menu in the same gesture.
    // Delay registration by one frame so the mousedown that triggered the
    // menu open doesn't immediately close it via event delegation.
    const raf = requestAnimationFrame(() => {
      document.addEventListener('mousedown', onDocDown);
    });
    window.addEventListener('keydown', onKey);
    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener('mousedown', onDocDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [present, showSearch, fireWithBlink, dismiss, closeReturningFocus, openSub, closeSubs]);
  // Esc closes the innermost submenu first, back on the row that opened it (WAI-ARIA menu pattern).
  const escape = useCallback(() => {
    const path = subPathRef.current;
    if (path.length === 0) { closeReturningFocus(); return; }
    clearGrace();
    closeSubs(path.length - 1);
    path[path.length - 1].row.focus({ preventScroll: true });
  }, [closeReturningFocus, clearGrace, closeSubs]);
  useMenuEscape(present, escape);

  /** A click chooses a row, or opens its submenu (focused when a key clicked it). */
  const choose = (item: MenuItem, level: number, e: React.MouseEvent<HTMLLIElement>) => {
    if (item.submenu) openSub(level, item.id, e.currentTarget, e.detail === 0);
    else fireWithBlink(item, level);
  };

  const hideDetail = useCallback(() => {
    window.clearTimeout(detailTimer.current);
    setDetail(null);
  }, []);

  // Show the full description for a row whose sublabel is clamped. The first
  // card waits a beat so crossing the list doesn't flash cards; once one is up,
  // moving to another row swaps it immediately, like native tooltips.
  const showDetailFor = useCallback((id: string, row: HTMLElement) => {
    window.clearTimeout(detailTimer.current);
    const sub = row.querySelector<HTMLElement>('.michi-menu-sublabel');
    if (!sub || sub.scrollHeight <= sub.clientHeight + 1) {
      setDetail(null);
      return;
    }
    const next = { id, rowTop: row.getBoundingClientRect().top };
    if (detailShownRef.current) setDetail(next);
    else detailTimer.current = window.setTimeout(() => setDetail(next), DETAIL_DELAY_MS);
  }, []);

  useEffect(() => () => window.clearTimeout(detailTimer.current), []);

  useLayoutEffect(() => {
    ref.current?.querySelector('[data-active="true"]')?.scrollIntoView?.({ block: 'nearest' });
  }, [activeIdx]);

  // On opening, note what held focus, then focus the first enabled row
  // unless the filter takes focus. StrictMode replays the effect, so the
  // opener is the one its first pass saw, not that row.
  useLayoutEffect(() => {
    if (openerRef.current === undefined) openerRef.current = document.activeElement;
    if (!showSearch) enabledRows(ref.current)[0]?.focus({ preventScroll: true });
    // Only when the menu opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (showSearch && !touch) searchRef.current?.focus();
  }, [showSearch, touch]);

  // Reset active index when the filter changes so Enter always fires the
  // top match. Start at 0 (first item highlighted) once the user types.
  useEffect(() => {
    setActiveIdx(filter ? 0 : -1);
    hideDetail();
  }, [filter, hideDetail]);

  const q = filter.toLowerCase();
  const filtered: MenuSection[] = q
    ? sections.map((s) => {
        if (s.pinned) return s;
        const matched = s.items.filter(
          (it) => it.label.toLowerCase().includes(q) || it.sublabel?.toLowerCase().includes(q),
        );
        const prefix: MenuItem[] = [];
        const rest: MenuItem[] = [];
        for (const it of matched) {
          if (it.label.toLowerCase().startsWith(q)) prefix.push(it);
          else rest.push(it);
        }
        return { ...s, items: [...prefix, ...rest] };
      })
    : sections;

  // Flat list of enabled items from non-pinned sections for keyboard navigation.
  const flatItems = filtered
    .filter((s) => !s.pinned)
    .flatMap((s) => s.items.filter((it) => !it.disabled));
  // A filter that empties every section says so, instead of leaving only the dividers.
  const listed = filtered.filter((s) => !s.pinned);
  const noMatch = q !== '' && listed.length > 0 && listed.every((s) => s.items.length === 0);

  // Handle arrow/enter in the search input for keyboard navigation.
  const onSearchKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (isImeComposing(e)) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        cancel();
        const next = e.key === 'ArrowDown'
          ? Math.min(flatItems.length - 1, activeIdx + 1)
          : Math.max(0, activeIdx - 1);
        setActiveIdx(next);
        // Keyboard selection previews the full description too, once the
        // newly active row has rendered.
        const item = flatItems[next];
        requestAnimationFrame(() => {
          const row = ref.current?.querySelector<HTMLElement>('[data-active="true"]');
          if (item?.sublabel && row) showDetailFor(item.id, row);
          else hideDetail();
        });
        return;
      }
      if (e.key === 'Enter') {
        e.preventDefault();
        const item = flatItems[activeIdx];
        if (item?.submenu) {
          const row = ref.current?.querySelector<HTMLElement>('[data-active="true"]');
          if (row) openSub(0, item.id, row, true);
        } else if (item) fireWithBlink(item);
        return;
      }
    },
    [flatItems, activeIdx, fireWithBlink, openSub, cancel, showDetailFor, hideDetail],
  );

  const detailItem = detail
    ? filtered.flatMap((s) => s.items).find((it) => it.id === detail.id)
    : undefined;
  // Right-click menus sit above every other popover (eg the Contexts popover
  // hosts one internally); the button-opened pickers sit on the popover rung.
  const layer = menuKind === 'context' ? 'var(--z-context-menu)' : 'var(--z-popover)';

  const rowBody = (item: MenuItem, trailing: boolean) => (
    <>
      {!trailing && item.glyph && (
        <span className="michi-menu-glyph" aria-hidden="true">
          {item.glyph}
        </span>
      )}
      <span className="michi-menu-label">
        <span>{item.label}</span>
        {item.sublabel && (
          <span className="michi-menu-caption michi-menu-sublabel">
            {item.sublabel}
          </span>
        )}
      </span>
      {item.keys && !item.submenu && (
        <span className="michi-menu-keys">
          {item.keys}
        </span>
      )}
      {trailing && item.glyph && (
        <span className="michi-menu-glyph" aria-hidden="true">
          {item.glyph}
        </span>
      )}
      {item.submenu && (
        <span className="michi-menu-chevron" aria-hidden="true">
          <ChevronRightIcon size="sm" />
        </span>
      )}
    </>
  );
  const rowProps = (item: MenuItem, level: number) => ({
    role: 'menuitem',
    tabIndex: -1,
    'data-menu-item': item.id,
    danger: item.danger,
    disabled: item.disabled,
    className: blinkingId === item.id ? 'ui-menu-blink' : undefined,
    onClick: (e: React.MouseEvent<HTMLLIElement>) => choose(item, level, e),
    ...(item.submenu ? { 'aria-haspopup': 'menu' as const, 'aria-expanded': subPath[level]?.id === item.id } : {}),
    ...rowPointer(level, item),
  });

  // Each open submenu, from what the menu shows now: one whose row went goes too.
  const openPanels: Array<{ level: number; step: SubStep; item: MenuItem }> = [];
  for (const step of subPath) {
    const shown = sectionsAt(sections, subPath, openPanels.length);
    const item = shown?.flatMap((section) => section.items).find((candidate) => candidate.id === step.id);
    if (!item?.submenu || !step.row.isConnected) break;
    openPanels.push({ level: openPanels.length + 1, step, item });
  }

  return (
    <>
    <PopoverSurface
      ref={ref}
      menuKind={menuKind}
      className={className}
      role="menu"
      aria-label={menuKind === 'workspace' ? 'Workspaces' : menuKind === 'agents' ? 'Agents' : 'Actions'}
      left={pos.x}
      top={pos.y}
      width={width ?? 'var(--m-width)'}
      maxWidth="calc(100vw - 16px)"
      maxHeight={pos.cap ?? 'calc(100dvh - 16px)'}
      zIndex={layer}
      onContextMenu={(e) => e.preventDefault()}
      style={{ display: 'flex', flexDirection: 'column', overflow: 'hidden', userSelect: 'none' }}
    >
      {showSearch && (
        <div className="michi-menu-search">
          <input
            ref={searchRef}
            value={filter}
            onChange={(e) => { cancel(); setFilter(e.target.value); }}
            onKeyDown={onSearchKeyDown}
            placeholder={searchPlaceholder ?? 'filter…'}
            aria-label={searchPlaceholder ?? 'Filter options'}
          />
        </div>
      )}
      <ul
        className="michi-menu-list"
        role="none"
        style={{ maxHeight: maxHeight ?? 'var(--m-maxHeight)' }}
        onMouseLeave={hideDetail}
        onScroll={hideDetail}
      >
        {noMatch && <li className="palette-empty" role="status">No matches for “{filter.trim()}”</li>}
        {!noMatch && (() => {
          let flatIdx = 0;
          return filtered
            .filter((s) => !s.pinned)
            .map((section, si) => {
              // Default: glyphs render on the right (state-indicator style). A
              // section can opt back into leading icons with trailingGlyph: false.
              const trailing = section.trailingGlyph !== false;
              return (
                <React.Fragment key={si}>
                  {si > 0 && (
                    <li
                      aria-hidden="true"
                      className="michi-menu-divider"
                    />
                  )}
                  {section.label && (
                    <li
                      aria-hidden="true"
                      className="michi-menu-section"
                    >
                      {section.label}
                    </li>
                  )}
                  {section.items.map((item) => {
                    // Only enabled items participate in keyboard navigation.
                    const myFlatIdx = item.disabled ? -1 : flatIdx++;
                    const isActive = showSearch && myFlatIdx >= 0 && myFlatIdx === activeIdx;
                    return (
                      <MenuRow
                        key={item.id}
                        {...rowProps(item, 0)}
                        active={isActive}
                        onMouseEnter={(e) => {
                          if (showSearch && myFlatIdx >= 0) setActiveIdx(myFlatIdx);
                          if (item.sublabel) showDetailFor(item.id, e.currentTarget);
                          else hideDetail();
                        }}
                      >
                        {rowBody(item, trailing)}
                      </MenuRow>
                    );
                  })}
                </React.Fragment>
              );
            });
        })()}
      </ul>
      {filtered.some((s) => s.pinned) && (
        <ul className="michi-menu-list michi-menu-pinned" role="none">
          {filtered
            .filter((s) => s.pinned)
            .map((section, si) => {
              const trailing = section.trailingGlyph !== false;
              return (
                <React.Fragment key={`pinned-${si}`}>
                  {section.label && (
                    <li
                      aria-hidden="true"
                      className="michi-menu-section"
                    >
                      {section.label}
                    </li>
                  )}
                  {section.items.map((item) => (
                    <MenuRow key={item.id} {...rowProps(item, 0)}>
                      {rowBody(item, trailing)}
                    </MenuRow>
                  ))}
                </React.Fragment>
              );
            })}
        </ul>
      )}
      {foot && <div className="michi-menu-foot" role="none">{foot}</div>}
    </PopoverSurface>
    <AnimatePresence>
      {present && openPanels.map(({ level, step, item }) => (
        <SubmenuPanel
          key={`${level}:${item.id}`}
          level={level}
          label={item.label}
          trigger={step.row}
          parent={panelAt}
          className={className}
          layer={layer}
          autoFocus={step.focus}
          register={registerPanel}
        >
          <ul className="michi-menu-list" role="none">
            {item.submenu!.map((section, si) => {
              const trailing = section.trailingGlyph !== false;
              return (
                <React.Fragment key={si}>
                  {si > 0 && <li aria-hidden="true" className="michi-menu-divider" />}
                  {section.label && <li aria-hidden="true" className="michi-menu-section">{section.label}</li>}
                  {section.items.map((inner) => (
                    <MenuRow key={inner.id} {...rowProps(inner, level)} onMouseEnter={hideDetail}>
                      {rowBody(inner, trailing)}
                    </MenuRow>
                  ))}
                </React.Fragment>
              );
            })}
          </ul>
        </SubmenuPanel>
      ))}
    </AnimatePresence>
    {present && detail && detailItem?.sublabel && (
      <MenuDetailCard
        menuRef={ref}
        rowTop={detail.rowTop}
        title={detailItem.label}
        text={detailItem.sublabel}
        layer={layer}
      />
    )}
    </>
  );
}
