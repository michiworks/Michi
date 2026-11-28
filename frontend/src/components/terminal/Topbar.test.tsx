import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import TerminalTopbar from './Topbar';
import { ChatProvider } from '../../state/chatStore';
import { PrefsProvider } from '../../state/prefs';

// Avoid hitting the version endpoint in tests but keep the rest of the API
// surface (chatStore needs listAgentModes/etc.).
vi.mock('../../services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/api')>();
  return {
    ...actual,
    checkVersion: vi.fn().mockResolvedValue({ updateAvailable: false }),
    triggerUpdate: vi.fn(),
    listAgentModes: vi.fn().mockResolvedValue({ availableModes: [], defaultModeId: null }),
  };
});

// Hide the Electron bridge.
vi.mock('../../lib/electronBridge', () => ({
  getElectron: () => null,
}));

function Wrap({ children }: { children: React.ReactNode }) {
  return (
    <PrefsProvider>
      <ChatProvider>{children}</ChatProvider>
    </PrefsProvider>
  );
}

beforeEach(() => {
  if (typeof window !== 'undefined') window.localStorage.clear();
});

describe('TerminalTopbar', () => {
  const baseProps = {
    page: 'dashboard' as const,
    onNav: () => {},
    sidebarCollapsed: false,
    onToggleSidebar: () => {},
    navigation: { canBack: false, canForward: false, onBack: () => {}, onForward: () => {} },
  };

  // getElectron is mocked to null above, so showBrowserBrand is true and the
  // Michi brand renders as a clickable home affordance.
  it('navigates home when the browser-mode brand is clicked', () => {
    const onNav = vi.fn();
    render(
      <Wrap>
        <TerminalTopbar {...baseProps} onNav={onNav} />
      </Wrap>,
    );
    fireEvent.click(screen.getByLabelText('Go home'));
    expect(onNav).toHaveBeenCalledWith('home');
  });

  // Electron 45 inherits app-region and applies the boxes in tree order; with
  // the sidebar closed Zone 2 lies under Zone 1, so a no-drag box must come last.
  it('ends with a no-drag box over Zone 1 while the sidebar is closed', () => {
    const { container } = render(
      <Wrap>
        <TerminalTopbar {...baseProps} sidebarCollapsed sidebarRail />
      </Wrap>,
    );
    const bar = container.querySelector('.terminal-topbar')!;
    const last = bar.lastElementChild as HTMLElement;
    // jsdom drops -webkit-app-region; the attribute names the box that sets it.
    expect(last.hasAttribute('data-zone1-no-drag')).toBe(true);
    expect(last.style.left).toBe('0px');
    expect(last.style.width).toBe((bar.querySelector('.terminal-topbar-controls') as HTMLElement).style.width);
  });

  it('leaves the phone controls uncovered', () => {
    vi.stubGlobal('innerWidth', 390);
    try {
      const { container } = render(<Wrap><TerminalTopbar {...baseProps} sidebarCollapsed /></Wrap>);
      expect(container.querySelector('[data-zone1-no-drag]')).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('names its Artifacts toggle Pages where the backend keeps Artifacts as pages; both open what the shell picks', () => {
    const toggles = vi.fn();
    window.addEventListener('michi:toggle-artifacts', toggles);
    try {
      const { rerender } = render(<Wrap><TerminalTopbar {...baseProps} workspaceReady /></Wrap>);
      expect(screen.queryByRole('button', { name: 'Pages' })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Artifacts' }));
      rerender(<Wrap><TerminalTopbar {...baseProps} workspaceReady artifactsAsPages /></Wrap>);
      expect(screen.queryByRole('button', { name: 'Artifacts' })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Pages' }));
      expect(toggles).toHaveBeenCalledTimes(2);
    } finally {
      window.removeEventListener('michi:toggle-artifacts', toggles);
    }
  });
});
