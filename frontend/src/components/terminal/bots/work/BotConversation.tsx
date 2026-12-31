import { useCallback, useLayoutEffect, useMemo, type ReactNode } from 'react';
import { taskMap, topTask } from 'michi-shared';
import { toast } from 'sonner';
import { useBotMachineOf } from '../../../../state/bots/botMachines';
import { useBot, useBotRoutines } from '../../../../state/bots/workHooks';
import { workActions } from '../../../../state/bots/workStore';
import { useShownInBotMode } from '../../../../state/bots/botModeShown';
import { useOptionalChatProjects } from '../../../../state/chatStore';
import type { ToolCallState } from '../../../../state/chatTypes';
import type { RevealRow } from '../../agentBlockMotion';
import { ClockIcon } from '../../icons';
import { BOT_MAIN_CAPABILITIES, BOT_RAW_CAPABILITIES } from '../../paneCapabilities';
import type { PaneComposerParts } from '../../paneComposer';
import TPane from '../../TPane';
import { AskLine } from './AskLine';
import { BotCardsContext } from './botCardsContext';
import { BotComposer, BotComposerFrame, OfflineComposer } from './BotComposer';
import { botCards, type BotCard } from './botReply';
import { BotRoutineCard, routineForCard } from './BotRoutineCard';
import type { QuestionHere } from './questionsHere';
import { SinceYouLeft } from './SinceYouLeft';
import { NamedCard, TaskCard } from './TaskCard';
import { orThrow, reasonOf, taskDraftKey } from './taskTalk';
import { AsksContext, useAsks, useAsksHere } from './useAsks';
import { useWorkSnapshot } from './useWorkSnapshot';
import '../../chatBubbles.css';
import './botSurface.css';
import './botCards.css';

export interface BotConversationProps {
  /** A Bot's own conversation, a task's, a routine's run or a branch of any of them. */
  nodeId: string;
  botId: string;
  /** main: the talk with the Bot, where its work shows as cards. raw: how a task was worked, step by step. */
  as: 'main' | 'raw';
  onOpenTask: (taskId: string, stepId?: string) => void;
  onOpenRoutines: () => void;
  /** A page a Bot made. */
  onOpenMade: (pageId: string) => void;
  /** Where a question was asked. */
  onOpenConversation: (nodeId: string) => void;
}

/** The column of bot.png: 656px of words. */
const COLUMN = 656;

/**
 * A Bot's conversation in Bot mode: the real pane, so sending, history,
 * message actions and requests are any chat's, with a one-line composer in
 * the place of its own. The model and the permissions are the Bot's settings
 * and have no switchers here.
 */
export function BotConversation(props: BotConversationProps) {
  useShownInBotMode(props.nodeId);
  return props.as === 'main' ? <Main {...props} /> : <Raw {...props} />;
}

const useLabel = (botId: string) => `Message ${useBot(botId)?.name ?? 'Bot'}`;

function Raw({ nodeId, botId }: BotConversationProps) {
  const label = useLabel(botId);
  const composer = useCallback((parts: PaneComposerParts) => <Reachable nodeId={nodeId} parts={parts}><OwnComposer label={label} parts={parts} /></Reachable>, [nodeId, label]);
  return (
    <div className="chat-bubbles" style={{ display: 'contents' }}>
      <TPane key={nodeId} nodeId={nodeId} embedded capabilities={BOT_RAW_CAPABILITIES} contentMaxWidth={COLUMN} composer={composer} />
    </div>
  );
}

/** The talk with the Bot: its work shows as cards, and what it asks is answered in them. */
function Main({ nodeId, botId, onOpenTask, onOpenRoutines, onOpenMade, onOpenConversation }: BotConversationProps) {
  const label = useLabel(botId);
  const asks = useAsks(nodeId);
  // Stable, as the pane asks; what changes with a question comes by context.
  const composer = useCallback((parts: PaneComposerParts) => <Reachable nodeId={nodeId} parts={parts}><Composer label={label} parts={parts} /></Reachable>, [nodeId, label]);
  const cards = useCallback((tools: readonly ToolCallState[]): RevealRow[] => botCards(tools, nodeId).map((card) => ({
    key: card.id,
    node: <div role="listitem"><Card card={card} botId={botId} onOpenTask={onOpenTask} onOpenRoutines={onOpenRoutines} onOpenMade={onOpenMade} onOpenConversation={onOpenConversation} /></div>,
  })), [nodeId, botId, onOpenTask, onOpenRoutines, onOpenMade, onOpenConversation]);
  const news = useMemo(() => <News botId={botId} onOpenTask={onOpenTask} />, [botId, onOpenTask]);
  return (
    <div ref={asks.root} className="chat-bubbles bot-talk" data-asking={asks.here.length > 0 || undefined} style={{ display: 'contents' }}>
      <AsksContext.Provider value={asks}>
        <BotCardsContext.Provider value={cards}>
          <TPane key={nodeId} nodeId={nodeId} embedded capabilities={BOT_MAIN_CAPABILITIES}
            transcriptHeader={news} contentMaxWidth={COLUMN} composer={composer} />
        </BotCardsContext.Provider>
      </AsksContext.Provider>
    </div>
  );
}

/** The composer, while the Bot's machine can be reached. */
function Reachable({ nodeId, parts, children }: { nodeId: string; parts: PaneComposerParts; children: ReactNode }) {
  const machine = useBotMachineOf(nodeId);
  return machine.offline ? <OfflineComposer machine={machine} shell={parts.shell} /> : children;
}

/** The pane's own, laid out on one line. */
function OwnComposer({ label, parts: { shell, field, actions, onAttach }, over }: { label: string; parts: PaneComposerParts; over?: ReactNode }) {
  return <BotComposerFrame label={label} shell={shell} field={field(label)} actions={actions} onAttach={onAttach} over={over} />;
}

/** The Bot's own composer, or the open question's in its place. Each keeps what was typed in it. */
function Composer({ label, parts }: { label: string; parts: PaneComposerParts }) {
  const { open } = useAsksHere();
  // An approval takes no words: it is answered in the conversation that asked.
  if (open && open.decision.source !== 'approval') return <QuestionComposer open={open} parts={parts} />;
  return <OwnComposer label={label} parts={parts} over={<AskLine />} />;
}

function QuestionComposer({ open: { topId }, parts: { shell, onStop, dropRef } }: { open: QuestionHere; parts: PaneComposerParts }) {
  const { say, leaveComposer, snapshot } = useAsksHere();
  const workspaceId = snapshot.tasks.find((task) => task.id === topId)?.workspaceId;
  const workspace = useOptionalChatProjects()?.projects.find((project) => project.id === workspaceId) ?? null;
  useLayoutEffect(() => leaveComposer, [leaveComposer]);
  return (
    <BotComposer nodeId={taskDraftKey(topId)} workspace={workspace} placeholder="Or say it your way" onSend={say} onStop={onStop}
      position={shell.position} contentMaxWidth={shell.contentMaxWidth} recededSurface={shell.recededSurface} onKeyboardLift={shell.onKeyboardLift}
      shellRef={shell.ref} dropRef={dropRef} over={<AskLine />} />
  );
}

function News({ botId, onOpenTask }: Pick<BotConversationProps, 'botId' | 'onOpenTask'>) {
  const snapshot = useWorkSnapshot();
  return (
    <SinceYouLeft snapshot={snapshot} botId={botId} onOpenTask={onOpenTask}
      onSeen={(seen) => { void workActions.seen(seen); }}
      onChange={(decisionId, option) => {
        void workActions.answer(decisionId, { option }).then((result) => {
          const reason = reasonOf(result, 'answer', decisionId);
          if (reason) toast.error(reason);
        });
      }} />
  );
}

type CardActions = Pick<BotConversationProps, 'botId' | 'onOpenTask' | 'onOpenRoutines' | 'onOpenMade' | 'onOpenConversation'>;

function Card({ card, botId, onOpenTask, onOpenRoutines, onOpenMade, onOpenConversation }: { card: BotCard } & CardActions) {
  return card.kind === 'task' ? <Task card={card} onOpen={onOpenTask} onOpenMade={onOpenMade} onOpenConversation={onOpenConversation} />
    : <Routine card={card} botId={botId} onOpen={onOpenRoutines} />;
}

function Task({ card: { id: cardId, task }, onOpen, onOpenMade, onOpenConversation }: {
  card: BotCard & { kind: 'task' }; onOpen: CardActions['onOpenTask']; onOpenMade: CardActions['onOpenMade']; onOpenConversation: CardActions['onOpenConversation'];
}) {
  const { snapshot, open: question, openCardId, heard, toggle, answer } = useAsksHere();
  const open = (id: string, stepId?: string) => {
    // The page is a top task's; a step's card opens it at that step.
    const top = topTask(taskMap(snapshot.tasks), id)?.id ?? id;
    const at = stepId ?? (top === id ? undefined : id);
    if (at) onOpen(top, at); else onOpen(top);
  };
  return (
    <TaskCard snapshot={snapshot} taskId={task.taskId} title={task.title || 'Task'} onOpen={open} onOpenMade={onOpenMade}
      openQuestionId={question && openCardId === cardId ? question.decision.id : null} onToggleQuestion={(decisionId) => toggle(decisionId, cardId)}
      onAnswer={answer} onOpenConversation={onOpenConversation} heard={heard} />
  );
}

function Routine({ card, botId, onOpen }: { card: BotCard & { kind: 'routine' }; botId: string; onOpen: () => void }) {
  const routine = useBotRoutines(botId).routines.find((one) => one.jobId === card.jobId);
  if (!routine) return <NamedCard title={card.name || 'Routine'} icon={<ClockIcon size="lg" />} onOpen={onOpen} />;
  return (
    <BotRoutineCard routine={routineForCard(routine)} onOpen={onOpen}
      onToggle={async (on) => orThrow(await workActions.setRoutine(botId, card.jobId, on))}
      onRun={async () => orThrow(await workActions.runRoutine(botId, card.jobId))} />
  );
}
