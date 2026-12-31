import { useId, type ReactNode } from 'react';
import type { BotRoutine } from 'michi-shared';
import { workActions } from '../../../../state/bots/workStore';
import { ClockIcon, TurningChevronRightIcon } from '../../icons';
import { RoutineRuns, RoutineSwitch, routineForCard, useRoutineActions } from './BotRoutineCard';
import { orThrow } from './taskTalk';

/** A routine in the list of tasks: when it runs and, open, what it last said, how its runs went, Run now and its switch. */
export function RoutineRow({ botId, routine: stored, face, open, onToggle }: { botId: string; routine: BotRoutine; face: ReactNode; open: boolean; onToggle: () => void }) {
  const id = useId();
  const routine = routineForCard(stored);
  const actions = useRoutineActions({
    onToggle: async (on) => orThrow(await workActions.setRoutine(botId, stored.jobId, on)),
    onRun: async () => orThrow(await workActions.runRoutine(botId, stored.jobId)),
  });
  return (
    <div className="bot-tasks__task" data-routine={stored.jobId}>
      <div className="bot-tasks__row">
        <button type="button" className="bot-tasks__open" aria-expanded={open} aria-controls={open ? id : undefined} onClick={onToggle}>
          <span className="bot-tasks__mark"><ClockIcon size="lg" /></span>
          <span className="bot-tasks__name"><span>{routine.name}</span>{face}</span>
          <TurningChevronRightIcon size="sm" groupClassName="bot-tasks__chev-g" />
          <span className="bot-tasks__line">{routine.on ? routine.schedule : `Paused · ${routine.schedule}`}</span>
        </button>
      </div>
      {open && (
        <div id={id} className="bot-tasks__routine" data-off={routine.on ? undefined : ''}>
          {stored.said && <p>{stored.said}</p>}
          <RoutineRuns routine={routine} actions={actions}><RoutineSwitch routine={routine} actions={actions} /></RoutineRuns>
        </div>
      )}
    </div>
  );
}
