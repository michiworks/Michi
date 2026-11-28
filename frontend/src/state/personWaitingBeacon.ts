import { useEffect, useMemo, useRef } from 'react';
import { randomUuid } from 'michi-shared';
import { notePersonWaiting } from '../services/api';
import type { ChatNodeState } from './chatTypes';

/**
 * People first, before the send. A message the person sends while a turn
 * runs waits in the composer queue (pendingQueued) and goes when that turn
 * ends (chatStore handleTurnEnd). By then the backend would already have
 * started the next agent turn queued on the chat (a thread message, a wake
 * reply), so this window tells it, while the message waits, that a person is
 * waiting there (backend ChatHub.notePersonQueued). The backend then holds
 * those agent turns until this window's send begins.
 *
 * The place is renewed every BEAT_MS (the backend lets it lapse 5 s after the
 * last one, so a closed window holds nothing for long). It is taken back when
 * the queue empties unsent or pauses (an error or a Stop: queueErrored). It is
 * not taken back when the turn ends with the queue still full: the send that
 * follows serves it when it begins, and a release racing that send would let
 * the next agent turn start first.
 */

export const PERSON_WAITING_BEAT_MS = 2_000;

/** This window's key: the backend keeps one place per window and chat. */
const WINDOW_KEY = randomUuid().replace(/-/g, '').slice(0, 24);

/** Backends without the route (404): asked once, then left alone. */
const unsupported = new Set<string>();

type BeaconNode = Pick<ChatNodeState, 'nodeId' | 'status' | 'pendingQueued' | 'queueErrored'>;

/** A person's messages wait in this node's composer queue for its running turn to end. */
export function personIsWaiting(node: BeaconNode): boolean {
  return node.status === 'streaming' && (node.pendingQueued?.length ?? 0) > 0 && !node.queueErrored;
}

/**
 * The queue left unsent: paused, or emptied while the turn still runs (the
 * person removed it). Emptied once the turn ended, it was sent: whether the
 * status and the drain land in one commit or two, that is no release.
 */
function queueLeftUnsent(node: BeaconNode): boolean {
  return !!node.queueErrored || (node.status === 'streaming' && (node.pendingQueued?.length ?? 0) === 0);
}

function send(nodeId: string, waiting: boolean): void {
  if (unsupported.has(nodeId)) return;
  void notePersonWaiting(nodeId, WINDOW_KEY, waiting)
    .then((res) => { if (res.status === 404) unsupported.add(nodeId); })
    .catch(() => {});
}

export function usePersonWaitingBeacon(nodes: Readonly<Record<string, BeaconNode>>): void {
  // Chunks re-render the store many times a second: only the set of waiting nodes drives the effect.
  const waitingKey = useMemo(
    () => Object.values(nodes).filter(personIsWaiting).map((node) => node.nodeId).sort().join('\n'),
    [nodes],
  );
  const nodesRef = useRef(nodes);
  nodesRef.current = nodes;
  useEffect(() => {
    const ids = waitingKey ? waitingKey.split('\n') : [];
    if (ids.length === 0) return undefined;
    const beat = () => { for (const id of ids) send(id, true); };
    beat();
    const timer = setInterval(beat, PERSON_WAITING_BEAT_MS);
    return () => {
      clearInterval(timer);
      // Read as the set changes: only a queue that left unsent gives its place back.
      for (const id of ids) {
        const node = nodesRef.current[id];
        if (!node || personIsWaiting(node)) continue;
        if (queueLeftUnsent(node)) send(id, false);
      }
    };
  }, [waitingKey]);
}
