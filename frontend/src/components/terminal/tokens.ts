export type TerminalPalette = 'bone' | 'slate' | 'white' | 'monokai' | 'gruvbox' | 'black';

export interface TerminalTokens {
  /** Canvas background — the paper. */
  bg: string;
  /**
   * Recessed surface — darker than `bg`, used for focused inputs / inset
   * wells on dark themes (the composer sinks in when focused). On light
   * themes this is unused (light composer focus is hardcoded near-white).
   */
  bgDeep: string;
  /** Raised surface (cards, sidebar, top/status bars). */
  surface: string;
  /** Alt-surface (subtle fill — focused row, active tab bg). */
  alt: string;
  /** Slightly darker alt, rarely used. */
  alt2: string;
  /** Hairline divider color. */
  line: string;
  /** Strong divider (header underlines, SVG strokes). */
  lineS: string;
  /** Primary foreground / text. */
  fg: string;
  /** Secondary text that must stay easy to read. ≥4.5:1 on bg/surface/alt. */
  mid: string;
  /** Quiet text that still carries information: captions, timestamps, counts,
   *  hints, metadata. ≥4.5:1 on bg/surface/alt. */
  muted: string;
  /** Not for information: placeholders, disabled states, decorative glyphs
   *  (· › ▸) and idle icon affordances. ≥3:1 on bg/surface/alt. */
  faint: string;
  /** Brand accent (focus ring, prompt glyph, brand mark). */
  accent: string;
  /** Accent fill — pale tinted background for accent-bordered chips. */
  accentF: string;
  /** Amber — waiting on the person, selection. */
  select: string;
  /** Selection fill — pale amber background. */
  selectF: string;
  /** Emerald — done, success and unread marks. */
  digest: string;
  /** Its fill — pale green background. */
  digestF: string;
  /**
   * The digest hue for a thin mark: the sidebar's 2px unread rail. The light
   * palettes' digest has run's lightness, so on a line that thin the two read
   * alike; theirs is lighter, at 3:1 on bg, surface and alt. Absent: `digest`.
   */
  digestMark?: string;
  /** Tool calls, merge edges, synthesize: the quiet ink, so the many tool
   *  lines of a turn recede and only the four status hues carry colour. */
  mauve: string;
  /** Tool fill — the chrome fill. */
  mauveF: string;
  /** Error / destructive. */
  danger: string;
  /**
   * Something is running right now: a streaming turn, a working agent, a
   * running workflow. The palette's own accent, with motion and a spinner
   * telling it from the current item; where the accent is the ink (White,
   * Black) or reads as failed (Bone's rust), a quiet steel blue of its own, so
   * running neither reads as text nor stands at the ink's full contrast. Fixed per palette, not the user's
   * accent, so a picked accent never makes running read as failed, waiting
   * or done.
   */
  run: string;
  /** Run fill — the palette's accent fill, or the steel's pale fill. */
  runF: string;
}

export const BONE: TerminalTokens = {
  bg: '#fdfdfc', bgDeep: '#ffffff', surface: '#ffffff', alt: '#efece5', alt2: '#e8e4d8',
  line: '#d8d2c4', lineS: '#b5ac98', fg: '#1a1916', mid: '#5a544a',
  muted: '#70695d', faint: '#8c877c',
  accent: '#b8451f', accentF: '#f4dccf',
  // Waiting, done and failed sit at other lightness than the rust accent, so
  // they stay apart for red-green colour blindness too (tokens.test.ts).
  select: '#b07600', selectF: '#f8eccf',
  digest: '#235f4c', digestF: '#d7e7df', digestMark: '#18964c',
  mauve: '#70695d', mauveF: '#efece5',
  danger: '#8a0219',
  // A steel like White's, not the rust accent: a rust dot read as failed beside the red one (owner
  // 2026-12-24). A step bluer than White's, so tritan vision tells it from Bone's green.
  run: '#4a5f86', runF: '#e9eef5',
};

export const SLATE: TerminalTokens = {
  bg: '#f3f4f6', bgDeep: '#ffffff', surface: '#ffffff', alt: '#e5e7eb', alt2: '#d8dbe1',
  line: '#d1d5db', lineS: '#9ca3af', fg: '#111827', mid: '#4b5563',
  muted: '#616876', faint: '#7d8491',
  accent: '#1a4d8f', accentF: '#dbeafe',
  select: '#b07600', selectF: '#fef3c7',
  digest: '#2f6b4e', digestF: '#d1fae5', digestMark: '#18964c',
  mauve: '#616876', mauveF: '#e5e7eb',
  danger: '#b91c1c',
  run: '#1a4d8f', runF: '#dbeafe',
};

/** Neutral greys with no warm or cool cast; the accent is the ink, and only state carries hue. */
export const WHITE: TerminalTokens = {
  bg: '#f7f7f7', bgDeep: '#ffffff', surface: '#ffffff', alt: '#f0f0f0', alt2: '#e5e5e5',
  line: '#e2e2e2', lineS: '#bdbdbd', fg: '#171717', mid: '#525252',
  muted: '#6b6b6b', faint: '#8a8a8a',
  accent: '#171717', accentF: '#ececec',
  select: '#ba7e15', selectF: '#f8f0e3',
  digest: '#207963', digestF: '#e6f3ef',
  mauve: '#6b6b6b', mauveF: '#f0f0f0',
  danger: '#a51105',
  run: '#3e5c84', runF: '#e9eef5',
};

export const MONOKAI: TerminalTokens = {
  bg: '#272822', bgDeep: '#1d1e19', surface: '#2d2e28', alt: '#383930', alt2: '#3e3f38',
  // Text tiers by APCA, which reads dark grounds better than WCAG 2: body
  // Lc 90 (near-white Lc 100 halates), mid about 72, muted about 57.
  line: '#49483e', lineS: '#75715e', fg: '#e9e9e3', mid: '#cecec6',
  muted: '#b4b4aa', faint: '#93907e',
  // Accent is Monokai's own cyan, not its green: green is already the done
  // hue, and sharing it made the active item, done marks and success/info
  // toasts indistinguishable.
  accent: '#66d9ef', accentF: '#12292e',
  // Done is a deeper green than Monokai's own, which read as the waiting
  // yellow for red-green colour blindness.
  select: '#e6db74', selectF: '#2a2810',
  digest: '#93c021', digestF: '#1a2210',
  mauve: '#b4b4aa', mauveF: '#383930',
  danger: '#f92672',
  run: '#66d9ef', runF: '#12292e',
};

export const GRUVBOX: TerminalTokens = {
  bg: '#282828', bgDeep: '#1d1d1d', surface: '#2e2e2e', alt: '#3c3836', alt2: '#504945',
  // The line is a step off alt2, which a border on that fill hid. Text tiers
  // by APCA, as on Monokai.
  line: '#5a524c', lineS: '#665c54', fg: '#ebdbb2', mid: '#d5c6a6',
  muted: '#c1b29a', faint: '#9b8f7c',
  // Accent is Gruvbox's own blue, not its yellow: yellow is the streaming /
  // selection hue, and sharing it hid which node was streaming vs. focused.
  accent: '#83a598', accentF: '#1e2826',
  // Done leans aqua: Gruvbox's own yellow-green read as the waiting yellow
  // for red-green colour blindness.
  select: '#fabd2f', selectF: '#2a2410',
  digest: '#80dba2', digestF: '#1e2210',
  mauve: '#c1b29a', mauveF: '#3c3836',
  danger: '#fb4934',
  run: '#83a598', runF: '#1e2826',
};

/** Near black with neutral greys; the accent is the ink, and only state carries hue. */
export const BLACK: TerminalTokens = {
  bg: '#0a0a0a', bgDeep: '#000000', surface: '#111111', alt: '#1b1b1b', alt2: '#232323',
  line: '#2b2b2b', lineS: '#3e3e3e', fg: '#e8e8e8', mid: '#c4c4c4',
  muted: '#adadad', faint: '#8a8a8a',
  accent: '#e8e8e8', accentF: '#262626',
  select: '#f8d380', selectF: '#302a1f',
  digest: '#4ea683', digestF: '#1a2621',
  mauve: '#adadad', mauveF: '#1b1b1b',
  danger: '#f84f33',
  run: '#8ea6c6', runF: '#19202a',
};

export const PALETTES: Record<TerminalPalette, TerminalTokens> = {
  bone: BONE,
  slate: SLATE,
  white: WHITE,
  monokai: MONOKAI,
  gruvbox: GRUVBOX,
  black: BLACK,
};

/** How far two of a chart's colours must stand apart to read as two (see apart). */
const SERIES_APART = 40;

/**
 * A chart's series after the first, which takes the accent: five hues per
 * palette that sit with it and stay apart from each other, each at least 3:1
 * on the page and its surface. No series takes a status hue (amber, green,
 * red), and each stands at least as far from one as two series stand from
 * each other, so a bar never reads as a warning; the last is the palette's
 * grey. Emitted as --term-chart-1…5, through chartSeriesFor.
 */
const CHART_SERIES: Record<TerminalPalette, readonly [string, string, string, string, string]> = {
  bone: ['#2563eb', '#0f766e', '#6d4aa8', '#be185d', '#8c877c'],
  slate: ['#0f766e', '#6d4aa8', '#c2410c', '#be185d', '#7d8491'],
  white: ['#2563eb', '#0e7490', '#7c3aed', '#be185d', '#8a8a8a'],
  monokai: ['#fd971f', '#ae81ff', '#5fd7a7', '#f4a6c0', '#a2a298'],
  gruvbox: ['#fe8019', '#d3869b', '#8ec07c', '#bdae93', '#928374'],
  black: ['#60a5fa', '#22d3ee', '#a78bfa', '#f472b6', '#8a8a8a'],
};

/**
 * Bot identity colors (owner 2026-12-18), the five Bot colors c1–c5 in
 * order: violet, blue, green, sand and pink, after the approved mock's hues
 * (docs/design/bots-2026-12-18/mock/head.html.txt). Each fills a Bot's mark,
 * so it reaches 3:1 on the page, its surface and the alternate fill, and
 * stands at least SERIES_APART from the other four and from the status hues
 * (waiting amber, done green, danger red): a Bot never reads as waiting or
 * failed. The light palettes darken the mock's to reach 3:1, and Gruvbox
 * turns its green toward aqua, away from its done green. Emitted as
 * --term-bot-1…5; they do not follow the accent.
 */
const BOT_HUES_LIGHT = ['#8b6be0', '#3a7fca', '#4a8f2f', '#a8743f', '#cf4f84'] as const;
const BOT_HUES_DARK = ['#b79cf0', '#79aee8', '#6cc4a1', '#d9a47e', '#e891b0'] as const;
const BOT_HUES: Record<TerminalPalette, readonly [string, string, string, string, string]> = {
  bone: BOT_HUES_LIGHT,
  slate: BOT_HUES_LIGHT,
  white: BOT_HUES_LIGHT,
  monokai: BOT_HUES_DARK,
  gruvbox: ['#b79cf0', '#79aee8', '#5fb9b3', '#d9a47e', '#e891b0'],
  black: BOT_HUES_DARK,
};

/**
 * Those hues for the accent in force. Series 1 is the accent itself, and an accent can be picked (violet is bone's
 * and slate's own third hue, mint sits on Monokai's green), which would draw two series in one colour. A hue the
 * accent sits on steps toward the foreground until it stands apart: its family is kept, and a step that way only
 * raises its contrast on the page. tokens.test.ts checks every palette against every accent on offer.
 */
function chartSeriesFor(palette: TerminalPalette, accent: string): string[] {
  const p = PALETTES[palette];
  const [chosen, fg] = [channels(accent), channels(p.fg)];
  return CHART_SERIES[palette].map((series) => {
    const hue = channels(series);
    if (apart(hue, chosen) >= SERIES_APART) return series;
    for (let n = 95; n > 0; n -= 5) {
      if (apart(blend(hue, fg, n / 100), chosen) >= SERIES_APART) {
        return `color-mix(in srgb, ${series} ${n}%, ${p.fg})`;
      }
    }
    return `color-mix(in srgb, ${series} 50%, ${p.fg})`;
  });
}

/** Accent hues offered for every palette, as [color, name]. */
export const ACCENT_HUES: ReadonlyArray<readonly [string, string]> = [
  ['#b8451f', 'rust'],
  ['#1a4d8f', 'ink'],
  ['#2f6b4e', 'moss'],
  ['#6d4aa8', 'violet'],
  ['#c48300', 'amber'],
  ['#a8261a', 'red'],
  ['#58c6a5', 'mint'],
  ['#10a37f', 'green'],
  ['#c15f3c', 'clay'],
  ['#00d9ff', 'cyan'],
  ['#ff2d95', 'pink'],
];

/** Resolve the active accent for a palette: user override or palette default. */
export function resolveAccent(
  overrides: Partial<Record<TerminalPalette, string>>,
  palette: TerminalPalette,
): string {
  return overrides[palette] ?? PALETTES[palette].accent;
}

export const DARK_PALETTES: ReadonlySet<TerminalPalette> = new Set<TerminalPalette>([
  'monokai',
  'gruvbox',
  'black',
]);

// Light pages use dark floating surfaces with a matching color temperature.
// Keep these separate from page tokens so text and native controls remain legible.
// Black's page is too near black for the derived raise, so it names its own.
const FLOATING_COLORS: Partial<Record<TerminalPalette, {
  bg: string; fg: string; mid: string; muted: string; line: string; hover: string; quote: string;
}>> = {
  slate: {
    bg: '#2f3a49', fg: '#eef3f9', mid: '#c2cfdf', muted: '#aabacd',
    line: '#4f6075', hover: '#3c4b5d', quote: '#26303d',
  },
  bone: {
    bg: '#39342f', fg: '#f5f0e7', mid: '#d0c5b6', muted: '#bcb0a1',
    line: '#595147', hover: '#484039', quote: '#302b26',
  },
  white: {
    bg: '#2b2b2b', fg: '#f2f2f2', mid: '#cfcfcf', muted: '#b8b8b8',
    line: '#4a4a4a', hover: '#3a3a3a', quote: '#222222',
  },
  black: {
    bg: '#2a2a2a', fg: '#e8e8e8', mid: '#c4c4c4', muted: '#c4c4c4',
    line: '#3d3d3d', hover: '#363636', quote: '#1f1f1f',
  },
};

// A dialog over its scrim (index.css .ui-modal-panel) draws no edge (owner
// 2026-11-16): the scrim darkens the page and the panel stands apart by its
// lighter surface, as a black shadow barely shows on a dark page. Black's page
// is too near black for the scrim to darken, so its dialogs lift their neutral
// ladder by this many levels per channel (owner 2026-12-08), to where Monokai
// and Gruvbox stand; tokens.test.ts holds every palette to that.
const DIALOG_LIFT: Partial<Record<TerminalPalette, number>> = { black: 0x13 };

/** The grounds and lines inside a dialog: the palette's own, lifted where DIALOG_LIFT says. */
function dialogVarsFor(palette: TerminalPalette): Record<string, string> {
  const p = PALETTES[palette];
  const by = DIALOG_LIFT[palette] ?? 0;
  const lift = (hex: string) => by === 0 ? hex
    : `#${channels(hex).map((c) => Math.min(255, c + by).toString(16).padStart(2, '0')).join('')}`;
  return {
    '--term-dialog-surface': lift(p.surface),
    '--term-dialog-alt': lift(p.alt),
    '--term-dialog-alt2': lift(p.alt2),
    '--term-dialog-line': lift(p.line),
    '--term-dialog-line-s': lift(p.lineS),
    '--term-dialog-accent-f': lift(p.accentF),
    '--term-dialog-mauve-f': lift(p.mauveF),
  };
}

/** The frame's line (--term-pane-line): the palette's line, 54% of it over its surface. */
function paneLineFor(palette: TerminalPalette): string {
  const p = PALETTES[palette];
  return `#${blend(channels(p.line), channels(p.surface), 0.54).map((c) => Math.round(c).toString(16).padStart(2, '0')).join('')}`;
}

/** How see-through the user bubble is (bubbleLiftFor). */
export const BUBBLE_LIFT_ALPHA = 0.16;

/**
 * The user bubble (--term-user-bubble-alt): an ink that, laid over
 * the palette's surface at BUBBLE_LIFT_ALPHA, is its alt, the ground a card
 * has. See-through instead of alt itself, because an unfocused pane sinks
 * only its surface (owner 2026-11-17): an opaque alt bubble would stay where
 * it was, and on the light palettes, whose panes sink toward alt2, end up
 * lighter than the pane around it. A plain colour for the reason
 * --term-pane-line is one.
 */
function bubbleLiftFor(palette: TerminalPalette): string {
  const p = PALETTES[palette];
  const surface = channels(p.surface);
  const ink = channels(p.alt).map((alt, i) => Math.round(surface[i] + (alt - surface[i]) / BUBBLE_LIFT_ALPHA));
  return `rgba(${ink.join(', ')}, ${BUBBLE_LIFT_ALPHA})`;
}

/** How much text colour a reply's bubble carries, and how much accent the user's (chatBubblesFor). */
const CHAT_REPLY_TINT = 0.08;
const CHAT_USER_TINT = 0.24;

/**
 * The bubbles of a messenger conversation (chatBubbles.css; owner 2027-01-01,
 * mocks/bubble-lift B): the reply's fill, the user's fill and the accent words
 * inside them. At 4% and 18% the reply's bubble stood 1.08:1 off Black's pane;
 * at 10% Bone's and White's muted text in it misses 4.5:1. Gruvbox needs the
 * user's 24%, or its two bubbles read as one grey. Bone's reply takes its
 * card's warm ground instead, which a grey fill clashed with. All see-through,
 * as bubbleLiftFor is, and its accent words lift for these fills alone, so an
 * ordinary pane's links keep their colour.
 */
function chatBubblesFor(palette: TerminalPalette, accent: string): Record<string, string> {
  const p = PALETTES[palette];
  const [fg, hue] = [channels(p.fg), channels(accent)];
  // The pane, and the docked Michi panel, whose ground is a dialog's.
  const fills = [p.surface, dialogVarsFor(palette)['--term-dialog-surface']].map(channels).flatMap((ground) => [
    palette === 'bone' ? channels(p.alt) : blend(fg, ground, CHAT_REPLY_TINT),
    blend(hue, ground, CHAT_USER_TINT),
  ]);
  return {
    '--term-chat-reply-bg': palette === 'bone' ? bubbleLiftFor(palette) : `rgba(${fg.join(', ')}, ${CHAT_REPLY_TINT})`,
    '--term-chat-user-bg': `rgba(${hue.join(', ')}, ${CHAT_USER_TINT})`,
    '--term-chat-accent-text': accentTextFor(palette, accent, fills),
  };
}

/**
 * Error TEXT colour. On the dark palettes danger reads only 3.1–4.3:1 on
 * bg/surface/alt (Monokai 3.1–3.9, Gruvbox 3.4–4.3) — fine for icons and
 * fills, too dim for words — so there it mixes 55:45 toward the foreground
 * (4.8:1 or better). The light palettes' danger already clears 5.2:1 and is
 * used as is. tokens.test.ts checks the 4.5:1 floor.
 */
export function dangerTextFor(palette: TerminalPalette): string {
  const p = PALETTES[palette];
  return DARK_PALETTES.has(palette) ? `color-mix(in srgb, ${p.danger} 55%, ${p.fg})` : p.danger;
}

/**
 * Waiting TEXT colour (the Needs you and Paused chips, an asking count; icons
 * and fills keep --term-waiting). The light palettes' amber reads only
 * 2.6–3.2:1 on surface, alt and its own waiting fill, so there it mixes 65:35
 * toward the foreground (4.7:1 or better). The dark palettes' amber already
 * clears the floor and is used as is. tokens.test.ts checks the 4.5:1 floor.
 */
export function waitingTextFor(palette: TerminalPalette): string {
  const p = PALETTES[palette];
  return DARK_PALETTES.has(palette) ? p.select : `color-mix(in srgb, ${p.select} 65%, ${p.fg})`;
}

/** sRGB channels (0–255) of a #rrggbb colour: the palettes and every accent on offer. */
function channels(hex: string): number[] {
  return [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));
}

/** `color-mix(in srgb, a w, b)` as the browser blends it: the encoded channels, unrounded. */
function blend(a: number[], b: number[], weightOfA: number): number[] {
  return a.map((channel, i) => channel * weightOfA + b[i] * (1 - weightOfA));
}

/** How far apart two hues read, as plain sRGB distance: violet and bone's own third hue are 0 apart, Monokai's green
 * and mint 18, bone's blue and ink 23, slate's orange and rust 22. Under SERIES_APART two series read as one colour. */
function apart(a: number[], b: number[]): number {
  return Math.hypot(...a.map((channel, i) => channel - b[i]));
}

/** WCAG 2 contrast ratio of two sRGB colours. */
function contrast(a: number[], b: number[]): number {
  const luminance = (rgb: number[]) => {
    const [red, green, blue] = rgb.map((channel) => {
      const c = channel / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
  };
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/**
 * The accent itself where it reaches `floor` on every ground, else the least
 * step toward the foreground that does, in 5% steps, so a picked hue keeps
 * its look: `color-mix(in srgb, <accent> 95%, <fg>)`, then 90% and on.
 * `toward` names another colour to step to (accentButtonFor's fill under
 * the foreground's ink steps to the surface).
 */
function liftedAccent(p: TerminalTokens, accent: string, grounds: number[][], floor: number, toward = p.fg): string {
  const [hue, end] = [channels(accent), channels(toward)];
  for (let n = 100; n > 0; n -= 5) {
    const color = blend(hue, end, n / 100);
    if (grounds.every((ground) => contrast(color, ground) >= floor)) {
      return n === 100 ? accent : `color-mix(in srgb, ${accent} ${n}%, ${toward})`;
    }
  }
  return toward;
}

/**
 * Accent TEXT colour: links, the active label, @ and michi:// chips. Fills,
 * borders, bars and glyphs keep --term-accent. Several accents miss 4.5:1 as
 * words (Bone's rust on its chip fill, most picked hues on the dark palettes),
 * so the accent lifts toward the foreground until it reaches 4.5:1 on every
 * ground accent words sit on: bg, surface, alt, the pale accent fill, and the
 * @ chip's accent tint at rest (12%) and hovered (18%) over bg and surface.
 * `more` adds grounds of one place (chatBubblesFor).
 */
function accentTextFor(palette: TerminalPalette, accent: string, more: number[][] = []): string {
  const p = PALETTES[palette];
  const hue = channels(accent);
  const [bg, surface] = [channels(p.bg), channels(p.surface)];
  const chips = [0.12, 0.18].flatMap((tint) => [blend(hue, bg, tint), blend(hue, surface, tint)]);
  return liftedAccent(p, accent, [bg, surface, channels(p.alt), channels(p.accentF), ...chips, ...more], 4.5);
}

/**
 * The keyboard focus ring: opaque and in the accent, at 3:1 against bg,
 * surface and alt. Every default accent draws it plain; a picked hue that
 * misses 3:1 lifts toward the foreground, the way accentTextFor reaches 4.5:1.
 */
function focusRingFor(palette: TerminalPalette, accent: string): string {
  const p = PALETTES[palette];
  return `2px solid ${liftedAccent(p, accent, [p.bg, p.surface, p.alt].map(channels), 3)}`;
}

/**
 * An accent fill that carries ink: its fill, its ink and its hover fill for
 * the accent in force. Everything that wears the accent with ink on it reads
 * them: counts, a switch that is on, a tick, matched words, the armed key of
 * the terminal key bar, the chosen option of an accent Segmented, Mantine's
 * filled primary (accentFills.css.test.js keeps the list). The primary
 * button no longer wears the accent, on the desktop or the phone
 * (primaryButtonFor). Every palette's own accent reads the
 * surface's ink at 4.5:1 or more, so there the fill is the accent under the
 * surface's ink. A picked hue can miss it either way (cyan under Bone's
 * white ink reads 1.7:1, ink blue under Gruvbox's dark ink 1.6:1), so:
 * - the ink is the surface where it reads 4.5:1 on the hue, else whichever of
 *   the surface and the foreground reads better on it;
 * - where that ink still misses, the fill steps away from it in 5% steps
 *   (toward the foreground under the surface's ink, toward the surface under
 *   the foreground's) until it reads, so a picked hue keeps its look;
 * - hovering steps the fill 12% further the same way, never toward its ink.
 * Of the 30 picked pairs that miss, 19 change ink only and 11 step the fill,
 * none below 70% of the hue. tokens.test.ts checks every palette and accent.
 */
function accentButtonFor(palette: TerminalPalette, accent: string): { bg: string; fg: string; hover: string } {
  const p = PALETTES[palette];
  const hue = channels(accent);
  const onSurfaceInk = contrast(channels(p.surface), hue);
  const inkIsFg = onSurfaceInk < 4.5 && contrast(channels(p.fg), hue) > onSurfaceInk;
  const [ink, away] = inkIsFg ? (['fg', 'surface'] as const) : (['surface', 'fg'] as const);
  return {
    bg: liftedAccent(p, accent, [channels(p[ink])], 4.5, p[away]),
    fg: `var(--term-${ink})`,
    hover: `color-mix(in srgb, var(--term-accent-btn-bg) 88%, var(--term-${away}))`,
  };
}

/**
 * The primary button (`<Button variant="primary">` and the composer's Send):
 * its fill, its ink and its hover fill (owner 2026-12-23, replacing "the
 * primary button keeps the accent" of 2026-12-13). The fill is the palette's
 * text colour and the ink its page colour, the same rule in every palette and
 * under any picked accent: colour is left to states. Hovering and pressing
 * step the fill 12% toward the ink, the step the accent and danger buttons
 * take; the ink still reads on it at 8.7:1 where it is lowest, on Gruvbox
 * (tokens.test.ts holds it to 4.5:1). Plain colours, not var() or
 * color-mix(): a dialog and the docked Michi panel restate the grounds, and
 * the button is the same in both. The phone layout draws the same button
 * (owner 2026-12-23).
 */
function primaryButtonFor(palette: TerminalPalette): { bg: string; fg: string; hover: string } {
  const p = PALETTES[palette];
  const hover = blend(channels(p.fg), channels(p.bg), 0.88);
  return { bg: p.fg, fg: p.bg, hover: `#${hover.map((c) => Math.round(c).toString(16).padStart(2, '0')).join('')}` };
}

/** The composer's Stop: fill, ink and hover fill. Running's where the palette's accent is its ink, else the accent button's. */
function stopButtonFor(palette: TerminalPalette): Record<'--term-stop-btn-bg' | '--term-stop-btn-fg' | '--term-stop-btn-hover', string> {
  const p = PALETTES[palette];
  if (p.accent !== p.fg) {
    return { '--term-stop-btn-bg': 'var(--term-accent-btn-bg)', '--term-stop-btn-fg': 'var(--term-accent-btn-fg)', '--term-stop-btn-hover': 'var(--term-accent-btn-hover)' };
  }
  return { '--term-stop-btn-bg': p.run, '--term-stop-btn-fg': 'var(--term-surface)', '--term-stop-btn-hover': 'color-mix(in srgb, var(--term-stop-btn-bg) 88%, var(--term-fg))' };
}

/**
 * Build a CSS custom-property map for a palette + user overrides.
 * Apply these as `style={cssVarsFor(...)}` on the shell root; all terminal
 * components read `var(--term-fg)` etc.
 *
 * Font tokens are NOT emitted here — prefs.tsx sets --ui-face, --font-mono
 * and --message-code-font, index.css builds --ui-font from --ui-face on :root
 * and on each [lang|=zh|ja|ko] element, and message typography is handled by
 * the .terminal-message CSS scope in index.css.
 */
export function cssVarsFor(
  palette: TerminalPalette,
  accent: string,
): Record<string, string> {
  const p = PALETTES[palette];
  const isLight = !DARK_PALETTES.has(palette);
  const floating = FLOATING_COLORS[palette] ?? null;
  const barGround = floating ? channels(floating.bg) : blend(channels(p.surface), channels(p.fg), 0.92);
  const accentButton = accentButtonFor(palette, accent);
  const primaryButton = primaryButtonFor(palette);
  return {
    '--term-bg': p.bg,
    '--term-page-bg': p.bg,
    // Native controls on page-colored surfaces (the phone selection sheet).
    '--term-color-scheme': isLight ? 'light' : 'dark',
    // A recessed well below the page (agent-block payload output).
    '--term-bg-deep': p.bgDeep,
    '--term-surface': p.surface,
    '--term-sidebar-tint': `color-mix(in srgb, ${p.surface} 88%, #ffffff)`,
    '--term-alt': p.alt,
    '--term-alt2': p.alt2,
    // A control on that raised ground (WorkRow.css .chat-ground): white paper on the light palettes, a step
    // further up on the dark ones. No edge draws it (owner 2026-12-24).
    '--term-field': isLight ? p.surface : `color-mix(in srgb, ${p.fg} 8%, ${p.alt})`,
    // What an unfocused pane's surface sinks toward (usePaneShellStyle's
    // recede): the well below the page on the dark palettes, and the darkest
    // alternate surface on the light ones, whose bgDeep is white and would
    // lift the pane instead. Only the surface sinks; the text it holds does
    // not change.
    '--term-recede-fill': isLight ? p.alt2 : p.bgDeep,
    '--term-hover-bg': p.alt,
    // Inside a dialog (index.css .ui-modal-panel); see dialogVarsFor.
    ...dialogVarsFor(palette),
    // The composer looks the same focused or not (owner 2026-12-17): the
    // recessed well in dark palettes, the white raised card in light ones.
    '--term-composer-bg': isLight ? 'rgba(255, 255, 255, 1)' : p.bgDeep,
    '--term-composer-bg-focus': isLight ? 'rgba(255, 255, 255, 1)' : p.bgDeep,
    '--term-composer-border': isLight
      ? '1px solid rgba(0, 0, 0, 0.18)'
      : '1px solid var(--term-line-s)',
    '--term-composer-border-focus': isLight
      ? '1px solid rgba(0, 0, 0, 0.18)'
      : '1px solid var(--term-line-s)',
    '--term-composer-shadow': isLight
      ? '0 1px 2px rgba(0, 0, 0, 0.08), 0 12px 34px rgba(0, 0, 0, 0.08)'
      : 'inset 0 1px 0 rgba(255, 255, 255, 0.05), inset 0 1px 3px rgba(0, 0, 0, 0.5)',
    '--term-composer-shadow-muted': isLight
      ? '0 1px 2px rgba(0, 0, 0, 0.04), 0 10px 28px rgba(0, 0, 0, 0.035)'
      : 'none',
    // Elevation for FLOATING overlays (selection bar, its morph composer) that
    // sit *above* content — always an OUTER drop, never inset. Distinct from
    // --term-composer-shadow, whose dark variant is intentionally `inset`
    // (a recessed input well) because the Pane Composer is embedded in the pane,
    // not floating. Reusing the composer token here made the popup read as
    // carved-inward in dark. Light matches the composer's approved soft drop.
    '--term-float-shadow': isLight
      ? '0 1px 2px rgba(0, 0, 0, 0.08), 0 12px 34px rgba(0, 0, 0, 0.08)'
      : '0 2px 8px rgba(0, 0, 0, 0.55), 0 16px 40px rgba(0, 0, 0, 0.4)',
    // Surface of a floating card over reading text (the branch hover card),
    // worn with --term-float-shadow: the pane surface in light themes, one
    // step lighter in dark ones, where a raised surface reads as lighter.
    '--term-float-bg': isLight ? p.surface : `color-mix(in srgb, ${p.surface} 40%, ${p.alt})`,
    // A toast's surface, worn with --term-float-shadow: the pane surface in
    // light themes, the second raised step in dark ones, which --term-surface
    // all but matched on a dark page (owner, 2026-11-23).
    '--term-toast-bg': isLight ? p.surface : p.alt2,
    // The dim behind modals and drawers (index.css --scrim-modal). It darkens
    // what is behind: the palette's own ink on light pages, so it stays warm
    // on Bone and cool on Slate, and black on dark pages, where a wash of the
    // page colour would only fade the text.
    '--term-scrim': isLight
      ? `color-mix(in srgb, ${p.fg} 20%, transparent)`
      : 'color-mix(in srgb, black 42%, transparent)',
    // Dimmed sibling cards on Map: dark palettes keep a higher floor so secondary
    // text and badges stay legible against dark canvas backgrounds.
    '--map-card-dim': isLight ? '0.62' : '0.74',
    '--term-line': p.line,
    '--term-line-s': p.lineS,
    // The one line of the docked frame: between panes, left of the browser
    // dock and round the docked Michi panel (owner 2026-12-23). Worked out
    // here from the palette's own line and surface, so it is the same colour
    // inside the panel, whose grounds restate --term-line and --term-surface.
    '--term-pane-line': paneLineFor(palette),
    // What I said (owner 2026-12-23, the phone too): the card's ground,
    // --term-alt, as a see-through ink, so it still sinks with an unfocused
    // pane (bubbleLiftFor).
    '--term-user-bubble-alt': bubbleLiftFor(palette),
    // A messenger conversation's two bubbles and the accent words in them; see chatBubblesFor.
    ...chatBubblesFor(palette, accent),
    '--term-fg': p.fg,
    '--term-mid': p.mid,
    '--term-muted': p.muted,
    '--term-faint': p.faint,
    // Accent is an override (user-picked) layered over palette default.
    '--term-accent': accent,
    // Accent words (fills, borders and glyphs keep --term-accent); see accentTextFor.
    '--term-accent-text': accentTextFor(palette, accent),
    // The one keyboard focus ring (index.css holds its fallback); see focusRingFor.
    '--focus-ring': focusRingFor(palette, accent),
    // An accent fill that carries ink (a count, an on switch, a tick): fill, ink
    // and hover fill; see accentButtonFor.
    '--term-accent-btn-bg': accentButton.bg,
    '--term-accent-btn-fg': accentButton.fg,
    '--term-accent-btn-hover': accentButton.hover,
    // The primary button and Send: the text colour under the page colour, and
    // its hover fill (owner 2026-12-23); see primaryButtonFor.
    '--term-primary-btn-bg': primaryButton.bg,
    '--term-primary-btn-fg': primaryButton.fg,
    '--term-primary-btn-hover': primaryButton.hover,
    // Stop: the accent button, except where the accent is the ink (White,
    // Black), where a solid ink square glared beside a running pane; there it
    // fills with running under the surface's ink (TK-Q16).
    ...stopButtonFor(palette),
    '--term-accent-f': p.accentF,
    '--term-run': p.run,
    '--term-run-f': p.runF,
    '--term-select': p.select,
    '--term-select-f': p.selectF,
    // Waiting on you: the select hue, which also marks selection and pins in the sidebar.
    '--term-waiting': p.select,
    '--term-waiting-f': p.selectF,
    // Waiting text (icons and fills keep --term-waiting); see waitingTextFor.
    '--term-waiting-text': waitingTextFor(palette),
    '--term-digest': p.digest,
    '--term-digest-f': p.digestF,
    '--term-digest-mark': p.digestMark ?? p.digest,
    '--term-mauve': p.mauve,
    '--term-mauve-f': p.mauveF,
    ...Object.fromEntries(chartSeriesFor(palette, accent).map((color, i) => [`--term-chart-${i + 1}`, color])),
    ...Object.fromEntries(BOT_HUES[palette].map((color, i) => [`--term-bot-${i + 1}`, color])),
    '--term-danger': p.danger,
    // Error text (icons and fills keep --term-danger); see dangerTextFor.
    '--term-danger-text': dangerTextFor(palette),
    // The filled danger button (<Button variant="primary" danger>): solid
    // danger under --on-accent on the light palettes; on the dark ones, where
    // that ink reads about 4:1, the soft danger fill with danger words.
    '--term-danger-btn-bg': isLight ? 'var(--term-danger)' : 'var(--term-danger-f)',
    '--term-danger-btn-fg': isLight ? 'var(--on-accent)' : 'var(--term-danger-text)',
    '--term-danger-btn-hover': isLight
      ? 'color-mix(in srgb, var(--term-danger) 88%, var(--term-fg))'
      : 'color-mix(in srgb, var(--term-danger) 14%, var(--term-surface))',
    // Motion tokens (--t-*) are palette-independent and live only in index.css :root.
    // Floating surfaces stay dark: cool blue-gray on Slate, warm graphite on Bone,
    // neutral graphite on White,
    // and a raised shade of the page on the dark palettes.
    // Shared by selection bars/composers, batch actions and transient notices.
    '--sel-bar-bg': floating?.bg ?? `color-mix(in srgb, ${p.surface} 92%, ${p.fg})`,
    '--sel-bar-fg': floating?.fg ?? p.fg,
    '--sel-bar-mid': floating?.mid ?? p.mid,
    // Raising a dark surface reduces contrast; use the brighter text level for metadata.
    '--sel-bar-muted': floating?.muted ?? p.mid,
    '--sel-bar-line': floating?.line ?? `color-mix(in srgb, ${p.surface} 80%, ${p.fg})`,
    '--sel-bar-hover': floating?.hover ?? `color-mix(in srgb, ${p.fg} 8%, transparent)`,
    // A focus mark on the bar: the accent at 3:1 on it. The light palettes'
    // accents are dark hues that vanish on their dark bar, so they take its ink.
    '--sel-bar-focus': floating?.fg ?? liftedAccent(p, accent, [blend(channels(p.surface), channels(p.fg), 0.92)], 3),
    // The desktop selection composer's tone: a comment's amber (--term-select)
    // or a branch's mauve, at 3:1 on the bar so its edge reads as its focus.
    '--sel-bar-comment': liftedAccent(p, p.select, [barGround], 3, floating?.fg ?? p.fg),
    '--sel-bar-branch': liftedAccent(p, p.mauve, [barGround], 3, floating?.fg ?? p.fg),
    '--sel-bar-shadow': isLight
      ? '0 2px 6px rgba(16, 24, 32, 0.09), 0 12px 26px rgba(16, 24, 32, 0.14)'
      : 'var(--term-float-shadow)',
    '--sel-bar-color-scheme': 'dark',
    '--sel-bar-quote-bg': floating?.quote ?? 'color-mix(in srgb, var(--term-bg) 45%, var(--sel-bar-bg))',
  };
}
