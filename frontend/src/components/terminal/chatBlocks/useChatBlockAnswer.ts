import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState } from 'react';
import { blockSubmissionSignature, type BlockAnswerSource, type BlockSubmission } from 'michi-shared';
import type { BlockSubmissions } from '../../../state/pages/useBlockSubmissions';
import { requestMessageJump } from '../../../state/sourceNav/sourceNav';
import { answeredInChat, type ReplyFollowUps } from './chatBlockFollowUps';

/**
 * Where a chat card is (ChatBlockCard): waiting for an answer; a preview in a
 * thread that cannot answer; `pending` while its stored answers load for a
 * reply a message followed; answered (`submitted`), `skipped`, or answered
 * by a message in the chat (`answered-in-chat`); or stored but never sent
 * (`send-failed`).
 */
export type ChatCardPhase = 'waiting' | 'preview' | 'pending' | 'submitted' | 'skipped' | 'answered-in-chat' | 'send-failed';

/**
 * Sends `text` in the person's name as the answer to `answer`'s block, through
 * the pane's own send: true when the thread took it. The thread may still
 * refuse it before it reaches the conversation (another send to it still
 * preparing, a command running, history that would not load, a Stop while it
 * waited): `onRejected` then runs, at once or later, and the composer is left
 * as it was. With `sendAfter`, the message goes only once it settles true
 * (the answer stored); false ends the send without `onRejected`.
 */
export type ChatBlockSend = (text: string, answer?: BlockAnswerSource, onRejected?: () => void, sendAfter?: Promise<boolean>) => boolean;

/** A skip is stored as a submission with no value that sent nothing, so a reload shows it skipped too. */
export const SKIPPED_VALUE = null;
export const isSkippedSubmission = (submission: BlockSubmission): boolean => submission.value === null && submission.text === '';

/**
 * How long a stored answer that no message shows yet still counts as on its
 * way: another window may have stored it and be sending it now.
 */
export const SEND_GRACE_MS = 60_000;

/** What the card holds in this window only. */
export interface CardLocal {
  busy: 'submit' | 'skip' | null;
  /** Sent from this window: what, and when; a receipt where the host keeps no submissions. */
  sent: { value: unknown; at: number } | null;
  /** Stored, but the thread would not take the message, or refused it after taking it. */
  unsent: boolean;
  /** Skipped where the host keeps no submissions. */
  skipped: boolean;
  /** Storing failed (nothing sent), skipping failed, or an unstored send was refused. */
  error: 'save' | 'skip' | 'send' | null;
}

const IDLE: CardLocal = { busy: null, sent: null, unsent: false, skipped: false, error: null };

/** What became of storing an answer: stored, nowhere to store it, or refused (another window's came first, or the write failed). */
type Kept = 'stored' | 'unrecorded' | 'refused';

/** What an answer names (ChatMessage.blockAnswer): the reply, the block and its title. */
const answerSource = (messageId: string | undefined, blockId: string | null, title: string): BlockAnswerSource | undefined =>
  messageId && blockId ? { messageId, blockId, title: title.trim() } : undefined;

export interface CardPhaseInput {
  stored: BlockSubmission | undefined;
  local: CardLocal;
  /** The thread takes answers now. */
  canSend: boolean;
  /** The reply's stored answers are still loading. */
  loading: boolean;
  /** What followed the reply; undefined when the host does not say. */
  reply: ReplyFollowUps | undefined;
  blockId: string | null;
  streaming: boolean;
  now: number;
}

/**
 * The phase, from what is stored, what this window did and what followed the
 * reply. Any stored submission answers the card, a skip included; without
 * one, a message the person wrote after the reply does (the owner's rule,
 * 2026-11-16; one Michi sent does not, chatBlockFollowUps.ts), as the
 * backend's Waiting on you reads it (pages/chatBlockWait.ts). A stored answer no message carried
 * counts as answered there too, as the backend cannot tell it from one on its
 * way: this card, which stored it, is the one place its failed send shows
 * (`send-failed`, with Send again).
 */
export function chatCardPhase({ stored, local, canSend, loading, reply, blockId, streaming, now }: CardPhaseInput): ChatCardPhase {
  if (stored) {
    if (isSkippedSubmission(stored)) return 'skipped';
    if (local.sent) return 'submitted';
    // Send again only where the thread still takes answers.
    if (local.unsent) return canSend ? 'send-failed' : 'submitted';
    if (local.busy === 'submit') return 'waiting';
    // A stored answer no message shows (a queued one lost to a reload): offer to send it, once the thread is idle.
    const delivered = !reply || reply.usersAfter > 0 || (!!blockId && reply.queued.has(blockId)) || streaming
      || now - stored.submittedAt < SEND_GRACE_MS;
    return canSend && !delivered ? 'send-failed' : 'submitted';
  }
  if (local.skipped) return 'skipped';
  if (local.busy) return 'waiting';
  if (local.sent) return 'submitted';
  if (answeredInChat(reply)) return loading ? 'pending' : 'answered-in-chat';
  return canSend ? 'waiting' : 'preview';
}

/**
 * When the card is to be read again because SEND_GRACE_MS runs out: only
 * while that grace alone keeps a stored answer from Send again. Null
 * otherwise, as nothing would change with time.
 */
export function sendGraceEnd(input: CardPhaseInput): number | null {
  if (!input.stored) return null;
  const end = input.stored.submittedAt + SEND_GRACE_MS;
  if (input.now >= end) return null;
  return chatCardPhase(input) === 'submitted' && chatCardPhase({ ...input, now: end }) === 'send-failed' ? end : null;
}

export interface ChatBlockAnswerInput {
  /** The block as its submission signature reads it (the same reading the page renderers stored under). */
  block: { id?: unknown; type?: unknown; [key: string]: unknown };
  /** The reply the block is in. */
  messageId?: string;
  /** The thread the reply is in: where an answer written in the chat is found. */
  nodeId?: string;
  send?: ChatBlockSend;
  /** The reply's stored submissions; null where the host keeps none. */
  submissions: BlockSubmissions | null;
  reply?: ReplyFollowUps;
  streaming?: boolean;
}

/** What a card's host gives it: everything the answer needs but the block. */
export type ChatCardHost = Omit<ChatBlockAnswerInput, 'block'>;

export interface ChatBlockAnswer {
  phase: ChatCardPhase;
  loading: boolean;
  busy: CardLocal['busy'];
  error: CardLocal['error'];
  /**
   * This window's own send of the stored answer just failed, as opposed to a
   * send-failed read from what is stored after a reload: only that is
   * announced at once (ST-17).
   */
  failedHere: boolean;
  /** The answer a receipt shows: the stored one, else what this window sent unstored. */
  answer: { value: unknown; at: number } | null;
  /** Answered by a message in the chat: scrolls to it; null while it is not known (or the thread is not). */
  showChatAnswer: (() => void) | null;
  /** Stores `value`, then sends `text` in the person's name as the answer to this block, titled `title`. */
  submit: (value: unknown, text: string, title: string) => void;
  /** Stores a skip and sends nothing. */
  skip: () => void;
  /** Sends the stored answer's text again, storing nothing (send-failed). */
  resend: (title: string) => void;
  /** The card's root: focus moves there once the person's own answer settles. */
  rootRef: React.RefObject<HTMLDivElement | null>;
  /** Send again, which takes focus when the send it replaces fails. */
  resendRef: React.RefObject<HTMLButtonElement | null>;
}

/**
 * Answering one chat card: what it stores and sends, and where it is. A
 * submission is stored first (first write wins, so another window's answer
 * comes back instead and nothing is sent), then sent through the pane's send;
 * a skip is stored and sends nothing.
 */
export function useChatBlockAnswer({ block, messageId, nodeId, send, submissions, reply, streaming = false }: ChatBlockAnswerInput): ChatBlockAnswer {
  const blockId = typeof block.id === 'string' && block.id ? block.id : null;
  const signature = blockSubmissionSignature(block);
  const recordable = !!submissions && !!blockId && !submissions.unavailable;
  // This content's submission, else the block's latest under another signature: any stored answer or skip answers it.
  const stored = blockId && submissions ? submissions.find(blockId, signature) ?? submissions.byBlock.get(blockId) : undefined;
  const [local, setLocal] = useState<CardLocal>(IDLE);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const resendRef = useRef<HTMLButtonElement | null>(null);
  const focusNext = useRef<'root' | 'resend' | null>(null);
  const busy = useRef(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  // The latest send and store: the thread may stop taking answers while one is stored.
  const latest = useRef({ send, submissions, blockId, signature, recordable, messageId, stored });
  latest.current = { send, submissions, blockId, signature, recordable, messageId, stored };
  // Nothing to update once the card is gone: drawn again, it reads what is stored and what followed its reply.
  const update = useCallback((next: (was: CardLocal) => CardLocal) => { if (mounted.current) setLocal(next); }, []);

  /**
   * Sends `text` as this block's answer through the pane: true when it went.
   * The pane's send is its thread's and outlives the card, so an answer
   * stored after the card closed (a switch of thread or tree while it was
   * stored) still goes. `kept` is what became of storing it; while it is
   * still being stored, the message goes once that is not `refused`. A
   * refusal that comes once the send was taken turns the card back, once
   * the store has settled: a stored answer to Send again, an unstored one
   * to its controls, saying so; a refused store already says why.
   */
  const deliver = useCallback((text: string, title: string, kept: Kept | Promise<Kept>): boolean => {
    const { send: sendNow, messageId: id, blockId: bid } = latest.current;
    if (!sendNow) return false;
    let taken = false;
    let refusedAtOnce = false;
    const turnBack = (outcome: Kept) => {
      if (outcome === 'refused') return;
      if (outcome === 'stored') {
        focusNext.current = 'resend';
        update((l) => ({ ...l, sent: null, unsent: true }));
      } else {
        focusNext.current = null;
        update((l) => ({ ...l, sent: null, error: 'send' }));
      }
    };
    const refused = () => {
      if (!taken) { refusedAtOnce = true; return; }
      if (typeof kept === 'string') turnBack(kept);
      else void kept.then(turnBack);
    };
    const source = answerSource(id, bid, title);
    const accepted = typeof kept === 'string' ? sendNow(text, source, refused)
      : sendNow(text, source, refused, kept.then((outcome) => outcome !== 'refused'));
    taken = true;
    return accepted && !refusedAtOnce;
  }, [update]);

  const submit = useCallback(async (value: unknown, text: string, title: string) => {
    const now = latest.current;
    if (busy.current || !now.send || !text.trim()) return;
    busy.current = true;
    focusNext.current = 'root';
    setLocal((l) => ({ ...l, busy: 'submit', error: null }));
    // Stored first, as first write wins: another window's answer comes back instead and nothing goes out.
    // The send starts with the store and waits for it, so its thread makes the session ready meanwhile.
    const storing: Kept | Promise<Kept> = now.recordable
      ? now.submissions!.submit(now.blockId!, now.signature, value, text).then((saved) => (saved ? 'stored' : 'refused'), () => 'refused')
      : 'unrecorded';
    const accepted = deliver(text, title, storing);
    const kept = typeof storing === 'string' ? storing : await storing;
    busy.current = false;
    // Refused: another window answered first (its answer now shows, and takes the focus) or the write failed; nothing goes out.
    if (kept === 'refused') { update((l) => ({ ...l, busy: null, error: 'save' })); return; }
    if (accepted) { update((l) => ({ ...l, busy: null, sent: { value, at: Date.now() }, unsent: false })); return; }
    if (kept === 'stored') { focusNext.current = 'resend'; update((l) => ({ ...l, busy: null, unsent: true })); return; }
    focusNext.current = null;
    update((l) => ({ ...l, busy: null, error: 'send' }));
  }, [deliver, update]);

  const skip = useCallback(async () => {
    const now = latest.current;
    if (busy.current) return;
    focusNext.current = 'root';
    if (!now.recordable) { setLocal((l) => ({ ...l, skipped: true, error: null })); return; }
    busy.current = true;
    setLocal((l) => ({ ...l, busy: 'skip', error: null }));
    let saved: BlockSubmission | null = null;
    try { saved = await now.submissions!.submit(now.blockId!, now.signature, SKIPPED_VALUE, ''); } catch { saved = null; }
    busy.current = false;
    update((l) => ({ ...l, busy: null, error: saved ? null : 'skip' }));
  }, [update]);

  const resend = useCallback((title: string) => {
    const was = latest.current.stored;
    if (!was || busy.current) return;
    if (deliver(was.text, title, 'stored')) {
      focusNext.current = 'root';
      setLocal((l) => ({ ...l, sent: { value: was.value, at: was.submittedAt }, unsent: false }));
    } else {
      setLocal((l) => ({ ...l, unsent: true }));
    }
  }, [deliver]);

  const [checks, checkAgain] = useReducer((n: number) => n + 1, 0);
  const phaseInput: CardPhaseInput = {
    stored, local, canSend: !!send, loading: !!submissions && !!blockId && !submissions.ready && !submissions.unavailable,
    reply, blockId, streaming, now: Date.now(),
  };
  const phase = chatCardPhase(phaseInput);
  // In an idle thread nothing else changes when the grace runs out, so the card looks again then;
  // a timer that fires early finds the grace still on and waits out the rest.
  const graceEnd = sendGraceEnd(phaseInput);
  useEffect(() => {
    if (graceEnd === null) return;
    const timer = setTimeout(checkAgain, Math.max(0, graceEnd - Date.now()));
    return () => clearTimeout(timer);
  }, [graceEnd, checks]);

  // The person's own answer moved the card on: focus follows to what replaced the control they pressed,
  // unless they went elsewhere while it was saved (ST-10).
  useLayoutEffect(() => {
    const target = focusNext.current;
    if (!target) return;
    const root = rootRef.current;
    const settled = target === 'resend' ? phase === 'send-failed' : phase === 'submitted' || phase === 'skipped';
    if (!settled || !root) return;
    focusNext.current = null;
    const active = document.activeElement;
    if (active && active !== document.body && !root.contains(active)) return;
    (target === 'resend' ? resendRef.current ?? root : root).focus({ preventScroll: true });
  }, [phase]);

  const chatMessageId = reply?.firstAfterId;
  return {
    phase,
    loading: phaseInput.loading,
    showChatAnswer: nodeId && chatMessageId ? () => requestMessageJump(nodeId, chatMessageId) : null,
    busy: local.busy,
    error: stored ? null : local.error,
    failedHere: phase === 'send-failed' && local.unsent,
    answer: stored ? { value: stored.value, at: stored.submittedAt } : local.sent,
    submit: (value, text, title) => { void submit(value, text, title); },
    skip: () => { void skip(); },
    resend,
    rootRef,
    resendRef,
  };
}
