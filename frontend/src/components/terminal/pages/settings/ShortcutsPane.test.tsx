import React from 'react';
import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { resetCompanionStoreForTests } from '../../../../state/companion/companionStore';
import { companionSnapshot } from '../../../../test/companionFixtures';
import { ShortcutsPane } from './ShortcutsPane';

afterEach(() => resetCompanionStoreForTests());

function nameAgent(displayName: string) {
  const snapshot = companionSnapshot();
  resetCompanionStoreForTests({ snapshot: { ...snapshot, settings: { ...snapshot.settings, displayName } } });
}

const keysOf = (label: string) => screen.getByText(label).closest('.settings-shortcut-row')!.querySelector('.settings-shortcut-row__keys')!.getAttribute('aria-label');

describe('Settings › Keyboard shortcuts', () => {
  it('lists ⌘J and ⇧⌘J by the agent’s name, and follows a rename', () => {
    render(<ShortcutsPane />);
    // Before a snapshot the agent has its default name.
    expect(keysOf('Open Michi')).toMatch(/^(⌘J|Ctrl\+J)$/);
    expect(keysOf('Michi: Today')).toMatch(/^(⇧⌘J|Ctrl\+Shift\+J)$/);
    act(() => nameAgent('Robin'));
    expect(screen.getByText('Open Robin')).toBeTruthy();
    expect(screen.getByText('Robin: Today')).toBeTruthy();
  });

  it('keeps slash commands, which are typed rather than pressed, in a group of their own', () => {
    render(<ShortcutsPane />);
    expect(screen.getByText('Fan out into N sibling branches').closest('.settings-section')!.querySelector('.settings-section__title')!.textContent).toBe('Slash commands');
    expect(keysOf('Close palette')).toBe('Esc');
  });

  it('says what Enter and Shift+Enter do in the composer’s blocks', () => {
    render(<ShortcutsPane />);
    expect(keysOf('Send message')).toMatch(/^(↵|Enter)$/);
    expect(keysOf('New line; continues a list, quote or code block')).toMatch(/^(⇧↵|Shift\+Enter)$/);
    expect(keysOf('In a code block: new line; on its empty last line, leave the block')).toMatch(/^(↵|Enter)$/);
  });
});
