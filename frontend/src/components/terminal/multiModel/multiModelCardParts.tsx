import { useState } from 'react';
import type { MultiModelModelPick, MultiModelRunView, MultiModelThreadView, WorkflowApprovalDto } from 'michi-shared';
import type { WorkflowPendingKind } from '../../../state/workflowDomain';
import { useApprovalArm } from '../approvalArm';
import { ToolApprovalButtons, toolApprovalChoices } from '../workflows/WorkflowApprovals';
import { approvalKindWord, approvalText, fixesAtStep, isLongApproval, threadActions, type ActionOptions, type ThreadActions } from './multiModelPresentation';
import type { CompareCommands } from './useCompareCommands';
import type { MultiModelCommands } from './useMultiModelCommands';

/** What the chat's card (MultiModelRunCard) and the drawer's compare rows (CompareDrawerCard) share. */

export type DrawerFocus = { threadKey: string; step: number };

/**
 * The compare skin (CompareRunCard): a Compare that runs on the script
 * workflow engine. Its commands are the workflow engine's; its synthesis is
 * a row with its own model (swapped like a branch's before Start, with no
 * context tag or Remove). Before Start a branch is removed, added, given
 * another model or another context, as in a multi-model plan (a removed one
 * leaves the plan: no Undo); a click on the context tag switches it. After
 * Start a branch in flight has Stop, one that answered, failed or was
 * stopped has Replace model, a failed row (the synthesis too) has Retry, and
 * the run has no Retry of its own.
 */
export interface CompareSkin {
  commands: CompareCommands | null;
  synthesis: MultiModelThreadView | null;
  /** What the synthesis says, once written (the chat's card; the drawer's row does not repeat it). */
  synthesisText?: string;
  /** Rows whose failed step can run again. */
  retryable: ReadonlySet<string>;
  /** Branch rows whose step is queued, running or waiting. */
  stoppable: ReadonlySet<string>;
  /** Branch rows whose step answered, failed or was stopped. */
  replaceable: ReadonlySet<string>;
  /** Models that cannot run now: Start waits until another is picked. */
  unavailable: readonly string[];
  /** The plan says what permission its branches run under: the running card's footer names it. */
  permission: boolean;
}

export const threadLabel = (thread: Pick<MultiModelThreadView, 'runtimeLabel' | 'modelLabel'>) => `${thread.runtimeLabel} · ${thread.modelLabel}`;
export const threadPick = (thread: MultiModelThreadView): MultiModelModelPick => ({ runtimeId: thread.runtimeId, providerId: thread.providerId, modelId: thread.modelId });

/** A branch's approval, answered where the branch stands. */
export function ApprovalLine({ approval, busy, onAnswer, onOpenBranch, stop }: {
  approval: WorkflowApprovalDto;
  busy: boolean;
  onAnswer?: MultiModelCommands['answer'];
  onOpenBranch?: () => void;
  /** The compare skin's Stop for the row, after Open branch. */
  stop?: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const detail = approvalText(approval);
  const long = isLongApproval(approval);
  const toolChoices = toolApprovalChoices(approval);
  const mayAnswer = useApprovalArm(approval.id);
  return (
    <div className="apl" role="group" aria-label={`Approval needed: ${approval.title}`} data-card-click="ignore" data-testid="mm-approval">
      <span className="ak">{approvalKindWord(approval)}</span>
      {detail && (
        <code
          className={open ? 'open agent-verbatim' : 'agent-verbatim'}
          role="button"
          tabIndex={0}
          aria-expanded={open}
          title={open ? 'Click to collapse' : 'Click to show all'}
          onClick={() => setOpen((value) => !value)}
          onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); setOpen((value) => !value); } }}
        >
          {detail}
        </code>
      )}
      {onAnswer && (
        <span className="bb">
          {toolChoices ? <ToolApprovalButtons approvalId={approval.id} choices={toolChoices} busy={busy} onAnswer={onAnswer} /> : approval.options.map((option, index) => (
            <button
              key={option.optionId}
              type="button"
              className={index === 0 && !long ? 'qbtn warn' : 'qbtn'}
              disabled={busy}
              onClick={(event) => { if (mayAnswer(event)) onAnswer(approval.id, option.optionId); }}
            >
              {option.name}
            </button>
          ))}
        </span>
      )}
      {(long || onOpenBranch || stop) && (
        <span className="note">
          {long && 'Long request: check it in the branch'}
          {long && onOpenBranch && ' · '}
          {onOpenBranch && <button type="button" className="linkbtn" onClick={onOpenBranch}>Open branch</button>}
          {stop && <>{long || onOpenBranch ? ' · ' : ''}{stop}</>}
        </span>
      )}
    </div>
  );
}

/** A compare skin row's controls (compareRunModel says which rows have each); none read-only, all waiting while a command runs. */
function compareRowActions(compare: CompareSkin, key: string, options: ActionOptions): ThreadActions {
  if (options.readOnly) return {};
  const control = { disabled: !!options.busy };
  return {
    ...(compare.stoppable.has(key) ? { stop: control } : {}),
    ...(compare.retryable.has(key) ? { retry: control } : {}),
    ...(compare.replaceable.has(key) ? { replace: control } : {}),
  };
}

/**
 * A row's controls on one of its steps. Retry and Replace model sit on the
 * step Retry re-runs and the steps skipped after it (mock A′); the compare
 * skin's row has its own: Stop in flight, Replace model once it ended, Retry
 * once it failed.
 */
export function rowActions(view: MultiModelRunView, thread: MultiModelThreadView, step: number, controls: MultiModelCommands | null, pending: WorkflowPendingKind | undefined, compare?: CompareSkin): ThreadActions {
  const options = { readOnly: !controls, busy: !!pending };
  if (compare) return compareRowActions(compare, thread.key, options);
  return fixesAtStep(thread, step) ? threadActions(view, thread, options) : {};
}
