import { describe, expect, it } from 'vitest';
import { ACCENT_HUES, BUBBLE_LIFT_ALPHA, DARK_PALETTES, PALETTES, cssVarsFor, dangerTextFor } from './tokens';
import { MANAGE_LINK_TYPE, manageFileType } from './manage/tokens';

/** A six-digit hex colour, or the sRGB channels (0–255) of a blend. */
type Color = string | readonly number[];

function relativeLuminance(color: Color): number {
  const channels = typeof color === 'string' ? color.match(/[0-9a-f]{2}/gi)?.map((channel) => parseInt(channel, 16)) : color;
  if (!channels || channels.length !== 3) throw new Error(`Expected a six-digit hex color, got ${color}`);
  const [red, green, blue] = channels.map((channel) => channel / 255).map((channel) =>
    channel <= 0.04045
      ? channel / 12.92
      : ((channel + 0.055) / 1.055) ** 2.4,
  );
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

function contrastRatio(foreground: Color, background: Color): number {
  const foregroundLuminance = relativeLuminance(foreground);
  const backgroundLuminance = relativeLuminance(background);
  return (
    Math.max(foregroundLuminance, backgroundLuminance) + 0.05
  ) / (
    Math.min(foregroundLuminance, backgroundLuminance) + 0.05
  );
}

describe('cssVarsFor — scrim', () => {
  it('dims with the palette’s ink on light palettes and with black on dark ones', () => {
    for (const palette of Object.keys(PALETTES) as Array<keyof typeof PALETTES>) {
      const scrim = cssVarsFor(palette, PALETTES[palette].accent)['--term-scrim'];
      expect(scrim).toBe(DARK_PALETTES.has(palette)
        ? 'color-mix(in srgb, black 42%, transparent)'
        : `color-mix(in srgb, ${PALETTES[palette].fg} 20%, transparent)`);
    }
  });
});

describe('cssVarsFor — what I said, on the desktop', () => {
  it('is the card’s ground over the palette’s surface, and see-through so it sinks with an unfocused pane', () => {
    const hex = (colour: string) => [1, 3, 5].map((at) => parseInt(colour.slice(at, at + 2), 16));
    for (const palette of Object.keys(PALETTES) as Array<keyof typeof PALETTES>) {
      const bubble = cssVarsFor(palette, PALETTES[palette].accent)['--term-user-bubble-alt'];
      const [, r, g, b, alpha] = /^rgba\((\d+), (\d+), (\d+), ([\d.]+)\)$/.exec(bubble) ?? [];
      expect(Number(alpha), palette).toBe(BUBBLE_LIFT_ALPHA);
      const over = (ground: number[]) => [r, g, b].map((ink, i) => Math.round(Number(ink) * BUBBLE_LIFT_ALPHA + ground[i] * (1 - BUBBLE_LIFT_ALPHA)));
      // On a focused pane it is --term-alt, the ground a card has (owner 2026-12-23).
      expect(over(hex(PALETTES[palette].surface)), palette).toEqual(hex(PALETTES[palette].alt));
      // On a pane sunk all the way (owner 2026-11-17) it is still a step from the pane, on the side it was on.
      const sunk = hex(DARK_PALETTES.has(palette) ? PALETTES[palette].bgDeep : PALETTES[palette].alt2);
      const step = over(sunk).map((channel, i) => channel - sunk[i]);
      expect(step.every((d) => (DARK_PALETTES.has(palette) ? d > 0 : d < 0)), `${palette} ${step}`).toBe(true);
    }
  });
});

describe('cssVarsFor — the frame’s line', () => {
  it('is the palette’s line at 54% over its surface, a plain colour that reads the same on any ground', () => {
    const lines = Object.fromEntries((Object.keys(PALETTES) as Array<keyof typeof PALETTES>)
      .map((palette) => [palette, cssVarsFor(palette, PALETTES[palette].accent)['--term-pane-line']]));
    // No var() and no color-mix(): inside the docked Michi panel --term-line and --term-surface are a dialog's
    // (index.css .ui-raised-grounds), and a value worked out there would differ from the line between panes.
    expect(lines).toEqual({
      bone: '#eae7df', slate: '#e6e8ec', white: '#efefef', monokai: '#3c3c34', gruvbox: '#46413e', black: '#1f1f1f',
    });
    for (const palette of Object.keys(PALETTES) as Array<keyof typeof PALETTES>) {
      expect(lines[palette]).not.toBe(PALETTES[palette].surface);
      expect(lines[palette]).not.toBe(PALETTES[palette].line);
    }
  });
});

type Vision = 'normal' | 'protan' | 'deutan' | 'tritan';

/** Machado, Oliveira and Fernandes (2009) dichromat matrices, severity 1, applied in linear sRGB. */
const VISION: Record<Exclude<Vision, 'normal'>, number[]> = {
  protan: [0.152286, 1.052583, -0.204868, 0.114503, 0.786281, 0.099216, -0.003882, -0.048116, 1.051998],
  deutan: [0.367322, 0.860646, -0.227968, 0.280085, 0.672501, 0.047413, -0.01182, 0.04294, 0.968881],
  tritan: [1.255528, -0.076749, -0.178779, -0.078411, 0.930809, 0.147602, 0.004733, 0.691367, 0.3039],
};

/** Linear sRGB (0–1) of a six-digit hex colour as a person with this vision sees it. */
function linearAs(hex: string, vision: Vision): number[] {
  const linear = [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255)
    .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  if (vision === 'normal') return linear;
  const m = VISION[vision];
  return [0, 1, 2].map((row) => Math.min(1, Math.max(0, m[row * 3] * linear[0] + m[row * 3 + 1] * linear[1] + m[row * 3 + 2] * linear[2])));
}

/** CIELAB (D65) of linear sRGB. */
function lab([r, g, b]: number[]): number[] {
  const f = (t: number) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);
  const [x, y, z] = [
    f((0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047),
    f(0.2126729 * r + 0.7151522 * g + 0.072175 * b),
    f((0.0193339 * r + 0.119192 * g + 0.9503041 * b) / 1.08883),
  ];
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}

/** CIEDE2000: how far apart two colours look. Under 5 they read as one; 8 or more tells them apart. */
function deltaE2000(one: number[], two: number[]): number {
  const [L1, a1, b1] = lab(one);
  const [L2, a2, b2] = lab(two);
  const rad = Math.PI / 180;
  const cBar = (Math.hypot(a1, b1) + Math.hypot(a2, b2)) / 2;
  const g = 0.5 * (1 - Math.sqrt(cBar ** 7 / (cBar ** 7 + 25 ** 7)));
  const [a1p, a2p] = [a1 * (1 + g), a2 * (1 + g)];
  const [c1, c2] = [Math.hypot(a1p, b1), Math.hypot(a2p, b2)];
  const hue = (b: number, a: number) => (a === 0 && b === 0 ? 0 : (Math.atan2(b, a) / rad + 360) % 360);
  const [h1, h2] = [hue(b1, a1p), hue(b2, a2p)];
  let dh = c1 * c2 === 0 ? 0 : h2 - h1;
  if (dh > 180) dh -= 360; else if (dh < -180) dh += 360;
  const dH = 2 * Math.sqrt(c1 * c2) * Math.sin((dh * rad) / 2);
  const lBar = (L1 + L2) / 2;
  const cpBar = (c1 + c2) / 2;
  let hBar = h1 + h2;
  if (c1 * c2 !== 0) hBar = Math.abs(h1 - h2) > 180 ? (h1 + h2 < 360 ? (h1 + h2 + 360) / 2 : (h1 + h2 - 360) / 2) : (h1 + h2) / 2;
  const t = 1 - 0.17 * Math.cos((hBar - 30) * rad) + 0.24 * Math.cos(2 * hBar * rad) + 0.32 * Math.cos((3 * hBar + 6) * rad) - 0.2 * Math.cos((4 * hBar - 63) * rad);
  const sl = 1 + (0.015 * (lBar - 50) ** 2) / Math.sqrt(20 + (lBar - 50) ** 2);
  const [sc, sh] = [1 + 0.045 * cpBar, 1 + 0.015 * cpBar * t];
  const rt = -Math.sin(2 * 30 * Math.exp(-(((hBar - 275) / 25) ** 2)) * rad) * 2 * Math.sqrt(cpBar ** 7 / (cpBar ** 7 + 25 ** 7));
  const [dl, dc] = [(L2 - L1) / sl, (c2 - c1) / sc];
  return Math.sqrt(dl ** 2 + dc ** 2 + (dH / sh) ** 2 + rt * dc * (dH / sh));
}

/** The smallest CIEDE2000 between two hues across ordinary vision and the three dichromacies. */
function apartForEveryone(a: string, b: string): number {
  return Math.min(...(['normal', 'protan', 'deutan', 'tritan'] as const).map((vision) => deltaE2000(linearAs(a, vision), linearAs(b, vision))));
}

describe.each(Object.entries(PALETTES))('%s palette readability', (name, p) => {
  const grounds = [p.bg, p.surface, p.alt];

  // muted carries information (timestamps, counts, hints) so it must clear AA;
  // faint is reserved for placeholders, disabled states and decorative glyphs.
  it('keeps every text level readable on every ground', () => {
    for (const g of grounds) {
      expect(contrastRatio(p.fg, g)).toBeGreaterThanOrEqual(7);
      expect(contrastRatio(p.mid, g)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(p.muted, g)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(p.faint, g)).toBeGreaterThanOrEqual(3);
    }
  });

  it('keeps the four text levels visibly stepped', () => {
    const on = (c: string) => contrastRatio(c, p.bg);
    expect(on(p.fg) / on(p.mid)).toBeGreaterThan(1.2);
    expect(on(p.mid) / on(p.muted)).toBeGreaterThan(1.2);
    expect(on(p.muted) / on(p.faint)).toBeGreaterThan(1.2);
  });

  it('keeps the accent, waiting, done and failed apart for every common colour vision', () => {
    // The four hues that carry state, compared as people with ordinary vision and
    // with each dichromacy see them (Machado 2009), by CIEDE2000.
    const hues = { accent: p.accent, waiting: p.select, done: p.digest, failed: p.danger };
    const entries = Object.entries(hues);
    for (const [i, [one, a]] of entries.entries()) {
      for (const [other, b] of entries.slice(i + 1)) {
        expect(apartForEveryone(a, b), `${one} vs ${other}`).toBeGreaterThanOrEqual(8);
      }
    }
  });

  it('draws tool calls and merges in the quiet ink, not a hue of their own', () => {
    expect(p.mauve).toBe(p.muted);
  });

  it('reads --on-accent (the canvas) on accent and digest fills', () => {
    expect(contrastRatio(p.bg, p.accent)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(p.bg, p.digest)).toBeGreaterThanOrEqual(4.5);
  });

  it('draws the unread rail at 3:1 on bg, surface and alt, apart from running', () => {
    const mark = cssVarsFor(name as keyof typeof PALETTES, p.accent)['--term-digest-mark'];
    for (const g of [p.bg, p.surface, p.alt]) expect(contrastRatio(mark, g)).toBeGreaterThanOrEqual(3);
    // Beside a running rail the unread rail must not read as another one, for any common colour vision.
    expect(apartForEveryone(mark, p.run)).toBeGreaterThanOrEqual(8);
  });

  it('reads the accent button ink (the surface) on its accent fill', () => {
    // Counts, an on switch, a tick.
    expect(contrastRatio(p.surface, p.accent)).toBeGreaterThanOrEqual(4.5);
  });

  // The palette's own accent and every hue the user can pick instead.
  const accents = [p.accent, ...ACCENT_HUES.map(([hue]) => hue)];
  const varsFor = (accent: string) => cssVarsFor(name as keyof typeof PALETTES, accent);

  /** N of a derived accent colour: 100 for the accent itself, else its `color-mix(… N%, fg)` step. */
  function stepOf(color: string, accent: string): number {
    if (color === accent) return 100;
    const n = color.match(new RegExp(`^color-mix\\(in srgb, ${accent} (\\d+)%, ${p.fg}\\)$`))?.[1];
    if (!n) throw new Error(`Expected ${accent} or a step of it toward ${p.fg}, got ${color}`);
    return Number(n);
  }

  /** The lowest contrast, on the grounds, of the accent mixed n% with fg. */
  const lowest = (accent: string, n: number, grounds: Color[]) =>
    Math.min(...grounds.map((ground) => contrastRatio(blend(accent, p.fg, n / 100), ground)));

  it('reads accent words at 4.5:1 on every accent ground, lifting a hue only the 5% steps toward fg it needs', () => {
    for (const accent of accents) {
      // The page, cards, chrome, the pale accent fill, and the @ chip's tint
      // at rest (12%) and hovered (18%) over the page and over cards.
      const grounds = [p.bg, p.surface, p.alt, p.accentF,
        ...[0.12, 0.18].flatMap((tint) => [blend(accent, p.bg, tint), blend(accent, p.surface, tint)])];
      const n = stepOf(varsFor(accent)['--term-accent-text'], accent);
      expect(lowest(accent, n, grounds), accent).toBeGreaterThanOrEqual(4.5);
      for (let less = n + 5; less <= 100; less += 5) {
        expect(lowest(accent, less, grounds), `${accent} at ${less}%`).toBeLessThan(4.5);
      }
    }
  });

  it('parts a messenger’s two bubbles from the pane and from each other, with muted and accent words at 4.5:1 on them (owner 2027-01-01)', () => {
    const over = (fill: string, ground: string) => {
      const [, r, g, b, alpha] = /^rgba\((\d+), (\d+), (\d+), ([\d.]+)\)$/.exec(fill) ?? [];
      return [r, g, b].map((ink, i) => Number(ink) * Number(alpha) + parseInt(ground.slice(1 + 2 * i, 3 + 2 * i), 16) * (1 - Number(alpha)));
    };
    for (const accent of accents) {
      const vars = varsFor(accent);
      const words = stepOf(vars['--term-chat-accent-text'], accent);
      // A pane, and the docked Michi panel, whose ground is a dialog's.
      for (const ground of [p.surface, vars['--term-dialog-surface']]) {
        const reply = over(vars['--term-chat-reply-bg'], ground);
        const mine = over(vars['--term-chat-user-bg'], ground);
        expect(contrastRatio(reply, ground)).toBeGreaterThanOrEqual(1.15);
        expect(contrastRatio(p.muted, reply)).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(p.fg, mine), accent).toBeGreaterThanOrEqual(4.5);
        expect(lowest(accent, words, [reply, mine]), accent).toBeGreaterThanOrEqual(4.5);
        // As bot-mode-bubbles.spec.ts asks of the painted page.
        if (accent === p.accent) expect(Math.max(...reply.map((channel, i) => Math.abs(channel - mine[i])))).toBeGreaterThanOrEqual(12);
      }
    }
  });

  it('rings keyboard focus at 3:1 on bg, surface and alt: the default accent plain, a hue only the steps it needs', () => {
    expect(varsFor(p.accent)['--focus-ring']).toBe(`2px solid ${p.accent}`);
    const grounds = [p.bg, p.surface, p.alt];
    for (const accent of accents) {
      const n = stepOf(varsFor(accent)['--focus-ring'].replace(/^2px solid /, ''), accent);
      expect(lowest(accent, n, grounds), accent).toBeGreaterThanOrEqual(3);
      for (let less = n + 5; less <= 100; less += 5) {
        expect(lowest(accent, less, grounds), `${accent} at ${less}%`).toBeLessThan(3);
      }
    }
  });

  it('runs in the palette’s own accent, or in a hue of its own where the accent is the ink or reads as failed', () => {
    if (p.accent === p.fg || name === 'bone') {
      // White and Black: ink-coloured running read as body text at the ink's
      // full contrast. Bone: its rust dot read as failed (owner 2026-12-24).
      // Running takes a hue apart from the text and the other states.
      for (const [state, hue] of Object.entries({ text: p.fg, tools: p.mauve, waiting: p.select, done: p.digest, failed: p.danger })) {
        expect(apartForEveryone(p.run, hue), `running vs ${state}`).toBeGreaterThanOrEqual(8);
      }
    } else {
      // Motion and a spinner tell it from the current item, and the accent test
      // above keeps it apart from waiting, done and failed.
      expect(p.run).toBe(p.accent);
    }
    // Running labels sit on the page and on cards; on alt it marks dots and bars.
    expect(contrastRatio(p.run, p.bg)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(p.run, p.surface)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(p.run, p.alt)).toBeGreaterThanOrEqual(3);
    expect(contrastRatio(p.run, p.runF)).toBeGreaterThanOrEqual(4.5);
  });

  it('emits running as its own variables, not the user-picked accent', () => {
    const vars = cssVarsFor(name as keyof typeof PALETTES, '#ff2d95');
    expect(vars['--term-run']).toBe(p.run);
    expect(vars['--term-run-f']).toBe(p.runF);
  });
});

/** `color-mix(in srgb, a w%, b)`: a straight per-channel blend of the encoded sRGB values, unrounded. */
function blend(a: string, b: string, weightOfA: number): number[] {
  const rgb = (hex: string) => [0, 2, 4].map((i) => parseInt(hex.replace('#', '').slice(i, i + 2), 16));
  const [x, y] = [rgb(a), rgb(b)];
  return x.map((c, i) => c * weightOfA + y[i] * (1 - weightOfA));
}

/** The blend as a hex colour. */
function mixSrgb(a: string, b: string, weightOfA: number): string {
  return `#${blend(a, b, weightOfA).map((c) => Math.round(c).toString(16).padStart(2, '0')).join('')}`;
}

/** A `#hex`, or a `color-mix(in srgb, #a N%, #b)` of two as its hex colour. */
function resolveMix(color: string): string {
  const mix = color.match(/^color-mix\(in srgb, (#[0-9a-f]{6}) (\d+)%, (#[0-9a-f]{6})\)$/i);
  return mix ? mixSrgb(mix[1], mix[3], Number(mix[2]) / 100) : color;
}

describe('--term-danger-text', () => {
  it('draws waiting on you in the select hue, whatever accent is picked', () => {
    for (const palette of ['monokai', 'gruvbox', 'bone', 'slate'] as const) {
      const vars = cssVarsFor(palette, '#ff2d95');
      expect([vars['--term-waiting'], vars['--term-waiting-f']]).toEqual([vars['--term-select'], vars['--term-select-f']]);
    }
  });

  it.each(Object.entries(PALETTES))('reads as text on every %s ground', (name, p) => {
    const text = resolveMix(cssVarsFor(name as keyof typeof PALETTES, p.accent)['--term-danger-text']);
    for (const g of [p.bg, p.surface, p.alt]) {
      expect(contrastRatio(text, g)).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe('the filled danger button', () => {
  /** A `#hex` or a `color-mix(in srgb, #a N%, #b)` of two. */
  const hex = (color: string) => {
    const mix = color.match(/^color-mix\(in srgb, (#[0-9a-f]{6}) (\d+)%, (#[0-9a-f]{6})\)$/i);
    return mix ? mixSrgb(mix[1], mix[3], Number(mix[2]) / 100) : color;
  };

  it.each(Object.entries(PALETTES))('reads its words at 4.5:1 on its fill and on its hover fill in %s', (name, p) => {
    const palette = name as keyof typeof PALETTES;
    // cssVarsFor writes references; --on-accent and --term-danger-f as index.css defines them.
    const refs: Record<string, string> = {
      '--term-danger': p.danger, '--term-fg': p.fg, '--term-surface': p.surface, '--on-accent': p.bg,
      '--term-danger-f': mixSrgb(p.danger, p.surface, 0.09), '--term-danger-text': hex(dangerTextFor(palette)),
    };
    const resolve = (value: string) => hex(value.replace(/var\((--[\w-]+)\)/g, (_, ref: string) => refs[ref]));
    const vars = cssVarsFor(palette, p.accent);
    const ink = resolve(vars['--term-danger-btn-fg']);
    for (const fill of [vars['--term-danger-btn-bg'], vars['--term-danger-btn-hover']]) {
      expect(contrastRatio(ink, resolve(fill))).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe('the primary button', () => {
  // Owner 2026-12-23: the text colour under the page colour, in every palette; the accent is left to states.
  const names = Object.keys(PALETTES) as Array<keyof typeof PALETTES>;
  const button = (palette: keyof typeof PALETTES, accent: string) => {
    const vars = cssVarsFor(palette, accent);
    return { bg: vars['--term-primary-btn-bg'], fg: vars['--term-primary-btn-fg'], hover: vars['--term-primary-btn-hover'] };
  };

  it.each(names)('fills %s’s with its text colour under its page colour', (name) => {
    const p = PALETTES[name];
    expect(button(name, p.accent)).toMatchObject({ bg: p.fg, fg: p.bg });
  });

  it('reads its ink at 4.5:1 on its fill and on its hover fill, in every palette', () => {
    for (const name of names) {
      const { bg, fg, hover } = button(name, PALETTES[name].accent);
      expect(contrastRatio(fg, bg), name).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(fg, hover), `${name}, hovered`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('hovers to a fill a step toward its ink: one that shows against the fill at rest', () => {
    for (const name of names) {
      const { bg, fg, hover } = button(name, PALETTES[name].accent);
      expect(hover, name).not.toBe(bg);
      // The 12% step of the accent and danger buttons, rounded to a plain colour.
      expect(hover, name).toBe(mixSrgb(bg, fg, 0.88));
      // Toward the ink, so the ink reads a little less on it than at rest, and the two fills tell apart.
      expect(contrastRatio(fg, hover), name).toBeLessThan(contrastRatio(fg, bg));
      expect(contrastRatio(hover, bg), name).toBeGreaterThanOrEqual(1.2);
    }
  });

  it('is written as plain colours: a dialog and the docked panel restate the grounds, and the button is the same there', () => {
    for (const name of names) {
      for (const value of Object.values(button(name, PALETTES[name].accent))) {
        expect(value, name).toMatch(/^#[0-9a-f]{6}$/);
        expect(value).not.toMatch(/var\(|color-mix\(/);
      }
    }
  });

  it('does not change with the picked accent', () => {
    for (const name of names) {
      const own = button(name, PALETTES[name].accent);
      expect(own.bg, name).toBe(PALETTES[name].fg);
      for (const [hue] of ACCENT_HUES) expect(button(name, hue), `${hue} in ${name}`).toEqual(own);
    }
  });
});

describe('the accent button', () => {
  // An accent fill that carries ink: counts, an on switch, a tick, Mantine's filled primary. The primary
  // button, on the desktop and the phone, is the block above.
  /** The sRGB channels, unrounded, of a `#hex` or of a `color-mix(in srgb, A N%, #b)` whose A is either. */
  function channelsOf(color: string): number[] {
    const mix = color.match(/^color-mix\(in srgb, (.+) (\d+)%, (#[0-9a-f]{6})\)$/i);
    if (!mix) {
      if (!/^#[0-9a-f]{6}$/i.test(color)) throw new Error(`Unsupported color: ${color}`);
      return [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16));
    }
    const [a, b, weight] = [channelsOf(mix[1]), channelsOf(mix[3]), Number(mix[2]) / 100];
    return a.map((channel, i) => channel * weight + b[i] * (1 - weight));
  }

  /** What cssVarsFor emits for the button, and the colours it comes to once its references are followed. */
  function button(palette: keyof typeof PALETTES, accent: string) {
    const p = PALETTES[palette];
    const vars = cssVarsFor(palette, accent);
    const [bg, fg, hover] = [vars['--term-accent-btn-bg'], vars['--term-accent-btn-fg'], vars['--term-accent-btn-hover']];
    const refs: Record<string, string> = { '--term-surface': p.surface, '--term-fg': p.fg, '--term-accent-btn-bg': bg };
    const resolve = (value: string) => channelsOf(value.replace(/var\((--[\w-]+)\)/g, (_, ref: string) => refs[ref]));
    return { bg, fg, hover, fill: resolve(bg), ink: resolve(fg), hoverFill: resolve(hover) };
  }

  const pairs = (Object.keys(PALETTES) as Array<keyof typeof PALETTES>).flatMap((palette) =>
    [PALETTES[palette].accent, ...ACCENT_HUES.map(([hue]) => hue)].map((accent) => [palette, accent] as const));

  it('reads its ink at 4.5:1 on its fill and on its hover fill, in every palette with every accent on offer', () => {
    for (const [palette, accent] of pairs) {
      const { ink, fill, hoverFill } = button(palette, accent);
      expect(contrastRatio(ink, fill), `${accent} in ${palette}`).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(ink, hoverFill), `${accent} in ${palette}, hovered`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it.each(Object.entries(PALETTES))('leaves %s’s own accent as it was: the accent under the surface’s ink, hovering a step toward the text', (name, p) => {
    expect(button(name as keyof typeof PALETTES, p.accent)).toMatchObject({
      bg: p.accent,
      fg: 'var(--term-surface)',
      hover: 'color-mix(in srgb, var(--term-accent-btn-bg) 88%, var(--term-fg))',
    });
  });

  it.each(Object.entries(PALETTES))('fills %s’s Stop with running where the accent is the ink, else with the accent button', (name, p) => {
    const vars = cssVarsFor(name as keyof typeof PALETTES, '#ff2d95');
    const stop = [vars['--term-stop-btn-bg'], vars['--term-stop-btn-fg'], vars['--term-stop-btn-hover']];
    if (p.accent !== p.fg) {
      expect(stop).toEqual(['var(--term-accent-btn-bg)', 'var(--term-accent-btn-fg)', 'var(--term-accent-btn-hover)']);
      return;
    }
    // A picked accent leaves it alone: running is the palette's, not the accent's.
    expect(stop).toEqual([p.run, 'var(--term-surface)', 'color-mix(in srgb, var(--term-stop-btn-bg) 88%, var(--term-fg))']);
    const hovered = blend(p.run, p.fg, 0.88);
    expect(contrastRatio(p.surface, p.run)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(p.surface, hovered)).toBeGreaterThanOrEqual(4.5);
  });

  it('keeps a picked hue: the ink changes before the fill does, and the fill steps only as far as 4.5:1 needs', () => {
    for (const [palette, accent] of pairs) {
      const p = PALETTES[palette];
      const { bg, fg, hover } = button(palette, accent);
      const onSurfaceInk = contrastRatio(p.surface, accent);
      // The surface's ink wherever it reads; else whichever of the two inks reads better on the hue.
      const inkIsFg = onSurfaceInk < 4.5 && contrastRatio(p.fg, accent) > onSurfaceInk;
      const [ink, away] = inkIsFg ? [p.fg, p.surface] : [p.surface, p.fg];
      expect(fg, `${accent} in ${palette}`).toBe(inkIsFg ? 'var(--term-fg)' : 'var(--term-surface)');
      // The fill is the hue, or the hue stepped away from its ink; hovering steps it further the same way.
      const step = bg === accent ? 100 : Number(bg.match(new RegExp(`^color-mix\\(in srgb, ${accent} (\\d+)%, ${away}\\)$`))?.[1]);
      expect(step, `${accent} in ${palette}: ${bg}`).toBeGreaterThanOrEqual(70);
      expect(hover).toBe(`color-mix(in srgb, var(--term-accent-btn-bg) 88%, var(--term-${inkIsFg ? 'surface' : 'fg'}))`);
      for (let less = step + 5; less <= 100; less += 5) {
        expect(contrastRatio(ink, blend(accent, away, less / 100)), `${accent} in ${palette} at ${less}%`).toBeLessThan(4.5);
      }
    }
  });

  it('takes the text’s ink on a light hue under a light surface and on a dark hue under a dark one', () => {
    // Cyan read 1.7:1 under Bone’s white ink, ink blue 1.6:1 under Gruvbox’s dark one.
    expect(button('bone', '#00d9ff')).toMatchObject({ bg: '#00d9ff', fg: 'var(--term-fg)' });
    expect(button('gruvbox', '#1a4d8f')).toMatchObject({ bg: '#1a4d8f', fg: 'var(--term-fg)' });
    // Clay misses under both inks on Gruvbox, so its fill steps toward the text under the surface’s ink.
    expect(button('gruvbox', '#c15f3c')).toMatchObject({ bg: `color-mix(in srgb, #c15f3c 70%, ${PALETTES.gruvbox.fg})`, fg: 'var(--term-surface)' });
  });
});

describe('--term-waiting-text', () => {
  it.each(Object.entries(PALETTES))('reads as text on every %s ground, its waiting fill included', (name, p) => {
    const text = resolveMix(cssVarsFor(name as keyof typeof PALETTES, p.accent)['--term-waiting-text']);
    for (const g of [p.bg, p.surface, p.alt, p.selectF]) {
      expect(contrastRatio(text, g)).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe('file-type badges', () => {
  /** A file of each badge family, and a link. */
  const badges = [...['notes.md', 'paper.pdf', 'sheet.csv', 'app.ts', 'data.json', 'photo.png'].map(manageFileType), MANAGE_LINK_TYPE];

  it.each(Object.entries(PALETTES))('reads each family label at 4.5:1 on its fill in %s, the accent family with any hue', (name, p) => {
    for (const accent of [p.accent, ...ACCENT_HUES.map(([hue]) => hue)]) {
      const vars = cssVarsFor(name as keyof typeof PALETTES, accent);
      const color = (token: string): Color => {
        const variable = token.match(/^var\((--[\w-]+)\)$/)?.[1];
        // index.css :root derives the danger fill; it is no palette variable.
        if (variable === '--term-danger-f') return blend(p.danger, p.surface, 0.09);
        const value = variable && vars[variable];
        if (!value) throw new Error(`No palette value for ${token}`);
        const mix = value.match(/^color-mix\(in srgb, (#[0-9a-f]{6}) (\d+)%, (#[0-9a-f]{6})\)$/i);
        return mix ? blend(mix[1], mix[3], Number(mix[2]) / 100) : value;
      };
      for (const { label, text, fill } of badges) {
        expect(contrastRatio(color(text), color(fill)), `${label} with ${accent}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});

describe('raised selection surfaces', () => {
  function resolveColor(value: string): string {
    if (value.startsWith('#')) return value;
    const match = value.match(/^color-mix\(in srgb, (#[0-9a-f]{6}) (\d+)%, (#[0-9a-f]{6})\)$/i);
    if (!match) throw new Error(`Unsupported color: ${value}`);
    return mixSrgb(match[1], match[3], Number(match[2]) / 100);
  }

  it.each(Object.entries(PALETTES))('keeps %s floating text readable and dark surfaces distinct', (name, p) => {
    const vars = cssVarsFor(name as keyof typeof PALETTES, p.accent);
    const background = resolveColor(vars['--sel-bar-bg']);
    for (const key of ['--sel-bar-fg', '--sel-bar-mid', '--sel-bar-muted']) {
      expect(contrastRatio(resolveColor(vars[key]), background)).toBeGreaterThanOrEqual(4.5);
    }
    expect(contrastRatio(resolveColor(vars['--sel-bar-focus']), background)).toBeGreaterThanOrEqual(3);
    for (const key of ['--sel-bar-comment', '--sel-bar-branch']) {
      expect(contrastRatio(resolveColor(vars[key]), background)).toBeGreaterThanOrEqual(3);
    }
    if (DARK_PALETTES.has(name as keyof typeof PALETTES)) {
      expect(relativeLuminance(background)).toBeGreaterThan(relativeLuminance(p.surface) + 0.015);
      expect(relativeLuminance(background)).toBeLessThan(0.1);
    } else {
      expect(relativeLuminance(background)).toBeLessThan(0.1);
      expect(vars['--sel-bar-color-scheme']).toBe('dark');
      for (const key of ['--sel-bar-mid', '--sel-bar-muted']) {
        expect(contrastRatio(resolveColor(vars[key]), resolveColor(vars['--sel-bar-quote-bg']))).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(resolveColor(vars[key]), resolveColor(vars['--sel-bar-hover']))).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('gives Slate a cool floating surface and Bone a warm one', () => {
    const slate = cssVarsFor('slate', PALETTES.slate.accent)['--sel-bar-bg'];
    const bone = cssVarsFor('bone', PALETTES.bone.accent)['--sel-bar-bg'];
    const rgb = (hex: string) => [1, 3, 5].map(start => parseInt(hex.slice(start, start + 2), 16));
    const [sr, sg, sb] = rgb(slate);
    const [br, bg, bb] = rgb(bone);
    expect(sb).toBeGreaterThan(sg);
    expect(sg).toBeGreaterThan(sr);
    expect(br).toBeGreaterThan(bg);
    expect(bg).toBeGreaterThan(bb);
  });
});

describe('Bot colors', () => {
  const channels = (hex: string) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));
  const apart = (a: string, b: string) => Math.hypot(...channels(a).map((c, i) => c - channels(b)[i]));

  it.each(Object.entries(PALETTES))('keeps the five %s Bot colors readable, apart, and off the status hues', (name, p) => {
    const vars = cssVarsFor(name as keyof typeof PALETTES, p.accent);
    const hues = [1, 2, 3, 4, 5].map((n) => vars[`--term-bot-${n}`]);
    for (const [i, hue] of hues.entries()) {
      expect(hue).toMatch(/^#[0-9a-f]{6}$/);
      for (const ground of [p.bg, p.surface, p.alt]) expect(contrastRatio(hue, ground), `${hue} on ${ground}`).toBeGreaterThanOrEqual(3);
      for (const other of hues.slice(i + 1)) expect(apart(hue, other), `${hue} vs ${other}`).toBeGreaterThan(39);
      for (const status of [p.select, p.digest, p.danger]) expect(apart(hue, status), `${hue} vs ${status}`).toBeGreaterThan(39);
    }
  });
});

describe('chart series', () => {
  const hex = (value: string): string => {
    if (value.startsWith('#')) return value;
    const match = value.match(/^color-mix\(in srgb, (#[0-9a-f]{6}) (\d+)%, (#[0-9a-f]{6})\)$/i);
    if (!match) throw new Error(`Unsupported color: ${value}`);
    return mixSrgb(match[1], match[3], Number(match[2]) / 100);
  };
  const channels = (value: string) => [1, 3, 5].map((at) => parseInt(hex(value).slice(at, at + 2), 16));
  const apart = (a: string, b: string) => Math.hypot(...channels(a).map((c, i) => c - channels(b)[i]));
  const series = (vars: Record<string, string>) => [1, 2, 3, 4, 5].map((n) => vars[`--term-chart-${n}`]);

  it.each(Object.entries(PALETTES))('keeps every %s series apart from the accent and readable on the page', (name, p) => {
    const palette = name as keyof typeof PALETTES;
    // Series 1 is the accent itself, so a series hue the chosen accent sits on would draw two of them in one colour.
    for (const [accent, label] of [[p.accent, 'default'] as const, ...ACCENT_HUES]) {
      const hues = series(cssVarsFor(palette, accent));
      for (const hue of hues) {
        expect(apart(hue, accent), `${label} vs ${hue}`).toBeGreaterThan(39);
        for (const ground of [p.bg, p.surface, p.alt]) {
          expect(contrastRatio(hex(hue), ground), `${hue} on ${ground}`).toBeGreaterThanOrEqual(3);
        }
      }
      for (const [i, hue] of hues.entries()) {
        for (const other of hues.slice(i + 1)) expect(apart(hue, other), `${hue} vs ${other}`).toBeGreaterThan(39);
        // A series never reads as a verdict: no bar is the waiting amber, the done green or the danger red.
        for (const status of [p.select, p.digest, p.danger]) expect(apart(hue, status), `${hue} vs ${status}`).toBeGreaterThan(39);
      }
    }
  });

  it('leaves the hues alone for an accent none of them sits on, and steps the one that collides', () => {
    expect(series(cssVarsFor('bone', PALETTES.bone.accent))).toEqual(['#2563eb', '#0f766e', '#6d4aa8', '#be185d', '#8c877c']);
    expect(series(cssVarsFor('gruvbox', PALETTES.gruvbox.accent)).every((hue) => hue.startsWith('#'))).toBe(true);
    // Violet is bone's own third hue; picking it steps that series toward the text until the two stand apart.
    const violet = series(cssVarsFor('bone', '#6d4aa8'));
    expect(violet[2]).toMatch(/^color-mix\(in srgb, #6d4aa8 \d+%, #/);
    expect(violet.filter((hue) => hue.startsWith('#'))).toHaveLength(4);
  });
});

describe('dialogs over their scrim', () => {
  // index.css: the dialog's glass is 88% surface (--term-overlay-solid-alpha) over
  // the page under --term-scrim, black 42% on dark palettes and the ink at 20% on light ones.
  const dimmed = (name: keyof typeof PALETTES) => {
    const p = PALETTES[name];
    return DARK_PALETTES.has(name) ? mixSrgb('#000000', p.bg, 0.42) : mixSrgb(p.fg, p.bg, 0.2);
  };

  it.each(Object.entries(PALETTES))('sets a %s dialog apart from the dimmed page by its surface, with no drawn edge', (name, p) => {
    const vars = cssVarsFor(name as keyof typeof PALETTES, p.accent);
    const page = dimmed(name as keyof typeof PALETTES);
    // 1.2:1 is where Monokai and Gruvbox stand (1.24); Black's own surface gave 1.05.
    expect(contrastRatio(mixSrgb(vars['--term-dialog-surface'], page, 0.88), page)).toBeGreaterThanOrEqual(1.2);
  });

  it.each(Object.entries(PALETTES))('keeps a %s dialog\'s text readable and its fills and lines as distinct as on the page', (name, p) => {
    const vars = cssVarsFor(name as keyof typeof PALETTES, p.accent);
    const surface = vars['--term-dialog-surface'];
    for (const ground of [surface, vars['--term-dialog-alt']]) {
      expect(contrastRatio(p.fg, ground)).toBeGreaterThanOrEqual(7);
      expect(contrastRatio(p.mid, ground)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(p.muted, ground)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(p.faint, ground)).toBeGreaterThanOrEqual(3);
    }
    const own = { alt: p.alt, alt2: p.alt2, line: p.line, 'line-s': p.lineS, 'accent-f': p.accentF, 'mauve-f': p.mauveF };
    for (const [key, color] of Object.entries(own)) {
      expect(contrastRatio(vars[`--term-dialog-${key}`], surface)).toBeGreaterThanOrEqual(contrastRatio(color, p.surface) - 0.01);
    }
  });
});

describe('fields on the dialog glass', () => {
  // ui/FormRows.css: a field is the text colour at 6% (10% hovered) over glass that is 88% surface.
  // The worst thing behind it is solid ink, under the scrim; the blur only ever averages less.
  it.each(Object.entries(PALETTES))('keeps a %s field\'s words readable whatever lies behind the dialog', (name, p) => {
    const dark = DARK_PALETTES.has(name as keyof typeof PALETTES);
    const surface = cssVarsFor(name as keyof typeof PALETTES, p.accent)['--term-dialog-surface'];
    for (const behind of [p.bg, p.fg]) {
      const dimmed = dark ? mixSrgb('#000000', behind, 0.42) : mixSrgb(p.fg, behind, 0.2);
      const glass = mixSrgb(surface, dimmed, 0.88);
      for (const fill of [0.06, 0.1]) {
        const field = mixSrgb(p.fg, glass, fill);
        expect(contrastRatio(p.fg, field)).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(p.mid, field)).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  // pages/Scheduled.css .sched-day: a day on (28% of the accent) or off (--ui-fill), over a ground (--ui-ground).
  it.each(Object.entries(PALETTES))('keeps a %s week strip\'s letters readable, on and off, with any accent', (name, p) => {
    for (const accent of [p.accent, ...ACCENT_HUES.map(([hue]) => hue)]) {
      const vars = cssVarsFor(name as keyof typeof PALETTES, accent);
      const ground = mixSrgb(p.fg, vars['--term-dialog-surface'], 0.06);
      expect(contrastRatio(p.fg, mixSrgb(vars['--term-accent'], ground, 0.28))).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(p.mid, mixSrgb(p.fg, ground, 0.1))).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe('cssVarsFor — composer', () => {
  it.each(Object.keys(PALETTES) as Array<keyof typeof PALETTES>)('%s: the composer at rest looks as it does focused', (palette) => {
    const vars = cssVarsFor(palette, PALETTES[palette].accent);
    expect(vars['--term-composer-bg']).toBe(vars['--term-composer-bg-focus']);
    expect(vars['--term-composer-border']).toBe(vars['--term-composer-border-focus']);
  });
});
