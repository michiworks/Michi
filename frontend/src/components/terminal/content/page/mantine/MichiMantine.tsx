import React, { useId, useMemo, createContext, useContext } from 'react';
import { createPortal } from 'react-dom';
import {
  ActionIcon,
  Button,
  Checkbox,
  Combobox,
  Input,
  MantineProvider,
  Popover,
  Portal,
  TextInput,
  Tooltip,
  createTheme,
  defaultVariantColorsResolver,
  type CSSVariablesResolver,
  type MantineColorSchemeManager,
  type MantineColorsTuple,
  type VariantColorsResolver,
} from '@mantine/core';
import './michiMantine.css';
import { usePagePalette } from '../../../../../state/prefs';
import { DARK_PALETTES } from '../../../tokens';
import { DUR, EASE, cssBezier } from '../../../../../motion/tokens';
const VisualScope = createContext(false);

// Placeholder tuple: Mantine wants hex values here; every variable it derives from them is replaced below.
const michi: MantineColorsTuple = ['#eef2f8', '#dbe4f1', '#b6c8e3', '#8eaad3', '#5f86bf', '#3a68ab', '#1a4d8f', '#163f75', '#11315c', '#0c2342'];

/**
 * Mantine draws its sizes for 16px text, which is Michi's root size, so its
 * lengths stay as drawn; components default to the compact sizes Desk picks
 * (agent-desk src/desk/mantine.tsx). Its font sizes are Michi's type scale,
 * one step under Mantine's at each size, so a control's words match the
 * page's chrome (--fs-lg, 13px, at the size most controls use).
 */
const FONT_SIZES = { xs: 'var(--fs-sm)', sm: 'var(--fs-lg)', md: 'var(--fs-xl)', lg: 'var(--fs-2xl)', xl: 'var(--fs-3xl)' };

const mix = (a: string, pct: number, b: string) => `color-mix(in srgb, var(${a}) ${pct}%, var(${b}))`;

/** Michi's palette tokens for everything Mantine paints, in both schemes; values are variables, so one map follows every palette. */
const shared: Record<string, string> = {
  '--mantine-radius-default': 'var(--ui-radius)',
  // Mantine paints raised controls (the carousel's arrows, dropdowns in light mode) white on black.
  '--mantine-color-white': 'var(--term-surface)',
  '--mantine-color-black': 'var(--term-fg)',
  '--mantine-color-body': 'var(--term-bg)',
  '--mantine-color-text': 'var(--term-fg)',
  '--mantine-color-bright': 'var(--term-fg)',
  '--mantine-color-dimmed': 'var(--term-muted)',
  '--mantine-color-placeholder': 'var(--term-faint)',
  '--mantine-color-anchor': 'var(--term-accent)',
  '--mantine-color-error': 'var(--term-danger)',
  '--mantine-color-default': 'var(--term-surface)',
  '--mantine-color-default-hover': 'var(--term-alt)',
  '--mantine-color-default-color': 'var(--term-fg)',
  '--mantine-color-default-border': 'var(--term-line)',
  // What Mantine fills with the primary colour it also writes on (a filled Button, a ticked box, the picked
  // day, the chosen option), so the fill, its hover and its ink are the accent button's (tokens.ts
  // accentButtonFor, TK-04): they read at 4.5:1 with any picked accent, where the accent under a fixed
  // ink does not. Mantine's own ink there is its white; PRIMARY_INK and michiMantine.css replace it.
  '--mantine-primary-color-filled': 'var(--term-accent-btn-bg)',
  '--mantine-primary-color-filled-hover': 'var(--term-accent-btn-hover)',
  '--mantine-primary-color-light': 'var(--term-accent-f)',
  '--mantine-primary-color-light-hover': mix('--term-accent', 22, '--term-bg'),
  '--mantine-primary-color-light-color': 'var(--term-accent)',
  '--mantine-primary-color-contrast': 'var(--term-accent-btn-fg)',
  // A component given the primary colour by name reads the colour's own variables, not the primary-color ones.
  '--mantine-color-michi-filled': 'var(--term-accent-btn-bg)',
  '--mantine-color-michi-filled-hover': 'var(--term-accent-btn-hover)',
  '--mantine-color-michi-light': 'var(--term-accent-f)',
  '--mantine-color-michi-light-hover': mix('--term-accent', 22, '--term-bg'),
  '--mantine-color-michi-light-color': 'var(--term-accent)',
  '--mantine-color-michi-outline': 'var(--term-accent)',
  '--mantine-color-michi-outline-hover': 'var(--term-accent-f)',
  '--mantine-color-michi-text': 'var(--term-accent)',
  ...Object.fromEntries([10, 20, 35, 50, 70, 85].map((pct, i) => [`--mantine-color-michi-${i}`, mix('--term-accent', pct, '--term-bg')])),
  '--mantine-color-michi-6': 'var(--term-accent)',
  ...Object.fromEntries([85, 70, 55].map((pct, i) => [`--mantine-color-michi-${i + 7}`, mix('--term-accent', pct, '--term-fg')])),
  // The scales Mantine's component sheets read for hovers, borders and quiet text.
  '--mantine-color-gray-0': mix('--term-alt', 50, '--term-surface'),
  '--mantine-color-gray-1': 'var(--term-alt)',
  '--mantine-color-gray-2': 'var(--term-alt2)',
  '--mantine-color-gray-3': 'var(--term-line)',
  '--mantine-color-gray-4': 'var(--term-line-s)',
  '--mantine-color-gray-5': 'var(--term-faint)',
  '--mantine-color-gray-6': 'var(--term-muted)',
  '--mantine-color-gray-7': 'var(--term-mid)',
  '--mantine-color-gray-8': mix('--term-fg', 80, '--term-mid'),
  '--mantine-color-gray-9': 'var(--term-fg)',
  '--mantine-color-dark-0': 'var(--term-fg)',
  '--mantine-color-dark-1': 'var(--term-mid)',
  '--mantine-color-dark-2': 'var(--term-muted)',
  '--mantine-color-dark-3': 'var(--term-faint)',
  // Dark mode draws input borders and unchecked rings in dark-4: the stronger line, as light mode's gray-4.
  '--mantine-color-dark-4': 'var(--term-line-s)',
  '--mantine-color-dark-5': 'var(--term-alt2)',
  '--mantine-color-dark-6': 'var(--term-alt)',
  '--mantine-color-dark-7': 'var(--term-surface)',
  '--mantine-color-dark-8': 'var(--term-bg)',
  '--mantine-color-dark-9': mix('--term-bg', 80, '--term-fg'),
};

/**
 * A dropdown (Select's list, the date picker) opens as Michi's menus and
 * anchored popovers do: it grows from .97 and fades in over DUR.brief, and
 * fades out over DUR.dismiss (MO-05, TR-12), from the edge at its anchor
 * (michiMantine.css reads the side it opened on). Mantine's own: the date
 * picker faded over 150ms both ways, and Select's list opened in one frame.
 */
const DROPDOWN_MOTION = {
  transition: {
    in: { opacity: 1, transform: 'scale(1)' },
    out: { opacity: 0, transform: 'scale(.97)' },
    transitionProperty: 'opacity, transform',
  },
  duration: Math.round(DUR.brief * 1000),
  exitDuration: Math.round(DUR.dismiss * 1000),
  timingFunction: cssBezier(EASE.out),
};

const resolver: CSSVariablesResolver = () => ({ variables: {}, light: shared, dark: shared });

/** The ink on the primary colour's fill: the accent button's, through the variable Mantine keeps for it. */
const PRIMARY_INK = 'var(--mantine-primary-color-contrast)';

/**
 * Mantine writes white (here --term-surface) on every filled control. On the
 * primary colour that is the accent button's fill, whose ink can be the
 * foreground instead (cyan on Bone), so a filled Button or ActionIcon in the
 * primary colour takes PRIMARY_INK. Another colour keeps Mantine's white.
 */
const variantColorResolver: VariantColorsResolver = (input) => {
  const colors = defaultVariantColorsResolver(input);
  const primary = input.color === input.theme.primaryColor;
  return input.variant === 'filled' && primary ? { ...colors, color: PRIMARY_INK } : colors;
};

const ROOT_ATTR = 'data-michi-mantine';
const LAYER_ATTR = 'data-michi-mantine-layer';

/** The scheme follows Michi's palette (forceColorScheme); Mantine keeps no choice of its own in localStorage. */
const noStoredScheme: MantineColorSchemeManager = {
  get: (fallback) => fallback,
  set: () => {},
  subscribe: () => {},
  unsubscribe: () => {},
  clear: () => {},
};

function themeFor(root: string) {
  return createTheme({
    colors: { michi },
    primaryColor: 'michi',
    variantColorResolver,
    fontFamily: 'var(--ui-font)',
    fontFamilyMonospace: 'var(--font-mono)',
    headings: { fontFamily: 'var(--ui-font)' },
    fontSizes: FONT_SIZES,
    // Mantine's own transition timers drop to 0 under the OS setting; the CSS catch-all in index.css
    // covers both that and Settings › Reduce motion.
    respectReducedMotion: true,
    // Its checkboxes, radios and their labels take the pointer, as Michi's own controls do (ST-22).
    cursorType: 'pointer',
    components: {
      // The variables live on this subtree only, so a portal to <body> would lose them; each page keeps its own.
      Portal: Portal.extend({ defaultProps: { target: root } }),
      // A dropdown that is open takes Esc before the page does (escapeLayers.ts), wherever the focus is.
      Popover: Popover.extend({ defaultProps: { attributes: { dropdown: { 'data-escape-layer': 'over' } }, transitionProps: DROPDOWN_MOTION } }),
      // Mantine keeps a closed Select's list mounted (display:none) by default; a list still in the page would take every Esc.
      Combobox: Combobox.extend({ defaultProps: { keepMounted: false, transitionProps: DROPDOWN_MOTION } }),
      ActionIcon: ActionIcon.extend({ defaultProps: { size: 'sm' } }),
      Button: Button.extend({ defaultProps: { size: 'xs' } }),
      Checkbox: Checkbox.extend({ defaultProps: { size: 'xs' } }),
      Input: Input.extend({ defaultProps: { size: 'sm' } }),
      TextInput: TextInput.extend({ defaultProps: { size: 'sm' } }),
      Tooltip: Tooltip.extend({ styles: { tooltip: { fontSize: 'var(--mantine-font-size-xs)' } } }),
    },
  });
}

/**
 * Mantine for one subtree of Michi (a Desk page's blocks): its variables and
 * colour-scheme attribute sit on this wrapper, never on :root, and its
 * popovers portal into it. The wrapper takes no box of its own.
 *
 * `layerOutside`: popovers portal into a layer of this scope on <body>
 * instead, for a host that clips or transforms what it holds (the ask card's
 * sliding track), where a dropdown inside would be cut off.
 */
export function MichiMantine({ dark: override, layerOutside, children }: { dark?: boolean; layerOutside?: boolean; children: React.ReactNode }) {
  const palette = usePagePalette();
  const parent = useContext(VisualScope);
  const dark = override ?? DARK_PALETTES.has(palette);
  const id = useId();
  // React ids hold no quotes or backslashes, so the id needs no escaping inside the quoted value.
  const selector = `[${ROOT_ATTR}="${id}"]`;
  const layer = `[${LAYER_ATTR}="${id}"]`;
  const theme = useMemo(() => themeFor(layerOutside ? layer : selector), [layerOutside, layer, selector]);
  if (parent) return <>{children}</>;
  return (
    // `michi-page`: Desk's code finds the page it sits in by this class (its contents block looks for blocks there).
    <div className="michi-mantine michi-page" {...{ [ROOT_ATTR]: id }}>
      <MantineProvider
        theme={theme}
        forceColorScheme={dark ? 'dark' : 'light'}
        // The first frame too: Mantine writes the default scheme before the forced one.
        defaultColorScheme={dark ? 'dark' : 'light'}
        colorSchemeManager={noStoredScheme}
        cssVariablesSelector=".michi-mantine"
        cssVariablesResolver={resolver}
        withGlobalClasses={false}
        getRootElement={() => document.querySelector<HTMLElement>(selector) ?? undefined}
      >
        <VisualScope.Provider value={true}>{children}</VisualScope.Provider>
      </MantineProvider>
      {layerOutside && createPortal(
        // `.michi-mantine` takes the scope's variables; Mantine's scheme rules read the attribute.
        <div className="michi-mantine" {...{ [LAYER_ATTR]: id }} data-mantine-color-scheme={dark ? 'dark' : 'light'} />,
        document.body,
      )}
    </div>
  );
}
