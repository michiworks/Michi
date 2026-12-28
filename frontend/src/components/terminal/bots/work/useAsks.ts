import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { needsYou, taskMap, topTask, type BotsSnapshot, type DecisionDto } from 'michi-shared';
import { toast } from 'sonner';
import { usePhoneLayout } from '../../../../hooks/usePhoneLayout';
import { prefersReducedMotion } from '../../../../hooks/useReducedMotion';
import { frameDeadline } from '../../../../lib/frameDeadline';
import { openDecisionPage, subscribeDecisionOpened } from '../../../../state/bots/botDestination';
import { dispatchBotRoute, useBotRoute } from '../../../../state/bots/botRoute';
import { useWorkStatus } from '../../../../state/bots/workHooks';
import { useNodesSelector, useOptionalChatNodeReader } from '../../../../state/chatStore';
import { requestMessageJump } from '../../../../state/sourceNav/sourceNav';
import { useUnsent } from '../../../../state/unsent';
import { focusPaneComposer } from '../../paneFocus';
import type { BotMessage } from './BotComposer';
import { cardsIn, questionsHere, type CardPlace, type QuestionHere } from './questionsHere';
import { answerQuestion, taskDraftKey, useHoldsWords, useSaying, type SaidHere } from './taskTalk';
import type { DecisionAnswer } from './taskStepsView';
import { useWorkSnapshot } from './useWorkSnapshot';

/** The questions of a Bot's conversation, answered in the cards of their tasks. */
export interface Asks {
  /** What the cards draw from: a question whose answer is on its way stays as it was until the answer is taken. */
  snapshot: BotsSnapshot;
  /** Those that wait and have a card here, in the order of Needs you. */
  here: readonly QuestionHere[];
  open: QuestionHere | null;
  /** A task can have several cards; the question is open in this one. */
  openCardId: string | null;
  heard: readonly SaidHere[];
  /** Around the pane. */
  root: RefObject<HTMLDivElement | null>;
  toggle: (decisionId: string, cardId: string) => void;
  /** Opens a question, and brings it into view. */
  show: (decisionId: string) => void;
  answer: (decisionId: string, given: DecisionAnswer) => Promise<void>;
  say: (message: BotMessage) => Promise<boolean>;
  /** A question's composer is about to go: the keyboard may have to go on from the next one. */
  leaveComposer: () => void;
}

export const AsksContext = createContext<Asks | null>(null);

export function useAsksHere(): Asks {
  const asks = useContext(AsksContext);
  if (!asks) throw new Error('A task’s card is drawn in the talk with its Bot');
  return asks;
}

export const transcriptIn = (root: HTMLElement | null) => root?.querySelector<HTMLElement>('.terminal-pane__transcript') ?? null;

/** What of a scroller is not covered: the composer and the top fade are its scroll-padding (TPane). */
export function shownBand(scroller: HTMLElement): { top: number; bottom: number } {
  const style = getComputedStyle(scroller);
  const top = scroller.getBoundingClientRect().top;
  return { top: top + (parseFloat(style.scrollPaddingTop) || 0), bottom: top + scroller.clientHeight - (parseFloat(style.scrollPaddingBottom) || 0) };
}

export const questionRows = (root: HTMLElement | null) => [...root?.querySelectorAll<HTMLElement>('[data-question]') ?? []];

/** The row of a question: the open one, else the latest. */
function rowOf(root: HTMLElement | null, decisionId: string): HTMLElement | undefined {
  const rows = questionRows(root).filter((row) => row.dataset.question === decisionId);
  return rows.find((row) => row.dataset.open !== undefined) ?? rows.at(-1);
}

/** Scrolls no further than it takes to show all of the row, or its top when it is taller than the view. */
function bring(scroller: HTMLElement, row: HTMLElement): void {
  // The pane's restore and its tail-following stand down, as for a link inside a message (TPane).
  scroller.dispatchEvent(new Event('michi:markdown-jump'));
  const view = shownBand(scroller);
  const box = row.getBoundingClientRect();
  const by = box.bottom > view.bottom ? Math.min(box.bottom - view.bottom, box.top - view.top) : Math.min(0, box.top - view.top);
  if (Math.abs(by) < 1) return;
  const near = Math.abs(by) < scroller.clientHeight * 2;
  scroller.scrollBy({ top: by, behavior: near && !prefersReducedMotion() ? 'smooth' : 'instant' });
}

/** How long an earlier reply may take to be read and drawn. */
const FIND_MS = 10_000;
/** A jump holds its message for a few frames; the row is brought in after that. */
const STABLE_FRAMES = 6;

const isTextField = (element: Element | null) =>
  !!element?.matches('textarea, [contenteditable="true"], input:not([type="radio"], [type="checkbox"])');
/** Nowhere, or on the line over the composer, which goes as the question comes. */
const focusIsNowhere = () => !document.activeElement || document.activeElement === document.body || document.activeElement.matches('.ask-line');
const tell = (reason: string | null) => { if (reason) toast.error(reason); };

export function useAsks(nodeId: string): Asks {
  const root = useRef<HTMLDivElement>(null);
  const stored = useWorkSnapshot();
  const ready = useWorkStatus(nodeId) === 'ready';
  const { decisionId, side } = useBotRoute();
  const phone = usePhoneLayout();
  const readNode = useOptionalChatNodeReader();

  // The store shows an answer at once (workOptimistic.ts). Here its question stays until it is taken, to say so when it was not.
  const [held, setHeld] = useState<DecisionDto | null>(null);
  const snapshot = useMemo(() => (held ? { ...stored, decisions: stored.decisions.map((one) => (one.id === held.id ? held : one)) } : stored), [stored, held]);

  // As text, so a streamed word renders nothing here.
  const drawn = useNodesSelector((nodes) => {
    const messages = nodes[nodeId]?.messages ?? [];
    return JSON.stringify([messages.map((message) => message.id), cardsIn(messages, nodeId)]);
  });
  const isRead = useNodesSelector((nodes) => !!nodes[nodeId] && nodes[nodeId].messagesLoaded !== false);
  /** Those whose earlier reply turned out to have no card. */
  const [lost, setLost] = useState<ReadonlySet<string>>(new Set());
  const here = useMemo(() => {
    const [ids, cards] = JSON.parse(drawn) as [string[], CardPlace[]];
    const read = new Set(ids);
    return questionsHere(snapshot, nodeId, cards, (id) => read.has(id)).filter((one) => one.cardId !== null || !lost.has(one.decision.id));
  }, [snapshot, nodeId, drawn, lost]);

  const open = here.find((one) => one.decision.id === decisionId) ?? null;
  const openId = open?.decision.id ?? null;
  const [at, setAt] = useState<{ decisionId: string; cardId: string } | null>(null);
  const openCardId = at && at.decisionId === openId ? at.cardId : open?.cardId ?? null;
  // It stays in the card it was opened in when a later reply draws another.
  if (openId && openCardId && at?.decisionId !== openId) setAt({ decisionId: openId, cardId: openCardId });

  const { heard, say: sayTo } = useSaying(tell);
  /** Answered from here: only then does the next one open by itself. */
  const mine = useRef(new Set<string>());
  /** Where the keyboard was when a question went: it goes on from the same kind of place. */
  const came = useRef<'row' | 'line' | 'composer' | null>(null);

  const asked = decisionId ? stored.decisions.find((one) => one.id === decisionId) : undefined;
  const topId = asked?.taskId ? topTask(taskMap(stored.tasks), asked.taskId)?.id : undefined;
  const wordsForTask = useHoldsWords(topId && taskDraftKey(topId));
  const [filesForBot] = useUnsent<readonly unknown[]>(nodeId, 'attachments', () => []);

  const latest = useRef({ here, wordsForTask, tasks: stored.tasks });
  useLayoutEffect(() => { latest.current = { here, wordsForTask, tasks: stored.tasks }; });

  // ---------------------------------------------------------------- into view

  /** The keyboard goes on from the question now open, or from the step of the one that went. */
  const refocus = useCallback((decision: Pick<DecisionDto, 'id' | 'taskId'>, isOpen: boolean) => {
    const by = came.current;
    came.current = null;
    if (!by || !focusIsNowhere()) return;
    if (by === 'composer') { focusPaneComposer(transcriptIn(root.current)); return; }
    if (isOpen) { rowOf(root.current, decision.id)?.querySelector<HTMLElement>('.decision-card')?.focus({ preventScroll: true }); return; }
    const steps = [...root.current?.querySelectorAll<HTMLElement>('[data-step]') ?? []];
    const tasks = taskMap(latest.current.tasks);
    // A card that does not show the step shows one it is inside, or its own head.
    for (let id = decision.taskId; id; id = tasks.get(id)?.parentId ?? null) {
      const step = steps.findLast((one) => one.dataset.step === id);
      if (step) { step.focus({ preventScroll: true }); return; }
    }
  }, []);

  const frame = useRef(0);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);
  const reveal = useCallback((id: string) => {
    cancelAnimationFrame(frame.current);
    const arrive = (into: HTMLElement, row: HTMLElement) => { bring(into, row); refocus({ id, taskId: null }, true); };
    const drawnRow = rowOf(root.current, id);
    const scroller = transcriptIn(root.current);
    if (drawnRow && scroller) { arrive(scroller, drawnRow); return; }
    const found = latest.current.here.find((one) => one.decision.id === id);
    if (!found) return;
    // The way to any message: it reads the older ones first and draws what is not drawn yet.
    requestMessageJump(nodeId, found.messageId);
    const inTime = frameDeadline(FIND_MS);
    let top = Number.NaN;
    let still = 0;
    const look = () => {
      const row = rowOf(root.current, id);
      const into = transcriptIn(root.current);
      if (row && into) {
        const next = row.getBoundingClientRect().top;
        still = Math.abs(next - top) < 1 ? still + 1 : 0;
        top = next;
        if (still >= STABLE_FRAMES || !inTime()) { arrive(into, row); return; }
      } else if (!inTime()) {
        setLost((was) => new Set([...was, id]));
        openDecisionPage(found.decision);
        return;
      }
      frame.current = requestAnimationFrame(look);
    };
    frame.current = requestAnimationFrame(look);
  }, [nodeId, refocus]);

  useEffect(() => { if (openId) reveal(openId); }, [openId, openCardId, reveal]);
  // Words just sent are listed under the question, which may be under the composer.
  useEffect(() => { if (openId && heard.at(-1)?.decisionId === openId) reveal(openId); }, [heard, openId, reveal]);
  // Pressed in Needs you while it is open already.
  useEffect(() => subscribeDecisionOpened((id) => { if (id === openId) reveal(id); }), [openId, reveal]);

  // ---------------------------------------------------------------- it goes

  const waits = useMemo(() => new Set(needsYou(snapshot).map((one) => one.id)), [snapshot]);
  const onSide = side.some((page) => 'decisionId' in page && page.decisionId === decisionId);
  const isHere = open !== null;
  useEffect(() => {
    // Its reply is read and draws no card.
    if (decisionId && ready && isRead && asked?.taskId && !isHere && !onSide && waits.has(decisionId)) openDecisionPage(asked);
  // Once for each question that is opened: a card that goes later moves nobody.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [decisionId, ready, isRead]);

  // Before the paint, so the composer does not show another name for a frame.
  useLayoutEffect(() => {
    if (!decisionId || !ready || onSide || waits.has(decisionId)) return;
    const field = document.activeElement;
    const elsewhere = isTextField(field) && !(root.current?.contains(field) && field?.closest('.bot-composer'));
    const words = wordsForTask || filesForBot.length > 0 || !!readNode?.(nodeId)?.composerDraft?.value.trim();
    const answeredHere = mine.current.delete(decisionId) && asked?.status === 'answered';
    const next = answeredHere && !elsewhere && !words ? here[0] : undefined;
    dispatchBotRoute({ type: 'ask', decisionId: next?.decision.id ?? null });
    if (!next && asked) refocus(asked, false);
  }, [decisionId, ready, onSide, waits, asked, here, wordsForTask, filesForBot, readNode, nodeId, refocus]);

  // ---------------------------------------------------------------- what a person does

  const toggle = useCallback((id: string, cardId: string) => {
    if (id === openId && cardId === openCardId) { dispatchBotRoute({ type: 'ask', decisionId: null }); return; }
    setAt({ decisionId: id, cardId });
    dispatchBotRoute({ type: 'ask', decisionId: id });
  }, [openId, openCardId]);

  const show = useCallback((id: string) => {
    came.current = 'line';
    if (id !== openId) { dispatchBotRoute({ type: 'ask', decisionId: id }); return; }
    reveal(id);
  }, [openId, reveal]);

  const answer = useCallback(async (id: string, given: DecisionAnswer) => {
    if (rowOf(root.current, id)?.contains(document.activeElement)) came.current = 'row';
    setHeld(latest.current.here.find((one) => one.decision.id === id)?.decision ?? null);
    try {
      await answerQuestion(id, given);
      mine.current.add(id);
    } catch (error) {
      came.current = null;
      throw error;
    } finally {
      setHeld(null);
    }
  }, []);

  const say = useCallback(async (message: BotMessage) => {
    if (!open?.decision.taskId) return false;
    const { id, taskId } = open.decision;
    // Its Bot decides whether the words answer it, which can come before this returns.
    mine.current.add(id);
    const taken = await sayTo(taskId, message, id);
    if (!taken) mine.current.delete(id);
    return taken;
  }, [open, sayTo]);

  const leaveComposer = useCallback(() => {
    const field = document.activeElement;
    // The rest of a sentence for the question must not land in the Bot's composer.
    if (!phone && !latest.current.wordsForTask && root.current?.contains(field) && field?.closest('.bot-composer')) came.current = 'composer';
  }, [phone]);

  return useMemo(() => ({ snapshot, here, open, openCardId, heard, root, toggle, show, answer, say, leaveComposer }),
    [snapshot, here, open, openCardId, heard, toggle, show, answer, say, leaveComposer]);
}
