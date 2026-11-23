import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PageDirectoryEntry, PageDto } from 'michi-shared';

const fetchPage = vi.hoisted(() => vi.fn());
const listPageDirectory = vi.hoisted(() => vi.fn());
vi.mock('../services/api/pages', () => ({ fetchPage, listPageDirectory }));

import { encodePageMentionToken } from '../lib/pageMentionTokens';
import { resetPageDirectoryForTests } from './pages/pageDirectory';
import { resolvePageReferences, withPageReferences } from './pageMentionContext';

const savedPage = (over: Partial<PageDto> = {}): PageDto => ({
  id: 'pg-ctx-c1', workspaceId: 'ws', parentId: null, position: 0, title: 'Launch review', color: null, updatedAt: 1, updatedBy: 'agent',
  pendingProposals: 0, helperNodeId: null, collection: 'saved', revision: 3, viewVersion: 3,
  blocks: [
    { id: 'saved-source', rev: 1, type: 'file', path: 'reports/q4.html', title: 'q4.html' },
    { id: 'n1', rev: 1, type: 'markdown', text: 'Ship on Friday' },
  ],
  ...over,
} as unknown as PageDto);
const entry = (over: Partial<PageDirectoryEntry>): PageDirectoryEntry => ({
  id: 'pg-ctx-c1', workspaceId: 'ws', title: 'Launch review', kind: 'html', collection: 'saved', path: 'reports/q4.html', aliases: ['launch_v2'],
  notesCount: 1, updatedAt: 1, ...over,
});

afterEach(() => {
  vi.useRealTimers();
  fetchPage.mockReset();
  listPageDirectory.mockReset();
  resetPageDirectoryForTests();
});

describe('resolvePageReferences', () => {
  it("reads each mentioned page once: its file or link from the page, its old names from the directory, its notes", async () => {
    fetchPage.mockResolvedValue(savedPage());
    listPageDirectory.mockResolvedValue({ items: [entry({})], nextCursor: null });
    const text = `look at @page:pg-ctx-c1 and again @page:pg-ctx-c1`;
    const refs = await resolvePageReferences(text, { workspaceId: 'ws-a', backendConnectionId: 'local' });
    expect(fetchPage).toHaveBeenCalledTimes(1);
    expect(fetchPage).toHaveBeenCalledWith('pg-ctx-c1', { workspaceId: 'ws-a', backendConnectionId: 'local' });
    expect(refs).toEqual([{ pageId: 'pg-ctx-c1', title: 'Launch review', kind: 'html', path: 'reports/q4.html', aliases: ['launch_v2'], notes: ['Ship on Friday'], notesCount: 1 }]);
  });

  it("goes with the chip's label and the id when nothing answers in time", async () => {
    vi.useFakeTimers();
    fetchPage.mockReturnValue(new Promise(() => {}));
    listPageDirectory.mockReturnValue(new Promise(() => {}));
    const reading = resolvePageReferences('@page:pg-ctx-9', { workspaceId: 'ws-b', backendConnectionId: 'local' }, new Map([['pg-ctx-9', 'Deck']]), 500);
    await vi.advanceTimersByTimeAsync(600);
    expect(await reading).toEqual([{ pageId: 'pg-ctx-9', title: 'Deck', kind: 'page', notes: null }]);
  });

  it("leaves out a page of another backend, and reads nothing without a mention", async () => {
    const remote = encodePageMentionToken('remote:other:pg-ctx-1');
    expect(await resolvePageReferences(`${remote} hi`, { workspaceId: 'ws-c', backendConnectionId: 'local' })).toEqual([]);
    expect(await resolvePageReferences('no pages here', { workspaceId: 'ws-c', backendConnectionId: 'local' })).toEqual([]);
    expect(fetchPage).not.toHaveBeenCalled();
  });
});

describe('withPageReferences', () => {
  it('puts a block per page before the message, which reads each mention as its title', () => {
    const prompt = withPageReferences('compare @page:pg-ctx-c1 with last week', [
      { pageId: 'pg-ctx-c1', title: 'Launch review', kind: 'html', path: 'reports/q4.html', notes: [] },
    ], 'local');
    expect(prompt).toMatch(/^The user referenced the following pages\./);
    expect(prompt).toContain('=== Referenced page: Launch review (pageId "pg-ctx-c1") ===');
    expect(prompt.endsWith('\n\n---\n\ncompare @Launch review with last week')).toBe(true);
  });

  it('drops a token nothing resolved, and leaves a message without any as it is', () => {
    expect(withPageReferences('see @page:gone now', [], 'local')).toBe('see now');
    expect(withPageReferences('plain text', [], 'local')).toBe('plain text');
  });
});
