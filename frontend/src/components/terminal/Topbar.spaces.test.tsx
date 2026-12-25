import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import TerminalTopbar from './Topbar';
import { ChatProvider } from '../../state/chatStore';
import { PrefsProvider } from '../../state/prefs';
import { publishSpaceTopbar } from '../../state/pages/spaceTopbar';
import { readSpaceConversations, registerSpaceScope, resetSpaceConversationsForTests } from '../../state/spaceConversations/store';

vi.mock('../../services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/api')>();
  return {
    ...actual,
    checkVersion: vi.fn().mockResolvedValue({ updateAvailable: false }),
    triggerUpdate: vi.fn(),
    listAgentModes: vi.fn().mockResolvedValue({ availableModes: [], defaultModeId: null }),
  };
});
vi.mock('../../lib/electronBridge', () => ({ getElectron: () => null }));

const base = { onNav: () => {}, sidebarCollapsed: false, onToggleSidebar: () => {}, navigation: { canBack: false, canForward: false, onBack: () => {}, onForward: () => {} } };
const pageScope = { backendConnectionId: 'local', pageId: 'p1', workspaceId: 'w1', workspaceName: 'rabbitholes', pageTitle: 'Michi 0.9 发布' };

function renderTopbar(props: Partial<React.ComponentProps<typeof TerminalTopbar>> & { page: React.ComponentProps<typeof TerminalTopbar>['page'] }) {
  return render(<PrefsProvider><ChatProvider><TerminalTopbar {...base} {...props} /></ChatProvider></PrefsProvider>);
}

const crumb = () => document.querySelector('.terminal-topbar-breadcrumb')?.textContent?.replace(/\s+/g, ' ').trim();

beforeEach(() => {
  window.localStorage.clear();
  resetSpaceConversationsForTests();
});
afterEach(() => { act(() => publishSpaceTopbar(null)); vi.unstubAllGlobals(); });

describe('Spaces topbar', () => {
  it('reads Spaces › workspace › page on a Space page, with Start a task, Open beside chat and the page\'s ⋯', () => {
    const onOpenBeside = vi.fn();
    const onToggleActions = vi.fn();
    act(() => { publishSpaceTopbar({ title: 'Michi 0.9 发布', onOpenBeside, onToggleActions, actionsOpen: false }); registerSpaceScope(pageScope); });
    renderTopbar({ page: 'space' });
    expect(crumb()).toBe('Pages›rabbitholes›Michi 0.9 发布');
    // The last segment, the page's own title, is 14px semibold on the desktop
    // (a phone sets --topbar-title-size); the segments before it keep their style.
    const title = screen.getByTitle('Michi 0.9 发布');
    expect(title).toBe(document.querySelector('.terminal-topbar-breadcrumb')!.lastElementChild);
    expect(title.style.fontSize).toBe('var(--topbar-title-size, var(--fs-xl))');
    expect(title.style.fontWeight).toBe('600');
    const workspace = screen.getByTitle('rabbitholes');
    expect(workspace.style.fontSize).toBe('var(--fs-md)');
    expect(workspace.style.fontWeight).toBe('');

    // Three icon buttons, always shown, in this order (owner 2026-12-23): no words, the name in the label.
    const actions = Array.from(document.querySelectorAll<HTMLElement>('.space-topbar-actions > button'));
    expect(actions.map((button) => [button.getAttribute('aria-label'), button.textContent])).toEqual([
      ['Start a task from this page', ''], ['Open beside chat', ''], ['Page actions', ''],
    ]);
    expect(actions.every((button) => button.classList.contains('topbar-icon-btn') && button.querySelector('svg'))).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'Start a task from this page' }));
    expect(readSpaceConversations().sheet).toMatchObject({ workspaceId: 'w1', text: '' });

    fireEvent.click(screen.getByRole('button', { name: 'Open beside chat' }));
    expect(onOpenBeside).toHaveBeenCalled();

    // ⋯ is the page's menu: the page opens it under this button, and says when it is open.
    const more = screen.getByRole('button', { name: 'Page actions' });
    expect(more.getAttribute('aria-haspopup')).toBe('menu');
    expect(more.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(more);
    expect(onToggleActions).toHaveBeenCalledWith(more);
  });

  it('shows only the page\'s name on a phone, not "Pages › workspace ›" before it (owner 2026-12-23)', () => {
    // With three buttons at the right of a phone's bar the name was cut to one letter.
    vi.stubGlobal('innerWidth', 390);
    act(() => { publishSpaceTopbar({ title: 'Michi 0.9 发布', onOpenBeside: vi.fn(), onToggleActions: vi.fn(), actionsOpen: false }); registerSpaceScope(pageScope); });
    renderTopbar({ page: 'space' });
    expect(crumb()).toBe('Michi 0.9 发布');
    const bar = document.querySelector('.terminal-topbar-breadcrumb')!;
    expect(bar.children).toHaveLength(1);
    // The name is the same title step as on the desktop, and still says itself whole in its tooltip.
    const title = screen.getByTitle('Michi 0.9 发布');
    expect(title).toBe(bar.firstElementChild);
    expect(title.style.fontSize).toBe('var(--topbar-title-size, var(--fs-xl))');
    expect(title.style.fontWeight).toBe('600');
    expect(screen.queryByTitle('rabbitholes')).toBeNull();
  });

  it('keeps the phone\'s other Pages crumbs: the overview\'s "Pages" and a workspace home\'s "Pages › workspace"', () => {
    vi.stubGlobal('innerWidth', 390);
    const { unmount } = renderTopbar({ page: 'spaces' });
    expect(crumb()).toBe('Pages');
    unmount();
    renderTopbar({ page: 'spaces', spacesCrumb: 'rabbitholes' });
    expect(crumb()).toBe('Pages›rabbitholes');
  });

  it('says "Pages" on a phone until the page has said its name, so the bar is never empty', () => {
    vi.stubGlobal('innerWidth', 390);
    act(() => { registerSpaceScope(pageScope); });
    renderTopbar({ page: 'space' });
    expect(crumb()).toBe('Pages');
    act(() => { publishSpaceTopbar({ title: 'Michi 0.9 发布', onOpenBeside: vi.fn(), onToggleActions: vi.fn(), actionsOpen: false }); });
    expect(crumb()).toBe('Michi 0.9 发布');
  });

  it('names the Pages overview once, with Start a task but nothing to open beside the chat', () => {
    act(() => { registerSpaceScope({ ...pageScope, pageId: 'home', workspaceId: null, workspaceName: null, pageTitle: 'Home' }); });
    renderTopbar({ page: 'spaces' });
    expect(crumb()).toBe('Pages');
    expect(screen.getByRole('button', { name: 'Start a task from this page' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Open beside chat' })).toBeNull();
    // The overview has no page menu.
    expect(screen.queryByRole('button', { name: 'Page actions' })).toBeNull();
  });

  it('offers Start a task only where a page can show the sheet', () => {
    renderTopbar({ page: 'spaces', spacesCrumb: 'rabbitholes' });
    expect(crumb()).toBe('Pages›rabbitholes');
    expect(screen.queryByRole('button', { name: 'Start a task from this page' })).toBeNull();
    act(() => { registerSpaceScope({ ...pageScope, pageId: 'ws-home' }); });
    expect(screen.getByRole('button', { name: 'Start a task from this page' })).toBeTruthy();
  });
});
