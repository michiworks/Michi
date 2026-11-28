import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { useState } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReviewFile, ReviewFileDiff, ReviewSource, ReviewThread } from 'michi-shared';
import type { PaneItem, ReviewPaneItem } from '../../state/paneItems';
import { boundReviewPaneId } from '../../state/boundReviewPanes';
import { HttpResponseError } from '../../services/api/httpError';
import { ReviewApiError } from '../../services/api/review';
import { ReviewDataContext, type ReviewDataPort } from './review/reviewDataPort';
import { ReviewSlotsContext, type ReviewPaneSlots } from './review/reviewSlots';

const H = vi.hoisted(() => ({
  width: 900,
  update: null as null | ((id: string, patch: Record<string, unknown>) => void),
  closePane: vi.fn(),
  setPaneWidth: vi.fn(),
}));

vi.mock('../../hooks/usePaneShellStyle', () => ({ usePaneShellStyle: () => ({ style: {}, recede: null }) }));
vi.mock('./review/useElementWidth', () => ({ useElementWidth: () => H.width }));
vi.mock('../../state/chatStore', () => ({
  useChatActions: () => ({
    focusPane: () => {},
    closePane: H.closePane,
    setPaneWidth: H.setPaneWidth,
    updatePaneItem: (id: string, patch: Record<string, unknown>) => H.update?.(id, patch),
  }),
  useChatNodeReader: () => () => undefined,
  useStructuralSelector: (select: (nodes: Record<string, unknown>) => unknown) => select({ n1: { title: 'Fix login' } }),
}));

import ReviewPane from './ReviewPane';

const file = (path: string, patch: Partial<ReviewFile> = {}): ReviewFile => ({ path, status: 'M', additions: 2, deletions: 1, ...patch });

function thread(id: string, path: string, line: number, body: string, resolved = false): ReviewThread {
  return {
    id, resolved,
    anchor: { path, side: 'new', startLine: line, endLine: line, lineText: '', contextBefore: [], contextAfter: [] },
    comments: [{ id: `${id}-c`, author: 'ana', createdAt: 1, body, published: true }],
  };
}

const SOURCE: ReviewSource = {
  ref: { kind: 'cr', crId: 'CR-42', pair: { from: 'base', to: 3 } },
  files: [
    file('pkg/src/b.ts', { newBlobId: 'b2' }),
    file('pkg/src/a.ts', { status: 'A', additions: 10, deletions: 0, newBlobId: 'a1' }),
    file('docs/readme.md', { status: 'D', additions: 0, deletions: 4 }),
  ],
  threads: [thread('t1', 'pkg/src/a.ts', 2, 'Why <img src=x onerror="alert(1)"> here?')],
  cr: { crId: 'CR-42', title: 'Make login retry', description: '', author: 'bo', revisions: [], latest: 3, reviewers: [], packages: [], checks: [], merged: false },
};

const DIFF: ReviewFileDiff = {
  path: 'pkg/src/a.ts',
  fullContext: false,
  lines: [
    { t: ' ', o: 1, n: 1, s: 'const a = 1;' },
    { t: '+', n: 2, s: 'const b = 2;' },
    { t: ' ', o: 2, n: 3, s: 'export {};' },
    { t: '-', o: 3, s: 'old();' },
    { t: '+', n: 4, s: 'next();' },
  ],
};

function fakePort(source: ReviewSource | (() => Promise<ReviewSource>) = SOURCE): ReviewDataPort & { loadSource: ReturnType<typeof vi.fn> } {
  return {
    loadSource: vi.fn(typeof source === 'function' ? source : () => Promise.resolve(source)),
    loadFileDiff: vi.fn((_ref, path: string) => Promise.resolve({ ...DIFF, path })),
  };
}

/** Slots default to none here: the pane's own behaviour, apart from the draft tray and Michi's read (reviewSlotViews.test.tsx). */
function Harness({ initial, port, slots }: { initial: ReviewPaneItem; port: ReviewDataPort; slots?: ReviewPaneSlots }) {
  const [item, setItem] = useState<PaneItem>(initial);
  H.update = (_id, patch) => setItem((current) => ({ ...current, ...patch } as PaneItem));
  return (
    <ReviewDataContext.Provider value={port}>
      <ReviewSlotsContext.Provider value={slots ?? {}}>
        <ReviewPane item={item as ReviewPaneItem} />
      </ReviewSlotsContext.Provider>
    </ReviewDataContext.Provider>
  );
}

const ITEM: ReviewPaneItem = {
  id: boundReviewPaneId('n1'), kind: 'review', projectId: 'p1', treeId: 't1', title: 'Review', createdAt: 1,
  boundNodeId: 'n1', source: { kind: 'cr', crId: 'CR-42' },
};

const rowNames = () => Array.from(document.querySelectorAll('.review-tree__base')).map((el) => el.textContent);

describe('ReviewPane', () => {
  beforeEach(() => {
    window.localStorage.clear();
    H.width = 900;
    H.closePane.mockReset();
  });
  afterEach(() => { H.update = null; });

  it('says not loaded, never an empty list, while there is no answer, and loads on Retry', async () => {
    let fail = true;
    const port = fakePort(() => (fail ? Promise.reject(new TypeError('Failed to fetch')) : Promise.resolve(SOURCE)));
    render(<Harness initial={ITEM} port={port} />);
    expect(await screen.findAllByText('Not loaded')).not.toHaveLength(0);
    expect(document.querySelector('.review-tree')).toBeNull();
    expect(screen.queryByText('No changes')).toBeNull();
    fail = false;
    fireEvent.click(screen.getAllByRole('button', { name: 'Retry' })[0]);
    await waitFor(() => expect(document.querySelector('.review-tree')).not.toBeNull());
  });

  it('reads the review client\'s codes: review provider missing or an older backend is not loaded, an expired Authentication session failed', async () => {
    const { unmount } = render(<Harness initial={ITEM} port={fakePort(() => Promise.reject(new ReviewApiError('review provider did not start', 424, 'unavailable')))} />);
    expect(await screen.findAllByText('Not loaded')).not.toHaveLength(0);
    expect(screen.queryByRole('alert')).toBeNull();
    unmount();
    render(<Harness initial={ITEM} port={fakePort(() => Promise.reject(new ReviewApiError('Authentication session expired', 424, 'auth_expired')))} />);
    const alerts = await screen.findAllByRole('alert');
    expect(alerts[0].textContent).toContain('Authentication session expired');
    expect(screen.getAllByRole('button', { name: 'Retry' })).not.toHaveLength(0);
  });

  it('names a failed read in danger text, apart from an unavailable one', async () => {
    const port = fakePort(() => Promise.reject(new HttpResponseError('boom', 500)));
    render(<Harness initial={ITEM} port={port} />);
    const alerts = await screen.findAllByRole('alert');
    expect(alerts[0].textContent).toContain('Couldn’t load the review');
  });

  it('lists the Overview first, then Michi’s reading order, or by path in groups', async () => {
    const slots: ReviewPaneSlots = { readingOrder: { get: () => ['pkg/src/a.ts', 'pkg/src/b.ts'], subscribe: () => () => {} } };
    render(<Harness initial={ITEM} port={fakePort()} slots={slots} />);
    await waitFor(() => expect(document.querySelector('.review-tree')).not.toBeNull());
    expect(rowNames()).toEqual(['1a.ts', '2b.ts', 'readme.md']);
    // Status letters and the open thread's count on its file.
    const rows = Array.from(document.querySelectorAll('.review-tree__list .review-tree__row'));
    expect(rows.map((row) => row.querySelector('.review-status')?.textContent)).toEqual(['A', 'M', 'D']);
    expect(within(rows[0] as HTMLElement).getByLabelText('1 open threads')).toBeTruthy();

    fireEvent.click(screen.getByRole('radio', { name: 'Path' }));
    expect(rowNames()).toEqual(['readme.md', 'a.ts', 'b.ts']);
    expect(Array.from(document.querySelectorAll('.review-tree__group')).map((el) => el.textContent)).toEqual(['docs', 'pkg']);
  });

  it('lapses a viewed mark once the file’s blob changes, the reason only in its tip', async () => {
    window.localStorage.setItem('michi:review:viewed:v1', JSON.stringify({
      'cr:CR-42': { at: 1, files: { 'pkg/src/b.ts': 'b1', 'pkg/src/a.ts': 'a1', 'docs/readme.md': '' } },
    }));
    render(<Harness initial={ITEM} port={fakePort()} />);
    await waitFor(() => expect(document.querySelector('.review-tree')).not.toBeNull());
    const b = screen.getByRole('checkbox', { name: 'Viewed b.ts' });
    expect(b.getAttribute('data-state')).toBe('lapsed');
    expect(b.getAttribute('aria-checked')).toBe('false');
    expect(screen.getByRole('checkbox', { name: 'Viewed a.ts' }).getAttribute('aria-checked')).toBe('true');
    // An unknown blob stays viewed.
    expect(screen.getByRole('checkbox', { name: 'Viewed readme.md' }).getAttribute('aria-checked')).toBe('true');
    expect(screen.queryByText(/Changed since/)).toBeNull();
    fireEvent.keyDown(document.body, { key: 'Tab' });
    fireEvent.focus(b);
    expect(await screen.findByText('Changed since you viewed it')).toBeTruthy();

    fireEvent.click(b);
    expect(b.getAttribute('aria-checked')).toBe('true');
    expect(JSON.parse(window.localStorage.getItem('michi:review:viewed:v1')!)['cr:CR-42'].files['pkg/src/b.ts']).toBe('b2');
  });

  it('places a thread under its line, its words as text, with the actions slot', async () => {
    const slots: ReviewPaneSlots = { renderThreadActions: ({ thread }) => <span data-testid="actions">{thread.id}</span> };
    render(<Harness initial={{ ...ITEM, view: { order: 'path', widened: false, file: 'pkg/src/a.ts' } }} port={fakePort()} slots={slots} />);
    const card = await screen.findByRole('article', { name: 'Thread on line 2' });
    expect(card.textContent).toContain('Why');
    expect(card.querySelector('img')).toBeNull();
    expect(within(card).getByTestId('actions').textContent).toBe('t1');
    // The card sits right under the row of its line.
    const row = card.closest('.diff-view__slot')!.previousElementSibling as HTMLElement;
    expect(row.dataset.anchors).toBe('n2');
    expect(row.textContent).toContain('const b = 2;');
    // Each change run's first row is marked for n and p.
    expect(Array.from(document.querySelectorAll<HTMLElement>('[data-change-start]')).map((el) => el.dataset.anchors)).toEqual(['n2', 'o3']);
  });

  it('heads a CR with its link out, Merged, its reviewers and checks; a merged CR opens only questions', async () => {
    const composed = vi.fn();
    const source: ReviewSource = {
      ...SOURCE,
      cr: {
        ...SOURCE.cr!, merged: true,
        reviewers: [{ login: 'ana', state: 'approved', revision: 3 }, { login: 'cy', state: 'pending' }, { login: 'sample-team', state: 'approved', revision: 3, team: true }],
        checks: [{ name: 'Build', status: 'ok' }, { name: 'Coverage', status: 'ok' }, { name: 'Lint', status: 'fail', detail: '2 errors' }],
      },
    };
    const slots: ReviewPaneSlots = { renderLineComposer: (props) => { composed(props); return null; } };
    render(<Harness initial={{ ...ITEM, view: { order: 'path', widened: false, file: 'pkg/src/a.ts' } }} port={fakePort(source)} slots={slots} />);
    const id = await screen.findByText('CR-42', { selector: '.review-crhead__id' });
    const head = id.closest<HTMLElement>('.review-crhead')!;
    expect(within(head).getByText('Merged')).toBeTruthy();
    expect(within(head).getByRole('img', { name: 'ana approved r3' }).textContent).toBe('AN✓');
    expect(within(head).getByRole('img', { name: 'cy has not approved' })).toBeTruthy();
    expect(within(head).getByRole('img', { name: 'Team approved r3' }).textContent).toBe('✓');
    expect(within(head).getByRole('img', { name: '2 checks passed' }).textContent).toBe('✓ 2');
    expect(within(head).getByRole('img', { name: 'Lint: failed — 2 errors' })).toBeTruthy();
    await screen.findByRole('article', { name: 'Thread on line 2' });
    fireEvent.click(document.querySelector<HTMLElement>('button[data-line-side="new"][data-line="4"]')!);
    await waitFor(() => expect(composed).toHaveBeenCalledWith(expect.objectContaining({ readOnly: true })));
  });

  it('leaves out +/− it does not know, and folds a thread only bots wrote to one row', async () => {
    const bot: ReviewThread = {
      id: 'b1', resolved: false, anchor: { path: 'pkg/src/a.ts', side: 'new', startLine: 2, endLine: 2, lineText: '', contextBefore: [], contextAfter: [] },
      comments: [{ id: 'b1-c', author: 'coverage-bot', createdAt: 1, body: '## **Coverage** report\n| a | b |\n|---|---|\n| 1 | 2 |', isBot: true, published: true }],
    };
    const source: ReviewSource = { ...SOURCE, files: SOURCE.files.map((f) => ({ ...f, countsUnknown: true as const })), threads: [bot] };
    render(<Harness initial={{ ...ITEM, view: { order: 'path', widened: false, file: 'pkg/src/a.ts' } }} port={fakePort(source)} />);
    const card = await screen.findByRole('article', { name: 'coverage-bot on line 2' });
    expect(document.querySelector('.review-stat__add')).toBeNull();
    expect(card.hasAttribute('data-waiting')).toBe(false);
    const fold = within(card).getByRole('button');
    expect(fold.getAttribute('aria-expanded')).toBe('false');
    expect(fold.textContent).toContain('Coverage report');
    expect(card.querySelector('table')).toBeNull();
    fireEvent.click(fold);
    const open = await screen.findByRole('article', { name: 'Thread on line 2' });
    expect(open.querySelector('.review-thread__body--bot table')).toBeTruthy();
    expect(open.hasAttribute('data-waiting')).toBe(false);
    fireEvent.click(within(open).getByRole('button', { name: 'Fold' }));
    expect(await screen.findByRole('article', { name: 'coverage-bot on line 2' })).toBeTruthy();
  });

  it('draws the CR’s description and its comments in the palette’s colours, inline code and bold included', async () => {
    const general: ReviewThread = { id: 'g1', resolved: false, anchor: null, comments: [{ id: 'g1-c', author: 'ana', createdAt: 1, body: '**Fix:** at `:15`', published: true }] };
    const source: ReviewSource = { ...SOURCE, threads: [general], cr: { ...SOURCE.cr!, description: '## What\n`sendRequest` now owns **the retry**' } };
    render(<Harness initial={ITEM} port={fakePort(source)} />);
    const card = await screen.findByRole('article', { name: 'Thread' });
    // Typography's light-theme grays would win over index.css's remap: near-black code and bold on a dark palette.
    const description = document.querySelector<HTMLElement>('.review-overview__desc')!;
    for (const prose of [description, card.querySelector<HTMLElement>('.review-thread__body')!]) {
      expect(prose.classList.contains('prose')).toBe(true);
      expect(prose.style.getPropertyValue('--tw-prose-code')).toBe('var(--term-fg)');
      expect(prose.style.getPropertyValue('--tw-prose-bold')).toBe('var(--term-fg)');
      expect(prose.style.getPropertyValue('--tw-prose-headings')).toBe('var(--term-fg)');
    }
  });

  it('opens a draft field under a picked line, with the anchor its draft stores, only for a Review bound to a chat', async () => {
    const composed = vi.fn();
    const slots: ReviewPaneSlots = {
      renderLineComposer: (props) => {
        composed(props);
        return <button type="button" onClick={props.close}>composer</button>;
      },
    };
    const view = { order: 'path' as const, widened: false, file: 'pkg/src/a.ts' };
    const { unmount } = render(<Harness initial={{ ...ITEM, view }} port={fakePort()} slots={slots} />);
    await screen.findByRole('article', { name: 'Thread on line 2' });
    const lineFour = document.querySelector<HTMLElement>('button[data-line-side="new"][data-line="4"]')!;
    fireEvent.click(lineFour);
    const composer = await screen.findByRole('button', { name: 'composer' });
    expect(composer.closest('.diff-view__slot')?.getAttribute('data-anchor')).toBe('n4');
    expect(composed).toHaveBeenLastCalledWith(expect.objectContaining({
      chatNodeId: 'n1',
      sourceKey: 'cr:CR-42:base..3',
      anchor: expect.objectContaining({ path: 'pkg/src/a.ts', side: 'new', startLine: 4, endLine: 4, revision: 3, lineText: 'next();', contextBefore: ['const a = 1;', 'const b = 2;', 'export {};'] }),
    }));
    fireEvent.click(composer);
    expect(screen.queryByRole('button', { name: 'composer' })).toBeNull();
    unmount();

    const { boundNodeId: _bound, ...unbound } = ITEM;
    render(<Harness initial={{ ...unbound, id: 'pane:review:1', view }} port={fakePort()} slots={slots} />);
    await screen.findByRole('article', { name: 'Thread on line 2' });
    expect(document.querySelector('button[data-line-side]')).toBeNull();
  });

  it('steps with j and k, marks with v, jumps to the open thread with ], and flips the layout with s', async () => {
    render(<Harness initial={ITEM} port={fakePort()} />);
    await waitFor(() => expect(document.querySelector('.review-tree')).not.toBeNull());
    const main = screen.getByLabelText('Overview');
    act(() => main.focus());
    fireEvent.keyDown(main, { key: 'j' });
    expect(document.querySelector('.review-cap__chip-name')?.textContent).toBe('b.ts');
    fireEvent.keyDown(document.activeElement!, { key: 'k' });
    expect(document.querySelector('.review-cap__chip-name')?.textContent).toBe('Overview');
    fireEvent.keyDown(document.activeElement!, { key: 'j' });
    fireEvent.keyDown(document.activeElement!, { key: 'v' });
    expect(screen.getByRole('checkbox', { name: 'Viewed b.ts' }).getAttribute('aria-checked')).toBe('true');
    // Marking moves on to the next file.
    expect(document.querySelector('.review-cap__chip-name')?.textContent).toBe('a.ts');

    fireEvent.keyDown(document.activeElement!, { key: 'k' });
    fireEvent.keyDown(document.activeElement!, { key: ']' });
    expect(document.querySelector('.review-cap__chip-name')?.textContent).toBe('a.ts');
    await screen.findByRole('article', { name: 'Thread on line 2' });

    expect((screen.getByRole('radio', { name: 'Unified' }) as HTMLInputElement).checked).toBe(true);
    fireEvent.keyDown(document.activeElement!, { key: 's' });
    expect((screen.getByRole('radio', { name: 'Split' }) as HTMLInputElement).checked).toBe(true);
  });

  it('leaves the letters to a field that holds them', async () => {
    render(<Harness initial={ITEM} port={fakePort()} />);
    await waitFor(() => expect(document.querySelector('.review-tree')).not.toBeNull());
    const field = document.createElement('input');
    screen.getByLabelText('Overview').appendChild(field);
    fireEvent.keyDown(field, { key: 'j' });
    expect(document.querySelector('.review-cap__chip-name')?.textContent).toBe('Overview');
  });

  it('folds the list behind the current-file chip when compact', async () => {
    H.width = 480;
    render(<Harness initial={ITEM} port={fakePort()} />);
    const chip = await waitFor(() => {
      const button = screen.getByRole('button', { name: 'Files: Overview' });
      expect(button.hasAttribute('disabled')).toBe(false);
      return button;
    });
    expect(document.querySelector('.review-tree')).toBeNull();
    fireEvent.click(chip);
    expect(chip.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(screen.getByText('readme.md'));
    expect(document.querySelector('.review-tree')).toBeNull();
    expect(screen.getByRole('button', { name: 'Files: readme.md' })).toBeTruthy();
  });

  it('names its chat in the link mark’s tip and closes from its own ✕', async () => {
    render(<Harness initial={ITEM} port={fakePort()} />);
    const mark = screen.getByRole('img', { name: 'Bound to Fix login' });
    fireEvent.keyDown(document.body, { key: 'Tab' });
    fireEvent.focus(mark);
    expect(await screen.findByText('Bound to “Fix login”')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Close Review' }));
    expect(H.closePane).toHaveBeenCalledWith(ITEM.id);
  });
});
