import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// Vitest stubs CSS imports (css: false), so the stylesheets are read from
// disk; a .js test, since the frontend's TypeScript has no Node types.
const here = dirname(fileURLToPath(import.meta.url));
const css = (path) => readFileSync(join(here, path), 'utf8');
/** The declarations of the first rule whose selector is exactly `selector`. */
function rule(sheet, selector) {
  const escaped = selector.replace(/[.():-]/g, '\\$&');
  const body = new RegExp(`(?:^|\\n)\\s*${escaped} \\{([^}]*)\\}`).exec(sheet)?.[1];
  if (body === undefined) throw new Error(`no ${selector} rule`);
  return body.trim();
}

describe('button states', () => {
  it('dims the drawer card\'s buttons and links while a command is in flight, as the chat card it copies does', () => {
    const drawer = css('backgroundWork/MultiModelWorkCard.css');
    const card = css('multiModel/MultiModelRunCard.css');
    expect(rule(drawer, '.mm-dbtn:disabled')).toBe(rule(card, '.mm-card .qbtn:disabled'));
    expect(rule(drawer, '.mm-dlink:disabled')).toBe(rule(card, '.mm-card .linkbtn:disabled'));
  });

  it('rounds the chat card\'s buttons by the Corner radius setting, like every other button', () => {
    expect(rule(css('multiModel/MultiModelRunCard.css'), '.mm-card .qbtn')).toContain('border-radius: var(--ui-radius);');
  });

  it('dims the hand-rolled ⋯, bordered and danger-outlined buttons while disabled, and stops their hover', () => {
    const index = css('../../index.css');
    for (const cls of ['.ws-action-btn', '.t-border-btn', '.t-danger-outline-btn']) {
      const escaped = cls.replace(/[.-]/g, '\\$&');
      const disabled = new RegExp(`${escaped}:disabled[^{]*\\{([^}]*)\\}`).exec(index)?.[1] ?? '';
      expect(disabled, cls).toMatch(/opacity: 0\.5;[\s\S]*cursor: not-allowed;/);
      expect(index, cls).not.toMatch(new RegExp(`${escaped}:hover \\{`));
    }
  });

  it('draws the database\'s and the page dialogs\' buttons with the shared Button, not copies of it', () => {
    // A copy drifts: the database's had its own height and the Create page dialog faded its disabled primary.
    expect(css('content/db/db.css')).not.toContain('.michi-db-btn');
    expect(css('spaces/spaces.css')).not.toMatch(/\.spaces-(primary|secondary)\b/);
    expect(css('spaces/pageChanges.css')).not.toContain('.page-change-card .page-change-primary');
  });

  it('paints the primary Button and Send from the accent button tokens, which read with any picked accent', () => {
    // tokens.ts accentButtonFor derives them; the bare accent under the surface's ink misses 4.5:1 with most picked hues.
    const index = css('../../index.css');
    const primary = /\.ui-btn--primary,\n\.t-action-btn\.is-primary \{([^}]*)\}/.exec(index)?.[1] ?? '';
    expect(primary).toContain('background-color: var(--term-accent-btn-bg);');
    expect(primary).toContain('color: var(--term-accent-btn-fg);');
    // The Button and Send share each rule: both selectors, so neither can drop out of one.
    const able = ":not\\(:disabled, \\[aria-disabled='true'\\]\\)";
    const hovered = new RegExp(`\\.ui-btn--primary:hover${able},\\n\\s*\\.t-action-btn\\.is-primary:hover \\{([^}]*)\\}`).exec(index)?.[1];
    const pressed = new RegExp(`\\.ui-btn--primary${able}:active,\\n\\.t-action-btn\\.is-primary${able}:active \\{([^}]*)\\}`).exec(index)?.[1];
    for (const fill of [hovered, pressed]) expect(fill?.trim()).toBe('background-color: var(--term-accent-btn-hover);');
    // Settings' preview of Send wears the same recipe, so the preview shows the ink a picked accent gets.
    expect(rule(css('pages/Settings.css'), '.appearance-preview__send')).toMatch(
      /background: var\(--term-accent-btn-bg\); color: var\(--term-accent-btn-fg\);/,
    );
  });
});
