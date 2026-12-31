import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { remoteConnectionIdsOf } from '../../config/backendConnections';
import { needsYou, taskMap, topTask, type BotMadePage, type BotProfile, type DecisionDto } from 'michi-shared';
import { useOptionalChatProjects } from '../chatStore';
import { keep } from './workKeep';
import {
  getWorkStore, openWork, setWorkMachines, subscribeWorkStore, watchRoutines, watchTree, workStatusOf,
  type RoutinesEntry, type WorkStatus, type WorkStoreState, type WorkTreeEntry,
} from './workStore';

/**
 * What components read of workStore.ts. Each hook gives the same object back
 * until what it names changed, so a read re-renders only what it changed.
 */

/** `select` is a constant of this module; what it depends on besides the store is `key`. */
function useWork<K, T>(select: (state: WorkStoreState, key: K) => T, key: K): T {
  const read = useMemo(() => {
    let from: WorkStoreState | null = null;
    let value: T | undefined;
    return () => {
      const state = getWorkStore();
      if (state !== from) value = keep(value, select(state, key));
      from = state;
      return value as T;
    };
  }, [select, key]);
  return useSyncExternalStore(subscribeWorkStore, read, read);
}

const selectMachines = (state: WorkStoreState) => state.machines;
const selectBots = (state: WorkStoreState) => state.snapshot.bots;
const selectNeedsYou = (state: WorkStoreState) => needsYou(state.snapshot);
const selectBot = (state: WorkStoreState, id: string | null) => state.snapshot.bots.find((bot) => bot.id === id) ?? null;

const selectMade = (state: WorkStoreState, id: string) => state.snapshot.made.find((page) => page.id === id) ?? null;
const selectMadeGone = (state: WorkStoreState, id: string | null) => id !== null && workStatusOf(state, id) === 'ready' && !selectMade(state, id);

const inSnapshot = (state: WorkStoreState, id: string | null) => state.snapshot.tasks.find((task) => task.id === id);

const NO_TREE: WorkTreeEntry = { status: 'loading', tasks: [], decisions: [], talk: [] };

function selectTree(state: WorkStoreState, id: string | null): WorkTreeEntry {
  if (id === null) return NO_TREE;
  if (!inSnapshot(state, id)) return state.trees[id] ?? NO_TREE;
  const byId = taskMap(state.snapshot.tasks);
  const top = topTask(byId, id);
  const tasks = state.snapshot.tasks.filter((task) => topTask(byId, task.id) === top);
  const ids = new Set(tasks.map((task) => task.id));
  return {
    status: 'ready', tasks,
    decisions: state.snapshot.decisions.filter((decision) => decision.taskId !== null && ids.has(decision.taskId)),
    talk: state.snapshot.talk.filter((line) => ids.has(line.taskId)),
  };
}

/** Its machine was read, or could not be, and does not carry the task. */
const selectAbsent = (state: WorkStoreState, id: string | null) =>
  id !== null && ['ready', 'error', 'absent'].includes(workStatusOf(state, id)) && !inSnapshot(state, id);

const NO_ROUTINES: RoutinesEntry = { status: 'loading', routines: [] };
const selectRoutines = (state: WorkStoreState, botId: string | null) => (botId !== null && state.routines[botId]) || NO_ROUTINES;

const selectRoutinesOf = (state: WorkStoreState, key: string) => key.split('\n').filter(Boolean).map((botId) => ({ botId, ...selectRoutines(state, botId) }));

/** Bot mode calls it: the Bots of this machine, and of each remote one whose workspaces this window shows, are read and kept current while `open`. */
export function useWorkOpen(open = true): void {
  const projects = useOptionalChatProjects()?.projects;
  const remotes = remoteConnectionIdsOf((projects ?? []).filter((project) => !project.deletedAt)).join('\n');
  useEffect(() => { if (open) setWorkMachines(remotes ? remotes.split('\n') : []); }, [open, remotes]);
  useEffect(() => (open ? openWork() : undefined), [open]);
}

/** How the machine that has `id` was read; without an id, this one. */
export const useWorkStatus = (id: string | null = null): WorkStatus => useWork(workStatusOf, id);
export const useWorkMachines = (): WorkStoreState['machines'] => useWork(selectMachines, null);
export const useBotProfiles = (): BotProfile[] => useWork(selectBots, null);
export const useBot = (id: string | null): BotProfile | null => useWork(selectBot, id);
export const useNeedsYou = (): DecisionDto[] => useWork(selectNeedsYou, null);
/** A page a Bot made; null when none has it. */
export const useMadePage = (id: string): BotMadePage | null => useWork(selectMade, id);
export const useMadeGone = (id: string | null): boolean => useWork(selectMadeGone, id);

/** The whole tree a task is in; one the snapshot does not carry is read on its own. */
export function useTaskTree(id: string | null): WorkTreeEntry {
  const absent = useWork(selectAbsent, id);
  useEffect(() => (id !== null && absent ? watchTree(id) : undefined), [id, absent]);
  return useWork(selectTree, id);
}

/** Those of several Bots, in the order they are named. */
export function useRoutinesOf(botIds: readonly string[]): Array<{ botId: string } & RoutinesEntry> {
  const key = botIds.join('\n');
  useEffect(() => {
    const stops = key.split('\n').filter(Boolean).map(watchRoutines);
    return () => { for (const stop of stops) stop(); };
  }, [key]);
  return useWork(selectRoutinesOf, key);
}

export function useBotRoutines(botId: string | null): RoutinesEntry {
  useEffect(() => (botId !== null ? watchRoutines(botId) : undefined), [botId]);
  return useWork(selectRoutines, botId);
}
