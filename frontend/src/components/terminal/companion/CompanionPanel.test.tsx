import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CompanionRunDto, ScheduledRunTarget } from 'michi-shared';
import {
  getCompanionPanelState,
  openCompanionPanel,
  resetCompanionPanelForTests,
  setCompanionTarget,
  toggleCompanionPanel,
} from '../../../state/companion/companionPanel';
import { adoptCompanionSnapshot, getCompanionAssistant, getCompanionState, resetCompanionStoreForTests, updateCompanionSnapshot } from '../../../state/companion/companionStore';
import { getAssistantComposer, resetAssistantComposerForTests } from '../../../state/assistant/assistantComposer';
import { dispatchPageHelperDraft } from '../../../state/pages/pageHelperDraft';
import { backTarget, hasBackLayer } from '../../../lib/backStack';
import { assistantInfo, companionItem, companionSnapshot, jsonResponse } from '../../../test/companionFixtures';
import { onOpenScheduledRunRequest } from '../../../state/attentionOpenRequests';
import { COMPANION_PANEL_WIDTH_KEY, CompanionPanelHost } from './CompanionPanel';
import { PANE_DOCK_EVENT } from '../paneMotion';
import { CompanionTopbarButton } from './CompanionTopbarButton';
import { CompanionFace } from './CompanionGlyph';

const mocks = vi.hoisted(() => ({ preempt: vi.fn(), settings: vi.fn(), reveal: vi.fn(async () => true) }));
vi.mock('./CompanionChatTab', async () => {
  const { useMetaChatRevealPage } = await import('../spaces/metaChat/metaChatRevealPage');
  return {
    // A card's View or a page link in the conversation gets the panel out of the page's way, when it is in the way.
    CompanionChatTab: function ChatStub() {
      const revealPage = useMetaChatRevealPage();
      return <div role="tabpanel" aria-label="Chat">Chat body{revealPage && <button type="button" onClick={revealPage}>View page</button>}</div>;
    },
  };
});
vi.mock('../spaces/AssistantHistory', () => ({
  AssistantHistory: () => <p>Recent conversations</p>,
}));
vi.mock('../../../state/chatStore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../state/chatStore')>()),
  useChatActions: () => ({ revealBackendNode: mocks.reveal }),
  useStructuralSelector: (selector: (nodes: Record<string, never>) => unknown) => selector({}),
}));
vi.mock('../../../state/companion/companionPresence', () => ({ preemptCompanionTurn: mocks.preempt, noteCompanionComposing: vi.fn() }));

const snapshot = companionSnapshot({
  settings: { ...companionSnapshot().settings, displayName: 'Sidekick' },
  items: [
    companionItem('a', { title: 'CR-1 needs attention', facts: { cr: 'CR-1' } }),
    companionItem('b', { source: 'michi', subtype: 'michi_waiting', title: 'Seen already', status: 'seen', facts: { wait: 'question' } }),
  ],
  counts: { needsYou: 2, newItems: 1, unreadMessages: 2 },
});
/** A source Michi failed to check three polls in a row (coordinator.ts sourceTrouble). */
const sourceError = companionItem('s', {
  source: 'system', subtype: 'system_source_error', bucket: 'fyi', severity: 'silent', title: 'Couldn\'t check your Email',
  summary: 'The check timed out', facts: { source: 'email', failures: 3, error: 'timeout' },
});

const ready = { status: 'ready' as const, info: assistantInfo() as never, error: null };
const running = (kind: CompanionRunDto['kind']): CompanionRunDto => ({ id: `run-${kind}`, kind, trigger: 't', outcome: 'running', detail: null, startedAt: 1, finishedAt: null });

const panel = () => document.querySelector<HTMLElement>('aside[data-companion-panel]');
const open = (options?: Parameters<typeof openCompanionPanel>[0]) => act(async () => { openCompanionPanel(options); });

beforeEach(() => {
  resetCompanionPanelForTests();
  resetCompanionStoreForTests({ snapshot, assistant: ready });
  resetAssistantComposerForTests();
  localStorage.removeItem(COMPANION_PANEL_WIDTH_KEY);
  mocks.preempt.mockReset();
  vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ catchUp: null })));
});

afterEach(() => {
  resetCompanionStoreForTests();
  vi.unstubAllGlobals();
});

describe('the panel (DESIGN-v2 §1)', () => {
  it.each([false, true])('opens a failed scheduled run through its Scheduled viewer (narrow: %s)', async (narrow) => {
    const opened: ScheduledRunTarget[] = [];
    const stop = onOpenScheduledRunRequest((target) => opened.push(target));
    const failed = companionItem('job-failure', {
      source: 'michi', subtype: 'michi_scheduled_failed', bucket: 'needs_you', severity: 'digest', title: 'Nightly check failed',
      target: { kind: 'node', workspaceId: 'remote:mac:ws', nodeId: 'remote:mac:node' },
      facts: { jobId: 'job', runId: 'run', workspaceId: 'remote:mac:ws' },
    });
    resetCompanionStoreForTests({ snapshot: companionSnapshot({ items: [failed] }), assistant: ready });
    mocks.reveal.mockClear();
    try {
      render(<CompanionPanelHost narrow={narrow} />);
      await open({ tab: 'today' });
      fireEvent.click(await screen.findByRole('button', { name: 'See the error: Nightly check failed' }));
      expect(opened).toEqual([{ jobId: 'remote:mac:job', runId: 'remote:mac:run', workspaceId: 'remote:mac:ws', nodeId: 'remote:mac:node' }]);
      expect(mocks.reveal).not.toHaveBeenCalled();
    } finally { stop(); }
  });

  it('opens the job detail when the failed run never created a thread', async () => {
    const opened: ScheduledRunTarget[] = [];
    const stop = onOpenScheduledRunRequest((target) => opened.push(target));
    resetCompanionStoreForTests({ snapshot: companionSnapshot({ items: [companionItem('no-thread', {
      source: 'michi', subtype: 'michi_scheduled_failed', bucket: 'needs_you', severity: 'digest', title: 'Failed before starting', target: null,
      facts: { jobId: 'job', runId: 'run', workspaceId: 'ws' },
    })] }), assistant: ready });
    try {
      render(<CompanionPanelHost narrow={false} />);
      await open({ tab: 'today' });
      fireEvent.click(await screen.findByRole('button', { name: 'See the error: Failed before starting' }));
      expect(opened).toEqual([{ jobId: 'job', runId: 'run', workspaceId: 'ws', nodeId: null }]);
    } finally { stop(); }
  });

  it.each([false, true])('keeps unread messages on Today and clears them when Chat is seen (narrow: %s)', async (narrow) => {
    render(<><CompanionTopbarButton /><CompanionPanelHost narrow={narrow} /></>);
    await open({ tab: 'today' });
    expect(getCompanionState().snapshot?.counts.unreadMessages).toBe(2);
    expect(screen.getByRole('tab', { name: 'Chat 2 new' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Sidekick, 3 new' })).toBeTruthy();
    fireEvent(window, new Event('focus'));
    expect(getCompanionState().snapshot?.counts.unreadMessages).toBe(2);

    fireEvent.click(screen.getByRole('tab', { name: 'Chat 2 new' }));
    expect(getCompanionState().snapshot?.counts.unreadMessages).toBe(0);
    expect(screen.getByRole('tab', { name: 'Chat' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Sidekick, 1 new' })).toBeTruthy();
  });

  it('clears unread messages when opened directly on Chat', async () => {
    render(<CompanionPanelHost narrow={false} />);
    await open({ tab: 'chat' });
    expect(getCompanionState().snapshot?.counts.unreadMessages).toBe(0);
  });

  it('shows nothing while closed, or when this backend has no assistant', async () => {
    const view = render(<CompanionPanelHost narrow={false} />);
    expect(panel()).toBeNull();
    act(() => resetCompanionStoreForTests({ snapshot, assistant: { status: 'unsupported', info: null, error: null } }));
    await open();
    view.rerender(<CompanionPanelHost narrow={false} />);
    expect(panel()).toBeNull();
  });

  it('is the one panel: both data attributes on its root, named by the agent', async () => {
    render(<CompanionPanelHost narrow={false} />);
    await open();
    expect(panel()!.hasAttribute('data-assistant-panel')).toBe(true);
    expect(panel()!.getAttribute('aria-label')).toBe('Sidekick');
  });

  it('opens Chat with only /assistant: Today says it is not available without a snapshot', async () => {
    resetCompanionStoreForTests({ assistant: ready });
    render(<CompanionPanelHost narrow={false} />);
    await open({ tab: 'chat' });
    expect(screen.getByRole('tabpanel', { name: 'Chat' }).textContent).toBe('Chat body');
    fireEvent.click(screen.getByRole('tab', { name: /Today/ }));
    expect(screen.getByRole('status').textContent).toBe('Today isn’t available right now.');
  });

  it('opens with the name, the shared status line, and counts on its tabs', async () => {
    render(<CompanionPanelHost narrow={false} />);
    await open({ tab: 'today' });
    expect(screen.getByText('Sidekick')).toBeTruthy();
    // Watching as usual shows no words (UX-ST-01): the face, at rest, says it, and a screen reader hears the state.
    expect(document.querySelector('.companion-head__status')).toBeNull();
    expect(document.querySelector('.companion-face')!.getAttribute('data-state')).toBe('idle');
    // Today's ⟳ says when it last checked, so the header keeps to the state there.
    const quiet = document.querySelector<HTMLElement>('.companion-head .sr-only')!;
    expect(quiet.textContent).toBe('Watching');
    expect(within(quiet).getByRole('status').textContent).toBe('Watching');
    expect(screen.getByRole('tab', { name: /Today/ }).getAttribute('aria-selected')).toBe('true');
    // Both that wait, the one already seen too (owner 2026-12-23); the verb follows the count.
    expect(screen.getByLabelText('2 need you').textContent).toBe('2');
    act(() => updateCompanionSnapshot((current) => ({ ...current, counts: { ...current.counts, unreadMessages: 1 } })));
    expect(screen.getByLabelText('1 new')).toBeTruthy();
    expect(screen.getByRole('tabpanel', { name: 'Today' }).textContent).toContain('CR-1 has 1 comment waiting for your reply');
    // On the Chat the header says when it last checked. Only the state words are live; the clock beside them changes every minute.
    fireEvent.click(screen.getByRole('tab', { name: /Chat/ }));
    expect(document.querySelector('.companion-head__status')).toBeNull();
    const onChat = document.querySelector<HTMLElement>('.companion-head .sr-only')!;
    expect(onChat.textContent).toBe('Watching · not checked yet');
    expect(within(onChat).getByRole('status').textContent).toBe('Watching');
  });

  it('names a source Michi can’t check in words that open Today, where its health line says why', async () => {
    resetCompanionStoreForTests({ assistant: ready, snapshot: { ...snapshot, status: { ...snapshot.status, state: 'degraded' }, items: [...snapshot.items, sourceError] } });
    render(<CompanionPanelHost narrow={false} />);
    await open({ tab: 'chat' });
    const go = screen.getByRole('button', { name: 'Can’t check mail' });
    expect(go.closest('.companion-head__status')!.getAttribute('data-tone')).toBe('warn');
    // Its eyes shut (CompanionFace).
    expect(document.querySelector('.companion-face')!.getAttribute('data-state')).toBe('failed');
    expect(document.querySelectorAll('.companion-face__lid')).toHaveLength(2);
    fireEvent.click(go);
    expect(screen.getByRole('tab', { name: /Today/ }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('tabpanel', { name: 'Today' }).textContent).toContain('Michi can’t check your mail right now: it took too long.');
    // On Today the health line is right below: the words stay, as words.
    expect(screen.queryByRole('button', { name: 'Can’t check mail' })).toBeNull();
    expect(document.querySelector('.companion-head__status')!.textContent).toBe('Can’t check mail');
  });

  it('keeps the words while it works on the desktop, where the dot alone would cover a long wait (UX-ST-02)', async () => {
    resetCompanionStoreForTests({ assistant: ready, snapshot: { ...snapshot, status: { ...snapshot.status, working: true, firstLook: true } } });
    render(<CompanionPanelHost narrow={false} />);
    await open({ tab: 'chat' });
    expect(document.querySelector('.companion-head__status')!.textContent).toBe('Taking a first look…');
  });

  it('counts on the Today tab what waits there, seen or not, and has no Needs you button (owner 2026-12-23)', async () => {
    // The tab counts what Today's header counts, whatever source it came from, and nothing Michi only read.
    act(() => updateCompanionSnapshot((current) => ({
      ...current,
      items: [
        ...current.items.map((item) => ({ ...item, status: 'seen' as const })),
        companionItem('c', { source: 'email', subtype: 'email_unread', bucket: 'update', title: 'Email from Yuka' }),
      ],
    })));
    render(<CompanionPanelHost narrow />);
    await open({ tab: 'chat' });
    // Looked at and not dealt with: still counted from the Chat, where nothing else says so.
    const today = screen.getByRole('tab', { name: /Today/ });
    expect(within(today).getByLabelText('2 need you').textContent).toBe('2');
    expect(screen.queryByRole('button', { name: /Needs you/ })).toBeNull();
    fireEvent.click(today);
    expect(today.getAttribute('aria-selected')).toBe('true');
  });

  it('docked under the topbar puts its one row there: the face, the name, the tabs, ⋯ and ×, and the panel starts at its body', async () => {
    const topbar = document.createElement('div');
    topbar.className = 'terminal-topbar';
    topbar.innerHTML = '<div data-companion-caption-host></div>';
    document.body.append(topbar);
    try {
      render(<CompanionPanelHost narrow={false} />);
      await open({ tab: 'today' });
      const head = topbar.querySelector<HTMLElement>('header.companion-head[data-companion-caption]')!;
      expect(head.querySelectorAll('.companion-head__row')).toHaveLength(1);
      expect(head.querySelector('.companion-face')).toBeTruthy();
      expect(head.querySelector('.companion-head__name')!.textContent).toBe('Sidekick');
      expect(head.querySelector('.companion-head__status'), 'Watching as usual: words for a screen reader only').toBeNull();
      const row = within(head);
      expect(row.getByRole('tablist')).toBeTruthy();
      expect(row.getAllByRole('tab').map((tab) => tab.querySelector('.companion-tab__label')!.textContent)).toEqual(['Chat', 'Today']);
      expect(row.getByRole('button', { name: 'Sidekick menu' })).toBeTruthy();
      expect(row.getByRole('button', { name: 'Close Sidekick' })).toBeTruthy();
      // Nothing of the header is left in the panel.
      expect(panel()!.querySelector('.companion-head')).toBeNull();
    } finally {
      topbar.remove();
    }
  });

  it('draws the face for each state: still at rest, looking about while it works, eyes shut on a failure, faint when off', () => {
    const face = (state?: 'idle' | 'working' | 'failed' | 'off') => {
      const view = render(<CompanionFace state={state} />);
      const svg = view.container.querySelector<SVGElement>('svg.companion-face')!;
      const drawn = { state: svg.getAttribute('data-state'), size: svg.getAttribute('width'), eyes: svg.querySelectorAll('.companion-face__eye').length, lids: svg.querySelectorAll('.companion-face__lid').length };
      view.unmount();
      return drawn;
    };
    expect(face()).toEqual({ state: 'idle', size: '26', eyes: 2, lids: 0 });
    expect(face('working')).toEqual({ state: 'working', size: '26', eyes: 2, lids: 0 });
    expect(face('failed')).toEqual({ state: 'failed', size: '26', eyes: 0, lids: 2 });
    expect(face('off')).toEqual({ state: 'off', size: '26', eyes: 2, lids: 0 });
    // The eyes move and the body flattens in CSS (companionHead.css.test.js).
  });

  it('on a phone keeps the name and tabs in one row, with the status in words only for a check-in, a failure or Off', async () => {
    const view = render(<CompanionPanelHost narrow />);
    await open({ tab: 'chat' });
    const head = document.querySelector<HTMLElement>('.companion-head')!;
    expect(head.querySelectorAll('.companion-head__row')).toHaveLength(1);
    expect(head.querySelector('.companion-head__row [role="tablist"]')).toBeTruthy();
    expect(head.hasAttribute('data-compact')).toBe(true);
    // The routine line is for a screen reader only.
    expect(head.querySelector('.companion-head__status')).toBeNull();
    expect(screen.getByRole('status').closest('.sr-only')!.textContent).toBe('Watching · not checked yet');
    expect(screen.getByRole('status').textContent).toBe('Watching');
    view.unmount();
    // A poll that failed once retries by itself, and Today has nothing on it yet: no words, no red.
    resetCompanionStoreForTests({ assistant: ready, snapshot: { ...snapshot, status: { ...snapshot.status, state: 'degraded' } } });
    const degraded = render(<CompanionPanelHost narrow />);
    expect(document.querySelector('.companion-head__status')).toBeNull();
    expect(document.querySelector('.companion-face')!.getAttribute('data-state')).toBe('idle');
    degraded.unmount();
    resetCompanionStoreForTests({ assistant: ready, snapshot: { ...snapshot, status: { ...snapshot.status, state: 'degraded' }, items: [...snapshot.items, sourceError] } });
    const failing = render(<CompanionPanelHost narrow />);
    expect(document.querySelector('.companion-head__status')!.textContent).toBe('Can’t check mail');
    fireEvent.click(screen.getByRole('button', { name: 'Can’t check mail' }));
    expect(screen.getByRole('tab', { name: /Today/ }).getAttribute('aria-selected')).toBe('true');
    failing.unmount();
    resetCompanionStoreForTests({ assistant: ready, snapshot: { ...snapshot, settings: { ...snapshot.settings, paused: true } } });
    const off = render(<CompanionPanelHost narrow />);
    expect(document.querySelector('.companion-head__status')!.textContent).toBe('Off');
    off.unmount();
    resetCompanionStoreForTests({ assistant: ready, snapshot: { ...snapshot, status: { ...snapshot.status, working: true, firstLook: true } } });
    const looking = render(<CompanionPanelHost narrow />);
    expect(document.querySelector('.companion-head__status'), 'while it works the face’s eyes move alone').toBeNull();
    expect(document.querySelector('.companion-face')!.getAttribute('data-state')).toBe('working');
    looking.unmount();
    resetCompanionStoreForTests({ assistant: ready, snapshot: { ...snapshot, status: { ...snapshot.status, auth: { ...snapshot.status.auth, valid: false } } } });
    const auth = render(<CompanionPanelHost narrow />);
    expect(document.querySelector('.companion-head__status')!.textContent).toBe('Auth expired — refresh your credentials');
    auth.unmount();
    resetCompanionStoreForTests({ assistant: ready, snapshot: { ...snapshot, status: { ...snapshot.status, working: true }, activity: [running('heartbeat')] } });
    render(<CompanionPanelHost narrow />);
    expect(screen.getByRole('status').textContent).toContain('Checking in…');
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(mocks.preempt).toHaveBeenCalled();
  });

  it('says "Checking in…" with Stop for a check-in, and "Saying hello…" without Stop for the welcome (F4)', async () => {
    resetCompanionStoreForTests({ assistant: ready, snapshot: companionSnapshot({ status: { ...snapshot.status, working: true }, activity: [running('heartbeat')] }) });
    const view = render(<CompanionPanelHost narrow={false} />);
    await open();
    // Stop sits beside the live region, not inside it.
    expect(screen.getByRole('status').textContent).toBe('Checking in…');
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(mocks.preempt).toHaveBeenCalled();
    view.unmount();
    resetCompanionStoreForTests({ assistant: ready, snapshot: companionSnapshot({ status: { ...snapshot.status, working: true }, activity: [running('welcome')] }) });
    render(<CompanionPanelHost narrow={false} />);
    expect(screen.getByRole('status').textContent).toBe('Saying hello…');
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
  });

  it('starts a new conversation from its menu, following the new V', async () => {
    const next = assistantInfo('v-next');
    vi.stubGlobal('fetch', vi.fn(async (url: string) => (String(url).endsWith('/assistant/reset') ? jsonResponse(next) : jsonResponse({ catchUp: null }))));
    render(<CompanionPanelHost narrow={false} />);
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'Sidekick menu' }));
    await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: 'New conversation' })); });
    await waitFor(() => expect(getCompanionAssistant().info?.nodeId).toBe('v-next'));
    const more = screen.getByRole('button', { name: 'Sidekick menu' });
    fireEvent.click(more);
    fireEvent.click(screen.getByRole('menuitem', { name: 'History…' }));
    expect(screen.getByRole('dialog', { name: 'History' }).textContent).toContain('Recent conversations');
    // Focus goes to the block's × and comes back to More when it closes.
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Close history' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close history' }));
    expect(document.activeElement).toBe(more);
  });

  it('⌘J opens with focus on the Chat tab, not the composer; opened again with the button, focus stays on the page (owner 2026-12-20)', async () => {
    // Nothing new waits in Today, so ⌘J opens on Chat.
    resetCompanionStoreForTests({ snapshot: companionSnapshot({ items: [] }), assistant: ready });
    render(<><button type="button">On the page</button><CompanionPanelHost narrow={false} /></>);
    const page = screen.getByRole('button', { name: 'On the page' });
    page.focus();
    await act(async () => { toggleCompanionPanel('chat'); });
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: /Chat/ }));
    await act(async () => { toggleCompanionPanel('chat'); });
    expect(panel()).toBeNull();
    page.focus();
    await open();
    expect(screen.getByRole('tab', { name: /Chat/ })).toBeTruthy();
    expect(document.activeElement).toBe(page);
  });

  it('closes on Escape and gives focus back to where it was before it opened; docked, it is gone in that commit', async () => {
    render(<><button type="button">On the page</button><button type="button" data-companion-button="">Michi</button><CompanionPanelHost narrow={false} /></>);
    screen.getByRole('button', { name: 'On the page' }).focus();
    await open();
    const tab = screen.getByRole('tab', { name: /Today/ });
    tab.focus();
    fireEvent.keyDown(tab, { key: 'Escape' });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'On the page' }));
    // No ghost left to cover or fade: the page has its room in the frame Esc lands (owner, 2026-12-08).
    expect(panel()).toBeNull();
  });

  describe('docked, it opens and closes as a pane does (owner, 2026-12-08)', () => {
    interface Played { element: HTMLElement; frames: Keyframe[]; options: KeyframeAnimationOptions }
    let played: Played[] = [];
    let topbar: HTMLElement;
    let measured = 0;
    const onDock = () => { measured += 1; };
    const originalAnimate = HTMLElement.prototype.animate;
    const FADE = { frames: [{ opacity: 0 }, { opacity: 1 }], options: { duration: 120, easing: 'cubic-bezier(0.23, 1, 0.32, 1)' } };

    beforeEach(() => {
      played = [];
      measured = 0;
      topbar = document.createElement('div');
      topbar.className = 'terminal-topbar';
      topbar.innerHTML = '<div data-companion-caption-host></div>';
      window.addEventListener(PANE_DOCK_EVENT, onDock);
      HTMLElement.prototype.animate = vi.fn(function (this: HTMLElement, frames: Keyframe[], options: KeyframeAnimationOptions) {
        played.push({ element: this, frames, options });
        return { cancel: vi.fn() } as unknown as Animation;
      }) as unknown as HTMLElement['animate'];
    });
    afterEach(() => {
      window.removeEventListener(PANE_DOCK_EVENT, onDock);
      HTMLElement.prototype.animate = originalAnimate;
      delete document.documentElement.dataset.reduceMotion;
    });
    const shell = (narrow = false) => render(<CompanionPanelHost narrow={narrow} />, {
      wrapper: ({ children }) => <div className="terminal-shell" ref={(element) => { element?.prepend(topbar); }}>{children}</div>,
    });

    it('opens whole in one commit: the strips measure its room at once and only what it holds fades in, 120ms', async () => {
      shell();
      await open({ tab: 'today' });
      expect(played).toHaveLength(1);
      expect(played[0]).toMatchObject(FADE);
      expect(played[0].element).toBe(panel()!.querySelector('.companion-panel__surface'));
      // Its frame and its caption in the topbar are there from the first frame, and its room is handed to the strips.
      expect(topbar.querySelector('[data-companion-caption]')).not.toBeNull();
      expect(topbar.style.getPropertyValue('--companion-dock-width')).not.toBe('');
      expect(measured).toBe(1);
    });

    it('closes in one commit: it and its caption are out of the DOM, the strips have the room, nothing animates', async () => {
      shell();
      await open({ tab: 'today' });
      played = [];
      measured = 0;
      fireEvent.click(screen.getByRole('button', { name: 'Close Sidekick' }));
      expect(panel()).toBeNull();
      expect(topbar.querySelector('[data-companion-caption]')).toBeNull();
      expect(topbar.style.getPropertyValue('--companion-dock-width')).toBe('');
      expect(measured).toBe(1);
      expect(played).toEqual([]);
      // ⌘J again: a fresh panel, whose content fades in again.
      await open({ tab: 'today' });
      expect(panel()).not.toBeNull();
      expect(played).toHaveLength(1);
      expect(played[0]).toMatchObject(FADE);
    });

    it('keeps the content fade under reduced motion', async () => {
      document.documentElement.dataset.reduceMotion = 'on';
      shell();
      await open({ tab: 'today' });
      expect(played).toHaveLength(1);
      expect(played[0]).toMatchObject(FADE);
      fireEvent.click(screen.getByRole('button', { name: 'Close Sidekick' }));
      expect(panel()).toBeNull();
      expect(played).toHaveLength(1);
    });

    it('shows settled, without the fade, when it was open as the window loaded', async () => {
      act(() => { openCompanionPanel({ tab: 'today' }); });
      shell();
      expect(panel()).not.toBeNull();
      expect(played).toEqual([]);
    });

    it('leaves the panel over the page in a narrow window to its own motion', async () => {
      shell(true);
      await open({ tab: 'today' });
      expect(played).toEqual([]);
      expect(measured).toBe(0);
      fireEvent.click(screen.getByRole('button', { name: 'Close Sidekick' }));
      // It sinks and fades out, a ghost until then.
      expect(panel()!.getAttribute('aria-hidden')).toBe('true');
      expect(panel()!.hasAttribute('inert')).toBe(true);
      await waitFor(() => expect(panel()).toBeNull());
    });
  });

  it('Today’s Ask attaches the item and drafts only “Tell me more about this.”', async () => {
    render(<CompanionPanelHost narrow={false} />);
    await open({ tab: 'today' });
    fireEvent.click(screen.getAllByRole('button', { name: 'More actions for CR-1 has 1 comment waiting for your reply, urgent' })[0]);
    fireEvent.click(screen.getByRole('menuitem', { name: /^Ask / }));
    await waitFor(() => expect(getCompanionPanelState().tab).toBe('chat'));
    // The Chat tab takes the request; it is queued with the item as a chip and the bare prompt.
    const { takeCompanionRequests } = await import('../../../state/companion/companionPanel');
    expect(takeCompanionRequests()).toEqual([{ draft: 'Tell me more about this.', attachments: [{ kind: 'companion_item', id: 'a', title: 'CR-1 needs attention' }] }]);
    expect(getAssistantComposer('companion-node').injected).toBeNull();
  });

  it('opens with a page helper’s draft in any area, the block as its target', async () => {
    render(<CompanionPanelHost narrow={false} />);
    act(() => dispatchPageHelperDraft({
      backendConnectionId: 'local', workspaceId: 'ws1', pageId: 'p1', text: 'Add a column',
      blockContext: { blockId: 'b1', title: 'Tasks', content: 'rows' },
    }));
    expect(getCompanionPanelState()).toMatchObject({ open: true, tab: 'chat', target: { pageId: 'p1', blockId: 'b1', title: 'Tasks' } });
  });

  it('keeps its width between 360 and 720 pixels, and remembers it', async () => {
    localStorage.setItem(COMPANION_PANEL_WIDTH_KEY, '2000');
    render(<CompanionPanelHost narrow={false} />);
    await open();
    expect(panel()!.style.getPropertyValue('--companion-panel-width')).toBe('720px');
    const handle = screen.getByRole('button', { name: 'Resize the Sidekick panel' });
    fireEvent.keyDown(handle, { key: 'ArrowRight' });
    expect(panel()!.style.getPropertyValue('--companion-panel-width')).toBe('696px');
    expect(localStorage.getItem(COMPANION_PANEL_WIDTH_KEY)).toBe('696');
  });

  it('goes back to its default width on a double-click on its edge', async () => {
    localStorage.setItem(COMPANION_PANEL_WIDTH_KEY, '600');
    render(<CompanionPanelHost narrow={false} />);
    await open();
    expect(panel()!.style.getPropertyValue('--companion-panel-width')).toBe('600px');
    fireEvent.doubleClick(screen.getByRole('button', { name: 'Resize the Sidekick panel' }));
    expect(panel()!.style.getPropertyValue('--companion-panel-width')).toBe('420px');
    expect(localStorage.getItem(COMPANION_PANEL_WIDTH_KEY)).toBeNull();
  });

  it('switches between its narrowest and widest widths on a click on its edge, with no drag', async () => {
    localStorage.setItem(COMPANION_PANEL_WIDTH_KEY, '600');
    render(<CompanionPanelHost narrow={false} />);
    await open();
    const handle = screen.getByRole('button', { name: 'Resize the Sidekick panel' });
    vi.useFakeTimers();
    try {
      fireEvent.click(handle, { detail: 1 });
      act(() => { vi.advanceTimersByTime(300); });
      expect(panel()!.style.getPropertyValue('--companion-panel-width')).toBe('720px');
      fireEvent.click(handle, { detail: 1 });
      act(() => { vi.advanceTimersByTime(300); });
      expect(panel()!.style.getPropertyValue('--companion-panel-width')).toBe('360px');
      expect(localStorage.getItem(COMPANION_PANEL_WIDTH_KEY)).toBe('360');
    } finally {
      vi.useRealTimers();
    }
  });

  it('follows a drag on its edge each frame, and keeps and saves the width it is released at', async () => {
    render(<CompanionPanelHost narrow={false} />);
    await open();
    const pointer = (type: string, clientX: number) => new MouseEvent(type, { bubbles: true, clientX });
    fireEvent(screen.getByRole('button', { name: 'Resize the Sidekick panel' }), pointer('pointerdown', 1000));
    fireEvent(window, pointer('pointermove', 900));
    fireEvent(window, pointer('pointermove', 880));
    await act(() => new Promise((resolve) => requestAnimationFrame(resolve)));
    expect(panel()!.style.getPropertyValue('--companion-panel-width')).toBe('540px');
    expect(localStorage.getItem(COMPANION_PANEL_WIDTH_KEY)).toBeNull();
    // Released where it started, before another frame: it shows and keeps that width.
    fireEvent(window, pointer('pointermove', 1000));
    fireEvent(window, pointer('pointerup', 1000));
    expect(panel()!.style.getPropertyValue('--companion-panel-width')).toBe('420px');
    expect(localStorage.getItem(COMPANION_PANEL_WIDTH_KEY)).toBe('420');
  });

  it('shows over the page in a narrow window, without a resize handle', async () => {
    render(<CompanionPanelHost narrow />);
    await open();
    expect(panel()!.getAttribute('data-layout')).toBe('overlay');
    expect(screen.queryByRole('button', { name: /Resize/ })).toBeNull();
  });

  it('closes on Back over a narrow window, History first; docked beside the page it is no layer of Back', async () => {
    const view = render(<CompanionPanelHost narrow={false} />);
    await open({ history: true });
    expect(hasBackLayer()).toBe(false);
    view.rerender(<CompanionPanelHost narrow />);
    expect(hasBackLayer()).toBe(true);
    expect(screen.getByRole('dialog', { name: 'History' })).toBeTruthy();
    act(() => backTarget()?.back());
    expect(screen.queryByRole('dialog', { name: 'History' })).toBeNull();
    expect(panel()).not.toBeNull();
    act(() => backTarget()?.back());
    expect(getCompanionPanelState().open).toBe(false);
    expect(hasBackLayer()).toBe(false);
    await waitFor(() => expect(panel()).toBeNull());
  });

  it('closes over a narrow window when something in it opens a page; docked, it stays (F1a-review #6)', async () => {
    const view = render(<CompanionPanelHost narrow={false} />);
    await open({ tab: 'chat' });
    expect(screen.queryByRole('button', { name: 'View page' })).toBeNull();
    view.rerender(<CompanionPanelHost narrow />);
    fireEvent.click(screen.getByRole('button', { name: 'View page' }));
    await waitFor(() => expect(panel()).toBeNull());
  });

  it('closes over a narrow window when a Today item opens its link; docked, it stays', async () => {
    const opened: string[] = [];
    const onOpenUrl = (event: Event) => { event.preventDefault(); opened.push((event as CustomEvent<{ url: string }>).detail.url); };
    window.addEventListener('michi:open-url', onOpenUrl);
    try {
      const view = render(<CompanionPanelHost narrow={false} />);
      await open({ tab: 'today' });
      fireEvent.click(screen.getByRole('button', { name: /^Open the CR:/ }));
      expect(opened).toEqual(['https://reviews.example.com/reviews/a']);
      expect(getCompanionPanelState().open).toBe(true);
      view.rerender(<CompanionPanelHost narrow />);
      fireEvent.click(screen.getByRole('button', { name: /^Open the CR:/ }));
      expect(opened).toHaveLength(2);
      await waitFor(() => expect(panel()).toBeNull());
    } finally {
      window.removeEventListener('michi:open-url', onOpenUrl);
    }
  });

  it('opens what Michi found for an item beside the item itself: its conversation first, then the item’s page (Q6)', async () => {
    const work = { id: 'w', intent: 'summarize_cr', label: 'Summarize', origin: 'user' as const, workspaceId: 'ws-w', nodeId: 'n-w',
      startedAt: 1, state: 'done' as const, summary: 'Two files change', endedAt: 2, stale: false };
    act(() => resetCompanionStoreForTests({ snapshot: { ...snapshot, items: [{ ...snapshot.items[0], work }, snapshot.items[1]] }, assistant: ready }));
    const opened: string[] = [];
    const onOpenUrl = (event: Event) => { event.preventDefault(); opened.push((event as CustomEvent<{ url: string }>).detail.url); };
    window.addEventListener('michi:open-url', onOpenUrl);
    mocks.reveal.mockClear();
    try {
      render(<CompanionPanelHost narrow={false} />);
      await open({ tab: 'today' });
      fireEvent.click(screen.getByRole('button', { name: /^Open the CR:/ }));
      await waitFor(() => expect(opened).toEqual(['https://reviews.example.com/reviews/a']));
      expect(mocks.reveal).toHaveBeenCalledWith('ws-w', 'n-w');
      // The work line opens the conversation alone.
      fireEvent.click(screen.getByRole('button', { name: 'Sidekick: Two files change. Open the conversation' }));
      expect(mocks.reveal).toHaveBeenCalledTimes(2);
      expect(opened).toHaveLength(1);
    } finally {
      window.removeEventListener('michi:open-url', onOpenUrl);
    }
  });

  it('moves focus into its menu, and closes it on Escape or a press outside (F1a-review #15)', async () => {
    render(<CompanionPanelHost narrow={false} />);
    await open();
    const more = screen.getByRole('button', { name: 'Sidekick menu' });
    fireEvent.click(more);
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'New conversation' }));
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(panel()).not.toBeNull();
    expect(document.activeElement).toBe(more);
    fireEvent.click(more);
    expect(screen.getByRole('menu')).toBeTruthy();
    fireEvent.pointerDown(screen.getByRole('tab', { name: /Today/ }));
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('lets a block target go when the shell shows another area, panel open or not (F1a-review #9)', async () => {
    const view = render(<CompanionPanelHost narrow={false} page="space" />);
    act(() => setCompanionTarget({ pageId: 'p1', blockId: 'b1' }));
    view.rerender(<CompanionPanelHost narrow={false} page="space" />);
    expect(getCompanionPanelState().target).not.toBeNull();
    view.rerender(<CompanionPanelHost narrow={false} page="scheduled" />);
    expect(getCompanionPanelState().target).toBeNull();
  });

  it('closes when the agent is turned off; opened while it is off (Pages\' Ask, a link), it stays open (Q29)', async () => {
    resetCompanionStoreForTests({ assistant: ready, snapshot });
    render(<CompanionPanelHost narrow={false} />);
    await open();
    expect(panel()).toBeTruthy();
    const off = { ...snapshot, settings: { ...snapshot.settings, paused: true } };
    act(() => adoptCompanionSnapshot({ ...off, revision: snapshot.revision + 1 }));
    expect(getCompanionPanelState().open).toBe(false);
    await waitFor(() => expect(panel()).toBeNull());
    // Off: an entry that still opens it (Pages' Ask) shows it, and a later snapshot leaves it open.
    await open({ tab: 'chat', draft: 'Tell me about this page' });
    expect(panel()).toBeTruthy();
    act(() => adoptCompanionSnapshot({ ...off, revision: snapshot.revision + 2 }));
    expect(panel()).toBeTruthy();
    act(() => adoptCompanionSnapshot({ ...snapshot, revision: snapshot.revision + 3 }));
    expect(panel()).toBeTruthy();
  });

  it('leaves a panel open before the first snapshot open when that snapshot says the agent is off', async () => {
    resetCompanionStoreForTests({ assistant: ready });
    render(<CompanionPanelHost narrow={false} />);
    await open();
    expect(panel()).toBeTruthy();
    act(() => adoptCompanionSnapshot({ ...snapshot, settings: { ...snapshot.settings, paused: true } }));
    expect(panel()).toBeTruthy();
  });

  it('opens Activity from its menu, with what check-ins did, and closes it on Escape (Q31)', async () => {
    resetCompanionStoreForTests({ assistant: ready, snapshot: { ...snapshot, activity: [
      { id: 'r1', kind: 'heartbeat', trigger: 'interval', outcome: 'quiet', detail: null, startedAt: Date.UTC(2026, 10, 5, 9, 12), finishedAt: null },
    ] } });
    render(<CompanionPanelHost narrow={false} />);
    await open();
    const more = screen.getByRole('button', { name: 'Sidekick menu' });
    fireEvent.click(more);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Activity…' }));
    const activity = screen.getByRole('dialog', { name: 'Activity' });
    expect(within(activity).getByRole('list', { name: 'Recent activity' }).textContent).toContain('Check-in · nothing to say');
    expect(document.activeElement).toBe(within(activity).getByRole('button', { name: 'Close activity' }));
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Activity' })).toBeNull();
    expect(document.activeElement).toBe(more);
    expect(screen.getByRole('complementary')).toBeTruthy();
  });

  it('opens History when asked to', async () => {
    render(<CompanionPanelHost narrow={false} />);
    await open({ history: true });
    expect(screen.getByRole('dialog', { name: 'History' }).textContent).toContain('Recent conversations');
    fireEvent.click(screen.getByRole('button', { name: 'Close history' }));
    expect(screen.queryByRole('dialog', { name: 'History' })).toBeNull();
  });

  it('keeps what it last showed when the backend cannot be reached', async () => {
    resetCompanionStoreForTests({ snapshot, stale: true, assistant: ready });
    render(<CompanionPanelHost narrow={false} />);
    await open({ tab: 'today' });
    expect(screen.getByText('Can’t reach Sidekick right now — this is what it last showed.')).toBeTruthy();
    expect(screen.getByText('CR-1 has 1 comment waiting for your reply')).toBeTruthy();
  });
});
