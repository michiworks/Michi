import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NoteAnchor, PageBlock, PageDto, WorkEdit } from 'michi-shared';
import type { PagePaneItem } from '../../../state/paneItems';

const H = vi.hoisted(() => ({ fetch: vi.fn() }));
vi.mock('../../../services/api/artifacts', async () => ({ ...(await vi.importActual<Record<string, unknown>>('../../../services/api/artifacts')), fetchArtifactContent: H.fetch }));
vi.mock('../../../state/prefs', () => ({ usePrefs: () => ({ prefs: { terminalPalette: 'graphite' } }) }));
vi.mock('../../../state/chatStore', () => ({
  useChatNodesSnapshot: () => ({}), useChatProjects: () => ({ projects: [] }), useChatPanes: () => ({ openPanes: [] }), useChatActions: () => ({}),
}));
vi.mock('../../../hooks/usePhoneLayout', () => ({ usePhoneLayout: () => false }));
vi.mock('../../../state/unifiedPages', () => ({ usePinnedNotes: () => true }));
vi.mock('../../MarkdownContent', () => ({ default: ({ text }: { text: string }) => <div data-testid="markdown">{text}</div> }));

import PageView from './PageView';
import { PageBotProvider, type PageBot } from './pageBot';

const item = { id: 'x', kind: 'page', workspaceId: 'ws', pageId: 'pg', backendConnectionId: 'local' } as PagePaneItem;
const FILE = 'Steep it. Pick from four teas. Then sit.';
const anchor: NoteAnchor = { kind: 'text', exact: 'forty', prefix: 'Pick from ', suffix: ' teas.' };
const edit: WorkEdit = { id: 'e1', taskId: 't', pageId: 'pg', noteId: 'n1', anchor, before: 'forty', versions: ['four', 'a few'], names: ['four', 'a few'], picked: 0, lead: 'Pick from ', trail: ' teas.', at: 1 };
const note = (over: Record<string, unknown> = {}) => ({ id: 'n1', rev: 1, type: 'markdown', text: 'Fewer', ...over }) as PageBlock;
const pageWith = (...notes: PageBlock[]): PageDto => ({
  id: 'pg', workspaceId: 'ws', parentId: null, position: 0, title: 'Brief', color: null, updatedAt: 1, updatedBy: 'user', pendingProposals: 0, helperNodeId: null,
  collection: 'saved', revision: 3, viewVersion: 1, blocks: [{ id: 'saved-source', rev: 1, type: 'file', path: 'brief.md' } as PageBlock, ...notes],
});
const makeBot = (over: Partial<PageBot> = {}): PageBot => ({
  name: 'Travel', seed: 'Travel', hue: 0, builtin: false, comment: vi.fn(async () => true), standing: new Map(), edits: [], pick: vi.fn(async () => null), ...over,
});
const apply = vi.fn(async () => 'ok' as const);
const draw = (page: PageDto, bot: PageBot | null) => (
  <PageBotProvider value={bot}><PageView item={item} page={page} state={{ apply, error: null }} readOnlyReason={null} /></PageBotProvider>
);
const text = () => screen.getAllByTestId('markdown')[0]!.textContent;

beforeEach(() => {
  apply.mockClear();
  H.fetch.mockReset();
  H.fetch.mockResolvedValue({ content: FILE });
  // jsdom lays nothing out: a line of text has a place, so its pin is drawn.
  Range.prototype.getClientRects = () => [new DOMRect(10, -10, 40, 20)] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect(10, -10, 40, 20);
});

async function openVersions(bot: PageBot) {
  const view = render(draw(pageWith(note({ anchor, resolved: true })), bot));
  fireEvent.click(await screen.findByRole('button', { name: /^Version 1 of 2 on/ }));
  return { ...view, versions: await screen.findByRole('dialog', { name: 'Versions of “forty”' }) };
}

describe('a page a Bot made', () => {
  it('says a saved note to the Bot once the page has it, and only there', async () => {
    const bot = makeBot();
    const view = render(draw(pageWith(), bot));
    fireEvent.click(screen.getByRole('button', { name: /^Notes/ }));
    const field = screen.getByRole('textbox', { name: 'Add a note' });
    expect(field.getAttribute('placeholder')).toBe('Tell Travel what to change');
    fireEvent.change(field, { target: { value: 'Fewer' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(apply).toHaveBeenCalledTimes(1));
    expect(bot.comment).not.toHaveBeenCalled();
    view.rerender(draw(pageWith(note()), bot));
    await waitFor(() => expect(bot.comment).toHaveBeenCalledWith('n1'));
    view.rerender(draw(pageWith(note()), { ...bot, standing: new Map([['n1', { state: 'sent' as const }]]) }));
    expect(bot.comment).toHaveBeenCalledTimes(1);
    view.unmount();

    render(draw(pageWith(note({ anchor, resolved: true })), null));
    await screen.findByTestId('markdown');
    fireEvent.click(screen.getByRole('button', { name: /^Notes/ }));
    expect(screen.getByRole('textbox', { name: 'Add a note' }).getAttribute('placeholder')).toBe('Add a note to the page…');
    expect(document.querySelector('.pv-pin')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Send to Travel' })).toBeNull();
  });

  it('keeps a note that did not go out, says why, and sends it again', async () => {
    const bot = makeBot({ standing: new Map([['n1', { failed: 'Travel is away.' }]]) });
    render(draw(pageWith(note()), bot));
    fireEvent.click(screen.getByRole('button', { name: /^Notes/ }));
    expect(screen.getByRole('alert').textContent).toBe('Travel is away.');
    fireEvent.click(screen.getByRole('button', { name: 'Send again' }));
    expect(bot.comment).toHaveBeenCalledWith('n1');
  });

  it('shows what the Bot answered where it was asked, until it is ticked off', async () => {
    const standing = (state: 'working' | 'done') => new Map([['n1', { state, reply: 'Still forty.' }]]);
    const page = pageWith(note({ text: 'Is it forty?', anchor: { ...anchor, exact: 'four' } }));
    const view = render(draw(page, makeBot({ standing: standing('working') })));
    await screen.findByRole('button', { name: /Travel: Working/ });
    view.rerender(draw(page, makeBot({ standing: standing('done') })));
    fireEvent.click(await screen.findByRole('button', { name: /Travel answered/ }));
    const thread = await screen.findByRole('dialog', { name: /^Notes on/ });
    expect(within(thread).getByText('Still forty.')).toBeTruthy();
    expect(within(thread).getByRole('button', { name: 'Mark done' })).toBeTruthy();
  });

  it('draws a version pointed at and writes nothing, and puts it back when the pointer leaves', async () => {
    const bot = makeBot({ edits: [edit] });
    const { versions } = await openVersions(bot);
    fireEvent.pointerEnter(within(versions).getByRole('radio', { name: 'a few' }));
    expect(text()).toBe(FILE.replace('four', 'a few'));
    fireEvent.pointerLeave(within(versions).getByRole('radiogroup'));
    expect(text()).toBe(FILE);
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowUp' });
    expect((document.activeElement as HTMLElement).textContent).toBe('Before');
    expect(text()).toBe(FILE.replace('four', 'forty'));
    expect(bot.pick).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(text()).toBe(FILE);
  });

  it('takes a refused pick back and says why', async () => {
    let answer: (failed: string | null) => void = () => {};
    const bot = makeBot({ edits: [edit], pick: vi.fn(() => new Promise<string | null>((resolve) => { answer = resolve; })) });
    const { versions } = await openVersions(bot);
    fireEvent.click(within(versions).getByRole('radio', { name: 'a few' }));
    expect(bot.pick).toHaveBeenCalledWith('e1', 1);
    expect(within(versions).getByRole('radio', { name: 'a few' }).getAttribute('aria-checked')).toBe('true');
    expect(text()).toBe(FILE.replace('four', 'a few'));
    await act(async () => { answer('Those words were changed since.'); });
    expect(within(versions).getByRole('alert').textContent).toBe('Those words were changed since.');
    expect(within(versions).getByRole('radio', { name: 'four' }).getAttribute('aria-checked')).toBe('true');
    expect(text()).toBe(FILE);
  });

  it('offers the versions of a comment about the whole page in the list', async () => {
    render(draw(pageWith(note({ resolved: true })), makeBot({ edits: [{ ...edit, anchor: null }] })));
    await screen.findByTestId('markdown');
    expect(document.querySelector('.pv-pin')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^Notes/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Version 1 of 2' }));
    expect(screen.getAllByRole('radio').map((one) => one.textContent)).toEqual(['four', 'a few', 'Before']);
  });
});
