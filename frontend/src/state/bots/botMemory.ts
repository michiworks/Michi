import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { toast } from 'sonner';
import { oneLine, type BotMemory, type BotMemoryLine, type MemoryRecord } from 'michi-shared';
import { fetchBotMemory } from '../../services/api/botWork';
import { deleteMemory, isMemoryNotFound } from '../../services/api/memories';
import { onMemoryChanged, runSelfMutation } from '../memory/memoryNotifications';
import { recordUndo } from '../undoStack';

/** What a Bot remembers (rule C12): read while a view shows it, and again when Michi Memory changes. */

/** One pass of automatic memory changes many notes: they are read together. */
const CHANGED_MS = 300;

// ---------------------------------------------------------------- forgetting

/**
 * The memory routes cannot bring a deleted note back, so one the person
 * forgets leaves the page at once and is deleted when its Undo toast
 * (state/undoStack.ts, 6 s) is gone.
 */
const FORGET_AFTER_MS = 8_000;

/** Notes off the page: on their way out, or deleted. */
let forgotten: ReadonlySet<string> = new Set();
/** Those not deleted yet. */
const waiting = new Map<string, ReturnType<typeof setTimeout>>();
const listeners = new Set<() => void>();

function setForgotten(id: string, gone: boolean): void {
  const next = new Set(forgotten);
  if (gone) next.add(id); else next.delete(id);
  forgotten = next;
  for (const listener of [...listeners]) listener();
}
const subscribeForgotten = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
const getForgotten = () => forgotten;

/** Takes a note off the list of those that wait; false when it was not on it. */
function stopWaiting(id: string): boolean {
  clearTimeout(waiting.get(id));
  const waited = waiting.delete(id);
  if (!waiting.size) window.removeEventListener('pagehide', deleteAll);
  return waited;
}

async function deleteNow(id: string, keepalive = false): Promise<void> {
  if (!stopWaiting(id)) return;
  try {
    await runSelfMutation(id, () => deleteMemory(id, undefined, { keepalive }));
  } catch (error) {
    if (isMemoryNotFound(error)) return;
    setForgotten(id, false);
    toast.error(`Couldn’t forget it: ${error instanceof Error ? error.message : 'unknown error'}`);
  }
}

/** A window that closes does not keep what the person asked it to forget. */
function deleteAll(): void {
  for (const id of [...waiting.keys()]) void deleteNow(id, true);
}

export function forgetLine({ id, text }: Pick<BotMemoryLine, 'id' | 'text'>): void {
  if (waiting.has(id)) return;
  if (!waiting.size) window.addEventListener('pagehide', deleteAll);
  waiting.set(id, setTimeout(() => { void deleteNow(id); }, FORGET_AFTER_MS));
  setForgotten(id, true);
  recordUndo({
    label: `Forgot “${oneLine(text, 60)}”`,
    toast: true,
    undo: () => {
      if (!stopWaiting(id)) return false;
      setForgotten(id, false);
      return undefined;
    },
  });
}

/** What is left to show without the forgotten notes. */
function withoutForgotten(memory: BotMemory, gone: ReadonlySet<string>): BotMemory {
  const count = memory.topics.flatMap((topic) => topic.lines).filter((line) => gone.has(line.id)).length;
  if (!count) return memory;
  return {
    ...memory,
    topics: memory.topics.map((topic) => ({ ...topic, lines: topic.lines.filter((line) => !gone.has(line.id)) })).filter((topic) => topic.lines.length > 0),
    notes: memory.notes - count,
  };
}

// ---------------------------------------------------------------- reading

export interface BotMemoryRead {
  /** Null until the first read arrives. A later read that fails keeps it. */
  memory: BotMemory | null;
  failed: boolean;
  /** What the read brought; null when it failed or a newer one took its place. */
  reload: () => Promise<BotMemory | null>;
  /** Shows a corrected note without waiting for the read that follows. */
  corrected: (record: MemoryRecord) => void;
}

export function useBotMemory(botId: string): BotMemoryRead {
  const [state, setState] = useState<{ botId: string; memory: BotMemory | null; failed: boolean }>({ botId, memory: null, failed: false });
  const reading = useRef<AbortController | null>(null);
  const reload = useCallback(async () => {
    reading.current?.abort();
    const read = new AbortController();
    reading.current = read;
    try {
      const memory = await fetchBotMemory(botId, read.signal);
      if (read.signal.aborted) return null;
      setState({ botId, memory, failed: false });
      return memory;
    } catch {
      if (!read.signal.aborted) setState((was) => ({ botId, memory: was.botId === botId ? was.memory : null, failed: true }));
      return null;
    }
  }, [botId]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    void reload();
    const stop = onMemoryChanged(() => {
      timer ??= setTimeout(() => { timer = null; void reload(); }, CHANGED_MS);
    });
    return () => {
      stop();
      if (timer) clearTimeout(timer);
      reading.current?.abort();
    };
  }, [reload]);

  const corrected = useCallback(({ id, body, version, updatedAt }: MemoryRecord) => {
    setState((was) => (was.memory ? {
      ...was,
      memory: {
        ...was.memory,
        topics: was.memory.topics.map((topic) => ({
          ...topic, lines: topic.lines.map((line) => (line.id === id ? { ...line, text: body, version, at: updatedAt, said: true } : line)),
        })),
      },
    } : was));
    // A read already under way has the old words.
    void reload();
  }, [reload]);

  const gone = useSyncExternalStore(subscribeForgotten, getForgotten, getForgotten);
  const stored = state.botId === botId ? state.memory : null;
  const memory = useMemo(() => stored && withoutForgotten(stored, gone), [stored, gone]);
  return { memory, failed: state.botId === botId && state.failed, reload, corrected };
}

// ---------------------------------------------------------------- when it was last looked at

/** Bot id → when its page was last read on this machine. */
export const MEMORY_SEEN_KEY = 'michi:bots:memory-seen';

function readSeen(): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(MEMORY_SEEN_KEY) ?? '{}');
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

/** Null before the first look. */
export function memorySeenAt(botId: string): number | null {
  const at = readSeen()[botId];
  return typeof at === 'number' ? at : null;
}

export function markMemorySeen(botId: string, at = Date.now()): void {
  try {
    window.localStorage.setItem(MEMORY_SEEN_KEY, JSON.stringify({ ...readSeen(), [botId]: at }));
  } catch { /* quota or disabled storage: nothing is marked as new */ }
}

/** @testonly */
export function resetBotMemoryForTests(): void {
  for (const id of [...waiting.keys()]) stopWaiting(id);
  forgotten = new Set();
}
