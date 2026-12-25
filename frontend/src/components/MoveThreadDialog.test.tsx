import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

const HOUR = 3_600_000;
vi.mock('../state/chatStore', () => ({
  useChatProjects: () => ({ projects: [
    { id: 'Alpha', createdAt: 1, chatIds: [], trees: [{ id: 't', rootNodeId: 'r', lastActiveAt: Date.now() - 2 * HOUR }] },
    { id: 'Beta', createdAt: Date.now() - 3 * HOUR, chatIds: [], trees: [] },
  ] }),
  useChatNodesSnapshot: () => ({ r: { id: 'r', kind: 'chat' } }),
}));

import MoveThreadDialog from './MoveThreadDialog';

afterEach(cleanup);

const targets = ['Alpha', 'Beta', 'Gamma'].map((name) => ({ id: name, name }));
const field = () => screen.getByRole('combobox', { name: 'Find a workspace' });
const rows = () => screen.queryAllByRole('option').map((row) => row.querySelector('.michi-menu-label')?.textContent);
function open(threadLabel = 'Notes') {
  const onClose = vi.fn();
  const onPick = vi.fn();
  render(<MoveThreadDialog open threadLabel={threadLabel} targets={targets} onClose={onClose} onPick={onPick} />);
  return { onClose, onPick };
}

it('keeps the row that ↓ highlights in view', () => {
  const scrollIntoView = vi.fn();
  Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, value: scrollIntoView });
  open();
  fireEvent.keyDown(field(), { key: 'ArrowDown' });
  fireEvent.keyDown(field(), { key: 'ArrowDown' });
  fireEvent.keyDown(field(), { key: 'ArrowDown' });

  expect(scrollIntoView).toHaveBeenLastCalledWith({ block: 'nearest' });
  expect(scrollIntoView.mock.contexts.at(-1)).toBe(screen.getByRole('option', { name: /Gamma/ }));
});

it('has the cursor in its field as it opens, and no title bar', () => {
  open();
  expect(document.activeElement).toBe(field());
  expect(screen.queryByRole('button', { name: 'Close' })).toBeNull();
});

it('finds a workspace by name and moves the thread there on Enter', () => {
  const { onClose, onPick } = open();
  fireEvent.change(field(), { target: { value: 'nope' } });
  expect(screen.getByRole('status').textContent).toBe('No matching workspaces');
  fireEvent.keyDown(field(), { key: 'Enter' });
  expect(onPick).not.toHaveBeenCalled();
  fireEvent.change(field(), { target: { value: 'ET' } });
  expect(rows()).toEqual(['Beta']);
  expect(document.querySelector('.palette-match')?.textContent).toBe('et');
  fireEvent.keyDown(field(), { key: 'Enter', isComposing: true });
  expect(onPick).not.toHaveBeenCalled();
  fireEvent.keyDown(field(), { key: 'Enter' });
  expect(onPick).toHaveBeenCalledWith('Beta');
  expect(onClose).toHaveBeenCalledTimes(1);
});

it('ends a row with when its workspace was last used, and with nothing when that is not known', () => {
  open();
  expect(screen.getAllByRole('option').map((row) => row.textContent)).toEqual(['Alpha2h', 'Beta3h', 'Gamma']);
});

it('cuts a long title so “to…” stays in the placeholder; the dialog’s name has it whole', () => {
  open('Notes');
  expect(field().getAttribute('placeholder')).toBe('Move “Notes” to…');
  cleanup();
  const long = 'Compare the three ways to keep a transcript scrolled to the end';
  open(long);
  expect(field().getAttribute('placeholder')).toMatch(/^Move “Compare the three ways.*…” to…$/);
  expect(screen.getByRole('dialog', { name: `Move “${long}” to a workspace` })).toBeTruthy();
  cleanup();
  // A wide letter takes the room of two.
  open('比较三种让对话停在最底部的办法并写下各自的代价和适用的场合');
  expect(field().getAttribute('placeholder')!.length).toBeLessThan(32);
});
