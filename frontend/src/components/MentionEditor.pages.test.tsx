import { createRef } from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PageDirectoryEntry } from 'michi-shared';
import type { ArtifactEntry } from '../state/chatTypes';

const state = vi.hoisted(() => ({ supported: true }));
const listPageDirectory = vi.hoisted(() => vi.fn());
vi.mock('../state/unifiedPages', () => ({ useUnifiedPages: (connectionId: string | null | undefined) => !!connectionId && state.supported }));
vi.mock('../services/api/pages', () => ({ listPageDirectory }));

import MentionEditor, { type MentionEditorHandle } from './MentionEditor';
import { resetPageDirectoryForTests } from '../state/pages/pageDirectory';

const artifacts: ArtifactEntry[] = [
  { id: 'c1', name: 'launch_v2', filePath: 'reports/q4.html', type: 'file', source: 'agent', createdAt: 1, updatedAt: 1, pageId: 'pg-ctx-c1' },
  { id: 'c2', name: 'conventions', filePath: '.contexts/conventions.md', source: 'user', createdAt: 1, updatedAt: 1 },
];
const report: PageDirectoryEntry = {
  id: 'pg-ctx-c1', workspaceId: 'ws', title: 'Launch review', kind: 'html', collection: 'saved', path: 'reports/q4.html',
  aliases: ['launch_v2'], notesCount: 0, updatedAt: 2,
};

let seq = 0;
afterEach(() => {
  vi.useRealTimers();
  listPageDirectory.mockReset();
  resetPageDirectoryForTests();
  state.supported = true;
});

async function openMenu(text: string) {
  seq += 1;
  const workspaceId = `ws-m${seq}`;
  listPageDirectory.mockResolvedValue({ items: [{ ...report, workspaceId }], nextCursor: null });
  const ref = createRef<MentionEditorHandle>();
  const onChange = vi.fn();
  render(<MentionEditor ref={ref} value="" mentions={[]} onChange={onChange} currentNodeId="current" onSubmit={() => {}}
    artifacts={artifacts} pageScope={{ backendConnectionId: 'local', workspaceId }} />);
  await waitFor(() => expect(ref.current?.editor).toBeTruthy());
  await act(async () => { ref.current!.editor!.commands.insertContent(text); });
  await waitFor(() => expect(screen.getByRole('listbox')).toBeTruthy());
  return { editor: ref.current!.editor!, onChange };
}

const rows = () => screen.getAllByRole('option').map((option) => option.textContent);

describe('the @ menu on a backend with unified pages', () => {
  it('lists pages by title once the directory answers, and inserts a page mention', async () => {
    const { editor, onChange } = await openMenu('@');
    // The directory is read when the menu opens; its rows replace the Artifact's.
    await waitFor(() => expect(rows()).toEqual(['Launch reviewHTML · @launch_v2', 'conventionsdoc']));
    vi.useFakeTimers();
    act(() => { screen.getAllByRole('option')[0]!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); });
    act(() => { vi.advanceTimersByTime(160); });
    expect(editor.getText()).toBe('@Launch review ');
    const last = onChange.mock.calls.at(-1)![0];
    expect(last.mentions).toEqual([expect.objectContaining({ kind: 'page', refId: 'pg-ctx-c1', label: 'Launch review' })]);
  });

  it('still finds the page by its old @name', async () => {
    await openMenu('@launch');
    await waitFor(() => expect(rows()).toEqual(['Launch reviewHTML · @launch_v2']));
  });

  it('keeps today\'s artifact rows on a backend without unified pages', async () => {
    state.supported = false;
    await openMenu('@');
    expect(rows()).toEqual(['launch_v2file', 'conventionsdoc']);
    expect(listPageDirectory).not.toHaveBeenCalled();
  });
});
