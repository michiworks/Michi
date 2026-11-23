/**
 * Sidebar row-style modes — the "direction B" experiments, switchable at
 * runtime from Settings → Appearance → Sidebar row style.
 *
 * `classic` is the historical look and MUST stay byte-identical in behaviour:
 * every call site keeps its original literals on that path and only branches
 * into the computed geometry below for the three B modes. That way the default
 * install is untouched and switching back is a real escape hatch.
 *
 * The three B modes differ ONLY in corner radius and fill width. Every text
 * spine is identical across them (12 / 24 / 36 before workspace icon offset),
 * which is the whole point —
 * when you flip between them in the app you're judging the corners, not an
 * accidental alignment change. `rowGeom` is the single source of that math;
 * all three modes share the same geometry below.
 */

/** Card-mode row fills. Deliberately NOT the solid `--term-alt` /
 *  `--term-select-f` tokens: the sidebar is translucent (CSS glass, or the
 *  native macOS vibrancy material under Electron), and painting a light colour
 *  on top of it is ADDITIVE — the row ends up more opaque than its neighbours
 *  and visibly loses the frost. These resolve to low-alpha foreground overlays
 *  that tint what shows through instead; see the `--sb-card-*` block in
 *  index.css, which also dials them down under native vibrancy.
 *  Shared so every sidebar row (threads, branches, Michi's rows) paints alike. */
export const CARD_FILL = 'var(--sb-card-fill)';
export const CARD_FILL_SELECT = 'var(--sb-card-fill-select)';

export type SidebarRowStyle =
  | 'classic'
  | 'rounded-inset'
  | 'square-inset'
  | 'square-full';

export const SIDEBAR_ROW_STYLES: readonly SidebarRowStyle[] = [
  'classic',
  'rounded-inset',
  'square-inset',
  'square-full',
];

/** The Settings radio's choices, in the words a person reads. */
export const SIDEBAR_ROW_STYLE_OPTIONS: ReadonlyArray<{ value: SidebarRowStyle; label: string; description: string }> = [
  { value: 'classic', label: 'Classic', description: 'Full-width rows with an accent bar on the left.' },
  { value: 'rounded-inset', label: 'Rounded cards', description: 'Inset cards, rounded by Corner radius.' },
  { value: 'square-inset', label: 'Square cards', description: 'Inset cards with square corners.' },
  { value: 'square-full', label: 'Full width', description: 'Full-width rows with square corners, no inset.' },
];

export interface RowGeom {
  style: SidebarRowStyle;
  /** True for the three B modes; false for `classic`. */
  isCard: boolean;
  /** Horizontal gutter between the scroll container and the sidebar edges. */
  inset: number;
  /** Row corner radius. */
  radius: number;
  /** How far each row's box is pulled back out past the container inset.
   *  `classic` cancels the inset entirely (full-bleed so its borderLeft hugs
   *  the true edge); the B modes keep the row inside the gutter so the fill
   *  reads as a contained block. */
  bleed: number;
  /** Width of the left edge indicator strip. 0 in B modes — there the focus
   *  fill carries selection, and "open but idle" is a separate inset bar. */
  barW: number;
  /** Absolute x of the row title. */
  titleX: number;
  /** Per-depth indent step for branch rows. */
  indentStep: number;
  /** Absolute x where the branch text block starts. */
  guideX: number;
  /** Absolute x of a depth-1 branch title. */
  branchX: number;
  /** Gap kept clear on the right, measured from the sidebar's right edge. */
  rightGap: number;
  /** Leading chevron (classic) vs. a trailing expand caret (B modes). */
  chevronLeading: boolean;
  /** Render the workspace-name subtitle INSIDE the row container, so the focus
   *  fill covers both lines. Classic keeps it as a sibling div below the row. */
  subtitleInRow: boolean;
  /** Reserved: a vertical guide line down the branch block. Off everywhere —
   *  in practice it read as a stray rule next to the indent it was reinforcing,
   *  and the indent alone carries depth fine. Two more connectors were tried
   *  and dropped for the same reason: a short corner in front of each branch,
   *  and those corners joined into one tee/corner trunk per thread. */
  guideLine: boolean;
  /** Structure view renders the workspace as a quiet group header (same shape
   *  as Activity's Today/Yesterday) rather than a clickable row. */
  workspaceAsHeader: boolean;
  /** Width the workspace header's folder glyph takes up before the name: glyph
   *  + gap. A workspace's threads and branches step in by the same amount, so
   *  they line up under the workspace NAME and the glyph hangs in the gutter.
   *  0 in classic, which lays its own folder glyph out with inline literals. */
  workspaceIconSlot: number;
}

/** Compact spine ladder shared by every B mode. Workspace titles and threads
 *  start at 31px after the folder slot; branches add 12px per level. */
const B_TITLE_X = 12;
const B_INDENT_STEP = 12;
const B_RIGHT_GAP = 16;
/** Folder glyph in the workspace header (see WorkspaceRow) and the gap after it. */
export const WORKSPACE_ICON_SIZE = 15;
export const WORKSPACE_ICON_GAP = 4;

function bMode(style: SidebarRowStyle, inset: number, radius: number): RowGeom {
  return {
    style,
    isCard: true,
    inset,
    radius,
    bleed: 0,
    barW: 0,
    titleX: B_TITLE_X,
    indentStep: B_INDENT_STEP,
    guideX: B_TITLE_X,
    branchX: B_TITLE_X + B_INDENT_STEP,
    rightGap: B_RIGHT_GAP,
    chevronLeading: false,
    subtitleInRow: true,
    guideLine: false,
    workspaceAsHeader: true,
    workspaceIconSlot: WORKSPACE_ICON_SIZE + WORKSPACE_ICON_GAP,
  };
}

/** The classic rows' gutter beside the sidebar edges, in px (the B modes pin their own). */
const CLASSIC_INSET = 2;

/** @param style  the active pref */
export function rowGeom(style: SidebarRowStyle): RowGeom {
  const insetPref = CLASSIC_INSET;
  switch (style) {
    case 'rounded-inset':
      return bMode('rounded-inset', 8, 8);
    case 'square-inset':
      return bMode('square-inset', 8, 0);
    case 'square-full':
      return bMode('square-full', 0, 0);
    case 'classic':
    default:
      return {
        style: 'classic',
        isCard: false,
        inset: insetPref,
        radius: 0,
        bleed: insetPref,
        barW: 2,
        // border(2) + paddingLeft(8 + inset) + chevron(12) + gap(5)
        titleX: 27 + insetPref,
        indentStep: 10,
        guideX: 0,
        branchX: 2 + (8 + 10 + insetPref) + 12 + 6,
        rightGap: 10 + insetPref,
        chevronLeading: true,
        subtitleInRow: false,
        guideLine: false,
        workspaceAsHeader: false,
        workspaceIconSlot: 0,
      };
  }
}

/** Row padding for a thread/branch row, given an extra indent in px.
 *  Content lands at `titleX + indent` regardless of inset/bleed:
 *    boxX(inset - bleed) + barW + paddingLeft  ==  titleX + indent
 *  Classic keeps its own inline literals, so this is only used by B modes. */
export function rowPadding(g: RowGeom, indent = 0): { paddingLeft: string; paddingRight: string } {
  const boxX = g.inset - g.bleed;
  return {
    paddingLeft: `${g.titleX + indent - boxX - g.barW}px`,
    paddingRight: `${g.rightGap - boxX}px`,
  };
}

/** Left padding for a plain (non-row) element that should sit on an absolute
 *  spine — section labels, "Show more", empty states. These are children of the
 *  inset container and get no negative margin, so they simply subtract it. */
export function spinePadding(g: RowGeom, x: number): string {
  return `${x - g.inset}px`;
}

/** Horizontal space the hover-revealed ⋯ occupies at a thread or branch row's
 *  right edge in card modes, measured to its visible 22px hover box: the box
 *  ends 8px from the row edge, 3px clear of the 2px rail at `right: 3`
 *  (`[data-sidebar-row] > .row-kebab` in index.css). The wrapper is `right: 0`
 *  against the row's PADDING box. Counting the 16px layout footprint instead
 *  left the box 3px wider on each side than this reserve, on the caret and on
 *  the rail. */
const KEBAB_FOOTPRINT = 22 + 8;
/** Air between the trailing expand caret and the kebab's hover box. */
const CARET_KEBAB_GAP = 2;

/** Right margin the trailing expand caret needs so the ⋯ never lands on top of
 *  it.
 *
 *  The caret is a flex item inside the row's CONTENT box — already inset by
 *  `rowPadding().paddingRight` — while the kebab is absolute against the padding
 *  box. So a mode with a wider right padding needs LESS margin, and a single
 *  shared constant necessarily over-reserves for one of them: at 22 everywhere,
 *  the inset modes pushed the caret 14px further in than needed and the
 *  caret/⋯ cluster ate visibly too much of the row.
 *
 *  Reserved unconditionally rather than only while hovered, so the caret doesn't
 *  jump sideways as the pointer enters the row. */
export function caretKebabClearance(g: RowGeom): number {
  if (!g.isCard) return 0;
  const paddingRight = parseFloat(rowPadding(g).paddingRight);
  return Math.max(0, KEBAB_FOOTPRINT + CARET_KEBAB_GAP - paddingRight);
}

/** Extra indent for Activity's rows in card modes: one branch step, so the pin
 *  star hung in a thread's gutter (PIN_MARK_LEAD, ThreadRow) clears the sidebar
 *  edge. Structure view's threads already sit a folder slot in. */
export function activityIndent(g: RowGeom): number {
  return g.isCard ? g.indentStep : 0;
}

/** Vertical gap between a thread row and its first branch row.
 *
 *  0 in card modes on purpose: when a thread AND its first branch are both
 *  highlighted, any gap shows as a slot of un-filled background cutting the
 *  selection in two. Branch rows are already full-row-width (they carry the
 *  indent in their own padding), so flush stacking reads as one block. */
export function branchBlockGap(g: RowGeom): number {
  return g.isCard ? 0 : 1;
}
