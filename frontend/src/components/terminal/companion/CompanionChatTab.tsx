import { rememberChoiceUndo } from '../../../state/companion/companionChoiceUndo';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { LOCAL_BACKEND_CONNECTION_ID } from '../../../config/backendIdentity';
import { toast } from 'sonner';
import { companionPostRunId, type CompanionCardDto, type CompanionPostMetadata } from 'michi-shared';
import TPane from '../TPane';
import { RevealOnShow } from '../agentBlockMotion';
import { CloseIcon, LockIcon, WarningIcon } from '../icons';
import { ReceiptLedger, ReceiptRow } from '../ReceiptLedger';
import type { RevealRow } from '../agentBlockMotion';
import { Button } from '../../ui/controls';
import { AssistantLinkChip, AssistantLinkScope } from '../assistant/AssistantLinks';
import { MarkdownLinkRendererContext, type MarkdownLinkRenderer } from '../../markdownLinkRenderer';
import {
  chatLabel,
  useChatActions,
  useChatNodeReader,
  useChatPanes,
  useChatProjects,
  useOptionalChatProjects,
  useStructuralSelector,
} from '../../../state/chatStore';
import type { ChatMessage, ChatNodeState, ComposerDraft, NarrationOption } from '../../../state/chatTypes';
import type { PageId } from '../../../state/commands';
import { MetaChatDecorationsContext, type MetaChatDecorations } from '../../../state/metaChat/metaChatDecorations';
import { metaAgentToolLine } from '../../../state/metaChat/toolLines';
import { getSpacesHomeIds, knownSpacesPages } from '../../../state/metaChat/spacesPages';
import { SPACES_SUGGESTIONS, visibleSuggestions, type MetaChatSuggestion } from '../../../state/metaChat/suggestions';
import type { AssistantInfo } from '../../../services/api/assistant';
import { viewPageId } from '../../../state/metaChat/turnContext';
import { parseAssistantLink, type AssistantLink } from '../../../state/assistant/assistantLinks';
import { useAssistantNode } from '../../../state/assistant/useAssistantNode';
import {
  addAssistantAttachments,
  dismissAssistantPage,
  injectedAssistantDraftIsStale,
  isUntouchedInjectedDraft,
  noteAssistantDraftInjected,
  pendingAssistantPage,
  requestAssistantSend,
  setAssistantPage,
  takeInjectedAssistantDraft,
  useAssistantComposer,
} from '../../../state/assistant/assistantComposer';
import { assistantPageCaption, assistantPageKey, type AssistantPageView } from '../../../state/assistant/assistantContext';
import {
  CompanionApiError,
  applyCompanionCard,
  dismissCompanionCard,
  undoCompanionRun,
  type CompanionSnapshot,
} from '../../../services/api/companion';
import {
  companionAssistantSource,
  getCompanionState,
  loadCompanionAssistant,
  scheduleCompanionRefresh,
  updateCompanionSnapshot,
  useCompanion,
  useCompanionAssistant,
} from '../../../state/companion/companionStore';
import {
  dropCompanionRequests,
  getCompanionPanelState,
  openCompanionSource,
  setCompanionTarget,
  subscribeCompanionPanel,
  takeCompanionFocusMessage,
  takeCompanionRequests,
  useCompanionPanel,
} from '../../../state/companion/companionPanel';
import { useCompanionName } from '../../../state/companion/companionName';
import { TURN_TAINT_LINE, type TurnTaintNote } from '../../../state/companion/turnTaintNote';
import { noteCompanionComposing } from '../../../state/companion/companionPresence';
import { useCompanionSpacesScreen } from '../../../state/companion/companionScreen';
import { noteCompanionPostReply } from '../../../state/companion/companionReply';
import { companionReadsConnection } from '../../../state/metaAgent/remoteSpaces';
import { backendConnectionIdForWorkspace } from '../../../config/backendConnections';
import { fetchWindowConversation } from '../../../state/metaChat/firstRunWindow';
import { openConversationFromSpaces } from '../../../state/sourceNav/sourceNav';
import { MetaChatCards, type MetaChatCardsContext } from '../spaces/metaChat/MetaChatCards';
import { MetaChatSuggestions } from '../spaces/metaChat/MetaChatSuggestions';
import { useLayoutRules } from '../spaces/layoutRules/useLayoutRules';
import {
  companionCardPreview,
  companionHiddenCharacterCount,
  companionHiddenCharacters,
  type CompanionCardContext,
  type CompanionCardPart,
} from '../../../state/companion/companionCards';
import { CompanionVisibleText } from './CompanionVisibleText';
import { CompanionGetStartedSlot } from './CompanionGetStarted';
import { companionItemUrls, companionLinkVerdict } from '../../../state/companion/companionLinks';
import { companionToolLine, companionWorkLine, type CompanionToolLineNames } from '../../../state/companion/companionToolLines';

function errorText(error: unknown): string {
  return error instanceof Error && error.message ? error.message : 'unknown error';
}

/**
 * Links in the agent's posts (DESIGN R2.1): `michi://` as chips, the work
 * sites it watches and its items' own targets as links, anything else (a
 * link out of an email preview, a worker reply) as plain text. Nothing in it
 * loads on its own: an image (Markdown, raw HTML, a picture, video or frame)
 * shows as its alt text, so a reply cannot make the window fetch an address
 * it names (answers, thoughts and streaming blocks alike).
 */
export function companionLinkRenderer(itemUrls: ReadonlySet<string>, name: string): MarkdownLinkRenderer {
  return {
    protocols: ['michi'],
    matches: (href) => href.trim() !== '',
    render: (href, children) => {
      const verdict = companionLinkVerdict(href, itemUrls);
      if (verdict.kind === 'michi') return <MichiLink link={verdict.link}>{children}</MichiLink>;
      if (verdict.kind === 'web') return <a href={verdict.url} target="_blank" rel="noopener noreferrer">{children}</a>;
      return <span className="companion-link-text" title={`Not one of the sites ${name} watches`}>{children}</span>;
    },
    remoteMedia: false,
  };
}

function upsertCard(cards: readonly CompanionCardDto[], next: CompanionCardDto): CompanionCardDto[] {
  return cards.map((card) => (card.id === next.id ? next : card));
}

function CardPart({ part }: { part: CompanionCardPart }) {
  switch (part.kind) {
    case 'lead':
      return <p className="companion-card__lead"><CompanionVisibleText text={part.text} /></p>;
    case 'note':
      return <p className="companion-card__note"><CompanionVisibleText text={part.text} /></p>;
    case 'text':
      return (
        <div className="companion-card__block">
          {part.label && <div className="companion-card__label">{part.label}</div>}
          <div className="companion-card__text"><CompanionVisibleText text={part.text} /></div>
        </div>
      );
    case 'fields':
      return (
        <dl className="companion-card__fields">
          {part.rows.map((row) => (
            <React.Fragment key={row.label}>
              <dt>{row.label}</dt>
              <dd><CompanionVisibleText text={row.value} /></dd>
            </React.Fragment>
          ))}
        </dl>
      );
    case 'diff':
      return (
        <div className="companion-card__diff">
          {part.lines.map((line, index) => (
            <div key={index} className="companion-card__diff-line" data-change={line.change}>
              <span className="companion-card__diff-mark" aria-hidden="true">{line.change === 'added' ? '+' : line.change === 'removed' ? '−' : ' '}</span>
              {line.change !== 'same' && <span className="sr-only">{line.change === 'added' ? 'Added: ' : 'Removed: '}</span>}
              <CompanionVisibleText text={line.text || ' '} />
            </div>
          ))}
        </div>
      );
  }
}

/**
 * One proposal: Michi's summary, then everything Apply will do from the card's
 * own payload (a conversation's whole first message, the rules before and
 * after, a reminder's time and item), then the Companion's reason, labelled
 * as its words. A change too long for its box enables Apply once the box was
 * scrolled to the end, so nothing is approved unseen.
 */
function ProposalCard({ card, context, speaker, busy, onDecide }: {
  card: CompanionCardDto;
  context: CompanionCardContext;
  speaker: string;
  busy: boolean;
  onDecide(card: CompanionCardDto, decision: 'apply' | 'dismiss'): void;
}) {
  const preview = useMemo(() => companionCardPreview(card, context), [card, context]);
  const hidden = useMemo(
    () => companionHiddenCharacterCount(preview) + companionHiddenCharacters(card.summary) + companionHiddenCharacters(card.reason ?? '') > 0,
    [card.reason, card.summary, preview],
  );
  const detailsRef = useRef<HTMLDivElement>(null);
  const [readAll, setReadAll] = useState(false);
  const check = useCallback(() => {
    const box = detailsRef.current;
    if (box && box.scrollHeight - box.scrollTop - box.clientHeight <= 4) setReadAll(true);
  }, []);
  useLayoutEffect(() => {
    check();
    const box = detailsRef.current;
    if (!box || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(check);
    observer.observe(box);
    return () => observer.disconnect();
  }, [check, preview]);
  return (
    <div className="companion-card" role="group" aria-label={card.summary}>
      <div className="companion-card__summary"><CompanionVisibleText text={card.summary} /></div>
      {hidden && (
        <p className="companion-card__warn">
          Some characters here don’t show on screen; they are marked ⟨hidden character⟩. Whatever reads this text still
          gets them, so dismiss it unless you know why they are there.
        </p>
      )}
      <div ref={detailsRef} className="companion-card__details" role="region" aria-label={`What ${preview.applyLabel} does`} tabIndex={0} onScroll={check}>
        {preview.parts.map((part, index) => <CardPart key={index} part={part} />)}
      </div>
      {card.reason && (
        <div className="companion-card__reason">
          <span className="companion-card__label">{speaker}’s reason:</span> <CompanionVisibleText text={card.reason} />
        </div>
      )}
      <div className="companion-card__actions">
        <Button size="sm" variant="primary" disabled={busy || !readAll} onClick={() => onDecide(card, 'apply')}>{preview.applyLabel}</Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => onDecide(card, 'dismiss')}>Dismiss</Button>
        {!readAll && <span className="companion-card__hint">Scroll to the end to enable {preview.applyLabel}</span>}
      </div>
    </div>
  );
}

/** The changes the Companion proposed, each with Apply and Dismiss (only the user's click changes anything). */
export function CardStrip({ cards, snapshot }: { cards: readonly CompanionCardDto[]; snapshot: CompanionSnapshot }) {
  const [busy, setBusy] = useState<string | null>(null);
  const projects = useOptionalChatProjects()?.projects;
  const { goals, items, rules, settings } = snapshot;
  const context = useMemo<CompanionCardContext>(() => ({
    goals, items, rules, settings,
    workspaceName: (id) => projects?.find((project) => project.id === id)?.name ?? null,
  }), [goals, items, projects, rules, settings]);
  const decide = async (card: CompanionCardDto, decision: 'apply' | 'dismiss') => {
    setBusy(card.id);
    try {
      const next = await (decision === 'apply' ? applyCompanionCard(card.id) : dismissCompanionCard(card.id));
      updateCompanionSnapshot((snapshot) => ({ ...snapshot, cards: upsertCard(snapshot.cards, next) }));
      if (next.remembered) rememberChoiceUndo(next.remembered);
      if (next.status === 'failed') toast.error(`Couldn’t apply it: ${next.error ?? 'the change no longer fits'}`);
    } catch (error) {
      if (error instanceof CompanionApiError && error.code === 'companion_busy') {
        // Refused for now (409 companion_busy, no card: a follow-up whose conversation is still working,
        // DESIGN-v2 §4). Not an error: the card stays pending as it is and can be sent again.
        toast(`Not sent yet: ${error.message}`);
      } else if (error instanceof CompanionApiError && error.card) {
        const card = error.card;
        updateCompanionSnapshot((snapshot) => ({ ...snapshot, cards: upsertCard(snapshot.cards, card) }));
        toast(error.code === 'card_expired' ? 'That suggestion expired' : `That suggestion was already ${card.status}`);
      } else {
        toast.error(`Couldn’t ${decision} it: ${errorText(error)}`);
      }
    } finally {
      setBusy(null);
      scheduleCompanionRefresh();
    }
  };
  return (
    <>
      {cards.map((card) => (
        <ProposalCard key={card.id} card={card} context={context} speaker={settings.displayName} busy={busy === card.id}
          onDecide={(target, decision) => { void decide(target, decision); }} />
      ))}
    </>
  );
}

/**
 * A `michi://` link in the panel: the area on screen may show a conversation
 * its own way (Pages: the source popover over the page, DESIGN-v2 §1.4); the
 * chip opens it otherwise.
 */
function MichiLink({ link, children }: { link: AssistantLink; children: React.ReactNode }) {
  return (
    <span
      className="companion-source-link"
      onClickCapture={(event) => {
        if (!openCompanionSource(link)) return;
        event.preventDefault();
        event.stopPropagation();
      }}
    >
      <AssistantLinkChip link={link}>{children}</AssistantLinkChip>
    </span>
  );
}

/**
 * Links in the agent's replies to the user (DESIGN-v2 §2.8): `michi://` as
 * chips, everything else as ordinary links; nothing loads on its own.
 */
const COMPANION_REPLY_LINKS: MarkdownLinkRenderer = {
  protocols: ['michi'],
  matches: (href) => parseAssistantLink(href) !== null,
  render: (href, children) => {
    const link = parseAssistantLink(href);
    return link ? <MichiLink link={link}>{children}</MichiLink> : children;
  },
  remoteMedia: false,
};

/** A check-in's post (DESIGN-v2 §3.3): live by its metadata, before that by its `cmp-post-` id. */
function companionPostOf(message: ChatMessage): CompanionPostMetadata | null {
  if (message.role !== 'assistant') return null;
  if (message.companionPost) return message.companionPost;
  const runId = companionPostRunId(message.id);
  return runId ? { runId, kind: 'heartbeat', changes: [] } : null;
}

/** The Pages upkeep's first-run narration, posted into the same conversation (`mna-` turns). */
const isNarration = (message: ChatMessage) => message.role === 'assistant' && message.id.startsWith('mna-');

type OpenOption = NonNullable<NarrationOption['open']>;
const NO_OPEN_OPTIONS: ReadonlyMap<string, OpenOption> = new Map();
const NO_SUGGESTIONS: readonly MetaChatSuggestion[] = [];

/**
 * The options of the first run's closing question that continue in another
 * conversation, by label (F1a-review #5). A reloaded message has them from its
 * stored metadata; a live post's frames carry only the chips' labels, so the
 * stored row is read once, when the narration that ends V is in.
 */
function useNarrationOpenOptions(info: AssistantInfo | null, busy: boolean): ReadonlyMap<string, OpenOption> {
  const nodeId = info?.nodeId ?? null;
  const workspaceId = info?.workspaceId;
  const treeId = info?.treeId;
  const last = useStructuralSelector(useCallback((nodes: Record<string, ChatNodeState>) => {
    const message = nodeId ? nodes[nodeId]?.messages.at(-1) : undefined;
    return message && isNarration(message) ? message : null;
  }, [nodeId]));
  const lastId = last?.id ?? null;
  const stored = last?.narrationOptions;
  const [fetched, setFetched] = useState<{ id: string; options: readonly NarrationOption[] } | null>(null);
  const askedFor = useRef<string | null>(null);
  useEffect(() => {
    if (!lastId || stored || busy || !nodeId || !workspaceId || !treeId || askedFor.current === lastId) return undefined;
    askedFor.current = lastId;
    const controller = new AbortController();
    fetchWindowConversation({ workspaceId, treeId, nodeId }, controller.signal).then((conversation) => {
      if (!controller.signal.aborted && conversation.messages.at(-1)?.id === lastId) setFetched({ id: lastId, options: conversation.options });
    }, () => { if (askedFor.current === lastId) askedFor.current = null; });
    return () => {
      controller.abort();
      if (askedFor.current === lastId) askedFor.current = null;
    };
  }, [lastId, stored, busy, nodeId, workspaceId, treeId]);
  return useMemo(() => {
    const options = stored ?? (fetched && fetched.id === lastId ? fetched.options : []);
    const open = options.filter((option): option is NarrationOption & { open: OpenOption } => !!option.open);
    return open.length ? new Map(open.map((option) => [option.label, option.open])) : NO_OPEN_OPTIONS;
  }, [stored, fetched, lastId]);
}

// 'brief' and 'catch_up' no longer run (2026-11-17); the posts they left still read.
const POST_LABELS: Partial<Record<CompanionPostMetadata['kind'], string>> = {
  heartbeat: 'check-in',
  wake: 'check-in',
  triage: 'email review',
  catch_up: 'check-in',
  brief: 'morning brief',
  worker_report: 'worker update',
};

/** "<name> · check-in" ("worker update" by kind; the welcome is just the name), §1.5, §3.3. */
export function companionSpeaker(name: string, message: ChatMessage): string {
  if (isNarration(message)) return `${name} · first look`;
  const post = companionPostOf(message);
  if (!post) return name;
  const label = message.companionPost ? POST_LABELS[post.kind] : 'check-in';
  return label ? `${name} · ${label}` : name;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

const ITEM_ACTIONS: Record<string, string> = { snooze: 'Snoozed', dismiss: 'Dismissed', restore: 'Restored', raise: 'Raised', lower: 'Lowered' };
const GOAL_ACTIONS: Record<string, string> = { add: 'Added', reword: 'Reworded', remove: 'Removed' };

/**
 * The receipt under a post that changed something (DESIGN-v2 §3.3, §2.7), in
 * the ledger a reply's page writes use: a row per page, database, Today item,
 * goal and follow-up, its reason behind the row's chevron, and Undo (Undo all
 * for more than one) as the list's last line. A title is only one that existed
 * before the check-in; reasons are its words, shown as plain text.
 */
function CompanionReceipt({ post, name }: { post: CompanionPostMetadata; name: string }) {
  // Read here, not handed down: the titles and "Undone" follow each snapshot (an undo from Activity
  // or another window) without the conversation re-rendering (F1a-review #12).
  const { snapshot } = useCompanion();
  const [busy, setBusy] = useState(false);
  const run = snapshot?.activity.find((entry) => entry.id === post.runId);
  const [undone, setUndone] = useState(false);
  if (post.changes.length === 0) return null;
  const titleOf = (id: string) => snapshot?.checkinChanges?.find((change) => change.targetId === id && change.runId === post.runId)?.title
    ?? snapshot?.items.find((item) => item.id === id)?.title ?? null;
  const isUndone = undone || !!run?.undoneAt;
  // Only sends: nothing "Undo all" could take back, so no button (the backend answers a send as not undoable).
  const undoable = post.changes.filter((change) => change.kind !== 'send').length;
  // One change: Undo is its row's own action; more: "Undo all" is the list's last line.
  const single = post.changes.length === 1 && undoable === 1;
  const rows: RevealRow[] = post.changes.map((change, index) => {
    let verb: string;
    let object: string;
    let meta: string | null = null;
    if (change.kind === 'page' || change.kind === 'database') {
      verb = 'Updated';
      object = change.title ?? (change.kind === 'page' ? 'A new page' : 'A new database');
      meta = [change.applied ? plural(change.applied, 'change') : null, change.proposed ? `${change.proposed} to review` : null].filter(Boolean).join(' · ') || null;
    } else if (change.kind === 'item') {
      verb = ITEM_ACTIONS[change.action ?? ''] ?? 'Changed';
      object = titleOf(change.id) ?? change.reason ?? 'An item';
      meta = 'Today';
    } else if (change.kind === 'send') {
      // A follow-up the check-in sent itself (D21): it went out, so "Undo all" cannot take it back.
      verb = 'Sent';
      object = change.title ?? 'A conversation';
      meta = 'Follow-up';
    } else {
      verb = GOAL_ACTIONS[change.action ?? ''] ?? 'Changed';
      object = 'A goal';
    }
    return {
      key: `${change.kind}:${change.id}:${index}`,
      node: (
        <ReceiptRow kind="companion" verb={verb} object={object} meta={single && isUndone ? [meta, 'Undone'].filter(Boolean).join(' · ') : meta}
          action={single && !isUndone ? { label: 'Undo', busy, onClick: () => { void undoAll(); } } : null} detailsName="reason"
          details={change.reason ? <p className="companion-receipt__reason"><CompanionVisibleText text={change.reason} /></p> : undefined} />
      ),
    };
  });
  async function undoAll() {
    setBusy(true);
    try {
      const result = await undoCompanionRun(post.runId);
      if (result.conflicts.length > 0) toast.error(`Undid ${plural(result.reverted.length, 'change')}; ${result.conflicts[0].message}`);
      else {
        setUndone(true);
        toast(`Undid what ${name} changed`);
      }
    } catch (error) {
      toast.error(`Couldn’t undo it: ${errorText(error)}`);
    } finally {
      setBusy(false);
      scheduleCompanionRefresh();
    }
  }
  const footer = undoable === 0 || single ? null : isUndone
    ? <span className="companion-receipt__done">Undone</span>
    : (
      <button type="button" className="receipt-row__link" aria-disabled={busy || undefined} aria-busy={busy || undefined}
        onClick={busy ? undefined : () => { void undoAll(); }}>{undoable > 1 ? 'Undo all' : 'Undo'}{busy && '…'}</button>
    );
  return (
    <div className="companion-receipt">
      <ReceiptLedger rows={rows} enter={false} label={`What ${name} changed`} footer={footer} />
    </div>
  );
}

/**
 * The lines under a user message the route decided something about (DESIGN-v2 §1.3, §2.8 T4): its rules
 * were unreadable, or why its tools ask first, said once (the list's taintNote, turnTaintNoteAt) in words,
 * not a tooltip. The route's metadata lands after the bubble: on screen the lines grow in, loaded with the
 * conversation they show settled (TR-36), as in the default pane.
 */
function CompanionTurnNotes({ message, name, taintNote }: { message: ChatMessage; name: string; taintNote: TurnTaintNote | null }) {
  const turn = message.role === 'user' ? message.companionTurn : undefined;
  return (
    <RevealOnShow show={!!(turn?.rulesUnavailable || taintNote)}>
      <div className="companion-turn-notes">
        {turn?.rulesUnavailable && (
          <p className="companion-turn-note" role="note"><WarningIcon size="sm" aria-hidden="true" />{name} couldn’t read your rules: no actions this turn</p>
        )}
        {taintNote && <p className="companion-turn-note" role="note"><LockIcon size="sm" aria-hidden="true" />{TURN_TAINT_LINE[taintNote]}</p>}
      </div>
    </RevealOnShow>
  );
}

function samePageView(a: AssistantPageView | null, b: AssistantPageView | null): boolean {
  return (a?.kind ?? null) === (b?.kind ?? null) && (a?.projectId ?? null) === (b?.projectId ?? null)
    && (a?.nodeId ?? null) === (b?.nodeId ?? null) && (a?.title ?? null) === (b?.title ?? null);
}

/**
 * What the user is looking at outside Pages, named for the "On screen: …" chip (the ⌘J card's behaviour).
 * Home is not named: the agent gains nothing from it, and its chip only took a row (owner, 2026-11-19).
 */
function useLivePage(page: PageId | undefined, assistantNodeId: string | null): AssistantPageView {
  const { focusedPane, openPanes } = useChatPanes();
  const { projects, activeProjectId } = useChatProjects();
  const activeTreeId = projects.find((p) => p.id === activeProjectId)?.activeTreeId;
  const onGrid = page === 'dashboard' || (page === undefined && !!focusedPane);
  const gridShowsHome = onGrid && openPanes.length === 0 && activeTreeId != null;
  const paneTitle = useStructuralSelector(useCallback((nodes: Record<string, ChatNodeState>) => {
    const node = focusedPane ? nodes[focusedPane] : undefined;
    return node ? node.title || chatLabel(node) : null;
  }, [focusedPane]));
  const view: AssistantPageView = (() => {
    if (page === 'threads') return { kind: 'threads' };
    if (!onGrid || gridShowsHome) return { kind: 'other' };
    if (!focusedPane || paneTitle === null || focusedPane === assistantNodeId) return { kind: 'other' };
    return { kind: 'pane', nodeId: focusedPane, title: paneTitle };
  })();
  const stable = useRef(view);
  if (!samePageView(stable.current, view)) stable.current = view;
  return stable.current;
}

type SetComposerDraft = (nodeId: string, draft: ComposerDraft | null) => void;

/**
 * A prompt a caller put in the composer is cleared once its moment is over
 * (its page is gone, the panel was closed), but only while the composer still
 * holds exactly that prompt: what the user typed or edited always stays (§1.3).
 */
function dropStaleInjectedDraft(nodeId: string, readNode: (id: string) => ChatNodeState | undefined, setComposerDraft: SetComposerDraft): void {
  const injected = takeInjectedAssistantDraft(nodeId);
  if (injected && isUntouchedInjectedDraft(injected, readNode(nodeId)?.composerDraft)) setComposerDraft(nodeId, null);
}

const inComposer = (target: EventTarget | null) => target instanceof Element && !!target.closest('.terminal-composer');

/** Per machine: the one-time note for someone who used ⌘J before v2 was dismissed (small UI state). */
const UPGRADE_NOTE_KEY = 'michi:companion:v2-upgrade-note';

function readUpgradeNoteDismissed(): boolean {
  try { return window.localStorage.getItem(UPGRADE_NOTE_KEY) === '1'; } catch { return true; }
}

/**
 * Shown above the composer, until dismissed, only to someone who talked to ⌘J
 * before v2 (the backend says so: `hadMessagesBeforeMerge`, D7), never to a
 * new user after their first message: ⌘J opens the agent now, the same
 * conversation (DESIGN-v2 §1.5).
 */
function UpgradeNote({ name, onDismiss }: { name: string; onDismiss(): void }) {
  return (
    <p className="companion-upgrade-note" role="note">
      <span>
        ⌘J now opens {name}: the same conversation, now with check-ins on your work. Scheduled-job chats are under History.
        Replies use Settings › {name} › Reasoning (High or lower by default).
      </span>
      <button type="button" className="t-icon-btn t-rest-ink" aria-label="Dismiss" onClick={onDismiss}><CloseIcon size="sm" /></button>
    </p>
  );
}

/**
 * Chat (DESIGN-v2 §1.1–§1.3): the one visible conversation V in a normal
 * composer (TPane), with the proposals waiting on the user above it. It needs
 * only `/assistant` (V's node), never the Companion snapshot, which adds the
 * cards, the Get started card and the receipts' titles when it is there. Each message
 * carries what is on screen when it is sent; posted check-ins render as
 * posts (speaker, receipt, allow-listed links, chips that only fill the
 * composer); nothing in V is hidden.
 */
export function CompanionChatTab({ snapshot, page }: { snapshot: CompanionSnapshot | null; page?: PageId }) {
  const assistant = useCompanionAssistant();
  const info = assistant.info;
  const nodeId = info?.nodeId ?? null;
  const panel = useCompanionPanel();
  const name = useCompanionName();
  const { state: nodeState, retry } = useAssistantNode(info);
  const ready = !!nodeId && nodeState === 'ready';
  const readNode = useChatNodeReader();
  const { setComposerDraft, dispatch } = useChatActions();
  const spaces = useCompanionSpacesScreen();
  const composer = useAssistantComposer(nodeId);

  useEffect(() => { void loadCompanionAssistant(); }, []);

  // What is on screen follows the user outside Pages ("On screen: …"); Pages sends its own fields.
  const livePage = useLivePage(page, nodeId);
  useEffect(() => {
    if (nodeId) setAssistantPage(nodeId, spaces ? { kind: 'other' } : livePage);
  }, [nodeId, livePage, spaces]);

  // Opens' requests land once the conversation is in (§1.3); a failed load drops them.
  useEffect(() => {
    if (!ready || !nodeId) return;
    for (const request of takeCompanionRequests()) {
      if (request.attachments?.length) addAssistantAttachments(nodeId, request.attachments);
      const send = request.send?.trim();
      if (send) requestAssistantSend(nodeId, send);
      const draft = request.draft?.trim();
      if (draft) {
        setComposerDraft(nodeId, { value: draft, mentions: [] });
        noteAssistantDraftInjected(nodeId, draft);
        // Check-in text (a post's action): the message it drafts replies to that post (D9, §2.8 T4).
        if (request.replyToPost) noteCompanionPostReply(nodeId, request.replyToPost);
      }
    }
  }, [ready, nodeId, panel.requestSeq, setComposerDraft]);

  // A message the panel was asked to show (Activity's View, a source jump into V): scrolled to and
  // briefly highlighted once it is in (TPane's michi:scroll-to-message waits for it to render).
  const focusMessage = panel.focusMessage;
  useEffect(() => {
    if (!ready || !nodeId || !focusMessage) return;
    takeCompanionFocusMessage(focusMessage.seq);
    window.dispatchEvent(new CustomEvent('michi:scroll-to-message', { detail: { nodeId, messageId: focusMessage.id, flash: true } }));
  }, [ready, nodeId, focusMessage]);
  useEffect(() => {
    if (nodeState === 'failed' || assistant.status === 'error') dropCompanionRequests();
  }, [nodeState, assistant.status]);

  // An injected draft goes with its moment: the page it was for is gone, or the panel closed.
  const pageKey = assistantPageKey(composer.page);
  useEffect(() => {
    if (nodeId && injectedAssistantDraftIsStale(nodeId)) dropStaleInjectedDraft(nodeId, readNode, setComposerDraft);
  }, [nodeId, pageKey, readNode, setComposerDraft]);
  useEffect(() => {
    if (!nodeId) return undefined;
    return subscribeCompanionPanel(() => {
      if (!getCompanionPanelState().open) dropStaleInjectedDraft(nodeId, readNode, setComposerDraft);
    });
  }, [nodeId, readNode, setComposerDraft]);

  // Each message's context (area, target, refs) is read when it is sent by state/companion/companionTurnSource.ts,
  // registered at module level, so a send that goes out after this tab unmounted still carries it (§1.3).

  // Leaving the tab ends any composing the backend was told about.
  useEffect(() => () => noteCompanionComposing(false), []);

  const items = snapshot?.items;
  const itemUrls = useMemo(() => companionItemUrls(items ?? []), [items]);
  const postLinks = useMemo(() => companionLinkRenderer(itemUrls, name), [itemUrls, name]);
  const projects = useOptionalChatProjects()?.projects;
  const agentStatus = useOptionalChatProjects()?.agentStatus;
  const runtimeName = useCallback(
    (runtimeId: string) => agentStatus?.availableRuntimes?.find((runtime) => runtime.id === runtimeId)?.label || runtimeId,
    [agentStatus?.availableRuntimes],
  );
  // Tool calls in plain words. Items, goals and pages are read when a line is made, so a snapshot read
  // does not re-render every message.
  const toolNames = useMemo<CompanionToolLineNames>(() => ({
    workspace: (id) => projects?.find((project) => project.id === id && !project.system)?.name ?? null,
    page: (id) => (id === getSpacesHomeIds().home?.id ? 'Home'
      : knownSpacesPages((projects ?? []).map((p) => ({ id: p.id, name: p.name }))).find((p) => p.id === id)?.title ?? null),
    item: (id) => getCompanionState().snapshot?.items.find((item) => item.id === id)?.title ?? null,
    goal: (id) => getCompanionState().snapshot?.goals.find((goal) => goal.id === id)?.text ?? null,
  }), [projects]);
  const currentPageId = spaces ? viewPageId(spaces.view) : null;
  const switches = info?.runtimeSwitches;
  const decorations = useMemo<MetaChatDecorations>(() => {
    const cardsContext: MetaChatCardsContext = {
      backendConnectionId: LOCAL_BACKEND_CONNECTION_ID,
      workspaceId: info?.workspaceId ?? '',
      currentPageId,
      runtimeLabel: runtimeName,
    };
    const byMessage = new Map((switches ?? []).map((change) => [change.afterMessageId, change]));
    return {
      assistantLabel: <span className="companion-speaker">{name}</span>,
      assistantLabelFor: (message) => <span className="companion-speaker" data-post={companionPostOf(message) ? '' : undefined}>{companionSpeaker(name, message)}</span>,
      // A post's links: the agent's allow-list; a reply's: the assistant's. Nothing loads by itself in either.
      linkRendererFor: (message) => (companionPostOf(message) ? postLinks : COMPANION_REPLY_LINKS),
      toolLine: (tool) => companionToolLine(tool, toolNames) ?? metaAgentToolLine(tool, toolNames),
      workLine: (tools) => companionWorkLine(tools, toolNames),
      toolCards: (tools) => <MetaChatCards tools={tools} context={cardsContext} />,
      leading: <CompanionGetStartedSlot />,
      afterMessage: (message, { taintNote }) => {
        // A post's receipt grows in when its changes land on screen, and shows settled with history (TR-36).
        const receipt = companionPostOf(message) ? message.companionPost : undefined;
        const change = byMessage.get(message.id);
        return (
          <>
            <RevealOnShow show={!!receipt?.changes.length}>{receipt && <CompanionReceipt post={receipt} name={name} />}</RevealOnShow>
            <CompanionTurnNotes message={message} name={name} taintNote={taintNote} />
            {change && (
              <div className="meta-chat-runtime-switch" role="separator" aria-label={`From here on: ${runtimeName(change.runtimeId)}`}>
                <span>From here on: {runtimeName(change.runtimeId)}</span>
              </div>
            )}
          </>
        );
      },
    };
  }, [currentPageId, info?.workspaceId, name, postLinks, runtimeName, switches, toolNames]);
  const source = useMemo(() => companionAssistantSource(info), [info]);

  // The conversation so far, for the starter suggestions: they show only on an empty conversation in Pages.
  const hasConversation = useStructuralSelector(useCallback(
    (nodes: Record<string, ChatNodeState>) => !!nodeId && (nodes[nodeId]?.messages.length ?? 0) > 0, [nodeId]));
  const busy = useStructuralSelector(useCallback(
    (nodes: Record<string, ChatNodeState>) => !!nodeId && nodes[nodeId]?.status === 'streaming', [nodeId]));
  // Starter suggestions are about the page on screen (F1a-review #16): none on a remote connection,
  // which the agent cannot read, and a layout-rule one only while that page lacks the rule.
  const view = spaces?.view ?? null;
  const remoteView = !!view && (view.kind === 'page' ? !companionReadsConnection(view.backendConnectionId)
    : view.kind === 'workspace' && !companionReadsConnection(backendConnectionIdForWorkspace(view.workspaceId)));
  const offered = view && !hasConversation && !composer.injected && !remoteView ? SPACES_SUGGESTIONS[view.kind] : NO_SUGGESTIONS;
  const asksForRule = offered.some((suggestion) => suggestion.rule);
  const { rules: layoutRules } = useLayoutRules(asksForRule ? currentPageId : null, 'local');
  const suggestions = useMemo(() => (offered.length ? visibleSuggestions(offered, [], layoutRules) : NO_SUGGESTIONS), [offered, layoutRules]);
  const fillSuggestion = useCallback((text: string) => {
    if (nodeId) setComposerDraft(nodeId, { value: text, mentions: [] });
  }, [nodeId, setComposerDraft]);

  // The one-time note for someone who used ⌘J before v2 (the backend decides, D7), until dismissed.
  const [noteDismissed, setNoteDismissed] = useState(readUpgradeNoteDismissed);
  const showUpgradeNote = info?.hadMessagesBeforeMerge === true && !noteDismissed;
  const dismissNote = useCallback(() => {
    setNoteDismissed(true);
    try { window.localStorage.setItem(UPGRADE_NOTE_KEY, '1'); } catch { /* it shows again next time */ }
  }, []);

  // What the next message tells about the screen outside Pages, as a chip the user can remove (§1.3).
  const onScreen = assistantPageCaption(pendingAssistantPage(composer));

  const target = panel.target;
  const preBlocks = useCallback((draftHasText: boolean) => (
    <>
      {showUpgradeNote && <UpgradeNote name={name} onDismiss={dismissNote} />}
      {onScreen && nodeId && (
        // On a phone the composer rests as one row without it; opening the composer shows it again.
        <span className="meta-chat-panel__target" data-on-screen="" data-composer-ambient="">
          On screen: {onScreen}
          <button type="button" aria-label="Don’t send what’s on screen" onClick={() => dismissAssistantPage(nodeId)}><CloseIcon /></button>
        </span>
      )}
      {target && (
        <span className="meta-chat-panel__target">
          Targeting: {target.title || 'this block'}
          <button type="button" aria-label="Clear target" onClick={() => setCompanionTarget(null)}><CloseIcon /></button>
        </span>
      )}
      {!draftHasText && suggestions.length > 0 && (
        <MetaChatSuggestions suggestions={suggestions} busy={busy} onSuggestion={(suggestion) => fillSuggestion(suggestion.label)} />
      )}
    </>
  ), [showUpgradeNote, name, dismissNote, onScreen, nodeId, target, suggestions, busy, fillSuggestion]);

  // The first run's closing question (F1a-review #5): an option that continues in another conversation
  // opens it with its draft, unsent, instead of being sent here as a message.
  const openOptions = useNarrationOpenOptions(info, busy);
  const openOptionsRef = useRef(openOptions);
  openOptionsRef.current = openOptions;
  const openFromFollowUp = useCallback((event: React.SyntheticEvent) => {
    const row = event.target instanceof Element ? event.target.closest('.t-followup-row') : null;
    const label = row?.querySelector('.t-followup-text')?.textContent?.trim();
    const option = label ? openOptionsRef.current.get(label) : undefined;
    if (!option) return false;
    event.preventDefault();
    event.stopPropagation();
    void openConversationFromSpaces({ backendConnectionId: LOCAL_BACKEND_CONNECTION_ID, workspaceId: option.workspaceId, nodeId: option.nodeId, focus: true })
      .then((opened) => { if (opened) dispatch({ type: 'append-composer-line', nodeId: option.nodeId, text: option.draft }); });
    return true;
  }, [dispatch]);

  const now = Date.now();
  const cards = snapshot ? snapshot.cards.filter((card) => card.status === 'pending' && card.expiresAt > now) : [];

  let body: React.ReactNode;
  if (assistant.status === 'error') {
    body = (
      <p className="companion-status-msg" role="status">
        Couldn’t reach {name}.{' '}
        <button type="button" className="companion-link-btn" onClick={() => { void loadCompanionAssistant(); }}>Retry</button>
      </p>
    );
  } else if (ready && nodeId) {
    body = (
      <div
        className="companion-conversation"
        onFocusCapture={(event) => { if (inComposer(event.target)) noteCompanionComposing(true); }}
        onBlurCapture={(event) => { if (inComposer(event.target) && !inComposer(event.relatedTarget)) noteCompanionComposing(false); }}
        onKeyDownCapture={(event) => {
          if (inComposer(event.target)) noteCompanionComposing(true);
          // A follow-up's B (branch) on an option that opens a conversation opens it too.
          else if (event.key === 'b' || event.key === 'B') openFromFollowUp(event);
        }}
        onClickCapture={openFromFollowUp}
      >
        <MetaChatDecorationsContext.Provider value={decorations}>
          <AssistantLinkScope>
            <MarkdownLinkRendererContext.Provider value={COMPANION_REPLY_LINKS}>
              <TPane key={nodeId} nodeId={nodeId} embedded spacesAssistant assistantSource={source}
                composerFocusToken={panel.composerFocusSeq} composerPreBlocks={preBlocks} />
            </MarkdownLinkRendererContext.Provider>
          </AssistantLinkScope>
        </MetaChatDecorationsContext.Provider>
      </div>
    );
  } else if (nodeState === 'failed') {
    body = (
      <p className="companion-status-msg" role="status">
        Couldn’t load the conversation.{' '}
        <button type="button" className="companion-link-btn" onClick={retry}>Retry</button>
      </p>
    );
  } else {
    body = <p className="companion-status-msg" role="status" aria-busy="true">Loading the conversation…</p>;
  }

  return (
    <div className="companion-chat" role="tabpanel" aria-label="Chat">
      {snapshot && cards.length > 0 && (
        <div className="companion-strip">
          <CardStrip cards={cards} snapshot={snapshot} />
        </div>
      )}
      {body}
    </div>
  );
}
