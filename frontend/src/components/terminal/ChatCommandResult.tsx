import { memo, useCallback, useEffect, useRef } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { DUR } from '../../motion/tokens';
import { lastInputWasKeyboard } from '../../lib/inputModality';
import { boxOf, composerGhost } from './composerMorph';
import { usePreBlockArrival } from './preBlockArrival';
import type { ChatNodeState } from '../../state/chatTypes';
import { CloseIcon } from './icons';

/** How long a completed command's result stays above the composer. */
export const COMMAND_RESULT_DISMISS_MS = 4000;

/** Session controls have visible results, but do not create model turns.
 *  A completed result goes after a moment; a failure stays until dismissed. */
export const ChatCommandResult = memo(function ChatCommandResult({ result, onDismiss }: {
  result: ChatNodeState['commandResult'];
  onDismiss: () => void;
}) {
  const details = useRef<HTMLDetailsElement>(null);
  const arrival = usePreBlockArrival();
  const cardRef = useCallback((el: HTMLDetailsElement | null) => { details.current = el; arrival(el); }, [arrival]);
  const dismiss = useCallback((fade: boolean) => {
    const card = details.current;
    const root = card?.closest<HTMLElement>('.terminal-composer');
    if (fade && root && card && typeof card.animate === 'function' && !root.closest('[inert]')) {
      const origin = root.getBoundingClientRect();
      const position = boxOf(card, origin);
      if (position) {
        const border = root.clientTop;
        const ghost = composerGhost(root, card, position, origin.height, border);
        ghost.style.top = 'auto';
        ghost.style.bottom = `${-position.y - position.h - border}px`;
        const exit = ghost.animate([{ opacity: 1 }, { opacity: 0 }], { duration: DUR.soft * 1000, easing: 'linear' });
        exit.onfinish = exit.oncancel = () => ghost.remove();
      }
    }
    onDismiss();
  }, [onDismiss]);
  useEffect(() => {
    if (result?.status !== 'completed') return;
    const timer = setTimeout(() => dismiss(true), COMMAND_RESULT_DISMISS_MS);
    return () => clearTimeout(timer);
  }, [result, dismiss]);

  if (!result) return null;
  return (
    <details key={result.command} ref={cardRef} open className="relative rounded-(--ui-radius) bg-(--ui-ground) text-fg" aria-busy={result.status === 'running'}>
      <summary className="cursor-pointer px-3 py-2 pr-8 text-sm select-none">
        /{result.command}<AnimatePresence initial={false}>{result.status !== 'completed' && (
          <motion.span key={result.status} initial={{ opacity: 0 }} animate={{ opacity: 1 }}
            exit={{ opacity: 0 }} transition={{ duration: DUR.dismiss, ease: 'linear' }}>
            {result.status === 'running' ? ' · Running' : ' · Failed'}
          </motion.span>
        )}</AnimatePresence>
      </summary>
      {result.status !== 'running' && (
        <button type="button" aria-label="Dismiss" onClick={() => dismiss(!lastInputWasKeyboard())}
          className="absolute right-1.5 top-1.5 flex h-5 items-center rounded px-1.5 text-fg-muted hover:text-fg">
          <CloseIcon size="sm" />
        </button>
      )}
      <pre className="m-0 max-h-40 overflow-auto whitespace-pre-wrap break-words px-3 pb-3 text-sm">{result.message}</pre>
    </details>
  );
});
