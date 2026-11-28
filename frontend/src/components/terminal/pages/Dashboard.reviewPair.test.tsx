import React from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { usePaneDragWidth } from '../paneDragWidth';
import { useReviewSheetIds } from '../review/reviewSheets';
import { boundReviewPaneId } from '../../../state/boundReviewPanes';

const REVIEW = boundReviewPaneId('n1');
const H = vi.hoisted(() => ({ setPaneWidth: vi.fn(), stripWidth: 1400 }));

vi.mock('../../../state/chatStore', () => ({
  useChatProjects: () => ({ activeProject: { id: 'workspace-1', activeTreeId: 'tree-1' }, agentStatus: {} }),
  useChatPanes: () => ({
    openPanes: ['n1', 'pane:review:chat:n1', 'n2'],
    focusedPane: 'pane:review:chat:n1',
    paneItems: {
      'pane:review:chat:n1': {
        id: 'pane:review:chat:n1', kind: 'review', projectId: 'workspace-1', treeId: 'tree-1', title: 'Review', createdAt: 1, boundNodeId: 'n1',
      },
    },
  }),
  useChatActions: () => ({ closePane: vi.fn(), setPaneWidth: H.setPaneWidth, focusPane: vi.fn() }),
  useOptionalChatActions: () => null,
  useStructuralSelector: (selector: (nodes: Record<string, unknown>) => unknown) => selector({ n1: { kind: 'chat' }, n2: { kind: 'chat' } }),
  shallowArrayEqual: <T,>(a: readonly T[], b: readonly T[]) => a.length === b.length && a.every((value, index) => Object.is(value, b[index])),
}));
vi.mock('../../../state/agentDomain', () => ({
  useAgentDomain: () => ({ state: { runs: {}, eventsByRun: {}, interactionsByRun: {} }, loadRuns: vi.fn(async () => undefined), subscribeWorkspace: vi.fn(() => vi.fn()) }),
  useOptionalAgentDomain: () => null,
}));
vi.mock('../../../state/prefs', () => ({ usePrefs: () => ({ prefs: { singlePaneContentWidth: null, defaultPaneWidth: 480, paneWidthMode: 'fixed' } }) }));
vi.mock('../../../services/api', () => ({ getAgentRunDetail: vi.fn(), getWebUploadCwd: vi.fn(), importWorkspaceFileUpload: vi.fn(), respondAgentRunInteraction: vi.fn() }));
vi.mock('../../../lib/electronBridge', () => ({ getElectron: () => null }));
vi.mock('../TPane', () => ({ default: ({ nodeId }: { nodeId: string }) => <div data-testid={`pane-${nodeId}`} /> }));
vi.mock('../ReviewPane', () => ({
  default: ({ item, presentation }: { item: { id: string }; presentation: string }) => <div data-testid={`review-${presentation}`} data-id={item.id} />,
}));
vi.mock('../review/useElementWidth', () => ({ useElementWidth: () => H.stripWidth }));
vi.mock('../assistant/AssistantLinks', () => ({ AssistantPaneScope: ({ children }: { children: React.ReactNode }) => <>{children}</> }));

import TerminalDashboard from './Dashboard';

function Probes() {
  const drag = usePaneDragWidth();
  const sheets = useReviewSheetIds();
  return (
    <>
      <output data-testid="drag-width">{drag ? `${drag.id}:${drag.width}${drag.pair ? ` ${drag.pair.id}:${drag.pair.width}` : ''}` : 'none'}</output>
      <output data-testid="sheets">{[...sheets].join(',')}</output>
    </>
  );
}

const trackIds = (container: HTMLElement) =>
  Array.from(container.querySelectorAll<HTMLElement>('.terminal-dashboard > [data-node-id]')).map((el) => el.dataset.nodeId);

beforeEach(() => {
  H.setPaneWidth.mockClear();
  H.stripWidth = 1400;
  HTMLElement.prototype.scrollTo = vi.fn();
});
afterEach(cleanup);

describe('Dashboard: a Review bound to its chat', () => {
  it('sits right after its chat, and their seam moves both, the pair keeping its width', async () => {
    const { container, rerender } = render(<><TerminalDashboard /><Probes /></>);
    expect(await screen.findByTestId('review-track')).toBeTruthy();
    expect(trackIds(container)).toEqual(['n1', REVIEW, 'n2']);
    expect(screen.getByTestId('sheets').textContent).toBe('');

    rerender(<><TerminalDashboard /><Probes /></>);
    const chat = container.querySelector<HTMLElement>(`.terminal-dashboard > [data-node-id="n1"]`)!;
    const review = container.querySelector<HTMLElement>(`.terminal-dashboard > [data-node-id="${REVIEW}"]`)!;
    chat.getBoundingClientRect = () => ({ width: 500 } as DOMRect);
    review.getBoundingClientRect = () => ({ width: 500 } as DOMRect);
    const seam = screen.getByRole('separator', { name: 'Resize pane 1 and its Review' });
    seam.setPointerCapture = vi.fn();

    seam.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true, clientX: 600 }));
    for (const x of [620, 660]) {
      await act(async () => {
        seam.dispatchEvent(new MouseEvent('pointermove', { clientX: x }));
        await new Promise((resolve) => requestAnimationFrame(resolve));
      });
    }
    expect(screen.getByTestId('drag-width').textContent).toBe(`n1:560 ${REVIEW}:440`);
    act(() => { seam.dispatchEvent(new MouseEvent('pointerup', { clientX: 660 })); });
    expect(H.setPaneWidth.mock.calls).toEqual([['n1', 560], [REVIEW, 440]]);
    expect(screen.getByTestId('drag-width').textContent).toBe('none');
  });

  it('covers its chat’s slot as a sheet when the strip cannot fit both, the chat inert beneath', async () => {
    H.stripWidth = 600;
    const { container } = render(<><TerminalDashboard /><Probes /></>);
    const sheet = await screen.findByTestId('review-sheet');
    expect(sheet.dataset.id).toBe(REVIEW);
    expect(sheet.closest('[data-review-sheet]')?.getAttribute('data-review-sheet')).toBe(REVIEW);
    // No track of its own here, nor a caption cell in the top bar (it reads the same set).
    expect(trackIds(container)).toEqual(['n1', 'n2']);
    expect(screen.getByTestId('sheets').textContent).toBe(REVIEW);
    const chat = container.querySelector<HTMLElement>('.terminal-dashboard > [data-node-id="n1"]')!;
    expect(chat.hasAttribute('inert')).toBe(true);
    expect(chat.getAttribute('aria-hidden')).toBe('true');
    expect(container.querySelector('.terminal-dashboard > [data-node-id="n2"]')!.hasAttribute('inert')).toBe(false);
    expect(screen.queryByRole('separator', { name: 'Resize pane 1 and its Review' })).toBeNull();
  });
});
