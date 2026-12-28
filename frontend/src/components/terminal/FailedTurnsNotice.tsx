import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import { AnimatePresence, useIsPresent } from 'motion/react';
import { useOverlaySwap } from '../ui/useOverlaySwap';
import { useChatActions, useChatProjects, useStructuralSelector } from '../../state/chatStore';
import type { ChatNodeState } from '../../state/chatTypes';
import { failedTurnsEqual, selectFailedTurns, type FailedTurn } from '../../state/failedTurns';
import { relativeTime } from '../../lib/relativeTime';
import { usePhoneLayout } from '../../hooks/usePhoneLayout';
import { Button } from '../ui/controls';
import { NoticeHeader, NoticeMotion, NoticeTab, shrinkOnEscape, useAnnounceNew, useNoticeMinimized, useNoticeRowFocus } from './shellNoticeParts';
import { AlertCircleIcon, CloseIcon, RetryIcon } from './icons';

/** What Retry does, on hover: the notice keeps its words to the actions. */
const RETRY_HINT = 'Sends the request again and replaces the failed reply';
/** One failed chat has its own Retry and its Failed mark: the notice is for several (owner 2026-12-26). */
const MIN_FAILED = 2;
/** Rows the notice lists before "All N". */
const COLLAPSED_ROWS = 3;

/**
 * The chats whose last turn failed while you were not looking, once there are
 * two or more, with Retry all (owner 2026-12-26). Retry is the chat's own
 * (retryLastTurn), run in place without opening the chat. An entry leaves once
 * its chat runs again or is looked at, or when it is dismissed, which counts
 * as looking at it. Lives in the shell's notice corner (ShellNotices), under
 * the Interrupted notice, whose rows it shares.
 */
export default function FailedTurnsNotice() {
  const { projects, focusedNodeId } = useChatProjects();
  const { revealNode, retryLastTurn, markFailuresSeen } = useChatActions();
  const select = useCallback(
    (nodes: Record<string, ChatNodeState>) => selectFailedTurns(projects, nodes, focusedNodeId),
    [projects, focusedNodeId],
  );
  const failed = useStructuralSelector(select, failedTurnsEqual);
  /** Pressed here: out of the list until the retry has started (or could not). */
  const [retrying, setRetrying] = useState<ReadonlySet<string>>(() => new Set());
  const [showAll, setShowAll] = useState(false);
  const listed = failed.filter((item) => !retrying.has(item.key));
  const visible = listed.length >= MIN_FAILED ? listed : [];
  useEffect(() => { if (visible.length <= COLLAPSED_ROWS) setShowAll(false); }, [visible.length]);
  const joined = visible.map((item) => item.key).join('\n');
  const keys = useMemo(() => (joined ? joined.split('\n') : []), [joined]);
  // A phone has no room beside the content: there the notice starts as its tab.
  const phone = usePhoneLayout();
  const { minimized, minimize, expand, focus, focusDone } = useNoticeMinimized(keys, { storageKey: 'failed', startShrunk: phone });
  useAnnounceNew(keys, () => `Failed: ${keys.length} chats`);
  const { list, focusAfter, keepFocus } = useNoticeRowFocus({ keys, card: '.shell-notice--failed', focusedNodeId });

  const retry = (targets: readonly FailedTurn[]) => keepFocus(() => {
    if (targets.length === 1) focusAfter(targets[0].key);
    setRetrying((previous) => new Set([...previous, ...targets.map((item) => item.key)]));
    for (const item of targets) {
      // A chat whose history could not be read has said so and stays failed: it is listed again.
      void Promise.resolve(retryLastTurn(item.nodeId)).finally(() => setRetrying((previous) => {
        const next = new Set(previous);
        next.delete(item.key);
        return next;
      }));
    }
  });
  const dismiss = (targets: readonly FailedTurn[]) => keepFocus(() => {
    if (targets.length === 1) focusAfter(targets[0].key);
    markFailuresSeen(targets.map((item) => item.nodeId));
  });
  // A phone has no room beside the chat it opens: the notice gets out of the way.
  const open = (item: FailedTurn) => {
    if (phone) minimize(false);
    revealNode(item.nodeId, { workspaceId: item.workspaceId });
  };

  const rows = showAll ? visible : visible.slice(0, COLLAPSED_ROWS);
  const swap = useOverlaySwap(minimized ? 'tab' : 'card');
  return (
    <AnimatePresence key={swap.generation} initial={false} mode="popLayout" anchorX="right">
      {visible.length > 0 && (minimized ? (
        <NoticeMotion key="failed-tab" noticeKey="failed-tab">
          <NoticeTab
            tone="failed"
            icon={<AlertCircleIcon />}
            count={visible.length}
            label={`Show ${visible.length} failed chats`}
            onExpand={expand}
            focusOnMount={focus === 'tab'}
            onFocused={focusDone}
          />
        </NoticeMotion>
      ) : (
        <NoticeMotion key="failed" noticeKey="failed">
          <FailedCard onMinimize={minimize}>
            {(cardId, hintId) => (
              <>
                <NoticeHeader
                  tone="failed"
                  icon={<AlertCircleIcon />}
                  title="Failed"
                  count={visible.length}
                  cardId={cardId}
                  minimizeLabel="Shrink the failed chats notice"
                  onMinimize={minimize}
                  focusTitle={focus === 'card'}
                  onFocused={focusDone}
                />
                <ul ref={list} className={`interrupted-notice-list term-scrollbar${showAll ? ' interrupted-notice-list--all' : ''}`}>
                  {rows.map((item) => (
                    <li key={item.key} className="interrupted-notice-item" data-row-key={item.key}>
                      <span className="interrupted-notice-item-main">
                        <button type="button" className="interrupted-notice-item-title" title={`Open ${item.title}`} onClick={() => open(item)}>
                          {item.title}
                        </button>
                        <span className="interrupted-notice-item-meta">
                          {projects.length > 1 ? `${item.workspaceName} · ` : ''}{relativeTime(item.failedAt)}
                        </span>
                      </span>
                      <Button size="sm" data-row-action title={RETRY_HINT} aria-label={`Retry ${item.title}`} aria-describedby={hintId} onClick={() => retry([item])}>
                        Retry
                      </Button>
                      <button type="button" className="t-icon-btn shell-notice-icon" aria-label={`Dismiss ${item.title}`} title="Dismiss" onClick={() => dismiss([item])}>
                        <CloseIcon />
                      </button>
                    </li>
                  ))}
                </ul>
                <div className="shell-notice-foot">
                  <Button variant="primary" size="decision" title={RETRY_HINT} aria-describedby={hintId} onClick={() => retry(visible)}>
                    <RetryIcon size="sm" />Retry all
                  </Button>
                  {(visible.length > rows.length || showAll) && (
                    <Button variant="ghost" size="decision" aria-expanded={showAll} onClick={() => setShowAll((value) => !value)}>
                      {showAll ? 'Fewer' : `All ${visible.length}`}
                    </Button>
                  )}
                  <Button variant="ghost" size="decision" className="shell-notice-end" onClick={() => dismiss(visible)}>
                    Dismiss all
                  </Button>
                </div>
              </>
            )}
          </FailedCard>
        </NoticeMotion>
      ))}
    </AnimatePresence>
  );
}

/** The card; while it leaves it is no longer a target. Esc inside it shrinks it. */
function FailedCard({ onMinimize, children }: {
  onMinimize: () => void;
  children: (cardId: string, hintId: string) => React.ReactNode;
}) {
  const present = useIsPresent();
  const cardId = useId();
  const hintId = useId();
  return (
    <section
      id={cardId}
      className="shell-notice shell-notice--failed"
      aria-label="Failed chats"
      aria-hidden={present ? undefined : true}
      inert={!present}
      onKeyDown={shrinkOnEscape(onMinimize)}
    >
      {children(cardId, hintId)}
      <span id={hintId} className="sr-only">{RETRY_HINT}</span>
    </section>
  );
}
