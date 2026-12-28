import { Dot } from '../primitives';
import './LiveState.css';

export type LiveTone = 'waiting' | 'running' | 'failed';

export const LIVE_WORDS: Record<LiveTone, string> = { waiting: 'Needs you', running: 'Running', failed: 'Failed' };
const DOT_COLOR: Record<LiveTone, string> = {
  waiting: 'var(--term-waiting)', running: 'var(--term-run)', failed: 'var(--term-danger)',
};

/** A live state as a dot and its word; `dotOnly` keeps the word for screen readers. */
export function LiveState({ tone, dotOnly = false, title }: { tone: LiveTone; dotOnly?: boolean; title?: string }) {
  return (
    <span className="ws-state" data-tone={tone} title={title}>
      <Dot color={DOT_COLOR[tone]} size={7} pulse={tone === 'running'} />
      <span className={dotOnly ? 'ws-sr' : undefined}>{LIVE_WORDS[tone]}</span>
    </span>
  );
}
