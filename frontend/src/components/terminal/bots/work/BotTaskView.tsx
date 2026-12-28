import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { botsOf, taskMap, topTask, type WorkTaskDto } from 'michi-shared';
import { useNow } from '../../../../hooks/useNow';
import { dispatchBotRoute } from '../../../../state/bots/botRoute';
import { useBotMachineOf } from '../../../../state/bots/botMachines';
import { useShownInBotMode } from '../../../../state/bots/botModeShown';
import { useBotProfiles, useTaskTree } from '../../../../state/bots/workHooks';
import { reloadWork, workActions, type WorkTreeEntry } from '../../../../state/bots/workStore';
import { useChatActions, useOptionalChatProjects } from '../../../../state/chatStore';
import { Button } from '../../../ui/controls';
import { SkeletonList } from '../../../ui/Loading';
import { CloseIcon } from '../../icons';
import { BotComposer, OfflineComposer, type BotMessage } from './BotComposer';
import { BackAction, TaskPage } from './TaskPage';
import { answerQuestion, reasonOf, taskDraftKey, useSaying } from './taskTalk';
import { botOf, questionsOf, subtree } from './taskStepsView';
import { useWorkSnapshot } from './useWorkSnapshot';

export interface BotTaskViewProps {
  /** A top task. */
  taskId: string;
  /** The step to open at. */
  stepId?: string | null;
  onOpenConversation: (nodeId: string) => void;
  /** To the list it was opened from. */
  onBack?: () => void;
  onClose: () => void;
}

/** A task's page on the window's own data: TaskPage with its composer and its actions. */
export function BotTaskView(props: BotTaskViewProps) {
  return <View key={props.taskId} {...props} />;
}

/** The tree as last read: it leaves the snapshot a week after its end, and is then read on its own under the open page. */
function useHeldTree(taskId: string): { status: WorkTreeEntry['status']; tree: WorkTreeEntry | null } {
  const read = useTaskTree(taskId);
  const [held, setHeld] = useState<WorkTreeEntry | null>(null);
  if (read.status === 'ready' && read !== held) setHeld(read);
  return { status: read.status, tree: read.status === 'ready' ? read : read.status === 'missing' ? null : held };
}

function View({ taskId, stepId, onOpenConversation, onBack, onClose }: BotTaskViewProps) {
  const { status, tree } = useHeldTree(taskId);
  const top = tree ? topTask(taskMap(tree.tasks), taskId) : null;
  useShownInBotMode(top?.nodeId ?? '');
  useSeenOnLeave(tree);
  if (tree && top) return <Open tree={tree} top={top} stepId={stepId ?? (top.id === taskId ? null : taskId)} onOpenConversation={onOpenConversation} onBack={onBack} onClose={onClose} />;
  return (
    <Placeholder onBack={onBack} onClose={onClose}>
      {status === 'loading' ? <SkeletonList label="Loading task…" onRetry={() => { void reloadWork(); }} />
        : status === 'error' ? (
          <>
            <p role="alert">Couldn’t load this task.</p>
            <Button size="sm" onClick={() => { void reloadWork(); }}>Retry</Button>
          </>
        ) : <p role="status">This task is gone.</p>}
    </Placeholder>
  );
}

function Placeholder({ onBack, onClose, children }: Pick<BotTaskViewProps, 'onBack' | 'onClose'> & { children: ReactNode }) {
  return (
    <section className="task-page" aria-label="Task">
      <header className="task-page__head">
        {onBack && <BackAction onBack={onBack} />}
        <span className="task-page__actions">
          <button type="button" className="t-icon-btn t-rest-ink task-page__action" aria-label="Close" onClick={onClose}><CloseIcon size="lg" /></button>
        </span>
      </header>
      <div className="task-page__state">{children}</div>
    </section>
  );
}

/** What the page showed counts as seen once it is left. */
function useSeenOnLeave(tree: WorkTreeEntry | null) {
  const shown = useRef(tree);
  useEffect(() => { shown.current = tree ?? shown.current; }, [tree]);
  const here = useRef(false);
  useEffect(() => {
    here.current = true;
    const seen = () => {
      if (!shown.current) return;
      const { tasks, decisions } = shown.current;
      void workActions.seen({
        taskIds: tasks.map((task) => task.id),
        decisionIds: decisions.filter((one) => one.answeredBy === 'bot' && one.seenAt === null).map((one) => one.id),
      });
    };
    window.addEventListener('pagehide', seen);
    return () => {
      window.removeEventListener('pagehide', seen);
      here.current = false;
      // React's development check mounts the page twice; only a real leave stays away.
      setTimeout(() => { if (!here.current) seen(); });
    };
  }, []);
}

function Open({ tree, top, stepId, onOpenConversation, onBack, onClose }: Omit<BotTaskViewProps, 'taskId' | 'stepId'> & {
  tree: WorkTreeEntry; top: WorkTaskDto; stepId: string | null;
}) {
  const bots = useBotProfiles();
  const { now, made } = useWorkSnapshot();
  const at = useNow(60_000);
  const { createBlankChild } = useChatActions();
  const workspace = useOptionalChatProjects()?.projects.find((project) => project.id === top.workspaceId) ?? null;
  const machine = useBotMachineOf(top.id);
  const [picked, setPicked] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const { heard, say: sayTo } = useSaying(setProblem);

  const { tasks, decisions, talk } = tree;
  const mine = useMemo(() => {
    const nodes = new Set(tasks.map((task) => task.nodeId));
    return made.filter((page) => nodes.has(page.nodeId));
  }, [made, tasks]);
  const open = questionsOf({ decisions }, tasks).filter((one) => one.status === 'open' && one.source !== 'approval' && (picked === null || one.botId === picked));
  const inFocus = new Set(stepId ? subtree(tasks, stepId).map((task) => task.id) : []);
  // Words under a question answer it: the one in the step this was opened at, else the oldest.
  const question = open.find((one) => inFocus.has(one.taskId!)) ?? open[0];
  const to = picked ?? question?.botId ?? top.botId;
  const team = botsOf(tasks, top.id).map((id) => bots.find((bot) => bot.id === id)).filter((bot) => bot !== undefined);

  const say = (message: BotMessage) => sayTo(
    question?.taskId ?? (to === top.botId ? undefined : tasks.find((task) => task.botId === to && task.state === 'working')?.id) ?? top.id, message, question?.id);
  const run = async (action: 'halt' | 'resume') => {
    setProblem(null);
    setProblem(reasonOf(await workActions[action](top.id), action, top.id));
  };
  const branch = async (from: string) => {
    setProblem(null);
    // Bot mode shows the new branch itself.
    try { await createBlankChild(from); } catch { setProblem('Couldn’t branch.'); }
  };

  return (
    <TaskPage tasks={tasks} decisions={decisions} bots={bots} now={now} at={at} taskId={top.id} focusStepId={stepId} heard={heard} messages={talk} made={mine}
      onAnswer={answerQuestion} onOpenConversation={onOpenConversation} onBack={onBack} onClose={onClose}
      onOpenMade={(pageId) => dispatchBotRoute({ type: 'over', page: { kind: 'made', pageId } })}
      onHalt={() => void run('halt')} onResume={() => void run('resume')} onBranch={top.nodeId ? () => void branch(top.nodeId!) : undefined}
      composer={(
        <>
          {problem && <p className="task-page__problem" role="alert">{problem}</p>}
          {machine.offline ? <OfflineComposer machine={machine} /> : (
            <BotComposer nodeId={taskDraftKey(top.id)} workspace={workspace} placeholder={question ? 'Or say it your way' : `Message ${botOf(bots, to).name}`}
              onSend={say} to={team.length > 1 ? { bots: team, value: to, onPick: setPicked } : undefined} />
          )}
        </>
      )} />
  );
}
