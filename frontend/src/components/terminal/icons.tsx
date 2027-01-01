import React from 'react';
import type { DelegationAccess } from 'michi-shared';
import type { PaneWidthMode } from '../../state/paneLayout';
import type { LucideIcon, LucideProps } from 'lucide-react';
import {
  AlarmClock, AppWindow, ArchiveRestore, ArrowDown, ArrowLeft, ArrowRight, ArrowUp, ArrowUpDown, ArrowUpRight,
  AtSign, Bell, BellOff, BellRing, Brain, Calendar, CalendarRange, ChartColumn, ChartGantt, ChevronsDownUp, ChevronsUpDown, Circle, CircleChevronDown, CircleHelp,
  CircleAlert, Code, Columns2, CornerDownRight, CornerLeftUp, CornerUpLeft, Cpu, Diff, Eye, EyeOff, FileCode, FilePlus, FileX, Flag, FolderInput, Folders, Gauge, Ghost,
  GitMerge, GitPullRequest, GripVertical, Hand, HardDriveDownload, Hash, History, ImageOff, Info, Kanban, KeyRound, Laptop,
  Keyboard, LayoutGrid, Lightbulb, List, ListFilter, LockKeyhole, Mail, Maximize2, Ellipsis, Minimize2,
  Mic, Minus, Monitor, MoveRight, Network, Palette, Pause, Pilcrow, Pin, PinOff, Play, Quote, RefreshCw, Repeat, Rows3, Ruler, Scissors, Server, ServerOff,
  Settings, SlidersHorizontal, Space, Split, SquareCheck, SquarePen, SquarePlus, SquareX, Star, StarOff, StickyNote, Table2, Tag, Tags,
  TriangleAlert, Type, Undo2, Waves, Workflow, WrapText,
  CalendarClock, FileSearch, ListChecks, MessageSquarePlus, MessageSquareText, NotebookPen, PanelRight, PanelRightOpen, PenLine,
  SearchCode, ThumbsDown, ThumbsUp, ZoomIn, ZoomOut,
  Users,
} from 'lucide-react';

/**
 * Michi's icons. Every icon in the app comes from this file: the house
 * drawings below, and the few Lucide shapes the house set has no drawing for,
 * wrapped by fromLucide so they share one size scale and one stroke.
 */

/** The three icon sizes, in CSS px. A number is for the exceptions: status dots, empty-state art, sizes computed at runtime. */
export const ICON_PX = { sm: 12, md: 14, lg: 16 } as const;
export type IconSize = keyof typeof ICON_PX | number;
export const iconPx = (size: IconSize = 'md'): number => (typeof size === 'number' ? size : ICON_PX[size]);

/**
 * Every line icon's drawn stroke in CSS px, the same at every size: heavier
 * than the regular labels beside most icons (Geist 12px Regular is 1.01px).
 * index.css mirrors it as --icon-stroke.
 */
export const STROKE_PX = 1.5;
/** The strokeWidth that draws STROKE_PX for an SVG on a `grid`-unit viewBox shown at `px`. */
const strokeFor = (px: number, grid = 16): number => (STROKE_PX * grid) / px;

export type IconProps = Omit<React.SVGProps<SVGSVGElement>, 'ref' | 'width' | 'height' | 'strokeWidth'> & {
  size?: IconSize;
};
export type IconComponent = (props: IconProps) => React.ReactElement;

/**
 * The house drawings use the middle 12 units of a 16-unit grid. The box
 * shows the middle 14, so a drawing fills about as much of its box as a
 * Lucide shape fills of its own (20 of 24) and the two sets read the same
 * size side by side. A stroke may overhang the box by a hair; it isn't clipped.
 */
const HOUSE_VIEWBOX = '1 1 14 14';
const HOUSE_GRID = 14;

const box = (size: IconSize | undefined, viewBox: string, rest: Omit<IconProps, 'size'>): React.SVGProps<SVGSVGElement> => {
  const px = iconPx(size);
  return {
    width: px,
    height: px,
    viewBox,
    'aria-hidden': rest['aria-label'] ? undefined : true,
    focusable: 'false',
    ...rest,
  };
};

const base = (size: IconSize | undefined, rest: Omit<IconProps, 'size'>, grid?: number): React.SVGProps<SVGSVGElement> => ({
  overflow: grid === undefined ? 'visible' : undefined,
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: strokeFor(iconPx(size), grid ?? HOUSE_GRID),
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  ...box(size, grid === undefined ? HOUSE_VIEWBOX : `0 0 ${grid} ${grid}`, rest),
});

type FilledIconProps = IconProps & { filled?: boolean };

/** A Lucide shape at Michi's sizes and stroke. Only this file imports lucide-react. */
export function fromLucide(L: LucideIcon, displayName: string): (props: IconProps & Omit<LucideProps, 'ref' | 'size' | 'strokeWidth' | 'absoluteStrokeWidth'>) => React.ReactElement {
  function Icon({ size, ...rest }: IconProps & Omit<LucideProps, 'ref' | 'size' | 'strokeWidth' | 'absoluteStrokeWidth'>) {
    return (
      <L
        size={iconPx(size)}
        strokeWidth={STROKE_PX}
        absoluteStrokeWidth
        aria-hidden={rest['aria-label'] ? undefined : true}
        focusable="false"
        {...(rest as Omit<LucideProps, 'ref'>)}
      />
    );
  }
  Icon.displayName = displayName;
  return Icon;
}

export function HomeIcon({ size, ...rest }: IconProps) {
  return (
    <svg {...base(size, rest)}>
      <path d="M2.5 8 L8 3 L13.5 8" />
      <path d="M4 7.4 V13 H12 V7.4" />
      <path d="M6.8 13 V9.8 H9.2 V13" />
    </svg>
  );
}

export function MapIcon({ size, ...rest }: IconProps) {
  // Top-down node graph — a root branching to two children: the dagre topology at a glance.
  return (
    <svg {...base(size, rest)}>
      <circle cx="8" cy="3.4" r="1.5" />
      <circle cx="4" cy="12.6" r="1.5" />
      <circle cx="12" cy="12.6" r="1.5" />
      <path d="M8 4.9V7.4" />
      <path d="M8 7.4H4V11.1" />
      <path d="M8 7.4H12V11.1" />
    </svg>
  );
}

export function BranchesIcon({ size, ...rest }: IconProps) {
  // Vertical timeline — a spine with filled beads and body lines: read the branch log top to bottom.
  return (
    <svg {...base(size, rest)}>
      <path d="M4 3.5V12.5" />
      <path d="M7 4h5M7 8h4M7 12h5" />
      <circle cx="4" cy="4" r="1.2" fill="currentColor" stroke="none" />
      <circle cx="4" cy="8" r="1.2" fill="currentColor" stroke="none" />
      <circle cx="4" cy="12" r="1.2" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function DigestIcon({ size, ...rest }: IconProps) {
  // A dog-eared brief with a filled title block.
  return (
    <svg {...base(size, rest)}>
      <path d="M4 2.5h5.4l2.6 2.6v8.4H4z" />
      <path d="M9.4 2.5v2.6h2.6" />
      <rect x="5.9" y="7" width="4.2" height="1.7" rx=".4" fill="currentColor" stroke="none" />
      <path d="M5.9 10.9h3" />
    </svg>
  );
}

export function ClockIcon({ size, ...rest }: IconProps) {
  // Scheduled jobs.
  return (
    <svg {...base(size, rest)}>
      <circle cx="8" cy="8" r="5.5" />
      <path d="M8 5.2V8l1.9 1.3" />
    </svg>
  );
}

export function HourglassIcon({ size, ...rest }: IconProps) {
  // Settings › Time.
  return (
    <svg {...base(size, rest)}>
      <path d="M4.5 2.5h7M4.5 13.5h7" />
      <path d="M5.5 2.5v1.6c0 1.4 1 2.5 2.5 3.9 1.5-1.4 2.5-2.5 2.5-3.9V2.5M5.5 13.5v-1.6c0-1.4 1-2.5 2.5-3.9 1.5 1.4 2.5 2.5 2.5 3.9v1.6" />
    </svg>
  );
}

export function WorkspacesIcon({ size, ...rest }: IconProps) {
  return (
    <svg {...base(size, rest)}>
      <path d="M4.4 3.2h2.3l.9.9h4.6a1 1 0 0 1 1 1" />
      <path d="M2 6.4a1 1 0 0 1 1-1h2.6a1 1 0 0 1 .7.3l.8.8a1 1 0 0 0 .7.3h4.1a1 1 0 0 1 1 1V12a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1z" />
    </svg>
  );
}

export function AllThreadsIcon({ size, ...rest }: IconProps) {
  // A frame ruled into a header and a column for the thread library.
  return (
    <svg {...base(size, rest)}>
      <rect x="2.5" y="3" width="11" height="10" rx="1.5" />
      <path d="M2.5 6.2h11M6.5 6.2V13" />
    </svg>
  );
}

const FOLDER_OUTLINE = 'M2 4.5a1 1 0 0 1 1-1h3.2a1 1 0 0 1 .7.3l1 1a1 1 0 0 0 .7.3H13a1 1 0 0 1 1 1V12a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V4.5Z';

export function FolderIcon({ size, ...rest }: IconProps) {
  // Closed folder — a collapsed workspace in the sidebar.
  return (
    <svg {...base(size, rest)}>
      <path d={FOLDER_OUTLINE} />
    </svg>
  );
}

export function FolderPlusIcon({ size, ...rest }: IconProps) {
  return (
    <svg {...base(size, rest)}>
      <path d={FOLDER_OUTLINE} />
      <path d="M8 6.9v3.4M6.3 8.6h3.4" />
    </svg>
  );
}

export function FolderOpenIcon({ size, ...rest }: IconProps) {
  // Open folder — FolderIcon's back panel with the front flap swung forward:
  // an expanded workspace.
  return (
    <svg {...base(size, rest)}>
      <path d="M2 12V4.5a1 1 0 0 1 1-1h3.2a1 1 0 0 1 .7.3l1 1a1 1 0 0 0 .7.3H12a1 1 0 0 1 1 1v1.3" />
      <path d="M2 12l1.6-3.9a1 1 0 0 1 .9-.7h8.8a.9.9 0 0 1 .8 1.3l-1.4 3.6a1 1 0 0 1-.9.7H3a1 1 0 0 1-1-1Z" />
    </svg>
  );
}

export function ArtifactsIcon({ size, ...rest }: IconProps) {
  // Stacked layers — reads as "a collection of things" (the artifact shelf).
  return (
    <svg {...base(size, rest)}>
      <path d="M8 2l6 3-6 3-6-3 6-3z" />
      <path d="M2 8l6 3 6-3" />
      <path d="M2 11l6 3 6-3" />
    </svg>
  );
}

/** The gear. (The house drawing was a circle with eight rays, which reads as a sun.) */
export const SettingsIcon = fromLucide(Settings, 'SettingsIcon');

/** A team (a CR rule's team, Settings › Watching). */
export const UsersIcon = fromLucide(Users, 'UsersIcon');

export function UserIcon({ size, ...rest }: IconProps) {
  return (
    <svg {...base(size, rest)}>
      <circle cx="8" cy="6" r="2.6" />
      <path d="M3 14a5 5 0 0 1 10 0" />
    </svg>
  );
}

export function CopyIcon({ size, ...rest }: IconProps) {
  return (
    <svg {...base(size, rest)}>
      <rect x="5.5" y="5.5" width="8.5" height="8.5" rx="1.5" />
      <path d="M3.5 10.5h-.5A1.5 1.5 0 0 1 1.5 9V3A1.5 1.5 0 0 1 3 1.5h6A1.5 1.5 0 0 1 10.5 3v.5" />
    </svg>
  );
}

// ── Smart links: what a link leaving Michi points at, and where it stands ──
// Drawn on a 14-unit grid at 14px (the smart-link mock's glyphs), so the
// stroke is STROKE_PX like every house drawing.
const LINK_GRID = 14;

/** A code review: a branch leaving one line for another. */
export function CodeReviewIcon({ size, ...rest }: IconProps) {
  return (
    <svg {...base(size, rest, LINK_GRID)}>
      <circle cx="3.5" cy="3" r="1.5" /><circle cx="3.5" cy="11" r="1.5" /><circle cx="10.5" cy="11" r="1.5" />
      <path d="M3.5 4.5v5M10.5 9.5V6.5a2 2 0 0 0-2-2H6.5" /><path d="M7.8 3 6.3 4.5 7.8 6" />
    </svg>
  );
}

/** A task: a ticked box. */
export function TaskItemIcon({ size, ...rest }: IconProps) {
  return (
    <svg {...base(size, rest, LINK_GRID)}>
      <rect x="2" y="2" width="10" height="10" rx="2" /><path d="m4.8 7.2 1.6 1.6 3-3.2" />
    </svg>
  );
}

export function RetryIcon({ size, ...rest }: IconProps) {
  return (
    <svg {...base(size, rest)}>
      <path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9L13.5 5.5" />
      <path d="M13.5 2v3.5H10" />
    </svg>
  );
}

export function UpdateIcon({ size, ...rest }: IconProps) {
  return (
    <svg {...base(size, rest)}>
      <circle cx="8" cy="8" r="5.6" />
      <path d="M8 5v5.6" />
      <path d="M5.6 8.3 8 10.7l2.4-2.4" />
    </svg>
  );
}

export function ShuffleIcon({ size, ...rest }: IconProps) {
  return (
    <svg {...base(size, rest)}>
      <path d="M2.5 4.6h1.9c1.4 0 2.2.7 2.9 1.9l1.6 3c.7 1.2 1.5 1.9 2.9 1.9h1.6" />
      <path d="M2.5 11.4h1.9c1 0 1.7-.4 2.3-1.1" />
      <path d="M9.3 5.7c.6-.7 1.3-1.1 2.3-1.1h1.8" />
      <path d="M12 3.1l1.5 1.5L12 6.1" />
      <path d="M12 9.9l1.5 1.5-1.5 1.5" />
    </svg>
  );
}

export function DiscoverIcon({ size, ...rest }: IconProps) {
  return (
    <svg {...base(size, rest)}>
      <circle cx="8" cy="8" r="5.6" />
      <path d="M10.3 5.7 9 9 5.7 10.3 7 7z" />
    </svg>
  );
}

export function EditIcon({ size, ...rest }: IconProps) {
  return (
    <svg {...base(size, rest)}>
      <path d="M11.3 2.1a1.85 1.85 0 0 1 2.6 2.6L5.2 13.4l-3.5.9.9-3.5z" />
    </svg>
  );
}

export const NewThreadIcon = fromLucide(SquarePen, 'NewThreadIcon');
export const NewPaneIcon = fromLucide(SquarePlus, 'NewPaneIcon');

export function BranchIcon({ size, className, ...rest }: IconProps) {
  return (
    <Split
      size={iconPx(size)}
      strokeWidth={STROKE_PX}
      absoluteStrokeWidth
      className={className ? `rotate-90 ${className}` : 'rotate-90'}
      aria-hidden={rest['aria-label'] ? undefined : true}
      focusable="false"
      {...(rest as Omit<LucideProps, 'ref'>)}
    />
  );
}

export function CheckIcon({ size, ...rest }: IconProps) {
  return (
    <svg {...base(size, rest)}>
      <path d="M3 8.5l3.5 3.5L13 5" />
    </svg>
  );
}

/** A step of a reply's list: still to do (a ring), or under way, blocked or stopped (a dot; its row gives the colour). */
export function StepMarkIcon({ filled, size, ...rest }: FilledIconProps) {
  return (
    <svg {...base(size, rest, 16)}>
      {filled ? <circle cx="8" cy="8" r="4" fill="currentColor" stroke="none" /> : <circle cx="8" cy="8" r="3.75" />}
    </svg>
  );
}

export function CheckCheckIcon({ size, ...rest }: IconProps) {
  return (
    <svg {...base(size, rest, 16)}>
      <path d="M1.5 8.5l3 3 6-6.5" />
      <path d="M7 11l.7.7 6-6.7" />
    </svg>
  );
}

/** Leaves Michi for the system browser, OS file manager or another app. */
export function ExternalLinkIcon({ size, ...rest }: IconProps) {
  return (
    <svg {...base(size, rest)}>
      <path d="M12 9v4.5H2.5V4H7" />
      <path d="M10 2h4v4" />
      <path d="M7 9L14 2" />
    </svg>
  );
}

export function ReplyIcon({ size, ...rest }: IconProps) {
  return (
    <svg {...base(size, rest)}>
      <path d="M3.5 3v4a3 3 0 0 0 3 3H13" />
      <path d="M10 7l3 3-3 3" />
    </svg>
  );
}

const CHEVRON_LEFT_PATH = 'M10 3L5 8l5 5';
/** The back-swipe indicator builds its DOM outside React. */
export const BACK_SWIPE_CHEVRON_MARKUP = `<svg width="${ICON_PX.lg}" height="${ICON_PX.lg}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="${strokeFor(ICON_PX.lg)}" stroke-linecap="round" stroke-linejoin="round"><path d="${CHEVRON_LEFT_PATH}"/></svg>`;

export function ChevronLeftIcon({ size, ...rest }: IconProps) {
  return (
    <svg {...base(size, rest)}>
      <path d={CHEVRON_LEFT_PATH} />
    </svg>
  );
}

export function TurningChevronRightIcon({ size, groupClassName, ...rest }: IconProps & { groupClassName: string }) {
  return (
    <svg {...box(size, '0 0 12 12', rest)}>
      <g className={groupClassName}>
        <path d="M4.5 3 7.5 6 4.5 9" fill="none" stroke="currentColor" strokeWidth={strokeFor(iconPx(size), 12)} strokeLinecap="round" strokeLinejoin="round" />
      </g>
    </svg>
  );
}

export function ChevronRightIcon({ size, ...rest }: IconProps) {
  return (
    <svg {...base(size, rest)}>
      <path d="M6 3l5 5-5 5" />
    </svg>
  );
}

function FilledCloseIcon({ size, ...rest }: IconProps) {
  const maskId = `home-ws-clear-${React.useId().replace(/:/g, '')}`;
  return (
    <svg {...box(size, '0 0 16 16', rest)}>
      <mask id={maskId}>
        <circle cx="8" cy="8" r="7" fill="white" />
        <path d="M5.6 5.6l4.8 4.8M10.4 5.6l-4.8 4.8" stroke="black" strokeWidth={strokeFor(iconPx(size))} strokeLinecap="round" />
      </mask>
      <circle cx="8" cy="8" r="7" fill="currentColor" mask={`url(#${maskId})`} />
    </svg>
  );
}

/** Close, dismiss, cancel: an X. */
export function CloseIcon({ size, filled, ...rest }: FilledIconProps) {
  if (filled) return <FilledCloseIcon size={size} {...rest} />;
  return (
    <svg {...base(size, rest)}>
      <path d="M4 4l8 8M12 4l-8 8" />
    </svg>
  );
}

// ---- Mention glyphs: one per @-mentionable thing (chat node + artifact types).

export function ChatIcon({ size, ...rest }: IconProps) {
  // Speech bubble with a tail — a conversation node you can cite.
  return (
    <svg {...base(size, rest)}>
      <path d="M3.5 3h9A1.5 1.5 0 0 1 14 4.5v5.5a1.5 1.5 0 0 1-1.5 1.5H7.5L4.5 14v-2.5h-1A1.5 1.5 0 0 1 2 10V4.5A1.5 1.5 0 0 1 3.5 3z" />
    </svg>
  );
}

export function DocIcon({ size, ...rest }: IconProps) {
  // Plain page with text lines. No dog-ear, so it stays distinct from DigestIcon.
  return (
    <svg {...base(size, rest)}>
      <rect x="3.5" y="2" width="9" height="12" rx="1.5" />
      <path d="M6 5.5h4M6 8h4M6 10.5h2.5" />
    </svg>
  );
}

export function FileIcon({ size, ...rest }: IconProps) {
  // Blank dog-eared sheet — DigestIcon's silhouette without the text: an opaque file.
  return (
    <svg {...base(size, rest)}>
      <path d="M4 2.5h5.4l2.6 2.6v8.4H4z" />
      <path d="M9.4 2.5v2.6h2.6" />
    </svg>
  );
}

export function ImageIcon({ size, ...rest }: IconProps) {
  // Frame with a sun and a ridge line.
  return (
    <svg {...base(size, rest)}>
      <rect x="2" y="3" width="12" height="10" rx="1.5" />
      <circle cx="5.8" cy="6.3" r="1.1" />
      <path d="M2.5 12l3.8-3.6 2.7 2.4 1.8-1.6 2.7 2.4" />
    </svg>
  );
}

export function LinkIcon({ size, ...rest }: IconProps) {
  // Two interlocking chain links.
  return (
    <svg {...base(size, rest)}>
      <path d="M6.7 8.7a3.3 3.3 0 0 0 5 .4l2-2a3.3 3.3 0 0 0-4.7-4.7L7.8 3.5" />
      <path d="M9.3 7.3a3.3 3.3 0 0 0-5-.4l-2 2a3.3 3.3 0 0 0 4.7 4.7l1.1-1.1" />
    </svg>
  );
}

export function TrashIcon({ size, ...rest }: IconProps) {
  // Lidded bin with two ribs — deleted things wait here before they're gone.
  return (
    <svg {...base(size, rest)}>
      <path d="M2.5 4.5h11" />
      <path d="M6.2 4.5V3h3.6v1.5" />
      <path d="M4 4.5l.8 9h6.4l.8-9" />
      <path d="M6.8 7v4M9.2 7v4" />
    </svg>
  );
}

export function ArchiveIcon({ size, ...rest }: IconProps) {
  // Box with a lid and a pull slot — kept, but out of the way.
  return (
    <svg {...base(size, rest)}>
      <rect x="2" y="2.5" width="12" height="3.5" rx="1" />
      <path d="M3.5 6v6.5a1 1 0 0 0 1 1h7a1 1 0 0 0 1-1V6" />
      <path d="M6.5 8.8h3" />
    </svg>
  );
}

/** `bold`: the phone's top bar of solid glyphs, where + has no inside to fill. */
export function PlusIcon({ size, bold = false, ...rest }: IconProps & { bold?: boolean }) {
  if (bold) {
    const { fill: _fill, stroke: _stroke, strokeWidth: _sw, ...solid } = base(size, rest);
    // Drawn on the full 16 units, like the phone bar's other solid glyphs (sidebar, ghost, Companion).
    return (
      <svg {...solid} viewBox="0 0 16 16">
        <path fill="currentColor" d="M6.8 2.6a1.2 1.2 0 0 1 2.4 0v10.8a1.2 1.2 0 0 1-2.4 0ZM2.6 6.8h10.8a1.2 1.2 0 0 1 0 2.4H2.6a1.2 1.2 0 0 1 0-2.4Z" />
      </svg>
    );
  }
  return (
    <svg {...base(size, rest)}>
      <path d="M8 3v10M3 8h10" />
    </svg>
  );
}

export function ThreadIcon({ size, ...rest }: IconProps) {
  // One thread: a root bead, a spine, and a branch curling off it — the tree
  // glyph's node-and-elbow language at 16 units.
  return (
    <svg {...base(size, rest)}>
      <circle cx="4.5" cy="3.8" r="1.5" />
      <circle cx="4.5" cy="12.2" r="1.5" />
      <circle cx="11.5" cy="8" r="1.5" />
      <path d="M4.5 5.3v5.4" />
      <path d="M4.5 5.6c0 1.6 1.2 2.4 3 2.4H10" />
    </svg>
  );
}

export function WeaveIcon({ size, ...rest }: IconProps) {
  // Two branches merging into one node — weaving chats back together.
  return (
    <svg {...base(size, rest)}>
      <circle cx="4" cy="3.5" r="1.5" />
      <circle cx="12" cy="3.5" r="1.5" />
      <circle cx="8" cy="12.5" r="1.5" />
      <path d="M4 5c0 3 4 3 4 6M12 5c0 3-4 3-4 6" />
    </svg>
  );
}

export function ExportIcon({ size, ...rest }: IconProps) {
  // Arrow dropping into a tray.
  return (
    <svg {...base(size, rest)}>
      <path d="M8 2.5V10" />
      <path d="M4.8 6.8L8 10l3.2-3.2" />
      <path d="M2.5 11v2.5h11V11" />
    </svg>
  );
}

// ---- Agents: the runtimes and modes that do a conversation's work. Michi
// itself (the Companion) is CompanionGlyph, not these. One shape in three states.

/** An agent: a rounded diamond holding a diamond core (◇ with ◆ inside). */
export function AgentIcon({ size, ...rest }: IconProps) {
  return (
    <svg {...base(size, rest)}>
      <rect x="4.1" y="4.1" width="7.8" height="7.8" rx="1.7" transform="rotate(45 8 8)" />
      <rect x="6.6" y="6.6" width="2.8" height="2.8" rx="0.55" transform="rotate(45 8 8)" fill="currentColor" stroke="none" />
    </svg>
  );
}

/**
 * The small solid diamond (◆) that marks background agent runs in captions,
 * tabs and the top bar. While `running` the spinner turns in its place
 * (.agent-glyph-run), as on an agent line.
 */
export function AgentRunGlyph({ size = 10, running = false, className, ...rest }: IconProps & { running?: boolean }) {
  if (running) return <SpinnerIcon size={size} variant="line" className={['agent-glyph-run', className ?? ''].filter(Boolean).join(' ')} {...rest} />;
  const { fill: _fill, stroke: _stroke, strokeWidth: _sw, ...solid } = base(size, rest);
  return (
    <svg {...solid} className={className}>
      <rect x="3.8" y="3.8" width="8.4" height="8.4" rx="1.8" transform="rotate(45 8 8)" fill="currentColor" />
    </svg>
  );
}

/** A subagent: the agent's diamond, smaller and without a core. */
export function SubagentIcon({ size, ...rest }: IconProps) {
  return (
    <svg {...base(size, rest)}>
      <rect x="5.3" y="5.3" width="5.4" height="5.4" rx="1.3" transform="rotate(45 8 8)" />
    </svg>
  );
}

export function SkillIcon({ size, ...rest }: IconProps) {
  // An open book: instructions an agent can read when a task calls for them.
  return (
    <svg {...base(size, rest)}>
      <path d="M8 4.3C6.6 3.3 4.6 2.9 2.5 3.1v9.1c2.1-.2 4.1.2 5.5 1.2 1.4-1 3.4-1.4 5.5-1.2V3.1C11.4 2.9 9.4 3.3 8 4.3z" />
      <path d="M8 4.3v9.1" />
    </svg>
  );
}

export function ShieldIcon({ size, ...rest }: IconProps) {
  // Permission prompts on: a shield with a check.
  return (
    <svg {...base(size, rest)}>
      <path d="M8 1.8l5 2v4.1c0 3-2.1 5.1-5 6.3-2.9-1.2-5-3.3-5-6.3V3.8z" />
      <path d="M5.8 8.1l1.6 1.6 3-3.1" />
    </svg>
  );
}

/** The inks of AccessReachFigure's parts: out of reach, read (an outline in ink), written (filled too). */
const REACH = {
  none: { stroke: 'var(--term-line-s)', strokeWidth: 1 },
  read: { stroke: 'currentColor', strokeWidth: STROKE_PX },
  write: { stroke: 'currentColor', strokeWidth: STROKE_PX, fill: 'currentColor', fillOpacity: 0.26 },
} as const;

/**
 * How far an Agent Run access tier reaches, at a row's size (46 × 32, not an
 * icon's square): this machine around the workspace folder, whose lower part
 * is the files Git ignores (hatched), and a worktree's copy beside it, which
 * has none of them and hands back a commit. An outline in ink is read, a
 * fill is written; `narrowed` (to folders), only a part of what the tier
 * writes is filled.
 */
export function AccessReachFigure({ tier, narrowed = false, ...rest }: Omit<IconProps, 'size'> & { tier: DelegationAccess; narrowed?: boolean }) {
  const hatch = `access-reach-${React.useId().replace(/:/g, '')}`;
  const folder = tier === 'worktree' ? REACH.none : tier === 'folder' && !narrowed ? REACH.write : REACH.read;
  return (
    <svg width={46} height={32} viewBox="0 0 46 32" fill="none" overflow="visible" aria-hidden={rest['aria-label'] ? undefined : true} focusable="false" data-tier={tier} {...rest}>
      <pattern id={hatch} width="4" height="4" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
        <line x1="0.5" y1="0" x2="0.5" y2="4" {...REACH.none} />
      </pattern>
      <rect x=".75" y=".75" width="44.5" height="30.5" rx="4" {...(tier === 'full' ? REACH.write : REACH.none)} />
      <rect x="5.5" y="19" width="16" height="5.5" fill={`url(#${hatch})`} />
      <rect x="5" y="7" width="17" height="18" rx="2" {...folder} />
      <path d="M5 18.5h17" stroke={folder.stroke} strokeWidth={folder.strokeWidth} />
      {tier === 'folder' && narrowed && <rect x="8" y="10" width="11" height="5.5" rx="1" {...REACH.write} />}
      {tier === 'worktree' && <>
        <rect x="29" y="9" width="12" height="11" rx="2" {...(narrowed ? REACH.read : REACH.write)} />
        {narrowed && <rect x="31.5" y="11.5" width="7" height="4" rx="1" {...REACH.write} />}
        <path d="M22 14.5h7" {...REACH.read} />
        <circle cx="25.5" cy="14.5" r="1.7" fill="currentColor" />
      </>}
    </svg>
  );
}

/** Panes side by side from x 14, 3 apart: y, height, then each one's width. */
const PANE_ROWS: Record<PaneWidthMode, ReadonlyArray<readonly [y: number, height: number, widths: readonly number[]]>> = {
  fixed: [[10, 36, [28, 28, 28]]],
  half: [[10, 36, [45, 44]]],
  adaptive: [[8, 18, [45, 44]], [30, 18, [28, 28, 28]]],
};

/** Pane width mode as the panes it makes (Settings › Appearance), on a 120 × 56 screen; the first pane of a row is the darker one. */
export function PaneModeFigure({ mode }: { mode: PaneWidthMode }) {
  return (
    <svg viewBox="0 0 120 56" fill="currentColor" aria-hidden="true" focusable="false" data-mode={mode}>
      {PANE_ROWS[mode].flatMap(([y, height, widths]) => widths.map((width, index) => (
        <rect key={`${y}-${index}`} x={14 + widths.slice(0, index).reduce((sum, w) => sum + w + 3, 0)} y={y} width={width} height={height} rx="2" fillOpacity={index === 0 ? 0.52 : 0.22} />
      )))}
    </svg>
  );
}

export function ShieldOffIcon({ size, ...rest }: IconProps) {
  // Permission prompts bypassed: the same shield, struck through.
  return (
    <svg {...base(size, rest)}>
      <path d="M8 1.8l5 2v4.1c0 3-2.1 5.1-5 6.3-2.9-1.2-5-3.3-5-6.3V3.8z" />
      <path d="M2 2l12 12" />
    </svg>
  );
}

export function ShieldAskIcon({ size, ...rest }: IconProps) {
  // Ask: the shield with a question mark; tools that need approval ask first.
  return (
    <svg {...base(size, rest)}>
      <path d="M8 1.8l5 2v4.1c0 3-2.1 5.1-5 6.3-2.9-1.2-5-3.3-5-6.3V3.8z" />
      <path d="M6.5 6.4a1.6 1.6 0 1 1 2.3 1.4c-.5.3-.8.6-.8 1.1" />
      <path d="M8 10.7v.1" />
    </svg>
  );
}

export function FastForwardIcon({ size, ...rest }: IconProps) {
  // YOLO: full access, nothing asks. Two outline triangles (⏵⏵), Claude Code's mark for bypassing permissions.
  return (
    <svg {...base(size, rest)}>
      <path d="M2.2 3.8v8.4L7.6 8z" />
      <path d="M8.4 3.8v8.4L13.8 8z" />
    </svg>
  );
}

const GAUGE = { cx: 8, cy: 9.5, r: 5.9, from: 150, sweep: 240 };
const gaugeAt = (deg: number, r = GAUGE.r) => {
  const t = (deg * Math.PI) / 180;
  return `${(GAUGE.cx + r * Math.cos(t)).toFixed(3)} ${(GAUGE.cy + r * Math.sin(t)).toFixed(3)}`;
};
const gaugeArc = (to: number) => `M${gaugeAt(GAUGE.from)}A${GAUGE.r} ${GAUGE.r} 0 ${to - GAUGE.from > 180 ? 1 : 0} 1 ${gaugeAt(to)}`;

/**
 * The dial's moving parts at `value` (0 to 1): the filled arc, none at 0,
 * and the needle. EffortGauge redraws them as its needle springs.
 */
export function effortGaugeParts(value: number): { fill: string | null; needle: string } {
  const at = GAUGE.from + GAUGE.sweep * Math.min(1, Math.max(0, value));
  return { fill: at > GAUGE.from ? gaugeArc(at) : null, needle: `M${GAUGE.cx} ${GAUGE.cy}L${gaugeAt(at, GAUGE.r * 0.62)}` };
}

/**
 * Thinking effort: a dial whose needle and filled arc sit at `value`, 0 for
 * the model's lowest level and 1 for its highest, as the picker's slider
 * fills. A 240° arc, its track faint. `drawn` (default `value`) is where the
 * parts are drawn, and `fillRef`/`needleRef` hand them to EffortGauge, which
 * moves them towards `value`.
 */
export function EffortGaugeIcon({ value, drawn = value, size, fillRef, needleRef, ...rest }: IconProps & {
  value: number; drawn?: number; fillRef?: React.Ref<SVGPathElement>; needleRef?: React.Ref<SVGPathElement>;
}) {
  const parts = effortGaugeParts(drawn);
  return (
    <svg {...base(size, rest)} data-effort={value}>
      <path d={gaugeArc(GAUGE.from + GAUGE.sweep)} strokeOpacity={0.3} />
      {/* Kept at the lowest level too, hidden, so the dial can move out of it. */}
      <path ref={fillRef} d={parts.fill ?? undefined} visibility={parts.fill ? undefined : 'hidden'} />
      <path ref={needleRef} d={parts.needle} />
      <circle cx={GAUGE.cx} cy={GAUGE.cy} r={0.9} fill="currentColor" stroke="none" />
    </svg>
  );
}

export function BoltIcon({ size, ...rest }: IconProps) {
  // A speed tier instead of the standard one (Codex Ultrafast), as the Codex app marks its speed menu.
  return (
    <svg {...base(size, rest)}>
      <path d="M9 1.6 3.6 9h4.1l-.9 5.4L12.4 7H8.3l.7-5.4z" />
    </svg>
  );
}

/** A multi-model plan shows one prompt fanned out to several models. */
export function ForkIcon({ size = 'sm', ...rest }: IconProps) {
  return (
    <svg {...base(size, rest)}>
      <circle cx="3.4" cy="8" r="1.5" />
      <circle cx="12.6" cy="3.4" r="1.3" />
      <circle cx="12.6" cy="8" r="1.3" />
      <circle cx="12.6" cy="12.6" r="1.3" />
      <path d="M4.9 8h6.4" />
      <path d="M4.8 7.3c2.6-.2 3.6-3.9 6.5-3.9" />
      <path d="M4.8 8.7c2.6.2 3.6 3.9 6.5 3.9" />
    </svg>
  );
}

const SPINNER_RADIUS = 5.25;
const SPINNER_ARC = 'M8 2.75a5.25 5.25 0 0 1 5.25 5.25';

// As wide as its drawing, which the caller's CSS may size.
const SPINNER_TURN: React.CSSProperties = { display: 'block', width: 'fit-content', flexShrink: 0 };

/**
 * The caller animates the spinner with its own spin class, which goes on an
 * HTML wrapper: Electron 45 does not composite a transform animation on an
 * SVG, so one turning by itself runs the main thread's style, layerize and
 * commit for every display frame of a turn.
 */
export function SpinnerIcon({ size, variant, className, ...rest }: IconProps & { variant?: 'line' }) {
  const strokeWidth = strokeFor(iconPx(size));
  const drawing = variant === 'line' ? (
    <svg {...box(size, '0 0 16 16', rest)}>
      <g>
        <circle cx="8" cy="8" r={SPINNER_RADIUS} fill="none" stroke="var(--term-line-s)" strokeWidth={strokeWidth} opacity={0.6} />
        <path d={SPINNER_ARC} fill="none" stroke="var(--term-run)" strokeWidth={strokeWidth} strokeLinecap="round" />
      </g>
    </svg>
  ) : (
    <svg {...base(size, rest)} viewBox="0 0 16 16" strokeWidth={strokeWidth}>
      <circle cx="8" cy="8" r={SPINNER_RADIUS} opacity={0.3} />
      <path d={SPINNER_ARC} />
    </svg>
  );
  return className ? <span className={className} style={SPINNER_TURN}>{drawing}</span> : drawing;
}

export function ChevronDownIcon({ size, ...rest }: IconProps) {
  return (
    <svg {...base(size, rest)}>
      <path d="M3 6l5 5 5-5" />
    </svg>
  );
}

/** Stop: a square (an interrupted or stopped run). */
export function StopIcon({ size, filled, ...rest }: FilledIconProps) {
  if (filled) {
    return (
      <svg fill="currentColor" {...box(size, '0 0 16 16', rest)}>
        <rect x="3" y="3" width="10" height="10" rx="1.5" />
      </svg>
    );
  }
  return (
    <svg {...base(size, rest)}>
      <rect x="3.5" y="3.5" width="9" height="9" rx="1.5" />
    </svg>
  );
}

const OutlinePlayIcon = fromLucide(Play, 'PlayIcon');
export function PlayIcon({ size, filled, ...rest }: FilledIconProps) {
  if (!filled) return <OutlinePlayIcon size={size} {...rest} />;
  return (
    <svg fill="currentColor" {...box(size, '0 0 16 16', rest)}>
      <path d="M4.5 3.2v9.6a.6.6 0 0 0 .92.5l7-4.8a.6.6 0 0 0 0-1l-7-4.8a.6.6 0 0 0-.92.5z" />
    </svg>
  );
}

export function SendIcon({ size, queued, ...rest }: IconProps & { queued?: boolean }) {
  return (
    <svg {...base(size, rest, 16)}>
      <path d="M8 13V3" strokeDasharray={queued ? '1.6 2' : undefined} />
      <path d="M3.5 7.5L8 3l4.5 4.5" />
    </svg>
  );
}

export function TerminalIcon({ size, ...rest }: IconProps) {
  return (
    <svg {...base(size, rest, 16)}>
      <path d="M3.5 4.75 6.25 7.5 3.5 10.25" />
      <path d="M8 11h4.5" />
    </svg>
  );
}

export function GitPushIcon({ size, ...rest }: IconProps) {
  return (
    <svg {...base(size, rest, 16)}>
      <path d="M4.75 5.75 8 2.5l3.25 3.25" />
      <path d="M8 2.75v7.75" />
      <path d="M3.75 13.25h8.5" />
    </svg>
  );
}

export function GitCommitIcon({ size, ...rest }: IconProps) {
  return (
    <svg {...base(size, rest, 16)}>
      <circle cx="8" cy="8" r="2.5" />
      <path d="M1.75 8h3.75M10.5 8h3.75" />
    </svg>
  );
}

export function GlobeIcon({ size, ...rest }: IconProps) {
  return (
    <svg {...base(size, { strokeLinecap: 'butt', ...rest }, 24)}>
      <circle cx="12" cy="12" r="9" />
      <ellipse cx="12" cy="12" rx="4" ry="9" />
      <path d="M3 12h18" />
    </svg>
  );
}

export function KeyboardHideIcon({ size, ...rest }: IconProps) {
  return (
    <svg {...base(size, rest, 24)}>
      <rect x="3" y="3.5" width="18" height="11" rx="2" />
      <path d="M7 7.5h.01M10.5 7.5h.01M14 7.5h.01M17 7.5h.01M8 11h8" />
      <path d="m9 18 3 2.5 3-2.5" />
    </svg>
  );
}

/**
 * A workspace that lives on another machine. Drawn low and wide, about
 * x-height tall and flat on the baseline, so beside a name it doesn't read as
 * one more character the way the square server glyph did (owner 2026-12-15,
 * mocks/remote-ws-mark-v2 M2). Three circles, left to right: (6,17.5) r3,
 * (11.5,14) r5, (18,16.5) r4; the bottom edge sits on a 2x device pixel.
 * Beside text, WorkspaceLocation's BaselineCloud seats it on the baseline.
 */
export function CloudIcon({ size, ...rest }: IconProps) {
  return (
    <svg {...base(size, rest, 24)}>
      <path d="M6 20.5A3 3 0 1 1 6.53 14.55A5 5 0 0 1 16.37 12.85A4 4 0 1 1 18 20.5Z" />
    </svg>
  );
}

export function PaneSwitchIcon({ size, liveLineClassName, ...rest }: IconProps & { liveLineClassName?: string }) {
  return (
    <svg {...base(size, rest, 24)}>
      <path d="M4 6h16M10 18h10" />
      <path className={liveLineClassName} d="M10 12h10" />
    </svg>
  );
}

export function GripChevronsIcon() {
  return (
    <svg width="10" height="18" viewBox="0 0 10 18" fill="none" stroke="currentColor" strokeWidth={strokeFor(10, 10)} strokeLinecap="round" strokeLinejoin="round">
      <path d="M2 6.5 5 3.5 8 6.5M2 11.5 5 14.5 8 11.5" />
    </svg>
  );
}

export function SidebarIcon({ size, filled, ...rest }: FilledIconProps) {
  if (filled) {
    return (
      <svg {...box(size, '0 0 16 16', rest)}>
        <path fill="currentColor" fillRule="evenodd" d="M3 2.5h10a1.5 1.5 0 0 1 1.5 1.5v8a1.5 1.5 0 0 1-1.5 1.5H3A1.5 1.5 0 0 1 1.5 12V4A1.5 1.5 0 0 1 3 2.5ZM7 4v8h5.5a.5.5 0 0 0 .5-.5v-7a.5.5 0 0 0-.5-.5Z" />
      </svg>
    );
  }
  return (
    <svg {...base(size, rest, 16)}>
      <rect x="2" y="3" width="12" height="10" />
      <line x1="6" y1="3" x2="6" y2="13" />
    </svg>
  );
}

/** Lucide's ghost outline filled in, with its eyes cut out (evenodd). */
const FILLED_GHOST_PATH = [
  'M7.528 20.472a1.6 1.6 0 012.277 0l1.057 1.056a1.6 1.6 0 002.276 0l1.057-1.056a1.6 1.6 0 012.277 0',
  'l1.114 1.114a1.4 1.4 0 002.414-1V10a8 8 0 00-16 0v10.586a1.4 1.4 0 002.414 1z',
  'M7.9 10.1a1.1 1.1 0 0 1 2.2 0v.8a1.1 1.1 0 0 1-2.2 0z',
  'M13.9 10.1a1.1 1.1 0 0 1 2.2 0v.8a1.1 1.1 0 0 1-2.2 0z',
].join('');

const OutlineGhostIcon = fromLucide(Ghost, 'GhostIcon');
export function GhostIcon({ size, filled, ...rest }: FilledIconProps) {
  if (!filled) return <OutlineGhostIcon size={size} {...rest} />;
  return (
    <svg {...box(size, '0 0 24 24', rest)}>
      <path fill="currentColor" fillRule="evenodd" d={FILLED_GHOST_PATH} />
    </svg>
  );
}

/** Search: a lens with its handle. */
export function SearchIcon({ size, ...rest }: IconProps) {
  return (
    <svg {...base(size, rest)}>
      <circle cx="7" cy="7" r="4.5" />
      <path d="M10.4 10.4L13.5 13.5" />
    </svg>
  );
}

/** Pages: two stacked sheets, the front one written on. Distinct from ArtifactsIcon's layers and DocIcon's single page. */
export function PagesIcon({ size, ...rest }: IconProps) {
  return (
    <svg {...base(size, rest)}>
      <path d="M5.5 2h6.5A1.5 1.5 0 0 1 13.5 3.5V11" />
      <rect x="2.5" y="4.5" width="8.5" height="9.5" rx="1.5" />
      <path d="M4.9 7.9h3.7M4.9 10.7h2.4" />
    </svg>
  );
}

// ---- Lucide shapes the house set has no drawing for. Names say what they
// mean in Michi; one concept, one export. Add here, never import lucide-react
// elsewhere.
export const MicIcon = fromLucide(Mic, 'MicIcon');
export const AlarmIcon = fromLucide(AlarmClock, 'AlarmIcon');
/** Check now: Today's refresh. */
export const RefreshIcon = fromLucide(RefreshCw, 'RefreshIcon');
export const AppWindowIcon = fromLucide(AppWindow, 'AppWindowIcon');
export const ArchiveRestoreIcon = fromLucide(ArchiveRestore, 'ArchiveRestoreIcon');
export const ArrowDownIcon = fromLucide(ArrowDown, 'ArrowDownIcon');
export const ArrowLeftIcon = fromLucide(ArrowLeft, 'ArrowLeftIcon');
export const ArrowRightIcon = fromLucide(ArrowRight, 'ArrowRightIcon');
export const ArrowUpIcon = fromLucide(ArrowUp, 'ArrowUpIcon');
/** Opens a pane, page, thread or Manage inside Michi. */
export const ArrowUpRightIcon = fromLucide(ArrowUpRight, 'ArrowUpRightIcon');
export const AtSignIcon = fromLucide(AtSign, 'AtSignIcon');
export const BellIcon = fromLucide(Bell, 'BellIcon');
export const BellRingIcon = fromLucide(BellRing, 'BellRingIcon');
export const BellOffIcon = fromLucide(BellOff, 'BellOffIcon');
export const BrainIcon = fromLucide(Brain, 'BrainIcon');
export const CalendarIcon = fromLucide(Calendar, 'CalendarIcon');
export const CalendarRangeIcon = fromLucide(CalendarRange, 'CalendarRangeIcon');
export const ChartIcon = fromLucide(ChartColumn, 'ChartIcon');
/** Close every fold of a list; ExpandAllIcon opens them. */
export const CollapseAllIcon = fromLucide(ChevronsDownUp, 'CollapseAllIcon');
export const ExpandAllIcon = fromLucide(ChevronsUpDown, 'ExpandAllIcon');
export const CircleIcon = fromLucide(Circle, 'CircleIcon');
/** A file that could not be read. */
export const FileMissingIcon = fromLucide(FileX, 'FileMissingIcon');
export const CircleChevronDownIcon = fromLucide(CircleChevronDown, 'CircleChevronDownIcon');
export const CodeIcon = fromLucide(Code, 'CodeIcon');
/** Side by side. */
export const ColumnsIcon = fromLucide(Columns2, 'ColumnsIcon');
export const CornerDownRightIcon = fromLucide(CornerDownRight, 'CornerDownRightIcon');
export const CornerUpLeftIcon = fromLucide(CornerUpLeft, 'CornerUpLeftIcon');
/** Goes back to the passage a sent quote was taken from (QuoteChip). */
export const QuoteSourceIcon = fromLucide(CornerLeftUp, 'QuoteSourceIcon');
export const CpuIcon = fromLucide(Cpu, 'CpuIcon');

/*
 * Makers' marks for the model picker, one colour (currentColor) like every
 * other icon here; they name whose model a chat runs. Claude and Gemini are
 * simple-icons (CC0), OpenAI is lobe-icons' mono mark (MIT, LobeHub), and
 * Kiro's ghost is the figure of kiro.dev/icon.svg with its eyes cut out.
 * Each fills about as much of its box as a Lucide shape does.
 */
const markBox = (size: IconSize | undefined, viewBox: string, rest: Omit<IconProps, 'size'>): React.SVGProps<SVGSVGElement> => ({
  fill: 'currentColor',
  ...box(size, viewBox, rest),
});

export function ClaudeMarkIcon({ size, ...rest }: IconProps) {
  return <svg {...markBox(size, '-1.5 -1.5 27 27', rest)}><path d="m4.7144 15.9555 4.7174-2.6471.079-.2307-.079-.1275h-.2307l-.7893-.0486-2.6956-.0729-2.3375-.0971-2.2646-.1214-.5707-.1215-.5343-.7042.0546-.3522.4797-.3218.686.0608 1.5179.1032 2.2767.1578 1.6514.0972 2.4468.255h.3886l.0546-.1579-.1336-.0971-.1032-.0972L6.973 9.8356l-2.55-1.6879-1.3356-.9714-.7225-.4918-.3643-.4614-.1578-1.0078.6557-.7225.8803.0607.2246.0607.8925.686 1.9064 1.4754 2.4893 1.8336.3643.3035.1457-.1032.0182-.0728-.164-.2733-1.3539-2.4467-1.445-2.4893-.6435-1.032-.17-.6194c-.0607-.255-.1032-.4674-.1032-.7285L6.287.1335 6.6997 0l.9957.1336.419.3642.6192 1.4147 1.0018 2.2282 1.5543 3.0296.4553.8985.2429.8318.091.255h.1579v-.1457l.1275-1.706.2368-2.0947.2307-2.6957.0789-.7589.3764-.9107.7468-.4918.5828.2793.4797.686-.0668.4433-.2853 1.8517-.5586 2.9021-.3643 1.9429h.2125l.2429-.2429.9835-1.3053 1.6514-2.0643.7286-.8196.85-.9046.5464-.4311h1.0321l.759 1.1293-.34 1.1657-1.0625 1.3478-.8804 1.1414-1.2628 1.7-.7893 1.36.0729.1093.1882-.0183 2.8535-.607 1.5421-.2794 1.8396-.3157.8318.3886.091.3946-.3278.8075-1.967.4857-2.3072.4614-3.4364.8136-.0425.0304.0486.0607 1.5482.1457.6618.0364h1.621l3.0175.2247.7892.522.4736.6376-.079.4857-1.2142.6193-1.6393-.3886-3.825-.9107-1.3113-.3279h-.1822v.1093l1.0929 1.0686 2.0035 1.8092 2.5075 2.3314.1275.5768-.3218.4554-.34-.0486-2.2039-1.6575-.85-.7468-1.9246-1.621h-.1275v.17l.4432.6496 2.3436 3.5214.1214 1.0807-.17.3521-.6071.2125-.6679-.1214-1.3721-1.9246L14.38 17.959l-1.1414-1.9428-.1397.079-.674 7.2552-.3156.3703-.7286.2793-.6071-.4614-.3218-.7468.3218-1.4753.3886-1.9246.3157-1.53.2853-1.9004.17-.6314-.0121-.0425-.1397.0182-1.4328 1.9672-2.1796 2.9446-1.7243 1.8456-.4128.164-.7164-.3704.0667-.6618.4008-.5889 2.386-3.0357 1.4389-1.882.929-1.0868-.0062-.1579h-.0546l-6.3385 4.1164-1.1293.1457-.4857-.4554.0608-.7467.2307-.2429 1.9064-1.3114Z" /></svg>;
}

export function OpenAIMarkIcon({ size, ...rest }: IconProps) {
  return <svg {...markBox(size, '-1.5 -1.5 27 27', rest)}><path fillRule="evenodd" d="M9.205 8.658v-2.26c0-.19.072-.333.238-.428l4.543-2.616c.619-.357 1.356-.523 2.117-.523 2.854 0 4.662 2.212 4.662 4.566 0 .167 0 .357-.024.547l-4.71-2.759a.797.797 0 00-.856 0l-5.97 3.473zm10.609 8.8V12.06c0-.333-.143-.57-.429-.737l-5.97-3.473 1.95-1.118a.433.433 0 01.476 0l4.543 2.617c1.309.76 2.189 2.378 2.189 3.948 0 1.808-1.07 3.473-2.76 4.163zM7.802 12.703l-1.95-1.142c-.167-.095-.239-.238-.239-.428V5.899c0-2.545 1.95-4.472 4.591-4.472 1 0 1.927.333 2.712.928L8.23 5.067c-.285.166-.428.404-.428.737v6.898zM12 15.128l-2.795-1.57v-3.33L12 8.658l2.795 1.57v3.33L12 15.128zm1.796 7.23c-1 0-1.927-.332-2.712-.927l4.686-2.712c.285-.166.428-.404.428-.737v-6.898l1.974 1.142c.167.095.238.238.238.428v5.233c0 2.545-1.974 4.472-4.614 4.472zm-5.637-5.303l-4.544-2.617c-1.308-.761-2.188-2.378-2.188-3.948A4.482 4.482 0 014.21 6.327v5.423c0 .333.143.571.428.738l5.947 3.449-1.95 1.118a.432.432 0 01-.476 0zm-.262 3.9c-2.688 0-4.662-2.021-4.662-4.519 0-.19.024-.38.047-.57l4.686 2.71c.286.167.571.167.856 0l5.97-3.448v2.26c0 .19-.07.333-.237.428l-4.543 2.616c-.619.357-1.356.523-2.117.523zm5.899 2.83a5.947 5.947 0 005.827-4.756C22.287 18.339 24 15.84 24 13.296c0-1.665-.713-3.282-1.998-4.448.119-.5.19-.999.19-1.498 0-3.401-2.759-5.947-5.946-5.947-.642 0-1.26.095-1.88.31A5.962 5.962 0 0010.205 0a5.947 5.947 0 00-5.827 4.757C1.713 5.447 0 7.945 0 10.49c0 1.666.713 3.283 1.998 4.448-.119.5-.19 1-.19 1.499 0 3.401 2.759 5.946 5.946 5.946.642 0 1.26-.095 1.88-.309a5.96 5.96 0 004.162 1.713z" /></svg>;
}

export function GeminiMarkIcon({ size, ...rest }: IconProps) {
  return <svg {...markBox(size, '-1.5 -1.5 27 27', rest)}><path d="M11.04 19.32Q12 21.51 12 24q0-2.49.93-4.68.96-2.19 2.58-3.81t3.81-2.55Q21.51 12 24 12q-2.49 0-4.68-.93a12.3 12.3 0 0 1-3.81-2.58 12.3 12.3 0 0 1-2.58-3.81Q12 2.49 12 0q0 2.49-.96 4.68-.93 2.19-2.55 3.81a12.3 12.3 0 0 1-3.81 2.58Q2.49 12 0 12q2.49 0 4.68.96 2.19.93 3.81 2.55t2.55 3.81" /></svg>;
}

export function KiroMarkIcon({ size, ...rest }: IconProps) {
  return <svg {...markBox(size, '160 160 880 880', rest)}><path fillRule="evenodd" d="M398.554 818.914C316.315 1001.03 491.477 1046.74 620.672 940.156C658.687 1059.66 801.052 970.473 852.234 877.795C964.787 673.567 919.318 465.357 907.64 422.374C827.637 129.443 427.623 128.946 358.8 423.865C342.651 475.544 342.402 534.18 333.458 595.051C328.986 625.86 325.507 645.488 313.83 677.785C306.873 696.424 297.68 712.819 282.773 740.645C259.915 783.881 269.604 867.113 387.87 823.883L399.051 818.914H398.554Z M636.123 549.353C603.328 549.353 598.359 510.097 598.359 486.742C598.359 465.623 602.086 448.977 609.293 438.293C615.504 428.852 624.697 424.131 636.123 424.131C647.555 424.131 657.492 428.852 664.447 438.541C672.398 449.474 676.623 466.12 676.623 486.742C676.623 525.998 661.471 549.353 636.375 549.353H636.123Z M771.24 549.353C738.445 549.353 733.477 510.097 733.477 486.742C733.477 465.623 737.203 448.977 744.41 438.293C750.621 428.852 759.814 424.131 771.24 424.131C782.672 424.131 792.609 428.852 799.564 438.541C807.516 449.474 811.74 466.12 811.74 486.742C811.74 525.998 796.588 549.353 771.492 549.353H771.24Z" /></svg>;
}
export const DiffIcon = fromLucide(Diff, 'DiffIcon');
export const ErrorIcon = fromLucide(CircleAlert, 'ErrorIcon');
export const EyeIcon = fromLucide(Eye, 'EyeIcon');
export const EyeOffIcon = fromLucide(EyeOff, 'EyeOffIcon');
export const FilePlusIcon = fromLucide(FilePlus, 'FilePlusIcon');
export const FlagIcon = fromLucide(Flag, 'FlagIcon');
export const FolderInputIcon = fromLucide(FolderInput, 'FolderInputIcon');
/** Every project: where a Bot that is not tied to one works. */
export const FoldersIcon = fromLucide(Folders, 'FoldersIcon');
export const GanttIcon = fromLucide(ChartGantt, 'GanttIcon');
export const GaugeIcon = fromLucide(Gauge, 'GaugeIcon');
export const GripIcon = fromLucide(GripVertical, 'GripIcon');
export const HandIcon = fromLucide(Hand, 'HandIcon');
// What Today's ✦ steps look like in an item's menu (companionIntents.ts), and the menu's thumbs.
export const CalendarClockIcon = fromLucide(CalendarClock, 'CalendarClockIcon');
export const FileSearchIcon = fromLucide(FileSearch, 'FileSearchIcon');
export const ListChecksIcon = fromLucide(ListChecks, 'ListChecksIcon');
export const MessageSquarePlusIcon = fromLucide(MessageSquarePlus, 'MessageSquarePlusIcon');
export const MessageSquareTextIcon = fromLucide(MessageSquareText, 'MessageSquareTextIcon');
export const NotebookPenIcon = fromLucide(NotebookPen, 'NotebookPenIcon');
export const PanelRightIcon = fromLucide(PanelRight, 'PanelRightIcon');
export const PanelRightOpenIcon = fromLucide(PanelRightOpen, 'PanelRightOpenIcon');
export const PenLineIcon = fromLucide(PenLine, 'PenLineIcon');
export const SearchCodeIcon = fromLucide(SearchCode, 'SearchCodeIcon');
export const ThumbsDownIcon = fromLucide(ThumbsDown, 'ThumbsDownIcon');
export const ThumbsUpIcon = fromLucide(ThumbsUp, 'ThumbsUpIcon');
export const BackupIcon = fromLucide(HardDriveDownload, 'BackupIcon');
export const FileCodeIcon = fromLucide(FileCode, 'FileCodeIcon');
export const HashIcon = fromLucide(Hash, 'HashIcon');
export const HelpIcon = fromLucide(CircleHelp, 'HelpIcon');
export const HistoryIcon = fromLucide(History, 'HistoryIcon');
export const ImageOffIcon = fromLucide(ImageOff, 'ImageOffIcon');
export const InfoIcon = fromLucide(Info, 'InfoIcon');
export const KanbanIcon = fromLucide(Kanban, 'KanbanIcon');
export const KeyIcon = fromLucide(KeyRound, 'KeyIcon');
export const KeyboardIcon = fromLucide(Keyboard, 'KeyboardIcon');
/** This computer, beside ServerIcon's remote machines. */
export const LaptopIcon = fromLucide(Laptop, 'LaptopIcon');
export const GridIcon = fromLucide(LayoutGrid, 'GridIcon');
export const IdeaIcon = fromLucide(Lightbulb, 'IdeaIcon');
export const ListIcon = fromLucide(List, 'ListIcon');
export const FilterIcon = fromLucide(ListFilter, 'FilterIcon');
export const LockIcon = fromLucide(LockKeyhole, 'LockIcon');
export const MailIcon = fromLucide(Mail, 'MailIcon');
export const MaximizeIcon = fromLucide(Maximize2, 'MaximizeIcon');
export const MergeIcon = fromLucide(GitMerge, 'MergeIcon');
export const MinimizeIcon = fromLucide(Minimize2, 'MinimizeIcon');
export const MinusIcon = fromLucide(Minus, 'MinusIcon');
export const MonitorIcon = fromLucide(Monitor, 'MonitorIcon');
export const MoreIcon = fromLucide(Ellipsis, 'MoreIcon');
export const MoveRightIcon = fromLucide(MoveRight, 'MoveRightIcon');
export const NoteIcon = fromLucide(StickyNote, 'NoteIcon');
export const PaletteIcon = fromLucide(Palette, 'PaletteIcon');
export const PauseIcon = fromLucide(Pause, 'PauseIcon');
/** OpenRouter in the model picker: one address in front of many providers. */
export const NetworkIcon = fromLucide(Network, 'NetworkIcon');
export const PilcrowIcon = fromLucide(Pilcrow, 'PilcrowIcon');
export const PinIcon = fromLucide(Pin, 'PinIcon');
export const PinOffIcon = fromLucide(PinOff, 'PinOffIcon');
export const PullRequestIcon = fromLucide(GitPullRequest, 'PullRequestIcon');
export const QuoteIcon = fromLucide(Quote, 'QuoteIcon');
export const RowsIcon = fromLucide(Rows3, 'RowsIcon');
export const RulerIcon = fromLucide(Ruler, 'RulerIcon');
export const ScissorsIcon = fromLucide(Scissors, 'ScissorsIcon');
export const ServerIcon = fromLucide(Server, 'ServerIcon');
export const ServerOffIcon = fromLucide(ServerOff, 'ServerOffIcon');
export const SlidersIcon = fromLucide(SlidersHorizontal, 'SlidersIcon');
export const SortIcon = fromLucide(ArrowUpDown, 'SortIcon');
export const SquareCheckIcon = fromLucide(SquareCheck, 'SquareCheckIcon');
export const SquareCloseIcon = fromLucide(SquareX, 'SquareCloseIcon');
export const StarIcon = fromLucide(Star, 'StarIcon');
export const StarOffIcon = fromLucide(StarOff, 'StarOffIcon');
export const TableIcon = fromLucide(Table2, 'TableIcon');
export const TagIcon = fromLucide(Tag, 'TagIcon');
export const TagsIcon = fromLucide(Tags, 'TagsIcon');
export const TypeIcon = fromLucide(Type, 'TypeIcon');
export const UndoIcon = fromLucide(Undo2, 'UndoIcon');
export const WarningIcon = fromLucide(TriangleAlert, 'WarningIcon');
export const AlertCircleIcon = fromLucide(CircleAlert, 'AlertCircleIcon');
/** DeepSeek in the model picker. */
export const WavesIcon = fromLucide(Waves, 'WavesIcon');
export const WhitespaceIcon = fromLucide(Space, 'WhitespaceIcon');
export const WorkflowIcon = fromLucide(Workflow, 'WorkflowIcon');
export const RepeatIcon = fromLucide(Repeat, 'RepeatIcon');
export const WrapTextIcon = fromLucide(WrapText, 'WrapTextIcon');
export const ZoomInIcon = fromLucide(ZoomIn, 'ZoomInIcon');
export const ZoomOutIcon = fromLucide(ZoomOut, 'ZoomOutIcon');
