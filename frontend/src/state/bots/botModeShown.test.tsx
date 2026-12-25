import { act, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { PaneShownContext, createPaneShownStore } from '../../hooks/paneShown';
import { isNodeShownInWindow } from '../attention/targetVisibility';
import { isInBotMode, resetBotModeShownForTests, useShownInBotMode } from './botModeShown';

/** A conversation Bot mode has up: its pane, or its task's page. */
function Shown({ nodeId }: { nodeId: string }) {
  useShownInBotMode(nodeId);
  return <div className="terminal-pane" data-node-id={nodeId} />;
}

afterEach(() => {
  resetBotModeShownForTests();
});

describe('a conversation Bot mode shows', () => {
  it('counts as shown in this window while it is mounted, and no longer once it is gone', () => {
    expect(isNodeShownInWindow('session', [])).toBe(false);
    const view = render(<Shown nodeId="session" />);
    expect(isInBotMode('session')).toBe(true);
    expect(isNodeShownInWindow('session', [])).toBe(true);
    view.rerender(<Shown nodeId="other" />);
    expect(isNodeShownInWindow('session', []), 'the panel moved on to another task').toBe(false);
    expect(isNodeShownInWindow('other', [])).toBe(true);
    view.unmount();
    expect(isNodeShownInWindow('other', [])).toBe(false);
  });

  it('does not count on a hidden phone page, and counts again once the page is the top one', () => {
    const page = createPaneShownStore();
    page.setHidden(true);
    const view = render(<PaneShownContext.Provider value={page}><Shown nodeId="main" /></PaneShownContext.Provider>);
    expect(isNodeShownInWindow('main', []), 'a task page lies over the main chat').toBe(false);
    act(() => { page.setHidden(false); });
    expect(isNodeShownInWindow('main', [])).toBe(true);
    act(() => { page.setHidden(true); });
    expect(isNodeShownInWindow('main', [])).toBe(false);
    view.unmount();
  });

  it('stays shown while another mount of the same conversation leaves', () => {
    const first = render(<Shown nodeId="session" />);
    const second = render(<Shown nodeId="session" />);
    first.unmount();
    expect(isNodeShownInWindow('session', [])).toBe(true);
    second.unmount();
    expect(isNodeShownInWindow('session', [])).toBe(false);
  });
});
