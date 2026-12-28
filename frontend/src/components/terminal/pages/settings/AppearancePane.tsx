import { MESSAGE_TEXT_SIZES } from 'michi-shared';
import { useId, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { ChevronRightIcon } from '../../icons';
import {
  usePrefs, DEFAULT_PREFS, UI_FONT_OPTS,
  type PhoneTextSize, type SidebarDensity, type TerminalPalette,
} from '../../../../state/prefs';
import { Button, Switch } from '../../../ui/controls';
import { ACCENT_HUES, DARK_PALETTES, PALETTES, resolveAccent } from '../../tokens';
import { Segmented } from '../../../ui/Segmented';
import { Radio, type RadioOption } from './controls';
import { DimFigure, PaneWidthPicker } from './PaneFigures';
import { DIM_STRENGTH_MIN, dimStrength, rememberDimStrength, toggleFocusDim } from './focusDim';
import { SettingsRow, SettingsSection } from './SettingsSection';
import { SETTINGS_PREVIEW_WIDTH, useSettingsAside, useSettingsAsideRoom, useSettingsLayout, useSettingsTarget } from './settingsPhone';
import { getElectron } from '../../../../lib/electronBridge';

/**
 * Settings under Advanced, by the names their rows show. A search result for
 * one of them opens Advanced (settingsSearch.ts lists them under 'Advanced').
 */
const ADVANCED_SETTINGS: ReadonlySet<string> = new Set([
  'Interface font', 'Composer size', 'Sidebar timestamps', 'Window glass',
  'Sidebar glass', 'Single-pane reading width',
]);

/**
 * Advanced rows its line does not name ("Font, glass and N more"): those on
 * every screen, and the rows a desktop adds: Composer size (a phone's Text
 * size covers it) and pane layout.
 */
const ADVANCED_UNNAMED = ['Sidebar timestamps'];
const ADVANCED_UNNAMED_DESKTOP = ['Composer size', 'Single-pane reading width'];

const PALETTE_CHOICES: ReadonlyArray<{ value: TerminalPalette; label: string }> = [
  { value: 'bone', label: 'Bone' },
  { value: 'slate', label: 'Slate' },
  { value: 'white', label: 'White' },
  { value: 'monokai', label: 'Monokai' },
  { value: 'gruvbox', label: 'Gruvbox' },
  { value: 'black', label: 'Black' },
];

/**
 * A palette's colours for its thumbnail, a small window: the page, a sidebar
 * down its left side (on light palettes a shade between the page and its fill,
 * on dark ones the deeper well) and two lines of text in its ink and strong
 * rule. These are the palette's own colours, not the current theme's.
 */
function paletteThumb(palette: TerminalPalette): CSSProperties {
  const p = PALETTES[palette];
  const dark = DARK_PALETTES.has(palette);
  return {
    '--thumb-page': dark ? p.bg : p.surface,
    '--thumb-sidebar': dark ? p.bgDeep : `color-mix(in srgb, ${p.bg} 50%, ${p.alt})`,
    '--thumb-ink': p.fg,
    '--thumb-rule': p.lineS,
  } as CSSProperties;
}

const sentence = (name: string) => name.charAt(0).toUpperCase() + name.slice(1);

/** What Sidebar glass's Reset puts back. Window glass is a fix for flicker, so it stays as set. */
const GLASS_PREFS = ['sidebarTranslucency'] as const;

/**
 * A phone's Text size: a preset of its own (prefs.phoneTextSize), unrelated
 * to the desktop's text, composer and sidebar sizes. It scales the whole
 * phone UI (mobile.css).
 */
const PHONE_TEXT_SIZES: ReadonlyArray<RadioOption<PhoneTextSize>> = [
  { value: 's', label: 'Small', description: '15px messages, the densest' },
  { value: 'm', label: 'Medium', description: '16px messages; the interface steps up too' },
  { value: 'l', label: 'Large', description: '18px messages; the interface steps up again' },
];

const DENSITIES: ReadonlyArray<{ value: SidebarDensity; label: string }> = [
  { value: 'compact', label: 'Compact' },
  { value: 'comfortable', label: 'Comfortable' },
  { value: 'airy', label: 'Airy' },
];

/** What Advanced holds, for the row that opens it. */
function advancedSummary({ desktop }: { desktop: boolean }): string {
  const more = ADVANCED_UNNAMED.length + (desktop ? ADVANCED_UNNAMED_DESKTOP.length : 0);
  return `Font, glass and ${more} more`;
}

/** Px values as the segments show them: "16", "14.5". */
const sizeLabel = (size: number) => String(size);

/**
 * The sizes to offer: the usual ones, plus the current size when it is
 * another one (set before, or by the older Message size slider), so it still
 * shows as chosen.
 */
function textSizeOptions(current: number): string[] {
  const sizes: number[] = [...MESSAGE_TEXT_SIZES];
  if (!sizes.includes(current)) sizes.push(current);
  return sizes.sort((a, b) => a - b).map(sizeLabel);
}

/**
 * A short conversation drawn with the live theme tokens and message fonts, so
 * palette, accent, fonts and sizes show here as they change.
 */
function AppearancePreview() {
  return (
    <aside className="appearance-preview" aria-label="Preview">
      <div className="appearance-preview__title">Preview</div>
      <div className="appearance-preview__frame" aria-hidden="true">
        <div className="appearance-preview__bar"><span>Michi</span><span className="appearance-preview__chip">Runtime · model</span></div>
        <div className="appearance-preview__user">Can you compare the two approaches?</div>
        <div className="appearance-preview__reply">
          <strong>Two directions</strong>
          <p>The first keeps one list; the second splits it by topic. Both read <code>settingsPages.ts</code>.</p>
        </div>
        <div className="appearance-preview__composer"><span>Reply…</span><span className="appearance-preview__send">↑</span></div>
      </div>
    </aside>
  );
}

/** The palettes as small windows in their own colours, the current one ringed. */
function PalettePicker({ value, onPick }: { value: TerminalPalette; onPick: (palette: TerminalPalette) => void }) {
  return (
    <div className="settings-themes settings-themes--palettes" role="group" aria-label="Palette">
      {PALETTE_CHOICES.map(({ value: palette, label }) => (
        <button key={palette} type="button" className="settings-theme" aria-pressed={palette === value} onClick={() => onPick(palette)}>
          <span className="settings-theme__thumb" style={paletteThumb(palette)} aria-hidden="true" />
          <span className="settings-theme__name">{label}</span>
        </button>
      ))}
    </div>
  );
}

/** Accent hues as squares, each named by its hue; the current one ringed. */
function AccentPicker({ value, onPick }: { value: string; onPick: (color: string) => void }) {
  return (
    <div className="settings-hues" role="group" aria-label="Accent">
      {ACCENT_HUES.map(([color, name]) => (
        <button key={name} type="button" className="settings-hue" style={{ '--hue': color } as CSSProperties}
          aria-label={sentence(name)} title={sentence(name)} aria-pressed={value === color} onClick={() => onPick(color)} />
      ))}
    </div>
  );
}

/** A slider and its value, for a row's control slot. */
function Range({ id, value, min, max, step, unit = 'px', disabled, label, action, figure, onChange }: {
  id: string;
  value: number;
  min: number;
  max: number;
  step: number;
  unit?: string;
  disabled?: boolean;
  label?: string;
  action?: React.ReactNode;
  /** What the value does, drawn before the slider. */
  figure?: React.ReactNode;
  onChange: (value: number) => void;
}) {
  return (
    <div className="settings-range settings-range--row" data-figure={figure ? '' : undefined} data-action={action ? '' : undefined}>
      {figure}
      <input id={id} disabled={disabled} aria-label={label} type="range" min={min} max={max} step={step} value={value} onChange={(event) => onChange(Number(event.target.value))} />
      <span className="settings-range__value">{value}{unit}</span>{action}
    </div>
  );
}

/**
 * Appearance: the few decisions most people make (theme, reading, panes,
 * Home) as rows under their group labels, and every fine-tuning setting
 * under a collapsed Advanced.
 */
export function AppearancePane() {
  const { prefs, setPref } = usePrefs();
  // A phone shows one pane at a time, so pane layout settings stay on desktop.
  const layout = useSettingsLayout();
  const phone = layout === 'phone';
  const target = useSettingsTarget();
  // In the window the preview sits beside it when the screen has room, under the settings when not.
  const aside = useSettingsAside();
  // Beside the window only where it fits without moving the window; read at render, so the
  // window never shifts when Appearance opens.
  const previewRoom = useSettingsAsideRoom(SETTINGS_PREVIEW_WIDTH);
  const previewHost = layout === 'window' && previewRoom ? aside : null;
  const currentAccent = resolveAccent(prefs.terminalAccentOverrides, prefs.terminalPalette);
  const [advancedOpen, setAdvancedOpen] = useState(() => !!target && ADVANCED_SETTINGS.has(target));
  const id = useId();
  const glass = !!getElectron()?.hasVibrancy;
  const glassIsDefault = GLASS_PREFS.every((key) => prefs[key] === DEFAULT_PREFS[key]);
  const resetGlass = () => { for (const key of GLASS_PREFS) setPref(key, DEFAULT_PREFS[key]); };

  const pickPalette = (value: TerminalPalette) => {
    if (prefs.terminalPalette === value) {
      // Picking the current palette again resets its accent override.
      const next = { ...prefs.terminalAccentOverrides };
      delete next[value];
      setPref('terminalAccentOverrides', next);
      return;
    }
    setPref('terminalPalette', value);
  };

  return (
    <div className="appearance-pane" data-preview={(layout === 'window' && !previewHost) || undefined}>
    {/* Without room beside the window, the preview leads the page instead of ending it (D3). */}
    {!previewHost && layout === 'window' && <AppearancePreview />}
    <div className="appearance-pane__settings">
      <SettingsSection title="Theme">
        <SettingsRow label="Palette" description="Pick the current palette again to reset its accent.">
          <PalettePicker value={prefs.terminalPalette} onPick={pickPalette} />
        </SettingsRow>
        <SettingsRow label="Accent" control={<AccentPicker value={currentAccent}
          onPick={(color) => setPref('terminalAccentOverrides', { ...prefs.terminalAccentOverrides, [prefs.terminalPalette]: color })} />} />
      </SettingsSection>

      <SettingsSection title="Reading">
        {phone ? <SettingsRow label="Text size">
          <Radio label="Text size" opts={PHONE_TEXT_SIZES} value={prefs.phoneTextSize}
            onChange={(value) => setPref('phoneTextSize', value)} />
        </SettingsRow> : <>
          <SettingsRow label="Density"
            control={<Segmented label="Density" opts={DENSITIES} value={prefs.sidebarDensity} onChange={(value) => setPref('sidebarDensity', value)} />} />
          <SettingsRow label="Text size"
            control={<Segmented label="Text size" opts={textSizeOptions(prefs.messageFontSize)} value={sizeLabel(prefs.messageFontSize)}
              onChange={(value) => setPref('messageFontSize', Number(value))} />} />
        </>}
        <SettingsRow label="Show thoughts" description="Thinking and plan blocks in replies, on this device."
          control={<Switch on={prefs.showThoughts} aria-label="Show thoughts" onChange={(value) => setPref('showThoughts', value)} />} />
        <SettingsRow label="Reduce motion" description="Also shows streamed text as it arrives."
          control={<Switch on={prefs.reduceMotion} aria-label="Reduce motion" onChange={(value) => setPref('reduceMotion', value)} />} />
      </SettingsSection>

      {!phone && <SettingsSection title="Panes">
        <SettingsRow label="Single-page mode" description="One pane at a time; the thread’s other panes become tabs."
          control={<Switch on={prefs.singlePageMode} aria-label="Single-page mode" onChange={(value) => setPref('singlePageMode', value)} />} />
        <SettingsRow disabled={prefs.singlePageMode} reason={prefs.singlePageMode && "Off in single-page mode"} label="Dim unfocused panes"
          control={<Switch on={prefs.focusDim > 0} aria-label="Dim unfocused panes"
            onChange={(on) => setPref('focusDim', toggleFocusDim(prefs.focusDim, on))} />} />
        <SettingsRow label="Dim strength" labelFor={`${id}-dim`} disabled={prefs.singlePageMode || !prefs.focusDim}
          control={<Range label="Dim strength" disabled={prefs.singlePageMode || !prefs.focusDim} id={`${id}-dim`} value={dimStrength(prefs.focusDim)} min={DIM_STRENGTH_MIN} max={100} step={5} unit="%"
            figure={<DimFigure value={dimStrength(prefs.focusDim)} />}
            onChange={(value) => { rememberDimStrength(value); setPref('focusDim', value); }} />} />
        <SettingsRow disabled={prefs.singlePageMode} reason={prefs.singlePageMode && "Off in single-page mode"} label="Pane width mode" labelId={`${id}-width-mode`} description="Panes you resize keep their width.">
          <PaneWidthPicker labelledBy={`${id}-width-mode`} value={prefs.paneWidthMode} disabled={prefs.singlePageMode} onChange={(mode) => setPref('paneWidthMode', mode)} />
        </SettingsRow>
        <SettingsRow disabled={prefs.singlePageMode} label="Default pane width" labelFor={`${id}-pane-width`}
          control={<Range id={`${id}-pane-width`} value={prefs.defaultPaneWidth} min={360} max={1200} step={20}
            onChange={(value) => setPref('defaultPaneWidth', value)} />} />
      </SettingsSection>}

      {/* Home's recommendations are in Settings › <name> › Pages. */}

      {/* Sidebar threads per workspace is intentionally hidden: the
          sidebarThreadLimit pref still sets how many threads a workspace row
          lists. Add its row (range 1–30) and its settingsSearch entry to
          expose it again. */}

      {/* Advanced: its group label, then one row that opens it in place. */}
      <section className="settings-section appearance-advanced-section" aria-labelledby={`${id}-advanced`}>
        <div className="settings-section__head">
          <h2 id={`${id}-advanced`} className="settings-section__title">Advanced</h2>
        </div>
        <div className="settings-section__body">
          <button type="button" className="appearance-advanced" aria-expanded={advancedOpen}
            aria-controls={advancedOpen ? `${id}-advanced-body` : undefined}
            aria-labelledby={`${id}-advanced ${id}-advanced-summary`}
            onClick={() => setAdvancedOpen((open) => !open)}>
            <span id={`${id}-advanced-summary`}>{advancedSummary({ desktop: !phone })}</span>
            <ChevronRightIcon className="appearance-advanced__chevron" aria-hidden="true" />
          </button>
          {advancedOpen && <div className="appearance-advanced__rows" id={`${id}-advanced-body`}>
          <SettingsRow label="Interface font"
            control={<Segmented label="Interface font" opts={UI_FONT_OPTS} value={prefs.uiFont}
              onChange={(value) => setPref('uiFont', value)} />} />
          {!phone && <SettingsRow label="Composer size" labelFor={`${id}-composer`}
            control={<Range id={`${id}-composer`} value={prefs.composerFontSize} min={12} max={22} step={0.5}
              onChange={(value) => setPref('composerFontSize', value)} />} />}
          <SettingsRow label="Sidebar timestamps"
            control={<Switch on={prefs.showSidebarTimestamps} aria-label="Sidebar timestamps" onChange={(value) => setPref('showSidebarTimestamps', value)} />} />
          {glass && <SettingsRow label="Window glass" description="Turn off if drawers or the command palette flicker."
            control={<Switch on={prefs.windowGlass} aria-label="Window glass" onChange={(value) => setPref('windowGlass', value)} />} />}
          <SettingsRow label="Sidebar glass" labelFor={`${id}-translucency`}
            control={<Range id={`${id}-translucency`} value={prefs.sidebarTranslucency} min={0} max={100} step={2} unit="%"
                onChange={(value) => setPref('sidebarTranslucency', value)} action={<Button size="sm" disabled={glassIsDefault} aria-label="Reset Sidebar glass" onClick={resetGlass}>Reset</Button>} />} />
          {!phone && <SettingsRow label="Single-pane reading width" labelFor={`${id}-reading`}
            control={<div className="settings-range settings-range--row">
              <input id={`${id}-reading`} type="range" min={480} max={1280} step={1}
                value={prefs.singlePaneContentWidth ?? DEFAULT_PREFS.singlePaneContentWidth!}
                disabled={prefs.singlePaneContentWidth === null}
                onChange={(event) => setPref('singlePaneContentWidth', Number(event.target.value))} />
              <span className="settings-range__value">{prefs.singlePaneContentWidth === null ? 'full' : `${prefs.singlePaneContentWidth}px`}</span>
              <label className="appearance-full-width"><Switch aria-label="Full width" on={prefs.singlePaneContentWidth === null}
                onChange={full => setPref('singlePaneContentWidth', full ? null : DEFAULT_PREFS.singlePaneContentWidth)} />Full</label>
            </div>} />}
          </div>}
        </div>
      </section>
    </div>
    {previewHost && createPortal(<AppearancePreview />, previewHost)}
    </div>
  );
}
