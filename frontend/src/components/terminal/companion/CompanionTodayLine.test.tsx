import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CompanionItemDto } from 'michi-shared';
import { companionItem, companionSnapshot } from '../../../test/companionFixtures';
import { getCompanionState, resetCompanionStoreForTests } from '../../../state/companion/companionStore';
import { getCompanionPanelState, openCompanionPanel, resetCompanionPanelForTests } from '../../../state/companion/companionPanel';
import { getCompanionTodayLine, resetCompanionTodayLineForTests } from '../../../state/companion/companionTodayLine';
import { noteEndedWaits, resetEndedWaitsForTest } from '../../../state/endedWaits';
import type { ChatNodeState } from '../../../state/chatTypes';
import { onOpenScheduledRunRequest } from '../../../state/attentionOpenRequests';
import { CompanionTodayLine } from './CompanionTodayLine';
import { CompanionToday } from './CompanionToday';
import { useOpenCompanionItem } from './useOpenCompanionItem';

const mocks = vi.hoisted(() => ({
  post: vi.fn(),
  reveal: vi.fn(async () => true),
  openUrl: vi.fn(),
  toast: Object.assign(vi.fn(), { error: vi.fn() }),
  panes: { openPanes: [] as string[], paneItems: {} as Record<string, { kind: string }> },
  nodes: {} as Record<string, unknown>,
}));
vi.mock('sonner', () => ({ toast: mocks.toast }));
vi.mock('../../MentionEditor', () => import('../../../test/mentionEditorStub'));
vi.mock('../../../services/openUrl', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../services/openUrl')>()),
  openPreferredUrl: mocks.openUrl,
}));
vi.mock('../../../services/api/companion', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../services/api/companion')>()),
  postCompanionItemAction: mocks.post,
  // The read an action asks for afterwards never answers here: the store keeps what the action left.
  fetchCompanion: () => new Promise(() => {}),
}));
vi.mock('../../../state/chatStore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../state/chatStore')>()),
  useChatActions: () => ({ revealBackendNode: mocks.reveal }),
  useChatPanes: () => mocks.panes,
  useOptionalStructuralSelector: (selector: (nodes: Record<string, unknown>) => unknown) => selector(mocks.nodes),
}));

const NOW = Date.now();
const MIN = 60_000;

/** Four things wait, in Today's order: an approval, a failed job, then two CRs with comments (one row), the older first. */
const approve = companionItem('approve', {
  source: 'michi', subtype: 'michi_waiting', severity: 'now', title: 'Build the sync', status: 'seen', changedAt: NOW - 30 * MIN,
  target: { kind: 'node', workspaceId: 'ws', nodeId: 'n-approve' }, facts: { wait: 'approval', nodeId: 'n-approve', waitingSince: NOW - 30 * MIN },
});
const job = companionItem('job', {
  source: 'michi', subtype: 'michi_scheduled_failed', severity: 'now', title: 'Release notes failed', status: 'seen', changedAt: NOW - 20 * MIN,
  target: { kind: 'node', workspaceId: 'ws', nodeId: 'run-node' }, facts: { jobId: 'j1', runId: 'r1', jobName: 'Release notes' },
});
const crOld = companionItem('cr-old', {
  title: 'CR-1 needs attention', severity: 'digest', status: 'seen', changedAt: NOW - 90 * MIN, facts: { cr: 'CR-1', title: 'Older CR' },
  work: { nodeId: 'n-cr-old', workspaceId: 'ws', state: 'done' } as CompanionItemDto['work'],
});
const crNew = companionItem('cr-new', {
  title: 'CR-2 needs attention', severity: 'digest', status: 'seen', changedAt: NOW - 5 * MIN, facts: { cr: 'CR-2', title: 'Newer CR' },
});
const plate = companionItem('merged', { subtype: 'cr_merged', bucket: 'fyi', severity: 'silent', title: 'CR-9 merged', status: 'seen' });
const snapshot = companionSnapshot({ items: [crNew, job, approve, crOld, plate] });

/** The line, and beside it a button that opens an item the way a Today row does. */
function Harness({ narrow = false }: { narrow?: boolean }) {
  const open = useOpenCompanionItem(narrow);
  return (
    <>
      <CompanionTodayLine narrow={narrow} />
      {[approve, job, crOld, crNew, plate].map((item) => <button key={item.id} type="button" onClick={() => open(item)}>row {item.id}</button>)}
    </>
  );
}

const line = () => document.querySelector<HTMLElement>('[data-companion-today-line]');
const clickRow = (id: string) => fireEvent.click(screen.getByRole('button', { name: `row ${id}` }));
/** What the line says, as one string. */
const said = () => line()?.textContent ?? '';
const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;
const setPanes = (ids: string[], view: ReturnType<typeof render>) => {
  mocks.panes = { openPanes: ids, paneItems: {} };
  view.rerender(<Harness />);
};

beforeEach(() => {
  resetCompanionPanelForTests();
  resetCompanionStoreForTests({ snapshot });
  resetCompanionTodayLineForTests();
  resetEndedWaitsForTest();
  mocks.panes = { openPanes: [], paneItems: {} };
  mocks.nodes = {};
  mocks.post.mockReset();
  mocks.post.mockImplementation(async (id: string, action: { action: string }) => {
    const item = [approve, job, crOld, crNew, plate].find((entry) => entry.id === id)!;
    return { ...item, status: action.action === 'dismiss' ? 'dismissed' : 'seen' };
  });
  mocks.reveal.mockClear();
  mocks.openUrl.mockClear();
  mocks.toast.error.mockClear();
});

afterEach(async () => {
  // Unmounted first: the stores reset under nothing.
  cleanup();
  // An item with a conversation opens its own page two frames after it: not in the next test.
  for (let frame = 0; frame < 3; frame += 1) await new Promise((resolve) => { requestAnimationFrame(resolve); });
  resetCompanionStoreForTests();
  resetCompanionTodayLineForTests();
});

describe('CompanionTodayLine', () => {
  it('shows nothing until an item is opened from Today', () => {
    render(<Harness />);
    expect(line()).toBeNull();
  });

  it('hides while Michi is off and only returns on resume if the item is still on screen', () => {
    const view = render(<Harness />);
    clickRow('approve');
    setPanes(['n-approve'], view);
    const setPaused = (paused: boolean) => act(() => resetCompanionStoreForTests({
      snapshot: { ...snapshot, settings: { ...snapshot.settings, paused } },
    }));
    expect(said()).toContain('1 of 4');
    setPaused(true);
    expect(line()).toBeNull();
    setPaused(false);
    expect(said()).toContain('1 of 4');
    setPaused(true);
    setPanes([], view);
    expect(line()).toBeNull();
    setPaused(false);
    expect(line()).toBeNull();
    expect(getCompanionTodayLine()).toEqual({ open: null, note: null });
  });

  it('says where the opened item stands among Today’s Needs you, in Today’s order', () => {
    render(<Harness />);
    clickRow('job');
    expect(said()).toContain('2 of 4');
    expect(screen.getByRole('group', { name: 'Needs you, one at a time' })).toBe(line());
    clickRow('cr-new');
    expect(said()).toContain('4 of 4');
  });

  it('counts what Today’s header counts', () => {
    render(
      <>
        <Harness />
        <CompanionToday snapshot={getCompanionState().snapshot!} arrivals={{}} onOpenItem={() => {}} onAsk={() => {}} onOpenSettings={() => {}} />
      </>,
    );
    clickRow('approve');
    expect(document.querySelector('.companion-today__head')!.getAttribute('aria-label')).toBe('Needs you, 4');
    expect(said()).toContain('1 of 4');
  });

  it('shows no line for an item that is not one of Needs you’s', () => {
    render(<Harness />);
    clickRow('merged');
    expect(line()).toBeNull();
    expect(getCompanionTodayLine().open).toBeNull();
  });

  it('opens the one before and the one after the way a row’s click does: the conversation first, then the CR beside it', async () => {
    const requests: unknown[] = [];
    const off = onOpenScheduledRunRequest((target) => { requests.push(target); return true; });
    render(<Harness />);
    clickRow('job');
    expect(requests).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(said()).toContain('3 of 4');
    // What Michi found for the CR opens first, in its workspace, then the CR's own page (owner 2026-11-23 Q6).
    await waitFor(() => expect(mocks.openUrl).toHaveBeenCalledWith(crOld.target!.kind === 'url' ? crOld.target!.url : ''));
    expect(mocks.reveal).toHaveBeenCalledWith('ws', 'n-cr-old');
    expect(mocks.reveal.mock.invocationCallOrder[0]).toBeLessThan(mocks.openUrl.mock.invocationCallOrder[0]);

    fireEvent.click(screen.getByRole('button', { name: 'Previous' }));
    expect(said()).toContain('2 of 4');
    expect(requests).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Previous' }));
    expect(said()).toContain('1 of 4');
    expect(mocks.reveal).toHaveBeenLastCalledWith('ws', 'n-approve');
    off();
  });

  it('closes the panel over the page when it steps on a phone, as a row’s click does', () => {
    render(<Harness narrow />);
    clickRow('job');
    act(() => { openCompanionPanel({ tab: 'today' }); });
    expect(getCompanionPanelState().open).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(getCompanionPanelState().open).toBe(false);
    expect(mocks.openUrl).toHaveBeenCalledTimes(1);
    // On a phone the panel is over the page: no conversation opens beside the CR there.
    expect(mocks.reveal).not.toHaveBeenCalled();
  });

  it('has no previous on the first item and no next on the last', () => {
    render(<Harness />);
    clickRow('approve');
    expect(button('Previous').disabled).toBe(true);
    expect(button('Next').disabled).toBe(false);
    clickRow('cr-new');
    expect(button('Previous').disabled).toBe(false);
    expect(button('Next').disabled).toBe(true);
  });

  it('reads previous, count, next and Reviewed before the note and its Undo', async () => {
    render(<Harness />);
    clickRow('job');
    fireEvent.click(button('Reviewed'));
    await screen.findByRole('button', { name: 'Undo' });
    const row = line()!;
    expect(Array.from(row.children).map((child) => child.getAttribute('aria-label') ?? child.textContent)).toEqual([
      'Previous', '2 of 3', 'Next', 'Reviewed', 'Reviewed Release notes failed·Undo',
    ]);
    expect(within(row).getAllByRole('button').map((control) => control.getAttribute('aria-label') ?? control.textContent)).toEqual([
      'Previous', 'Next', 'Reviewed', 'Undo',
    ]);
  });

  it('Reviewed marks the item done with the row’s own action, once, moves to the next one and leaves an Undo', async () => {
    const stored = vi.spyOn(Storage.prototype, 'setItem');
    render(<Harness />);
    clickRow('job');
    fireEvent.click(screen.getByRole('button', { name: 'Reviewed' }));
    await waitFor(() => expect(said()).toContain('Reviewed Release notes failed'));
    expect(mocks.post).toHaveBeenCalledTimes(1);
    expect(mocks.post).toHaveBeenCalledWith('job', { action: 'dismiss', version: 'v1' });
    // The next one is on screen: it stood third and now stands second of three.
    expect(getCompanionTodayLine().open?.item.id).toBe('cr-old');
    expect(said()).toContain('2 of 3');
    expect(mocks.reveal).toHaveBeenLastCalledWith('ws', 'n-cr-old');
    expect(screen.getByRole('button', { name: 'Undo' })).toBeTruthy();
    expect(getCompanionState().snapshot!.items.some((item) => item.id === 'job')).toBe(false);
    // In memory only.
    expect(stored).not.toHaveBeenCalled();
    stored.mockRestore();
  });

  it('Undo brings the reviewed item back with the existing restore action and takes its note away', async () => {
    render(<Harness />);
    clickRow('job');
    fireEvent.click(screen.getByRole('button', { name: 'Reviewed' }));
    await screen.findByRole('button', { name: 'Undo' });
    mocks.post.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull());
    expect(mocks.post).toHaveBeenCalledTimes(1);
    expect(mocks.post).toHaveBeenCalledWith('job', { action: 'restore', version: 'v1' });
    expect(said()).not.toContain('Reviewed Release notes failed');
    // The item it moved on to stays on screen, third of four again.
    expect(said()).toContain('3 of 4');
  });

  it('after Reviewed on the last item only "Reviewed … · Undo" is left', async () => {
    render(<Harness />);
    clickRow('cr-new');
    fireEvent.click(screen.getByRole('button', { name: 'Reviewed' }));
    await screen.findByRole('button', { name: 'Undo' });
    expect(said()).toMatch(/^Reviewed .+Undo$/);
    expect(said()).not.toMatch(/\d of \d/);
    expect(screen.queryByRole('button', { name: 'Next' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reviewed' })).toBeNull();
    expect(mocks.openUrl).toHaveBeenCalledTimes(1);
  });

  it('keeps the item and says so when Reviewed is refused', async () => {
    mocks.post.mockRejectedValueOnce(new Error('offline'));
    render(<Harness />);
    clickRow('job');
    fireEvent.click(screen.getByRole('button', { name: 'Reviewed' }));
    await waitFor(() => expect(mocks.toast.error).toHaveBeenCalledWith('Couldn’t update “Release notes failed”: offline'));
    expect(said()).toContain('2 of 4');
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
  });

  describe('an approval or a question answered in the conversation', () => {
    const node = (patch: Partial<ChatNodeState>): ChatNodeState => ({ nodeId: 'n-approve', status: 'streaming', messages: [], ...patch } as ChatNodeState);
    const waiting = node({ pendingPermission: { requestId: 1, title: 'Run it', options: [] } as never });
    const answer = (view: ReturnType<typeof render>, after: ChatNodeState) => {
      noteEndedWaits('n-approve', waiting, after, Date.now());
      mocks.nodes = { 'n-approve': after };
      view.rerender(<Harness />);
    };

    it('moves to the next item and says "Answered …", with no Undo', async () => {
      mocks.nodes = { 'n-approve': waiting };
      const view = render(<Harness />);
      clickRow('approve');
      expect(said()).toContain('1 of 4');
      const requests: unknown[] = [];
      const off = onOpenScheduledRunRequest((target) => { requests.push(target); return true; });
      answer(view, node({ pendingPermission: null }));
      await waitFor(() => expect(said()).toContain('Answered Build the sync'));
      expect(getCompanionTodayLine().open?.item.id).toBe('job');
      expect(requests).toHaveLength(1);
      expect(said()).toContain('1 of 3');
      expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
      expect(mocks.post).not.toHaveBeenCalled();
      off();
    });

    it('stays where it is after the last item is answered', async () => {
      resetCompanionStoreForTests({ snapshot: companionSnapshot({ items: [approve] }) });
      mocks.nodes = { 'n-approve': waiting };
      const view = render(<Harness />);
      clickRow('approve');
      mocks.reveal.mockClear();
      answer(view, node({ pendingPermission: null }));
      await waitFor(() => expect(said()).toContain('Answered Build the sync'));
      expect(said()).not.toMatch(/\d of \d/);
      expect(getCompanionTodayLine().open?.item.id).toBe('approve');
      expect(mocks.reveal).not.toHaveBeenCalled();
    });

    it('does not move anything for a conversation that was not opened from Today', () => {
      mocks.nodes = { 'n-approve': waiting };
      const view = render(<Harness />);
      answer(view, node({ pendingPermission: null }));
      expect(line()).toBeNull();
      expect(mocks.reveal).not.toHaveBeenCalled();
      expect(getCompanionTodayLine()).toEqual({ open: null, note: null });
    });

    it('goes away, without "Answered", when the turn stopped instead', async () => {
      mocks.nodes = { 'n-approve': waiting };
      const view = render(<Harness />);
      clickRow('approve');
      mocks.reveal.mockClear();
      answer(view, node({ pendingPermission: null, status: 'idle' }));
      await waitFor(() => expect(line()).toBeNull());
      expect(mocks.reveal).not.toHaveBeenCalled();
    });
  });

  describe('leaving the item', () => {
    it('goes away when its conversation’s pane closes', () => {
      const view = render(<Harness />);
      clickRow('approve');
      // Its conversation takes a moment to open: the line is there meanwhile.
      expect(said()).toContain('1 of 4');
      setPanes(['n-approve'], view);
      expect(said()).toContain('1 of 4');
      setPanes([], view);
      expect(line()).toBeNull();
      expect(getCompanionTodayLine()).toEqual({ open: null, note: null });
    });

    it('goes away when another conversation takes its place, with what it said', async () => {
      const view = render(<Harness />);
      clickRow('job');
      fireEvent.click(screen.getByRole('button', { name: 'Reviewed' }));
      await screen.findByRole('button', { name: 'Undo' });
      setPanes(['n-cr-old'], view);
      expect(said()).toContain('2 of 3');
      setPanes(['some-other-chat'], view);
      expect(line()).toBeNull();
    });

    it('stays while a browser pane opens beside the conversation', () => {
      const view = render(<Harness />);
      clickRow('cr-old');
      setPanes(['n-cr-old'], view);
      mocks.panes = { openPanes: ['n-cr-old', 'browser-1'], paneItems: { 'browser-1': { kind: 'browser' } } };
      view.rerender(<Harness />);
      expect(said()).toContain('3 of 4');
    });

    it('goes away when its row is marked done in Today', () => {
      const view = render(<Harness />);
      clickRow('job');
      act(() => { resetCompanionStoreForTests({ snapshot: companionSnapshot({ items: [crNew, approve, crOld] }) }); });
      view.rerender(<Harness />);
      expect(line()).toBeNull();
    });
  });
});
