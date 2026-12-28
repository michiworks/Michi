import { useCallback, useMemo, useState, useSyncExternalStore } from 'react';
import {
  openTasksOf, type BotProfile, type BotsSnapshot, type WorkTaskDto,
} from 'michi-shared';
import { projectConnectionId } from '../../../config/backendConnections';
import { entityConnectionId, LOCAL_BACKEND_CONNECTION_ID } from '../../../config/backendIdentity';
import { isSystemWorkspace } from '../../../state/assistant/systemWorkspace';
import { openBotTask, openDecision } from '../../../state/bots/botDestination';
import { botRouteZoomed, dispatchBotRoute, useBotRoute, type BotRouteState, type BotSidePage } from '../../../state/bots/botRoute';
import { useBotMachineOf, useBotMachines } from '../../../state/bots/botMachines';
import { useBotMemory } from '../../../state/bots/botMemory';
import { useBot, useBotProfiles, useBotRoutines, useNeedsYou, useWorkMachines, useWorkOpen, useWorkStatus } from '../../../state/bots/workHooks';
import { getWorkStore, reloadWork, subscribeWorkStore, workActions, type WorkResult, type WorkStoreState } from '../../../state/bots/workStore';
import { conversationTitle } from '../../../state/branchAnchors';
import { shallowArrayEqual, useNodesSelector, useOptionalChatNodeReader, useOptionalChatProjects, useStructuralSelector } from '../../../state/chatStore';
import type { ChatNodeState, Project } from '../../../state/chatTypes';
import { workspacesByRecentUse } from '../../../state/home/homeWorkspaceOrder';
import { recordUndo } from '../../../state/undoStack';
import { usePhoneLayout } from '../../../hooks/usePhoneLayout';
import { confirmDialog } from '../../ui/ConfirmDialog';
import { Button } from '../../ui/controls';
import { LoadingNote, SkeletonList } from '../../ui/Loading';
import { HoverTip } from '../../ui/Popover';
import { BaselineCloud } from '../../WorkspaceLocation';
import { FolderIcon, FoldersIcon, ListChecksIcon, SlidersIcon } from '../icons';
import { SidebarScroller } from '../SidebarScroller';
import type { BotModeSlots } from './BotMode';
import { SideCaption } from './SideCaption';
import { BotConversation } from './work/BotConversation';
import { BotFace } from './work/BotFace';
import { BotMadeView } from './work/BotMadeView';
import { BotMemoryView } from './work/BotMemoryView';
import { BotPage } from './work/BotPage';
import { routineForCard } from './work/BotRoutineCard';
import { placeName, type BotPlace } from './work/botScope';
import { BotTasksView } from './work/BotTasksView';
import { BotTaskView } from './work/BotTaskView';
import { NewBot } from './work/NewBot';
import { cardFor, cardsIn } from './work/questionsHere';
import { WorkSidebar, type WorkSidebarProps, type WorkSideMachine } from './work/WorkSidebar';

/** What fills Bot mode, on the window's own Bots (state/bots/workStore.ts); where each part goes is BotMode's. */
export const BOT_MODE_SLOTS: BotModeSlots = {
  list: <BotSidebar />,
  main: (botId) => <MainChat botId={botId} />,
  side: (page) => <SidePage page={page} />,
  newBot: <NewBotSurface />,
  empty: <NoBot />,
};

const getSnapshot = () => getWorkStore().snapshot;
const useSnapshot = (): BotsSnapshot => useSyncExternalStore(subscribeWorkStore, getSnapshot, getSnapshot);

/** One that failed says why where it was asked for. */
async function done(result: Promise<WorkResult<unknown>>): Promise<void> {
  const settled = await result;
  if (!settled.ok) throw new Error(settled.error);
}

const goBack = () => dispatchBotRoute({ type: 'back' });
const closeSide = () => dispatchBotRoute({ type: 'close' });
const openNewBot = () => dispatchBotRoute({ type: 'new' });
const openOver = (nodeId: string) => dispatchBotRoute({ type: 'over', page: { kind: 'conversation', nodeId } });
const retry = () => { void reloadWork(); };
const livesOn = (connectionId: string) => (bot: BotProfile) => entityConnectionId(bot.id) === connectionId;

// ---------------------------------------------------------------- the sidebar

/** The row of what is on screen: the question that is open, else the Bot. */
function currentRow(route: BotRouteState, waiting: ReadonlySet<string>): WorkSidebarProps['current'] {
  if (route.making || !route.botId) return null;
  if (route.decisionId && waiting.has(route.decisionId)) return { kind: 'decision', id: route.decisionId };
  return { kind: 'bot', id: route.botId };
}

/** This machine, then each remote one that has Bots, or cannot show whether it has. */
function useSideMachines(bots: readonly BotProfile[]): WorkSideMachine[] {
  const statuses = useWorkMachines();
  const machineOf = useBotMachines();
  return Object.entries(statuses).flatMap(([connectionId, status]) => {
    const machine = machineOf(connectionId);
    const has = bots.some((bot) => bot.archivedAt === null && livesOn(connectionId)(bot));
    const failed = status === 'error' && !has;
    return !machine.remote || has || machine.offline || failed ? [{ ...machine, failed }] : [];
  });
}

export function BotSidebar() {
  useWorkOpen();
  const status = useWorkStatus();
  const snapshot = useSnapshot();
  const waiting = useNeedsYou();
  const route = useBotRoute();
  const phone = usePhoneLayout();
  const readNode = useOptionalChatNodeReader();
  const machines = useSideMachines(snapshot.bots);
  const replying = useNodesSelector((nodes) => snapshot.bots.map((bot) => bot.nodeId).filter((id) => nodes[id]?.status === 'streaming'), shallowArrayEqual);
  if (!snapshot.bots.length && machines.length === 1 && status !== 'ready') {
    return (
      <div className="area-side">
        <SidebarScroller className="area-side__grow">
          {status === 'error' ? (
            <div className="area-side__note" data-state="failed" role="status">
              <span>Couldn’t load Bots.</span>
              <Button size="sm" variant="ghost" onClick={retry}>Retry</Button>
            </div>
          ) : <SkeletonList variant="side" label="Loading Bots…" onRetry={retry} />}
        </SidebarScroller>
      </div>
    );
  }
  return (
    <WorkSidebar snapshot={snapshot} machines={machines} replying={replying} newBotOpen={route.making} onRetry={(connectionId) => { void reloadWork(connectionId); }}
      // A phone's list is a page of its own: with nothing over it, nothing is open.
      current={phone && !route.inside ? null : currentRow(route, new Set(waiting.map((decision) => decision.id)))}
      onOpenDecision={(decision) => openDecision(decision, (nodeId) => cardFor(cardsIn(readNode?.(nodeId)?.messages ?? [], nodeId), snapshot.tasks, decision) !== null)}
      onOpenBot={(botId) => dispatchBotRoute({ type: 'bot', botId, keepTasks: !phone })}
      onNewBot={openNewBot} />
  );
}

/** A desktop with no Bot on screen yet, or none at all. */
function NoBot() {
  const status = useWorkStatus();
  const none = useBotProfiles().every((bot) => bot.archivedAt !== null);
  if (status === 'error' && none) return <><span role="alert">Couldn’t load Bots</span><Button onClick={retry}>Retry</Button></>;
  if (status === 'ready' && none) return <Button variant="primary" onClick={openNewBot}>New Bot</Button>;
  return <LoadingNote label="Loading Bots…" delayed onRetry={retry} />;
}

// ---------------------------------------------------------------- the main column

function MainChat({ botId }: { botId: string }) {
  const bot = useBot(botId);
  const machine = useBotMachineOf(botId);
  const places = useBotPlaces(machine.connectionId);
  const { side } = useBotRoute();
  const answering = useNodesSelector((nodes) => !!bot && nodes[bot.nodeId]?.status === 'streaming');
  const working = useSnapshot().tasks.some((task) => task.botId === botId && task.state === 'working') || answering;
  if (!bot && machine.offline) {
    return (
      <div className="bot-mode__empty">
        <span role="status">{machine.name} is offline</span>
        <Button busy={machine.connecting} busyLabel="Connecting…" onClick={machine.reconnect}>Reconnect</Button>
      </div>
    );
  }
  if (!bot) return <SkeletonList label="Loading…" onRetry={retry} />;
  const about = side.at(-1)?.kind === 'about';
  const listed = side.at(-1)?.kind === 'tasks';
  const where = bot.scope.map((scope) => placeName(scope, places)).join(', ');
  return (
    <>
      <header className="bot-mode__caption">
        <BotFace seed={bot.seed} hue={bot.hue} builtin={bot.builtin} size={22} mood={machine.offline ? 'asleep' : working ? 'working' : 'idle'} />
        <h2 className="bot-mode__name">{bot.name}</h2>
        {machine.remote && <span className="bot-mode__machine" title={machine.name}><BaselineCloud /><span>{machine.name}</span></span>}
        {where && <span className="bot-mode__place" title={where}>{bot.scope[0].workspaceId === null ? <FoldersIcon /> : <FolderIcon />}<span>{where}</span></span>}
        <span className="bot-mode__actions">
          <HoverTip label="Tasks">
            <button type="button" className="t-icon-btn" aria-label={`${bot.name} tasks`} aria-pressed={side[0]?.kind === 'tasks'}
              onClick={() => (listed ? closeSide() : dispatchBotRoute({ type: 'tasks' }))}><ListChecksIcon size="lg" /></button>
          </HoverTip>
          <HoverTip label="Settings">
            <button type="button" className="t-icon-btn" aria-label={`${bot.name} settings`} aria-pressed={about}
              onClick={() => (about ? closeSide() : dispatchBotRoute({ type: 'about', botId }))}><SlidersIcon size="lg" /></button>
          </HoverTip>
        </span>
      </header>
      <BotConversation as="main" nodeId={bot.nodeId} botId={botId} onOpenTask={(taskId, stepId) => openBotTask(taskId, stepId, botId)}
        onOpenRoutines={() => dispatchBotRoute({ type: 'about', botId })} onOpenConversation={openOver} />
    </>
  );
}

// ---------------------------------------------------------------- the right column

function SidePage({ page }: { page: BotSidePage }) {
  const route = useBotRoute();
  const { botId, side } = route;
  const phone = usePhoneLayout();
  if (page.kind === 'tasks') return botId ? <BotTasksView key={botId} botId={botId} /> : null;
  if (page.kind === 'task') {
    // A phone page's Back is the shell's, and a zoomed list is beside the task already.
    const fromList = !phone && side[0]?.kind === 'tasks' && side[1] === page && !botRouteZoomed(route);
    return <BotTaskView taskId={page.taskId} stepId={page.stepId} onOpenConversation={openOver} onBack={fromList ? goBack : undefined} onClose={closeSide} />;
  }
  if (page.kind === 'about') return botId ? <About botId={botId} /> : null;
  if (page.kind === 'memory') return botId ? <Remembers key={botId} botId={botId} /> : null;
  if (page.kind === 'made') return <BotMadeView pageId={page.pageId} onBack={side.length > 1 ? goBack : undefined} onClose={closeSide} />;
  return <RawConversation nodeId={page.nodeId} />;
}

const taskIn = (tasks: readonly WorkTaskDto[], nodeId: string) => tasks.find((task) => task.nodeId === nodeId && task.place === 'own');

/** The task a conversation was made for, from whatever this window has read: the task page under it has its tree. */
const taskOf = (state: WorkStoreState, nodeId: string): WorkTaskDto | undefined =>
  taskIn(state.snapshot.tasks, nodeId) ?? Object.values(state.trees).map((tree) => taskIn(tree.tasks, nodeId)).find(Boolean);

/** How a task was worked, a routine's run, or a branch: all of it, step by step. */
function RawConversation({ nodeId }: { nodeId: string }) {
  const { botId: host, side } = useBotRoute();
  const getTask = () => taskOf(getWorkStore(), nodeId);
  const task = useSyncExternalStore(subscribeWorkStore, getTask, getTask);
  const named = useNodesSelector((nodes) => (nodes[nodeId] ? conversationTitle(nodes[nodeId]) : null));
  const nodeBot = useNodesSelector((nodes) => nodes[nodeId]?.botId ?? null);
  const botId = task?.botId ?? nodeBot ?? host;
  if (!botId) return null;
  return (
    <>
      <SideCaption title={task?.title ?? named ?? 'Conversation'} onBack={side.length > 1 ? goBack : undefined} onClose={closeSide} />
      <BotConversation as="raw" nodeId={nodeId} botId={botId} onOpenConversation={openOver} onOpenRoutines={() => dispatchBotRoute({ type: 'about', botId })}
        onOpenTask={(taskId, stepId) => dispatchBotRoute({ type: 'over', page: { kind: 'task', taskId, stepId: stepId ?? null } })} />
    </>
  );
}

// ---------------------------------------------------------------- a Bot's page, New Bot

/** A workspace's other folders, as paths inside its own. */
function foldersIn({ cwd, folders = [] }: Project): string[] {
  const root = (cwd ?? folders[0]?.path)?.replace(/\/+$/, '');
  return root ? folders.flatMap(({ path }) => (path.startsWith(`${root}/`) ? [path.slice(root.length + 1).replace(/\/+$/, '')] : [])) : [];
}

/** The workspaces a Bot of one machine can work in: that machine's, used last first, with their folders and those a Bot is in already. */
function useBotPlaces(connectionId: string): BotPlace[] {
  const projects = useOptionalChatProjects()?.projects;
  const bots = useBotProfiles();
  const here = useMemo(() => (projects ?? []).filter((project) => !project.archivedAt && !project.deletedAt && !isSystemWorkspace(project)
    && projectConnectionId(project) === connectionId), [projects, connectionId]);
  const recent = useStructuralSelector(useCallback((nodes: Record<string, ChatNodeState>) => workspacesByRecentUse(here, nodes, null), [here]), shallowArrayEqual);
  return useMemo(() => {
    const scopes = bots.filter((bot) => bot.archivedAt === null).flatMap((bot) => bot.scope);
    return recent.map((project) => ({
      id: project.id, name: project.name,
      folders: [...new Set([...foldersIn(project), ...scopes.flatMap(({ workspaceId, path }) => (workspaceId === project.id && path ? [path] : []))])],
    }));
  }, [bots, recent]);
}

function About({ botId }: { botId: string }) {
  const bot = useBot(botId);
  const connectionId = entityConnectionId(botId);
  const bots = useBotProfiles().filter(livesOn(connectionId));
  const places = useBotPlaces(connectionId);
  const { made } = useSnapshot();
  const routines = useBotRoutines(botId);
  const cards = useMemo(() => routines.routines.map(routineForCard), [routines.routines]);
  const { memory } = useBotMemory(botId);
  if (!bot) return <SkeletonList label="Loading…" onRetry={retry} />;
  return (
    <BotPage bot={bot} bots={bots} places={places} routines={cards} routinesFailed={routines.status === 'error'}
      made={made.filter((page) => page.botId === botId)}
      remembers={memory ? [...memory.topics.map((topic) => topic.name), ...memory.also] : []}
      onSave={(patch) => done(workActions.update(botId, patch))}
      onToggleRoutine={(jobId, on) => done(workActions.setRoutine(botId, jobId, on))}
      onRunRoutine={(jobId) => done(workActions.runRoutine(botId, jobId))}
      onOpenMade={(pageId) => dispatchBotRoute({ type: 'over', page: { kind: 'made', pageId } })}
      onOpenMemory={() => dispatchBotRoute({ type: 'over', page: { kind: 'memory' } })}
      onArchive={() => archive(bot)}
      onClose={closeSide} />
  );
}

function Remembers({ botId }: { botId: string }) {
  const bot = useBot(botId);
  if (!bot) return <SkeletonList label="Loading…" onRetry={retry} />;
  // The Bot's own conversation is the main column's, which the pages on the right leave in place.
  return <BotMemoryView bot={bot} onOpenConversation={(nodeId) => (nodeId === bot.nodeId ? closeSide() : openOver(nodeId))} onBack={goBack} onClose={closeSide} />;
}

async function archive({ id, name }: BotProfile): Promise<void> {
  const open = openTasksOf(getSnapshot().tasks, id).length;
  const ok = await confirmDialog({
    title: `Archive ${name}?`, message: open ? `${open} open ${open === 1 ? 'task stops' : 'tasks stop'} with it.` : 'It leaves the list.',
    confirmLabel: 'Archive', danger: false,
  });
  if (!ok) return;
  await done(workActions.archive(id, true));
  recordUndo({ label: `Archived “${name}”`, toast: true, undo: () => done(workActions.archive(id, false)) });
}

function NewBotSurface() {
  const bots = useBotProfiles();
  const statuses = useWorkMachines();
  const machineOf = useBotMachines();
  const [connectionId, setConnectionId] = useState(LOCAL_BACKEND_CONNECTION_ID);
  const places = useBotPlaces(connectionId);
  // The chosen one stays while it is away: what was typed waits for it.
  const machines = Object.entries(statuses).map(([id, status]) => ({ ...machineOf(id), status }))
    .filter((machine) => !machine.remote || machine.connectionId === connectionId || (machine.status === 'ready' && !machine.offline));
  const create = async (input: Parameters<typeof workActions.create>[0]) => {
    const made = await workActions.create(input, connectionId);
    if (!made.ok) throw new Error(made.error);
    dispatchBotRoute({ type: 'bot', botId: made.value.id });
  };
  return <NewBot bots={bots} machines={machines} connectionId={connectionId} onMachine={setConnectionId} places={places} onCreate={create} onClose={goBack} />;
}
