import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import PaneCaption from './PaneCaption';
import { fileBar } from '../../test/fileBar';
import { OPEN_BACKGROUND_WORK_EVENT, type OpenBackgroundWorkDetail } from './backgroundWork/backgroundWorkEvents';
import { AgentRunStatus } from 'michi-shared';
import type { BackgroundWorkIndicator, RunningWorkCounts } from '../../state/backgroundWork';

/** A pane's background work as usePaneWorkIndicators states it. */
const work = (running: RunningWorkCounts, patch: Partial<BackgroundWorkIndicator> = {}): BackgroundWorkIndicator =>
  ({ nodeId: 'n1', running, total: running.subagents + running.workflows, waiting: false, ...patch });

/** Text a reader sees: a cross-fading label keeps its leaving layer aria-hidden for a moment. */
const visibleText = (el: Element) => { const c = el.cloneNode(true) as Element; c.querySelectorAll('[aria-hidden="true"]').forEach((n) => n.remove()); return c.textContent; };

const baseProps = {
  nodeId: 'n1',
  title: 'research-plan',
  focused: false,
  streaming: false,
  error: false,
  onFocus: () => {},
  onClose: () => {},
  onCloseOthers: () => {},
  canCloseOthers: true,
  onReorder: () => {},
};

describe('PaneCaption', () => {
  it('shows the warning icon in error state', () => {
    const { rerender } = render(<PaneCaption {...baseProps} />);
    expect(screen.queryByTestId('pane-caption-error')).toBeNull();
    rerender(<PaneCaption {...baseProps} error />);
    expect(screen.getByTestId('pane-caption-error')).toBeTruthy();
  });

  it('marks only the title for the 14px semibold step: the caption and the marks beside it keep their size', () => {
    render(<PaneCaption {...baseProps} backgroundWork={work({ subagents: 1, workflows: 0 })} />);
    const caption = screen.getByLabelText('research-plan pane');
    const titles = caption.querySelectorAll('.pane-caption__title');
    expect(titles).toHaveLength(1);
    expect(visibleText(titles[0])).toBe('research-plan');
    // The title cannot wrap or push the badge out: it shrinks and clips first.
    expect((titles[0] as HTMLElement).style.minWidth).toBe('0');
    expect((titles[0] as HTMLElement).style.whiteSpace).toBe('nowrap');
    expect((titles[0] as HTMLElement).style.fontSize).toBe('');
    expect(caption.style.fontSize).toBe('var(--fs-lg)');
    const badge = screen.getByTestId('pane-background-work-badge');
    expect(badge.closest('.pane-caption__title')).toBeNull();
    expect(badge.style.fontSize).toBe('var(--fs-xs)');
  });

  it("shows an agent's face, with what it does, in the dot's place", () => {
    const { container, rerender } = render(<PaneCaption {...baseProps} agentRun="run-1" streaming />);
    const caption = container.querySelector('.pane-caption')!;
    expect(caption.firstElementChild?.getAttribute('class')).toBe('bot-face');
    expect(caption.firstElementChild?.getAttribute('data-mood')).toBe('working');
    rerender(<PaneCaption {...baseProps} agentRun="run-1" error />);
    expect(caption.firstElementChild?.getAttribute('data-mood')).toBe('failed');
    rerender(<PaneCaption {...baseProps} />);
    expect(container.querySelector('.bot-face')).toBeNull();
  });

  it('gives a pane that is not a conversation one grey icon and no dot', () => {
    const { container, rerender } = render(<PaneCaption {...baseProps} />);
    const caption = container.querySelector('.pane-caption')!;
    const before = () => [...caption.children].slice(0, [...caption.children].findIndex((child) => child.matches('.pane-caption__title')));
    expect(before().map((mark) => mark.tagName)).toEqual(['SPAN']);
    for (const kind of ['terminal', 'browser', 'review', 'files', 'launcher', 'file'] as const) {
      rerender(<PaneCaption {...baseProps} kind={kind} />);
      expect(before().map((mark) => mark.tagName.toLowerCase()), kind).toEqual(['svg']);
    }
  });

  it("carries a File pane's folder, Source, actions and facts: the pane has no bar of its own", async () => {
    const bar = fileBar();
    const onFocus = vi.fn();
    render(<PaneCaption {...baseProps} title="plan.md" kind="file" file={bar} onFocus={onFocus} />);
    const caption = screen.getByLabelText('plan.md pane');
    expect(caption.textContent).toContain('docs/design');
    const source = screen.getByRole('button', { name: 'Source' });
    expect(source.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(source);
    expect(bar.source!.toggle).toHaveBeenCalledTimes(1);
    expect(onFocus).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Actions for plan.md' }));
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual([expect.stringContaining('Copy path'), expect.stringMatching(/^Close/), expect.stringMatching(/^Close others/)]);
    expect(document.querySelector('.michi-menu-foot')!.textContent).toBe('docs/design12 lines');
    fireEvent.click(screen.getByRole('menuitem', { name: /Copy path/ }));
    await vi.waitFor(() => expect(bar.actions[0].run).toHaveBeenCalledTimes(1));
  });

  it('starts a drag with the pane MIME type', () => {
    render(<PaneCaption {...baseProps} />);
    const root = screen.getByText('research-plan').parentElement!;
    const data = new Map<string, string>();
    const types: string[] = [];
    const dataTransfer = {
      effectAllowed: '',
      setData: (k: string, v: string) => { data.set(k, v); types.push(k); },
      getData: (k: string) => data.get(k) ?? '',
      types,
    } as unknown as DataTransfer;
    fireEvent.dragStart(root, { dataTransfer });
    expect(data.get('application/x-michi-pane-id')).toBe('n1');
  });

  it('keeps zoom and close reachable by the keyboard, revealed by the caption in CSS', () => {
    const onClose = vi.fn();
    render(<PaneCaption {...baseProps} onClose={onClose} canZoom onZoom={() => {}} />);
    for (const name of ['Zoom research-plan', 'Close research-plan']) {
      const control = screen.getByRole('button', { name });
      expect(control.tabIndex).toBe(0);
      expect(control.classList.contains('t-reveal')).toBe(true);
      expect(control.closest('.t-reveal-host')).toBe(screen.getByLabelText('research-plan pane'));
    }
    fireEvent.click(screen.getByRole('button', { name: 'Close research-plan' }));
    expect(onClose).toHaveBeenCalledWith('n1');
  });

  it('opens a context menu with Close and Close others', () => {
    render(<PaneCaption {...baseProps} />);
    const root = screen.getByText('research-plan').parentElement!;
    fireEvent.contextMenu(root, { clientX: 10, clientY: 10 });
    expect(screen.getByText('Close')).toBeTruthy();
    expect(screen.getByText('Close others')).toBeTruthy();
  });

  describe('background work badge', () => {
    it('shows the running count with what runs, and says it in a tooltip', () => {
      render(<PaneCaption {...baseProps} backgroundWork={work({ subagents: 2, workflows: 1 })} />);
      const badge = screen.getByTestId('pane-background-work-badge');
      expect(badge.textContent).toBe('3');
      expect(badge.getAttribute('aria-label')).toBe('2 subagents · 1 workflow running. Show background work');
      // The top bar's tooltip, not the browser's.
      expect(badge.getAttribute('title')).toBeNull();
      fireEvent.mouseEnter(badge);
      expect(screen.getByRole('tooltip').textContent).toBe('2 subagents · 1 workflow running');
      // Clickable inside the window's drag region (Electron).
      expect((badge.style as unknown as Record<string, string>).WebkitAppRegion).toBe('no-drag');
    });

    it('turns amber and says so while a run waits for an approval', () => {
      const { rerender } = render(<PaneCaption {...baseProps} backgroundWork={work({ subagents: 0, workflows: 1 }, { waiting: true })} />);
      const badge = screen.getByTestId('pane-background-work-badge');
      expect(badge.textContent).toBe('1 · Needs you');
      expect(badge.getAttribute('aria-label')).toBe('1 workflow running · waiting for your approval. Show background work');
      expect(badge.dataset.state).toBe('waiting');
      rerender(<PaneCaption {...baseProps} backgroundWork={work({ subagents: 0, workflows: 1 })} />);
      expect(visibleText(badge)).toBe('1');
      expect(badge.dataset.state).toBe('running');
    });

    it('states a durable Run and its refused permission as the top-bar button does, the word in the tooltip', () => {
      render(<PaneCaption {...baseProps} backgroundWork={work({ subagents: 4, workflows: 0 }, {
        runStatus: AgentRunStatus.Running, needsYouCount: 0, restrictedCount: 1, restriction: 'Write · Outside the worktree.',
      })} />);
      const badge = screen.getByTestId('pane-background-work-badge');
      expect(badge.textContent).toBe('4·1');
      expect(badge.querySelectorAll('svg')).toHaveLength(2);
      expect(badge.getAttribute('aria-label')).toBe('Background work · Running 4 · Restricted 1 · Write · Outside the worktree.');
      fireEvent.mouseEnter(badge);
      expect(screen.getByRole('tooltip').textContent).toBe('Background work · Running 4 · Restricted 1 · Write · Outside the worktree.');
    });

    it.each([undefined, AgentRunStatus.Running, 'active'] as const)('has one spinner in the caption: the title\'s, then the badge\'s (run state %s)', (runStatus) => {
      const running = work({ subagents: 3, workflows: 0 }, runStatus ? { runStatus, needsYouCount: 0 } : {});
      const { container, rerender } = render(<PaneCaption {...baseProps} streaming backgroundWork={running} />);
      const spins = () => [container.querySelectorAll('.term-dot-i--run').length, container.querySelectorAll('.agent-glyph-run').length];
      expect(spins()).toEqual([1, 0]);
      expect(screen.getByTestId('pane-background-work-badge').querySelectorAll('svg')).toHaveLength(1);
      rerender(<PaneCaption {...baseProps} backgroundWork={running} />);
      expect(spins()).toEqual([0, 1]);
    });

    it('is hidden while nothing runs and on non-chat panes', () => {
      const { rerender } = render(<PaneCaption {...baseProps} backgroundWork={work({ subagents: 0, workflows: 0 })} />);
      expect(screen.queryByTestId('pane-background-work-badge')).toBeNull();
      rerender(<PaneCaption {...baseProps} kind="page" backgroundWork={work({ subagents: 1, workflows: 0 })} />);
      expect(screen.queryByTestId('pane-background-work-badge')).toBeNull();
      rerender(<PaneCaption {...baseProps} />);
      expect(screen.queryByTestId('pane-background-work-badge')).toBeNull();
    });

    it('opens the drawer on this conversation without focusing or dragging the pane', () => {
      const onFocus = vi.fn();
      const cellClick = vi.fn();
      const cellMouseDown = vi.fn();
      const requests: OpenBackgroundWorkDetail[] = [];
      const listener = (event: Event) => requests.push((event as CustomEvent<OpenBackgroundWorkDetail>).detail);
      window.addEventListener(OPEN_BACKGROUND_WORK_EVENT, listener);
      try {
        render(
          <div onClick={cellClick} onMouseDown={cellMouseDown}>
            <PaneCaption {...baseProps} onFocus={onFocus} backgroundWork={work({ subagents: 1, workflows: 0 })} />
          </div>,
        );
        const badge = screen.getByRole('button', { name: '1 subagent running. Show background work' });
        expect(badge.getAttribute('draggable')).toBe('false');
        // Cancelled, so the draggable caption never starts a pane drag.
        expect(fireEvent.mouseDown(badge)).toBe(false);
        fireEvent.click(badge);
        expect(requests).toEqual([{ nodeId: 'n1' }]);
        expect(onFocus).not.toHaveBeenCalled();
        expect(cellClick).not.toHaveBeenCalled();
        expect(cellMouseDown).not.toHaveBeenCalled();
      } finally {
        window.removeEventListener(OPEN_BACKGROUND_WORK_EVENT, listener);
      }
    });
  });
});
