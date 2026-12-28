import { useEffect, useRef } from 'react';
import { toast } from 'sonner';
import { useChatActions, useChatProjects } from '../chatStore';
import { recordStartedConversation } from '../../services/api/spacesHome';
import { dropPending, useSpaceConversationState, type PendingStart } from './store';

/** How long a start waits for its workspace to become the active one. */
export const START_SWITCH_TIMEOUT_MS = 5_000;
/** The new conversation reaches the backend shortly after its first message; until then its start cannot be recorded. */
const RECORD_ATTEMPTS = 12;
const RECORD_BACKOFF_MS = 500;

const sleep = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });

async function recordStart(start: PendingStart, nodeId: string): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await recordStartedConversation(nodeId, start.startedFromPageId, start.backendConnectionId);
      return;
    } catch (error) {
      const status = (error as { status?: number }).status;
      if (status !== 404 || attempt >= RECORD_ATTEMPTS) throw error;
      await sleep(RECORD_BACKOFF_MS * attempt);
    }
  }
}

/**
 * Creates the conversations the new-chat sheet asked for, the same way a new
 * chat starts in the Conversations area (so it runs on the global settings):
 * make its workspace active, create the thread, send the first message.
 * Then records the page it started from for Space activity. Lives in the
 * shell so a start survives the page that asked for it.
 */
export function useSpaceConversationRunner(): void {
  const { activeProjectId } = useChatProjects();
  const { selectProject, createThread, sendMessage } = useChatActions();
  const { pending } = useSpaceConversationState();
  const handled = useRef(new Set<number>());
  const switching = useRef(new Map<number, number>());

  useEffect(() => {
    for (const start of pending) {
      if (handled.current.has(start.id)) continue;
      if (activeProjectId !== start.workspaceId) {
        if (!switching.current.has(start.id)) {
          switching.current.set(start.id, window.setTimeout(() => {
            if (handled.current.has(start.id)) return;
            handled.current.add(start.id);
            dropPending(start.id);
            toast.error('Couldn’t switch to that workspace to start the chat');
          }, START_SWITCH_TIMEOUT_MS));
          selectProject(start.workspaceId);
        }
        continue;
      }
      handled.current.add(start.id);
      window.clearTimeout(switching.current.get(start.id));
      switching.current.delete(start.id);
      const nodeId = createThread();
      if (!nodeId) {
        dropPending(start.id);
        toast.error('Couldn’t start the chat');
        continue;
      }
      sendMessage(nodeId, start.text);
      dropPending(start.id);
      // The chat runs either way; without the record it is missing from Space activity.
      recordStart(start, nodeId).catch((error: unknown) => { console.warn('[spaces] could not record the page a chat started from', error); });
    }
  }, [activeProjectId, createThread, pending, selectProject, sendMessage]);

  useEffect(() => {
    const timers = switching.current;
    return () => {
      for (const timer of timers.values()) window.clearTimeout(timer);
      timers.clear();
    };
  }, []);
}
