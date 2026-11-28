/**
 * The browser tab's icon with Michi's state on it (BrowserTabStatus): a dot
 * at the top right while something waits for the user, a ring at the bottom
 * right while a turn runs. Each is drawn once per palette on a canvas from
 * the page's own icon and kept as a data URL; idle is the plain icon.
 */

/** What the icon marks. The plain icon has none. */
export type FaviconMark = 'waiting' | 'running';

/**
 * The palette's colours for the marks: waiting `--term-waiting`, running
 * `--term-run` (TK-05), and a halo of `--term-bg` around either, light on the
 * light palettes and dark on the dark ones, that keeps it apart from the
 * icon and the browser's tab strip.
 */
export interface FaviconMarkColors {
  waiting: string;
  running: string;
  halo: string;
}

/** The mark colours from the palette's tokens (cssVarsFor, as the shell applies them). */
export function faviconMarkColors(tokens: Readonly<Record<string, string>>): FaviconMarkColors {
  return { waiting: tokens['--term-waiting'], running: tokens['--term-run'], halo: tokens['--term-bg'] };
}

/** The drawing's side in pixels: the tab shows 16 CSS px, so 32 or more device pixels. */
const SIZE = 64;
/** A mark's centre, this far in from the icon's edges, with its halo reaching both. */
const INSET = 15;
const HALO_RADIUS = 15;
const DOT_RADIUS = 11;
/** The running ring's centre line and width: from 5 to 11px out. */
const RING_RADIUS = 8;
const RING_WIDTH = 6;

function disc(context: CanvasRenderingContext2D, x: number, y: number, radius: number, color: string): void {
  context.beginPath();
  context.arc(x, y, radius, 0, Math.PI * 2);
  context.fillStyle = color;
  context.fill();
}

/** `icon` with `mark`, as a PNG data URL; null where no canvas can draw it. */
export function drawStatusFavicon(icon: CanvasImageSource, mark: FaviconMark, colors: FaviconMarkColors): string | null {
  const canvas = document.createElement('canvas');
  canvas.width = SIZE;
  canvas.height = SIZE;
  let context: CanvasRenderingContext2D | null = null;
  try {
    context = canvas.getContext('2d');
  } catch {
    return null;
  }
  if (!context) return null;
  context.drawImage(icon, 0, 0, SIZE, SIZE);
  const x = SIZE - INSET;
  const y = mark === 'waiting' ? INSET : SIZE - INSET;
  disc(context, x, y, HALO_RADIUS, colors.halo);
  if (mark === 'waiting') {
    disc(context, x, y, DOT_RADIUS, colors.waiting);
  } else {
    context.beginPath();
    context.arc(x, y, RING_RADIUS, 0, Math.PI * 2);
    context.lineWidth = RING_WIDTH;
    context.strokeStyle = colors.running;
    context.stroke();
  }
  try {
    return canvas.toDataURL('image/png');
  } catch {
    // An icon from another origin taints the canvas.
    return null;
  }
}

function loadIcon(src: string): Promise<CanvasImageSource | null> {
  return new Promise((resolve) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => resolve(null);
    image.src = src;
  });
}

type LoadIcon = (src: string) => Promise<CanvasImageSource | null>;
type DrawIcon = (icon: CanvasImageSource, mark: FaviconMark, colors: FaviconMarkColors) => string | null;

/** Palettes and marks kept at once; a palette has two, so this holds every palette's. */
const MAX_DRAWN = 16;

/** One icon's marked forms, each drawn once per mark and colours. */
export class StatusFavicons {
  private readonly src: string;
  private readonly load: LoadIcon;
  private readonly draw: DrawIcon;
  private icon: Promise<CanvasImageSource | null> | null = null;
  private readonly drawn = new Map<string, string | null>();

  constructor(src: string, load: LoadIcon = loadIcon, draw: DrawIcon = drawStatusFavicon) {
    this.src = src;
    this.load = load;
    this.draw = draw;
  }

  /** The icon with `mark` as a data URL, or null when it cannot be drawn (no canvas, the icon did not load). */
  async href(mark: FaviconMark, colors: FaviconMarkColors): Promise<string | null> {
    const key = `${mark} ${colors.waiting} ${colors.running} ${colors.halo}`;
    const held = this.drawn.get(key);
    if (held !== undefined) return held;
    const icon = await (this.icon ??= this.load(this.src));
    if (!icon) {
      // Loaded again for the next mark: the server may be back.
      this.icon = null;
      return null;
    }
    if (!this.drawn.has(key)) {
      if (this.drawn.size >= MAX_DRAWN) this.drawn.clear();
      this.drawn.set(key, this.draw(icon, mark, colors));
    }
    return this.drawn.get(key) ?? null;
  }
}

const byIcon = new Map<string, StatusFavicons>();

/** The marked forms of the icon at `src`, shared by every mount. */
export function statusFaviconsFor(src: string): StatusFavicons {
  let favicons = byIcon.get(src);
  if (!favicons) {
    favicons = new StatusFavicons(src);
    byIcon.set(src, favicons);
  }
  return favicons;
}

/** The page's icon link (index.html's `<link rel="icon">`). */
export function faviconLink(): HTMLLinkElement | null {
  return document.querySelector<HTMLLinkElement>('link[rel~="icon"]');
}
