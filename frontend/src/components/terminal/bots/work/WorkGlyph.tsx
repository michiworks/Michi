import type { WorkState } from 'michi-shared';
import { CheckIcon, CloseIcon, PauseIcon, SpinnerIcon } from '../../icons';
import './workGlyph.css';

export const WORK_STATE_WORDS: Record<WorkState, string> = {
  needs_you: 'Needs you', working: 'Working', waiting: 'Waiting', stopped: 'Stopped', done: 'Done', failed: 'Didn’t work', dropped: 'Not needed',
};

/** Where a task or a step stands, in one 16px mark. Its words are for the screen reader; color is never the only sign. */
export function WorkGlyph({ state }: { state: WorkState }) {
  return (
    <span className="work-glyph" data-state={state}>
      <span className="sr-only">{WORK_STATE_WORDS[state]}: </span>
      {state === 'done' ? <CheckIcon size="md" />
        : state === 'failed' ? <CloseIcon size="md" />
          : state === 'stopped' ? <PauseIcon size="md" />
            : state === 'working' ? <SpinnerIcon size="md" />
              : <span className="work-glyph__dot" />}
    </span>
  );
}
