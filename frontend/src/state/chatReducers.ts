import { isUnreadCandidate } from './sidebarSelectors';
import { uniqueContextName } from '../lib/sanitizeContextName';
import type { ChatAction, ChatMessage, ChatNodeState, ArtifactChange, ArtifactEntry, PermissionRequest, Project, ProjectAction, Tree, UserInputRequest } from './chatTypes';
import { parseCompanionTurnMetadata, parseHandoffReceipt, turnEndMarkOf } from 'michi-shared';
import { applyTreeMessages, mapMessageRow, settleDeferredNodeFields } from './chatHydration';
import { deriveTitleFromUserText } from './assistantParsing';
import { classifiedErrorKind } from './turnInterruption';
import { retryTrimmedMessages } from './branchAnchors';
import { completionAfterDone, hasUnseenCompletion, initialCompletionFacts, lastAssistantAtAfterDone, seenAllCompletions } from './completionFacts';
import { pickLandingTreeId } from './conversationVisibility';
import { nodeMessageCount } from './nodeMessageCount';
import { findTreeIdForNode } from './tree';
import { appendComposerLine, composerDraftEqual, mergeComposerDraft, normalizeComposerDraft } from './composerDraft';
import {
  assistantMetadata,
  finalizeAssistantBlocks,
  projectAssistantStreamEvent,
} from './assistantBlocks';
import {
  appendBranchOverviewEntry,
  applySubagentActivity,
  artifactNameKey,
  CHAT_STREAM_EVENTS,
  endBackgroundSubagents,
  finalizeSubagentRoster,
  mergeSubagentRoster,
  steeredUserMessage,
  userMessageIdFor,
} from 'michi-shared';

/** The assistant message a roster event belongs to: the stamped id when the
 *  stream provides one, else the streaming tail (legacy frames). */
function subagentTargetMessageId(n: ChatNodeState, assistantId: string | undefined): string | undefined {
  if (assistantId && n.messages.some((m) => m.id === assistantId && m.role === 'assistant')) return assistantId;
  const tail = n.messages.at(-1);
  return tail?.role === 'assistant' && tail.streaming ? tail.id : undefined;
}

/**
 * A replay or recovery frame of the request the node already waits on keeps
 * when that wait began, so it never looks younger. A request that was
 * answered, or another one under a reused number, starts its own wait.
 */
function keepWaitStart<T extends { since?: number }>(incoming: T, held: T | null | undefined, same: (a: T, b: T) => boolean): T {
  return held?.since !== undefined && same(held, incoming) ? { ...incoming, since: held.since } : incoming;
}

const samePermission = (a: PermissionRequest, b: PermissionRequest) => a.requestId === b.requestId
  && a.toolCallId === b.toolCallId && a.title === b.title;

const sameUserInput = (held: UserInputRequest, incoming: UserInputRequest) => !held.resolved && !held.interrupted
  && (held.interactionId && incoming.interactionId ? held.interactionId === incoming.interactionId : held.requestId === incoming.requestId);

/** Whether `message` holds the card of `request`. */
function holdsRequest(message: ChatMessage | undefined, request: Pick<UserInputRequest, 'requestId' | 'interactionId'>): boolean {
  return !!message?.blocks?.some((block) => block.kind === 'user-input' && block.requestId === request.requestId
    && (!request.interactionId || !block.interaction || block.interaction.interactionId === request.interactionId));
}

/**
 * Whether the node waits on a question asked in the message at `index`: the
 * turn that asks is the one its backend runs. That is the last message's
 * turn, or the one before it while the message sent after it still waits to
 * start (409 turn_active): a reply can show its follow-ups, take the next
 * send and then go on. A turn that started owns the node's question.
 */
function asksForRunningTurn(n: ChatNodeState, index: number): boolean {
  return index === n.messages.length - 1 || (index >= 0 && n.status === 'streaming' && n.activeTurnId === undefined);
}

/** The node's question once the turn of `messageId` ended behind a newer send: its own unanswered one ends with it. */
function questionAfterOlderTurn(n: ChatNodeState, messageId: string): ChatNodeState['pendingUserInput'] {
  const pending = n.pendingUserInput;
  if (!pending || pending.resolved) return pending;
  return holdsRequest(n.messages.find((message) => message.id === messageId), pending) ? null : pending;
}

/** The node roster is live chrome for the latest turn only. A late event
 *  from an older turn (still draining after the next send) updates its own
 *  message but must not repopulate the new turn's roster. */
function isLatestAssistant(n: ChatNodeState, messageId: string | undefined): boolean {
  if (!messageId) return false;
  for (let index = n.messages.length - 1; index >= 0; index -= 1) {
    if (n.messages[index].role === 'assistant') return n.messages[index].id === messageId;
  }
  return false;
}

/**
 * Replace raw transient database errors with a user-friendly message.
 * The retry layer in the backend already makes these very rare; this is
 * the last-resort safety net so the UI never shows "database is locked".
 */
function humanizeDbError(message: string | undefined): string | undefined {
  if (!message) return message;
  if (/database is locked|sqlite_busy/i.test(message)) {
    return 'Momentary save conflict — your message was received but the response may need a retry.';
  }
  return message;
}

export const NODE_ACTIVITY_ACTIONS = new Set<ChatAction['type']>([
  'user-send',
  'steer-accepted',
  'done',
  'error',
  'set-title',
  'set-follow-ups',
  'agent-spawn',
  'image-block',
  'permission-request',
  'user-input-request',
  'observer-turn-start',
]);

/**
 * Whether an artifact reported with an id this window does not hold
 * (artifact_saved / artifact_updated) stays out of it: another artifact here
 * holds its exact name. The backend holds one artifact per name (exactly,
 * agents save names exactly), so one of the two is stale, most often the
 * report: a replay of an artifact deleted or renamed since. Taking the other
 * one's place would make this window delete it (persistence diffs by id),
 * tombstoned for good. A name differing only in case is another artifact.
 */
function nameHeldByAnother(artifacts: readonly ArtifactEntry[], name: string): boolean {
  return artifacts.some((artifact) => artifact.name === name);
}

/** The id an artifact made in this window takes. */
export function newArtifactId(now = Date.now()): string {
  return `ctx-${now}-${Math.random().toString(36).slice(2, 6)}`;
}

function mergeArtifactChange(entry: ArtifactEntry, change: ArtifactChange, now: number): ArtifactEntry {
  return {
    ...entry,
    name: change.name,
    filePath: change.filePath,
    url: change.url ?? entry.url,
    type: change.type ?? entry.type,
    size: change.size ?? entry.size,
    origin: change.origin ?? entry.origin,
    kind: change.kind ?? entry.kind,
    ...(change.pageId ? { pageId: change.pageId } : {}),
    updatedAt: now,
  };
}

function newArtifactEntry(change: ArtifactChange, id: string, name: string, source: ArtifactEntry['source'], now: number): ArtifactEntry {
  return {
    id,
    name,
    filePath: change.filePath,
    url: change.url,
    type: change.type ?? (change.url ? 'link' : 'doc'),
    size: change.size,
    origin: change.origin,
    source: change.source ?? source,
    kind: change.kind,
    ...(change.pageId ? { pageId: change.pageId } : {}),
    createdAt: now,
    updatedAt: now,
  };
}

export function reduceProject(p: Project, a: ProjectAction): Project {
  switch (a.type) {
    case 'create-tree': {
      const tree: Tree = {
        id: a.treeId,
        rootNodeId: a.rootNodeId,
        createdAt: a.now,
        lastActiveAt: a.now,
        ...(a.kind ? { kind: a.kind } : {}),
      };
      return {
        ...p,
        chatIds: p.chatIds.includes(a.rootNodeId) ? p.chatIds : [...p.chatIds, a.rootNodeId],
        trees: [...p.trees, tree],
        activeTreeId: tree.id,
      };
    }
    case 'archive-tree': {
      const trees = p.trees.map((t) => (t.id === a.treeId ? { ...t, archivedAt: a.now } : t));
      const nextActive = p.activeTreeId === a.treeId ? pickLandingTreeId(trees, a.nodes) : p.activeTreeId;
      return { ...p, trees, activeTreeId: nextActive };
    }
    case 'unarchive-tree': {
      const trees = p.trees.map((t) =>
        t.id === a.treeId ? { ...t, archivedAt: undefined, lastActiveAt: a.now } : t,
      );
      return { ...p, trees };
    }
    case 'pin-tree': {
      const trees = p.trees.map((t) =>
        t.id === a.treeId ? { ...t, pinnedAt: a.now } : t,
      );
      return { ...p, trees };
    }
    case 'unpin-tree': {
      const trees = p.trees.map((t) => {
        if (t.id !== a.treeId) return t;
        const { pinnedAt, ...rest } = t;
        return rest as Tree;
      });
      return { ...p, trees };
    }
    case 'clear-thread-name': {
      // A thread's name is its root conversation's title: one stored apart is dropped.
      if (!p.trees.some((t) => t.rootNodeId === a.rootNodeId && t.name !== undefined)) return p;
      const trees = p.trees.map((t) => {
        if (t.rootNodeId !== a.rootNodeId) return t;
        const { name: _name, ...rest } = t;
        return rest;
      });
      return { ...p, trees };
    }
    case 'activate-tree': {
      // Reject tree ids that don't belong to this project. Without this guard
      // a stale-closure caller (e.g. cross-workspace navigation that reads
      // activeProjectId before setActiveProjectId flushes) can write another
      // workspace's tree id here, which then makes the project look empty
      // until reload because activeTreeRootNodeId / paneKey can't resolve it.
      if (a.treeId !== null && !p.trees.some((t) => t.id === a.treeId)) return p;
      return { ...p, activeTreeId: a.treeId };
    }
    case 'touch-tree': {
      const trees = p.trees.map((t) => (t.id === a.treeId ? { ...t, lastActiveAt: a.now } : t));
      return { ...p, trees };
    }
    case 'upsert-context': {
      const artifacts = p.artifacts ?? [];
      const now = Date.now();
      if (a.context.id) {
        // The artifact with that id, never another by its name (nameHeldByAnother).
        const idx = artifacts.findIndex((c) => c.id === a.context.id);
        if (idx >= 0) {
          const updated = artifacts.map((c, i) =>
            i === idx
              ? mergeArtifactChange(c, a.context, now)
              : c,
          );
          return { ...p, artifacts: updated };
        }
        if (nameHeldByAnother(artifacts, a.context.name)) return p;
      }
      // A new artifact of this window takes a free name; one the backend
      // reported keeps its own (renaming it here would rename it there).
      const name = a.context.id ? a.context.name : uniqueContextName(a.context.name, artifacts.map((c) => c.name));
      const entry = newArtifactEntry(a.context, a.context.id ?? a.newId ?? newArtifactId(now), name, 'user', now);
      return { ...p, artifacts: [...artifacts, entry] };
    }
    case 'update-context-by-name': {
      const artifacts = p.artifacts ?? [];
      const now = Date.now();
      // By id when the report has one, as upsert-context; by name only for an
      // older backend's, which has none.
      const idx = a.context.id
        ? artifacts.findIndex((c) => c.id === a.context.id)
        : artifacts.findIndex((c) => artifactNameKey(c.name) === artifactNameKey(a.context.name));
      if (idx < 0 && a.context.id && nameHeldByAnother(artifacts, a.context.name)) return p;
      if (idx >= 0) {
        return {
          ...p,
          artifacts: artifacts.map((c, i) =>
            i === idx
              ? mergeArtifactChange(c, a.context, now)
              : c,
          ),
        };
      }
      const entry = newArtifactEntry(a.context, a.context.id ?? newArtifactId(now), a.context.name, 'agent', now);
      return { ...p, artifacts: [...artifacts, entry] };
    }
    case 'delete-context': {
      return { ...p, artifacts: (p.artifacts ?? []).filter((c) => c.id !== a.contextId) };
    }
    case 'pin-context': {
      const artifacts = (p.artifacts ?? []).map((c) =>
        c.id === a.contextId ? { ...c, pinnedAt: a.now, updatedAt: a.now } : c,
      );
      return { ...p, artifacts };
    }
    case 'unpin-context': {
      const artifacts = (p.artifacts ?? []).map((c) => {
        if (c.id !== a.contextId) return c;
        const { pinnedAt, ...rest } = c;
        return { ...rest, updatedAt: Date.now() } as ArtifactEntry;
      });
      return { ...p, artifacts };
    }
  }
}

/** The workspace with the tree holding `nodeId` touched at `now`, or the very one when that changes nothing. */
function touchNodeTreeIn(p: Project, nodeId: string, now: number): Project {
  if (!p.chatIds.includes(nodeId)) return p;
  const treeId = findTreeIdForNode(nodeId, p);
  if (!treeId) return p;
  const tree = p.trees.find((t) => t.id === treeId);
  // Already touched at this instant or later (one burst of activity in the same millisecond).
  if (!tree || tree.lastActiveAt >= now) return p;
  return reduceProject(p, { type: 'touch-tree', treeId, now });
}

/**
 * The forest after activity on `nodeId` (NODE_ACTIVITY_ACTIONS): its tree's
 * lastActiveAt moves to `now`. The node's own workspace (`projectId`) is the one
 * looked at; every workspace is scanned only when that one doesn't hold the node.
 * The very array comes back when nothing changes, so the projects' consumers
 * (the sidebar rows, the persistence scan) are not handed a new forest.
 */
export function touchNodeTree(projects: Project[], nodeId: string, projectId: string | undefined, now: number): Project[] {
  const own = projectId === undefined ? -1 : projects.findIndex((p) => p.id === projectId);
  if (own >= 0 && projects[own].chatIds.includes(nodeId)) {
    const touched = touchNodeTreeIn(projects[own], nodeId, now);
    if (touched === projects[own]) return projects;
    const next = projects.slice();
    next[own] = touched;
    return next;
  }
  let next: Project[] | null = null;
  for (let i = 0; i < projects.length; i += 1) {
    const touched = touchNodeTreeIn(projects[i], nodeId, now);
    if (touched === projects[i]) continue;
    next ??= projects.slice();
    next[i] = touched;
  }
  return next ?? projects;
}

/** The bubble and the reply's placeholder a send adds, and shows while it waits (sendPreview.ts). */
export function sentMessages(action: Extract<ChatAction, { type: 'user-send' }>): [ChatMessage, ChatMessage] {
  const now = Date.now();
  return [
    {
      id: userMessageIdFor(action.assistantId),
      role: 'user',
      text: action.userText,
      toolCalls: [],
      createdAt: now,
      quotedText: action.quotedText,
      ...(action.quotedText && action.quoteSource ? { quoteSource: action.quoteSource } : {}),
      attachments: action.attachments,
      comments: action.comments,
      mentions: action.mentions,
      ...(action.skill ? { skill: action.skill } : {}),
      ...(action.metaAgentContext !== undefined ? { metaAgentContext: action.metaAgentContext } : {}),
      ...(action.metaAgentContext?.refs?.length ? { companionRefs: action.metaAgentContext.refs } : {}),
      ...(action.blockAnswer ? { blockAnswer: action.blockAnswer } : {}),
      ...(action.agentRunWake ? { agentRunWake: action.agentRunWake } : {}),
    },
    { id: action.assistantId, role: 'assistant', text: '', toolCalls: [], blocks: [], streaming: true, createdAt: now },
  ];
}

export function reduceNodes(
  nodes: Record<string, ChatNodeState>,
  action: ChatAction,
): Record<string, ChatNodeState> {
  switch (action.type) {
    case 'set-permission-mode': {
      const node = nodes[action.nodeId];
      return node ? { ...nodes, [action.nodeId]: { ...node, permissionMode: action.mode,
        permissionApproveForMe: action.mode === 'ask' && action.approveForMe === true ? true : undefined } } : nodes;
    }
    case 'set-ultracode': {
      const node = nodes[action.nodeId];
      return node && (node.ultracode === true) !== action.enabled
        ? { ...nodes, [action.nodeId]: { ...node, ultracode: action.enabled ? true : undefined } } : nodes;
    }
    case 'set-service-tier': {
      const node = nodes[action.nodeId];
      return node && (node.serviceTier ?? null) !== action.serviceTier
        ? { ...nodes, [action.nodeId]: { ...node, serviceTier: action.serviceTier ?? undefined } } : nodes;
    }
    case 'create': {
      // A branch of a temporary chat is one too, marked before the backend
      // (which derives it from the parent) says so.
      const temporary = action.temporary === true
        || (!!action.parentNodeId && nodes[action.parentNodeId]?.temporary === true);
      // A branch of a Bot's conversation is that Bot's too (the backend derives
      // it the same way), so no ordinary list shows it for a moment.
      const botId = action.parentNodeId ? nodes[action.parentNodeId]?.botId : null;
      return {
        ...nodes,
        [action.nodeId]: {
          ...(temporary ? { temporary: true } : {}),
          ...(botId ? { botId } : {}),
          nodeId: action.nodeId,
          kind: 'chat',
          chatId: null,
          projectId: action.projectId,
          parentNodeId: action.parentNodeId,
          mergeSources: action.mergeSources,
          messages: [],
          followUps: [],
          status: 'idle',
          // Desired agent picked before the session exists (e.g. Home composer).
          // Carried as currentModeId so startStream can request it at ensure-session
          // time; bind-chat overwrites it with the runtime's actual mode once bound.
          currentModeId: action.modeId,
          serviceTier: action.serviceTier,
          viewedAt: Date.now(),
          ...initialCompletionFacts(action.projectId),
        },
      };
    }
    case 'model-selection-saved': {
      const n = nodes[action.nodeId];
      if (!n || n.runtimeId !== action.runtimeId) return nodes;
      return { ...nodes, [action.nodeId]: { ...n,
        nextModelSelection: action.selection.pendingModelChange ?? {
          runtimeId: action.runtimeId, modelId: action.selection.currentModelId, reasoning: action.selection.reasoning,
        },
      } };
    }
    case 'bind-chat': {
      const n = nodes[action.nodeId];
      if (!n) return nodes;
      return {
        ...nodes,
        [action.nodeId]: {
          ...n,
          chatId: action.nodeId,
          runtimeId: action.runtimeId ?? n.runtimeId,
          sessionState: action.runtimeId && action.runtimeId !== n.runtimeId ? undefined : n.sessionState,
          providerId: action.providerId !== undefined ? action.providerId : n.providerId,
          modelId: action.modelId !== undefined ? action.modelId : n.modelId,
          reasoning: action.reasoning !== undefined ? action.reasoning : n.reasoning,
          ...(action.pendingModelChange !== undefined ? { nextModelSelection: action.pendingModelChange ?? {
            runtimeId: action.runtimeId ?? n.runtimeId!,
            modelId: action.modelId !== undefined ? action.modelId : n.modelId ?? null,
            reasoning: action.reasoning !== undefined ? action.reasoning : n.reasoning ?? null,
          } } : {}),
          // Preserve the persisted agent across re-bind: a resumed kiro session
          // reports no mode (currentModeId null), so `?? n.currentModeId` keeps
          // the restored value instead of wiping it back to the generic chip.
          // A non-null value (explicit switch) still overwrites, and another
          // runtime's agent is not kept.
          currentModeId: action.currentModeId ?? (action.runtimeId && n.runtimeId && action.runtimeId !== n.runtimeId ? null : n.currentModeId),
        },
      };
    }
    case 'user-send': {
      const n = nodes[action.nodeId];
      if (!n) return nodes;
      // A composer send consumes the draft; one that isn't the composer's
      // (keepDraft) leaves whatever the user is typing alone.
      const { composerDraft: _composerDraft, ...draftless } = n;
      return {
        ...nodes,
        [action.nodeId]: {
          ...(action.keepDraft ? n : draftless),
          // This window's own send sets both (lean metadata may have deferred them).
          ...settleDeferredNodeFields(n, 'follow_ups', ...(action.keepDraft ? [] : ['composer_draft' as const])),
          status: 'streaming',
          activeTurnId: undefined,
          runtimeActivity: undefined,
          streamingStartedAt: Date.now(),
          error: undefined,
          errorKind: undefined,
          errorTurnId: undefined,
          errorRecovery: undefined,
          errorRecoverable: undefined,
          errorCompletedAt: undefined,
          errorResetsAt: undefined,
          errorPlan: undefined,
          followUps: [],
          followUpsGenerating: false,
          visibleResponseComplete: false,
          subagents: undefined,
          usageSummary: undefined,
          mcpServerError: undefined,
          messages: [...n.messages, ...sentMessages(action)],
        },
      };
    }
    case 'steer-accepted': {
      const n = nodes[action.nodeId];
      if (!n) return nodes;
      const assistantIndex = n.messages.findIndex((m) => m.id === action.data.assistantId && m.role === 'assistant');
      const durable = steeredUserMessage(action.data);
      if (assistantIndex < 0 || !durable) return nodes;
      const exists = n.messages.some((m) => m.id === durable.id);
      // A steer of several queued entries names one of them, and each remembers it (steerOf): they leave together.
      // The request may have let go by now: its response can be lost while its turn takes the message.
      const named = action.data.queueId;
      const pendingQueued = named ? n.pendingQueued?.filter((q) => q.id !== named && q.steerOf !== named) : n.pendingQueued;
      if (exists && pendingQueued?.length === n.pendingQueued?.length) return nodes;
      const message = {
        ...mapMessageRow({
          id: durable.id, role: 'user', content: durable.content,
          metadata: durable.metadata, created_at: durable.createdAt,
        }),
        arrivedAt: Date.now(),
      };
      const updated = {
        ...n,
        messages: exists ? n.messages : [
          ...n.messages.slice(0, assistantIndex), message, ...n.messages.slice(assistantIndex),
        ],
      };
      // The pause ends with the queue it paused.
      if (!pendingQueued?.length) { delete updated.pendingQueued; delete updated.queueErrored; delete updated.queueStopped; }
      else updated.pendingQueued = pendingQueued;
      return { ...nodes, [action.nodeId]: updated };
    }
    case 'observer-turn-start': {
      const n = nodes[action.nodeId];
      if (!n) return nodes;
      const foreground = action.cursor === 'foreground';
      const cursor = foreground
        ? { lastAppliedTurnId: action.turnId, lastAppliedSeq: Math.max(n.lastAppliedSeq ?? 0, 0) }
        : { lastAppliedBackgroundTurnId: action.turnId, lastAppliedBackgroundSeq: Math.max(n.lastAppliedBackgroundSeq ?? 0, 0) };
      // A check-in's post (DESIGN-v2 §3.3) renders as one from its first frame, as it will after a reload.
      const companionPost = action.assistantMetadata?.companionPost;
      if (n.messages.some((m) => m.id === action.assistantId)) {
        const updated = reduceNodes(nodes, { type: 'turn-start-metadata', nodeId: action.nodeId,
          assistantId: action.assistantId, userMetadata: action.userMetadata, assistantMetadata: action.assistantMetadata })[action.nodeId];
        return {
          ...nodes,
          [action.nodeId]: {
            ...updated,
            status: 'streaming',
            activeTurnId: action.turnId,
            streamingStartedAt: n.streamingStartedAt ?? Date.now(),
            error: undefined,
            errorKind: undefined,
          errorTurnId: undefined,
          errorRecovery: undefined,
          errorRecoverable: undefined,
          errorCompletedAt: undefined,
          errorResetsAt: undefined,
          errorPlan: undefined,
            visibleResponseComplete: false,
            ...cursor,
          },
        };
      }
      const now = Date.now();
      // A self-initiated turn normally has no user side. A cross-thread
      // message carries one; map it like a hydrated row so live and reloaded
      // transcripts render the same bubble and source marker.
      const userMessage = (!action.selfInitiated || action.userText)
        ? mapMessageRow({
            id: userMessageIdFor(action.assistantId), role: 'user', content: action.userText,
            metadata: action.userMetadata, created_at: now,
          })
        : null;
      const newMessages = action.selfInitiated
        ? [
            ...(userMessage ? [userMessage] : []),
            // Self-initiated turn with no prior assistant message: standalone placeholder
            {
              id: action.assistantId,
              role: 'assistant' as const,
              text: '',
              toolCalls: [] as never[],
              blocks: [] as never[],
              streaming: true,
              createdAt: now,
              ...(companionPost ? { companionPost } : {}),
            },
          ]
        : [
            ...(userMessage ? [userMessage] : []),
            {
              id: action.assistantId,
              role: 'assistant' as const,
              text: '',
              toolCalls: [] as never[],
              blocks: [] as never[],
              streaming: true,
              createdAt: now,
            },
          ];
      return {
        ...nodes,
        [action.nodeId]: {
          ...n,
          status: 'streaming',
          streamingStartedAt: now,
          activeTurnId: action.turnId,
          runtimeActivity: undefined,
          error: undefined,
          errorKind: undefined,
          errorTurnId: undefined,
          errorRecovery: undefined,
          errorRecoverable: undefined,
          errorCompletedAt: undefined,
          errorResetsAt: undefined,
          errorPlan: undefined,
          // The backend clears follow_ups and their source when any turn begins (a post's too): match a reload.
          followUps: [],
          followUpsSourceMessageId: undefined,
          ...settleDeferredNodeFields(n, 'follow_ups'),
          followUpsGenerating: false,
          visibleResponseComplete: false,
          subagents: undefined,
          usageSummary: undefined,
          mcpServerError: undefined,
          ...(foreground
            ? { lastAppliedTurnId: action.turnId, lastAppliedSeq: 0 }
            : { lastAppliedBackgroundTurnId: action.turnId, lastAppliedBackgroundSeq: 0 }),
          messages: [...n.messages, ...newMessages],
          // Messages this window let go (messages-released) are the turn's older
          // history: they page in above it, also while it still runs.
          ...(n.releasedLastMessageAt !== undefined && n.messagesLoaded === false && n.messages.length === 0
            ? { historyBefore: { seq: Number.MAX_SAFE_INTEGER, id: action.assistantId }, olderMessageCount: n.messageCount }
            : {}),
        },
      };
    }
    case 'turn-start-metadata': {
      const n = nodes[action.nodeId];
      if (!n) return nodes;
      const companionPost = action.assistantMetadata?.companionPost;
      const companionTurn = parseCompanionTurnMetadata(action.userMetadata?.companionTurn);
      const handoffReceipt = parseHandoffReceipt(action.userMetadata?.handoffReceipt);
      if (!companionPost && !companionTurn && !handoffReceipt) return nodes;
      const assistantIndex = n.messages.findIndex((m) => m.id === action.assistantId);
      if (assistantIndex < 0) return nodes;
      // The user message this turn answers: the last one before its assistant message.
      let userIndex = -1;
      if (companionTurn || handoffReceipt) {
        for (let i = assistantIndex - 1; i >= 0; i -= 1) {
          if (n.messages[i].role === 'user') { userIndex = i; break; }
          if (n.messages[i].role === 'assistant') break;
        }
      }
      if (!companionPost && userIndex < 0) return nodes;
      const messages = n.messages.map((m, index) => {
        if (index === assistantIndex && companionPost) return { ...m, companionPost };
        if (index === userIndex) return { ...m, ...(companionTurn ? { companionTurn } : {}), ...(handoffReceipt ? { handoffReceipt } : {}) };
        return m;
      });
      return { ...nodes, [action.nodeId]: { ...n, messages } };
    }
    case 'active-turn': {
      const n = nodes[action.nodeId];
      if (!n || n.status !== 'streaming' || n.messages.at(-1)?.id !== action.assistantId) return nodes;
      return { ...nodes, [action.nodeId]: { ...n, activeTurnId: action.turnId } };
    }
    case 'apply-seq': {
      const n = nodes[action.nodeId];
      if (!n) return nodes;
      const sameTurn = n.lastAppliedTurnId === action.turnId;
      const prev = sameTurn ? n.lastAppliedSeq ?? -1 : -1;
      if (action.seq <= prev) return nodes;
      return {
        ...nodes,
        [action.nodeId]: {
          ...n,
          lastAppliedTurnId: action.turnId,
          lastAppliedSeq: action.seq,
        },
      };
    }
    case 'apply-background-seq': {
      const n = nodes[action.nodeId];
      if (!n) return nodes;
      const sameTurn = n.lastAppliedBackgroundTurnId === action.turnId;
      const prev = sameTurn ? n.lastAppliedBackgroundSeq ?? -1 : -1;
      if (action.seq <= prev) return nodes;
      return {
        ...nodes,
        [action.nodeId]: {
          ...n,
          lastAppliedBackgroundTurnId: action.turnId,
          lastAppliedBackgroundSeq: action.seq,
        },
      };
    }
    case 'chunk': {
      const n = nodes[action.nodeId];
      if (!n) return nodes;
      const msgs = n.messages.map((m) =>
        m.id === action.assistantId
          ? projectAssistantStreamEvent(m, n.projectId, { event: CHAT_STREAM_EVENTS.chunk, data: { text: action.text, observedAt: action.observedAt } })
          : m,
      );
      return { ...nodes, [action.nodeId]: { ...n, messages: msgs, streamingIdleMs: undefined } };
    }
    case 'steering-report': {
      const n = nodes[action.nodeId];
      if (!n) return nodes;
      const messages = n.messages.map((m) => m.id === action.assistantId
        ? projectAssistantStreamEvent(m, n.projectId, { event: CHAT_STREAM_EVENTS.steeringReport, data: { reports: action.reports } })
        : m);
      return { ...nodes, [action.nodeId]: { ...n, messages } };
    }
    case 'thought': {
      const n = nodes[action.nodeId];
      if (!n) return nodes;
      const msgs = n.messages.map((m) =>
        m.id === action.assistantId
          ? projectAssistantStreamEvent(m, n.projectId, { event: CHAT_STREAM_EVENTS.thought, data: { text: action.text, observedAt: action.observedAt } })
          : m,
      );
      return { ...nodes, [action.nodeId]: { ...n, messages: msgs, streamingIdleMs: undefined } };
    }
    case 'plan': {
      const n = nodes[action.nodeId];
      if (!n) return nodes;
      const msgs = n.messages.map((m) =>
        m.id === action.assistantId
          ? projectAssistantStreamEvent(m, n.projectId, { event: CHAT_STREAM_EVENTS.plan, data: { entries: action.entries } })
          : m,
      );
      return { ...nodes, [action.nodeId]: { ...n, messages: msgs, streamingIdleMs: undefined } };
    }
    case 'tool-call': {
      const n = nodes[action.nodeId];
      if (!n) return nodes;
      const msgs = n.messages.map((m) => {
        if (m.id !== action.assistantId) return m;
        return projectAssistantStreamEvent(m, n.projectId, {
          event: CHAT_STREAM_EVENTS.toolCall,
          data: {
            toolCallId: action.tool.id,
            observedAt: action.observedAt,
            title: action.tool.title,
            status: action.tool.status,
            kind: action.tool.kind,
            detail: action.tool.detail,
            inputJson: action.tool.inputJson,
            output: action.tool.output,
          },
        });
      });
      return { ...nodes, [action.nodeId]: { ...n, messages: msgs, streamingIdleMs: undefined } };
    }
    case 'image-block': {
      const n = nodes[action.nodeId];
      if (!n) return nodes;
      const msgs = n.messages.map((m) =>
        m.id === action.assistantId
          ? projectAssistantStreamEvent(m, n.projectId, {
              event: CHAT_STREAM_EVENTS.image,
              data: {
                path: action.path,
                caption: action.caption,
                mimeType: action.mimeType,
                size: action.size,
                width: action.width,
                height: action.height,
              },
            })
          : m,
      );
      return { ...nodes, [action.nodeId]: { ...n, messages: msgs, streamingIdleMs: undefined } };
    }
    case 'chat-blocks': {
      const n = nodes[action.nodeId];
      if (!n) return nodes;
      const msgs = n.messages.map((m) =>
        m.id === action.assistantId
          ? projectAssistantStreamEvent(m, n.projectId, {
              event: CHAT_STREAM_EVENTS.blocks,
              data: {
                blocks: action.blocks,
                ...(action.title !== undefined ? { title: action.title } : {}),
                fallbackText: action.fallbackText,
                ...(action.observedAt !== undefined ? { observedAt: action.observedAt } : {}),
              },
            })
          : m,
      );
      return { ...nodes, [action.nodeId]: { ...n, messages: msgs, streamingIdleMs: undefined } };
    }
    case 'tool-call-update': {
      const n = nodes[action.nodeId];
      if (!n) return nodes;
      const msgs = n.messages.map((m) => {
        if (m.id !== action.assistantId) return m;
        return projectAssistantStreamEvent(m, n.projectId, {
          event: CHAT_STREAM_EVENTS.toolCallUpdate,
          data: {
            toolCallId: action.tool.id,
            observedAt: action.observedAt,
            title: action.tool.title,
            status: action.tool.status,
            kind: action.tool.kind,
            detail: action.tool.detail,
            inputJson: action.tool.inputJson,
            output: action.tool.output,
          },
        });
      });
      return { ...nodes, [action.nodeId]: { ...n, messages: msgs, streamingIdleMs: undefined } };
    }
    case 'done': {
      const n = nodes[action.nodeId];
      if (!n) return nodes;
      const latestAssistantId = [...n.messages]
        .reverse()
        .find((message) => message.role === 'assistant')?.id;
      const isLatestAssistantTurn = latestAssistantId === action.assistantId;
      // Read before the message stops streaming: a done that names no turn counts only a live reply.
      const completion = completionAfterDone(n, action);
      const lastAssistantAt = lastAssistantAtAfterDone(n, action);
      let extractedTitle: string | null = null;
      let extractedBranchOverview: string | null = null;
      let extractedFollowUps: string[] = [];
      // Only the server's stop reason marks the answer: a Stop this window
      // asked for shows nothing until the server confirms it (cancel-recovery).
      const turnEnd = turnEndMarkOf(action.stopReason);
      const msgs = n.messages.map((m) => {
        if (m.id !== action.assistantId) return m;
        const meta = assistantMetadata(m);
        extractedTitle = meta.title;
        extractedBranchOverview = meta.branchOverview;
        extractedFollowUps = meta.followUps;
        const ended = projectAssistantStreamEvent(m, n.projectId, {
          event: CHAT_STREAM_EVENTS.done,
          data: { stopReason: action.aborted ? 'cancelled' : 'end_turn', persisted: true, completedAt: action.completedAt },
        });
        return turnEnd ? { ...ended, turnEnd } : ended;
      });
      // A new user turn may start while the previous turn drains its hidden
      // overview tail. Finalize only that older assistant message; its late
      // done must not flip the new foreground turn to idle or clear its state.
      if (!isLatestAssistantTurn) {
        return {
          ...nodes,
          [action.nodeId]: {
            ...n,
            ...completion,
            messages: msgs,
            lastAssistantAt,
            pendingUserInput: questionAfterOlderTurn(n, action.assistantId),
            backgroundTurnAssistantId:
              n.backgroundTurnAssistantId === action.assistantId
                ? undefined
                : n.backgroundTurnAssistantId,
          },
        };
      }
      // Lock the title once it exists — only fill it in if this is the
      // first turn (no title yet). See `set-title` for the same rule on
      // mid-stream title updates.
      const hasTitle = !!(n.title && n.title.trim().length > 0);
      // If the main response (or an enabled sidecar) produced no title, derive
      // one from the first user message at completion. Display-only labels do
      // not fill n.title while streaming, so they cannot block agent metadata.
      // Only chat nodes; digests title themselves from regenerated content.
      const fallbackTitle =
        !hasTitle && !extractedTitle && n.kind === 'chat'
          ? deriveTitleFromUserText(n.messages.find((m) => m.role === 'user')?.text)
          : null;
      const lockedTitle = hasTitle ? n.title : extractedTitle ?? fallbackTitle ?? n.title;
      return {
        ...nodes,
        [action.nodeId]: {
          ...n,
          ...completion,
          ...(!hasTitle && lockedTitle ? { automaticTitle: lockedTitle } : {}),
          // Persist a derived fallback title so it survives reload (the
          // sentinel/structured title is extracted backend-side; a derived one
          // is not, so the frontend must flag it for persistence).
          ...(fallbackTitle && lockedTitle === fallbackTitle
            ? { titleNeedsPersistence: true }
            : {}),
          status: 'idle',
          cancelPhase: undefined,
          activeTurnId: undefined,
          compacting: undefined,
          runtimeActivity: undefined,
          visibleResponseComplete: false,
          backgroundTurnAssistantId:
            n.backgroundTurnAssistantId === action.assistantId
              ? undefined
              : n.backgroundTurnAssistantId,
          streamingStartedAt: undefined,
          error: undefined,
          errorKind: undefined,
          errorTurnId: undefined,
          errorRecovery: undefined,
          streamingIdleMs: undefined,
          mcpServerError: undefined,
          pendingPermission: null,
          pendingUserInput: n.pendingUserInput?.resolved ? n.pendingUserInput : null,
          subagents: finalizeSubagentRoster(n.subagents, !!action.aborted),
          messages: msgs,
          lastAssistantAt,
          followUps: extractedFollowUps.length > 0 ? extractedFollowUps : n.followUps,
          ...(extractedFollowUps.length > 0 ? settleDeferredNodeFields(n, 'follow_ups') : {}),
          followUpsGenerating: false,
          // Preserve previous source when this turn produced no follow-ups (kept in sync
          // with the followUps preservation above).
          followUpsSourceMessageId:
            extractedFollowUps.length > 0 ? action.assistantId : n.followUpsSourceMessageId,
          title: lockedTitle,
          // A structured branch_overview SSE frame is canonical. The text
          // fallback parser only fires when no structured event was delivered
          // for this assistant turn.
          branchOverviewEntries: (() => {
            if (n.branchOverviewSourceMessageId === action.assistantId) return n.branchOverviewEntries;
            if (!extractedBranchOverview) return n.branchOverviewEntries;
            const prev = n.branchOverviewEntries ?? [];
            const next = appendBranchOverviewEntry(prev, extractedBranchOverview, Date.now());
            return next === prev ? prev : next;
          })(),
          branchOverview: (() => {
            if (n.branchOverviewSourceMessageId === action.assistantId) return n.branchOverview;
            if (!extractedBranchOverview) return n.branchOverview;
            const prev = n.branchOverviewEntries ?? [];
            const next = appendBranchOverviewEntry(prev, extractedBranchOverview, Date.now());
            return next === prev ? n.branchOverview : next[next.length - 1].text;
          })(),
        },
      };
    }
    case 'recover-original-result': {
      const n = nodes[action.nodeId];
      // The failed turn being checked, or the foreground runner's own turn
      // whose live replay is gone. Never a newer or older execution.
      const owned = n?.status === 'error'
        ? n.errorTurnId === action.turnId
        : n?.status === 'streaming'
          && (n.activeTurnId === undefined || n.activeTurnId === action.turnId)
          && n.messages.findLast((message) => message.role === 'assistant')?.id === action.assistantId;
      if (!n || !owned) return nodes;
      return { ...nodes, [action.nodeId]: {
        ...n,
        ...(action.cursor === 'background'
          ? { lastAppliedBackgroundTurnId: action.turnId, lastAppliedBackgroundSeq: action.lastSeq }
          : { lastAppliedTurnId: action.turnId, lastAppliedSeq: action.lastSeq }),
        messages: n.messages.map((message) => message.id === action.assistantId ? action.assistant : message),
      } };
    }
    case 'error-recovery': {
      const n = nodes[action.nodeId];
      return n ? { ...nodes, [action.nodeId]: { ...n, errorRecovery: action.state } } : nodes;
    }
    case 'error-plan': {
      const n = nodes[action.nodeId];
      // An answer about a turn the node no longer shows as failed changes nothing.
      if (!n || n.status !== 'error' || n.errorTurnId !== action.turnId || n.errorPlan === action.plan) return nodes;
      return { ...nodes, [action.nodeId]: { ...n, errorPlan: action.plan } };
    }
    case 'error': {
      const n = nodes[action.nodeId];
      if (!n) return nodes;
      const isBackgroundMetadataTail =
        n.backgroundTurnAssistantId === action.assistantId;
      const msgs = n.messages.map((m) =>
        m.id === action.assistantId
          ? projectAssistantStreamEvent(
              m,
              n.projectId,
              isBackgroundMetadataTail
                ? {
                    event: CHAT_STREAM_EVENTS.done,
                    data: { stopReason: 'end_turn', persisted: true },
                  }
                : {
                    event: CHAT_STREAM_EVENTS.error,
                    data: {
                      message: action.message, code: action.errorKind, recoverable: action.recoverable, completedAt: action.completedAt,
                      ...(action.resetsAt !== undefined ? { resetsAt: action.resetsAt } : {}),
                    },
                  },
            )
          : m,
      );
      // Hidden Overview failure must not invalidate an already-complete
      // visible answer. If a newer turn has started, preserve all of its
      // foreground status as well.
      if (isBackgroundMetadataTail) {
        return {
          ...nodes,
          [action.nodeId]: {
            ...n,
            status: n.status === 'error' ? 'idle' : n.status,
            visibleResponseComplete:
              n.status === 'idle' ? false : n.visibleResponseComplete,
            backgroundTurnAssistantId: undefined,
            messages: msgs,
            pendingUserInput: questionAfterOlderTurn(n, action.assistantId),
            followUpsGenerating: false,
          },
        };
      }
      const latestAssistantId = [...n.messages].reverse().find((message) => message.role === 'assistant')?.id;
      if (latestAssistantId && latestAssistantId !== action.assistantId) {
        return { ...nodes, [action.nodeId]: { ...n, messages: msgs, pendingUserInput: questionAfterOlderTurn(n, action.assistantId) } };
      }
      return {
        ...nodes,
        [action.nodeId]: {
          ...n,
          status: 'error',
          cancelPhase: undefined,
          activeTurnId: undefined,
          compacting: undefined,
          runtimeActivity: undefined,
          visibleResponseComplete: false,
          streamingStartedAt: undefined,
          error: humanizeDbError(action.message),
          errorKind: classifiedErrorKind(action.errorKind, action.message),
          errorTurnId: action.turnId ?? n.activeTurnId,
          errorRecovery: undefined,
          errorRecoverable: action.recoverable,
          errorCompletedAt: action.completedAt,
          errorResetsAt: action.resetsAt,
          // Asked of its backend now (turnStreamEffects failed): a continuation may wait for it.
          errorPlan: undefined,
          messages: msgs,
          streamingIdleMs: undefined,
          pendingPermission: null,
          pendingUserInput: n.pendingUserInput?.resolved ? n.pendingUserInput : null,
          followUpsGenerating: false,
        },
      };
    }
    case 'realign-assistant-id': {
      const n = nodes[action.nodeId];
      if (!n || action.fromId === action.toId) return nodes;
      if (n.messages.some((m) => m.id === action.toId)) return nodes;
      let changed = false;
      // The transcript keys rows by clientKey ?? id: keeping the first id as
      // clientKey stops the rename from remounting the bubble and placeholder.
      const msgs = n.messages.map((m) => {
        if (m.id === action.fromId) {
          changed = true;
          return { ...m, id: action.toId, clientKey: m.clientKey ?? m.id };
        }
        if (m.id === userMessageIdFor(action.fromId)) {
          changed = true;
          return { ...m, id: userMessageIdFor(action.toId), clientKey: m.clientKey ?? m.id };
        }
        return m;
      });
      if (!changed) return nodes;
      return { ...nodes, [action.nodeId]: { ...n, messages: msgs } };
    }
    case 'messages-loaded': {
      // Lazy-load install. Flip the listed placeholder nodes to loaded and
      // install their fetched bodies. Uses the same helper as hydration so the
      // two converge. NOT in NODE_ACTIVITY_ACTIONS → does not bump tree
      // lastActiveAt, and the persistence layer treats messagesLoaded/messages
      // as memory-only (never written back — messages are backend-authored).
      return applyTreeMessages(nodes, action.messagesByNode, action.pages, action.turns);
    }
    case 'messages-released': {
      // The placeholder meta hydration makes, which the next opening reads
      // again (useLazyTreeMessages). Everything beside the messages stays:
      // replay cursors, unread marks, the draft. Memory-only, like messages-loaded.
      const next = { ...nodes };
      for (const nodeId of action.nodeIds) {
        const node = next[nodeId];
        if (!node || node.messages.length === 0) continue;
        next[nodeId] = {
          ...node,
          messages: [],
          messagesLoaded: false,
          historyBefore: undefined,
          olderMessageCount: undefined,
          messageCount: nodeMessageCount(node),
          releasedLastMessageAt: node.messages.reduce((at, message) => Math.max(at, message.createdAt ?? 0), node.releasedLastMessageAt ?? 0),
        };
      }
      return next;
    }
    case 'history-page-loaded': {
      const node = nodes[action.nodeId];
      if (!node || node.historyBefore?.id !== action.expectedBefore.id
        || node.historyBefore.seq !== action.expectedBefore.seq) return nodes;
      // Older history is prepended; the live tail and its replay watermark
      // always win over any overlapping checkpoint in a late response.
      const known = new Set(node.messages.map(message => message.id));
      const messages = [...action.messages.filter(message => !known.has(message.id)), ...node.messages];
      return { ...nodes, [action.nodeId]: { ...node, messages,
        historyBefore: action.before ?? undefined, messagesLoaded: !action.before,
        olderMessageCount: action.before ? Math.max(0, action.total - messages.length) : undefined,
        messageCount: Math.max(action.total, messages.length) } };
    }
    case 'tool-calls-loaded': {
      // Backend-authored bodies, never written back (like messages-loaded).
      // Only a call still deferred is replaced: a live update owns the rest.
      const node = nodes[action.nodeId];
      if (!node) return nodes;
      let changed = false;
      const messages = node.messages.map((message) => {
        const loaded = action.byMessage[message.id];
        if (!loaded || !message.toolCalls.some((tool) => tool.deferred)) return message;
        const byId = new Map(loaded.map((tool) => [tool.id, tool]));
        let replaced = false;
        const toolCalls = message.toolCalls.map((tool) => {
          const whole = tool.deferred ? byId.get(tool.id) : undefined;
          if (!whole) return tool;
          replaced = true;
          return whole;
        });
        if (!replaced) return message;
        changed = true;
        return { ...message, toolCalls };
      });
      return changed ? { ...nodes, [action.nodeId]: { ...node, messages } } : nodes;
    }
    case 'retry-trim': {
      const n = nodes[action.nodeId];
      if (!n) return nodes;
      const msgs = retryTrimmedMessages(n.messages, action.fromIndex) as ChatNodeState['messages'];
      const liveIds = new Set(msgs.map((m) => m.id));
      const nextFollowUpsSrc =
        n.followUpsSourceMessageId && liveIds.has(n.followUpsSourceMessageId)
          ? n.followUpsSourceMessageId
          : undefined;
      return {
        ...nodes,
        [action.nodeId]: {
          ...n,
          status: 'idle',
          visibleResponseComplete: false,
          streamingStartedAt: undefined,
          error: undefined,
          errorKind: undefined,
          errorTurnId: undefined,
          errorRecovery: undefined,
          streamingIdleMs: undefined,
          messages: msgs,
          followUpsSourceMessageId: nextFollowUpsSrc,
          // Break the old session binding so the next send walks the fresh
          // path. The old session's history no longer matches after truncation;
          // the backend creates a new session and retires the orphan via its
          // idle-timeout sweep.
          chatId: null,
          resumeFingerprint: undefined,
        },
      };
    }
    case 'heartbeat': {
      const n = nodes[action.nodeId];
      if (!n || n.status !== 'streaming') return nodes;
      return { ...nodes, [action.nodeId]: { ...n, streamingIdleMs: action.idleMs } };
    }
    case 'permission-request': {
      const n = nodes[action.nodeId];
      if (!n) return nodes;
      return { ...nodes, [action.nodeId]: { ...n, pendingPermission: keepWaitStart(action.permission, n.pendingPermission, samePermission) } };
    }
    case 'permission-resolved': {
      const n = nodes[action.nodeId];
      if (!n || (action.requestId !== undefined && n.pendingPermission?.requestId !== action.requestId)) return nodes;
      return { ...nodes, [action.nodeId]: { ...n, pendingPermission: null } };
    }
    case 'user-input-request': {
      const n = nodes[action.nodeId];
      if (!n) return nodes;
      const msgs = [...n.messages];
      const lastIdx = action.assistantId ? msgs.findIndex(m => m.id === action.assistantId) : msgs.length - 1;
      if (lastIdx >= 0 && msgs[lastIdx].role === 'assistant') {
        msgs[lastIdx] = projectAssistantStreamEvent(msgs[lastIdx], n.projectId, { event: CHAT_STREAM_EVENTS.userInputRequest, data: { ...action.userInput, turnId: n.activeTurnId } });
      }
      // receivedAt: the live ask card plays its entrance only for a request that
      // just arrived; hydrated ones carry no stamp and render settled.
      const pendingUserInput = asksForRunningTurn(n, lastIdx)
        ? keepWaitStart({ ...action.userInput, receivedAt: action.userInput.receivedAt ?? Date.now() }, n.pendingUserInput, sameUserInput)
        : n.pendingUserInput;
      return { ...nodes, [action.nodeId]: { ...n, messages: msgs, pendingUserInput } };
    }
    case 'user-input-resolved': {
      const n = nodes[action.nodeId];
      if (!n) return nodes;
      const requestId = action.requestId ?? n.pendingUserInput?.requestId;
      if (requestId === undefined) return nodes;
      const interactionId = action.interactionId ?? (n.pendingUserInput?.requestId === requestId ? n.pendingUserInput.interactionId : undefined);
      const answers = action.answers ?? [];
      const msgs = n.messages.map(message => message.role !== 'assistant' ? message : projectAssistantStreamEvent(message, n.projectId,
        { event: CHAT_STREAM_EVENTS.userInputResolved, data: { requestId, interactionId, answers, outcome: action.outcome, turnId: n.activeTurnId } }));
      const pending = n.pendingUserInput;
      const matches = pending?.requestId === requestId && (!interactionId || !pending.interactionId || pending.interactionId === interactionId);
      const preserveAnswers = pending?.resolved && pending.answers.length > 0 && !answers.length;
      return { ...nodes, [action.nodeId]: { ...n, messages: msgs,
        pendingUserInput: matches && !preserveAnswers ? { ...pending, resolved: true, answers } : pending } };
    }
    case 'consume-links': {
      const n = nodes[action.nodeId];
      if (!n) return nodes;
      const prev = n.consumedLinks ?? [];
      const merged = Array.from(new Set([...prev, ...action.peerIds]));
      if (merged.length === prev.length) return nodes;
      return { ...nodes, [action.nodeId]: { ...n, consumedLinks: merged } };
    }
    case 'create-digest': {
      return {
        ...nodes,
        [action.nodeId]: {
          nodeId: action.nodeId,
          kind: 'digest',
          chatId: null,
          projectId: action.projectId,
          messages: [],
          followUps: [],
          status: 'idle',
          digest: {
            sources: action.sources,
            sourceFingerprints: {},
            content: '',
            generatedAt: 0,
            viewedAt: 0,
            status: 'idle',
          },
        },
      };
    }
    case 'digest-started': {
      const n = nodes[action.nodeId];
      if (!n || n.kind !== 'digest' || !n.digest) return nodes;
      return {
        ...nodes,
        [action.nodeId]: {
          ...n,
          digest: {
            ...n.digest,
            status: 'streaming',
            error: undefined,
            content: '',
            generation: { startedAt: Date.now(), thought: '', activity: 'Preparing digest...' },
          },
        },
      };
    }
    case 'digest-chunk': {
      const n = nodes[action.nodeId];
      if (!n || n.kind !== 'digest' || !n.digest) return nodes;
      if (n.digest.status !== 'streaming') return nodes;
      return {
        ...nodes,
        [action.nodeId]: {
          ...n,
          digest: {
            ...n.digest,
            content: n.digest.content + action.text,
            generation: n.digest.generation
              ? { ...n.digest.generation, activity: 'Writing digest...' }
              : undefined,
          },
        },
      };
    }
    case 'digest-thought':
    case 'digest-status': {
      const n = nodes[action.nodeId];
      if (!n?.digest?.generation || n.digest.status !== 'streaming') return nodes;
      const generation = n.digest.generation;
      return {
        ...nodes,
        [action.nodeId]: {
          ...n,
          digest: {
            ...n.digest,
            generation: action.type === 'digest-thought'
              ? { ...generation, thought: generation.thought + action.text, activity: 'Thinking...' }
              : { ...generation, activity: action.text },
          },
        },
      };
    }
    case 'digest-generated': {
      const n = nodes[action.nodeId];
      if (!n || n.kind !== 'digest' || !n.digest) return nodes;
      return {
        ...nodes,
        [action.nodeId]: {
          ...n,
          digest: {
            ...n.digest,
            status: 'idle',
            error: undefined,
            generation: undefined,
            content: action.content,
            sourceFingerprints: action.sourceFingerprints,
            generatedAt: action.generatedAt,
            sources: action.sources ?? n.digest.sources,
          },
        },
      };
    }
    case 'digest-error': {
      const n = nodes[action.nodeId];
      if (!n || n.kind !== 'digest' || !n.digest) return nodes;
      return {
        ...nodes,
        [action.nodeId]: {
          ...n,
          digest: { ...n.digest, status: 'error', error: action.message, generation: undefined },
        },
      };
    }
    case 'digest-set-prompt': {
      const n = nodes[action.nodeId];
      if (!n || n.kind !== 'digest' || !n.digest) return nodes;
      return {
        ...nodes,
        [action.nodeId]: {
          ...n,
          digest: { ...n.digest, customPrompt: action.customPrompt || undefined },
        },
      };
    }
    case 'digest-viewed': {
      const n = nodes[action.nodeId];
      if (!n || n.kind !== 'digest' || !n.digest) return nodes;
      if (n.digest.viewedAt >= action.viewedAt) return nodes;
      return {
        ...nodes,
        [action.nodeId]: {
          ...n,
          digest: { ...n.digest, viewedAt: action.viewedAt },
        },
      };
    }
    case 'node-viewed': {
      const n = nodes[action.nodeId];
      if (!n) return nodes;
      const seen = action.seen ? seenAllCompletions(n) : {};
      // What this view marks seen, a pane has yet to show (unreadOnOpen).
      const marked = seen.seenCompletionSeq === undefined ? 0 : seen.seenCompletionSeq - (n.seenCompletionSeq ?? 0);
      return {
        ...nodes,
        [action.nodeId]: {
          ...n,
          viewedAt: action.viewedAt,
          ...seen,
          ...(action.seen && isUnreadCandidate(n) ? { unreadOnOpen: {
            viewedAt: n.unreadOnOpen ? n.unreadOnOpen.viewedAt : n.viewedAt,
            replies: (n.unreadOnOpen?.replies ?? 0) + marked,
          } } : {}),
        },
      };
    }
    case 'unread-on-open-shown': {
      const n = nodes[action.nodeId];
      if (!n || n.unreadOnOpen === undefined) return nodes;
      const { unreadOnOpen: _unreadOnOpen, ...rest } = n;
      return { ...nodes, [action.nodeId]: rest };
    }
    case 'mark-all-read': {
      // Clear unread on every chat node with a completion the user has not
      // seen (mirrors isNodeUnread). Digest nodes track their own
      // read model (digest.viewedAt) and are left alone. Returns the same
      // reference when nothing was unread so consumers skip a re-render.
      let next: Record<string, ChatNodeState> | null = null;
      for (const id in nodes) {
        const n = nodes[id];
        if (n.kind === 'digest') continue;
        if (!hasUnseenCompletion(n)) continue;
        if (!next) next = { ...nodes };
        next[id] = { ...n, viewedAt: action.viewedAt, ...seenAllCompletions(n) };
      }
      return next ?? nodes;
    }
    case 'set-title': {
      const n = nodes[action.nodeId];
      if (!n) return nodes;
      const next = action.title.trim();
      if (!next || n.title === next) return nodes;
      // Once a chat node has a title, lock it. Subsequent turns must not
      // rewrite the sidebar label out from under the user. Digest nodes are
      // exempt — their title is derived from regenerated content.
      if (n.kind === 'chat' && n.title && n.title.trim().length > 0) return nodes;
      return {
        ...nodes,
        [action.nodeId]: {
          ...n,
          title: next,
          automaticTitle: next,
          ...(n.kind === 'digest' ? { titleNeedsPersistence: true } : {}),
        },
      };
    }
    case 'set-branch-overview': {
      const n = nodes[action.nodeId];
      if (!n) return nodes;
      const next = action.overview.trim();
      if (!next) return nodes;
      const prev = n.branchOverviewEntries ?? [];
      const entries = appendBranchOverviewEntry(prev, next, Date.now());
      if (entries === prev) {
        // A frame that repeats the stored entry still answers for its turn, so done's text fallback stays out.
        if (!action.assistantId || n.branchOverviewSourceMessageId === action.assistantId) return nodes;
        return { ...nodes, [action.nodeId]: { ...n, branchOverviewSourceMessageId: action.assistantId } };
      }
      return {
        ...nodes,
        [action.nodeId]: {
          ...n,
          branchOverviewEntries: entries,
          branchOverview: entries[entries.length - 1].text,
          ...(action.assistantId ? { branchOverviewSourceMessageId: action.assistantId } : {}),
        },
      };
    }
    case 'rename-node': {
      const n = nodes[action.nodeId];
      if (!n) return nodes;
      const next = action.title.trim();
      if (!next || n.title === next) return nodes;
      return { ...nodes, [action.nodeId]: { ...n, title: next, automaticTitle: undefined, titleNeedsPersistence: true } };
    }
    case 'pin-node': {
      const n = nodes[action.nodeId];
      if (!n) return nodes;
      return { ...nodes, [action.nodeId]: { ...n, pinnedAt: action.now } };
    }
    case 'unpin-node': {
      const n = nodes[action.nodeId];
      if (!n || n.pinnedAt === undefined) return nodes;
      const { pinnedAt: _pinnedAt, ...rest } = n;
      return { ...nodes, [action.nodeId]: rest as ChatNodeState };
    }
    case 'set-follow-ups': {
      const n = nodes[action.nodeId];
      if (!n) return nodes;
      const cleaned = action.followUps
        .map((s) => s.trim())
        .filter((s) => s.length > 0)
        .slice(0, 3);
      const lastAssistant = [...n.messages].reverse().find((m) => m.role === 'assistant');
      return {
        ...nodes,
        [action.nodeId]: {
          ...n,
          followUps: cleaned,
          ...settleDeferredNodeFields(n, 'follow_ups'),
          // Keep an explicit runtime-owned output-boundary wait active. The
          // matching follow_ups_status=completed event clears it after the
          // final visible answer block; legacy producers that never send an
          // in_progress status remain false here.
          followUpsGenerating: n.followUpsGenerating ?? false,
          followUpsSourceMessageId: lastAssistant?.id,
        },
      };
    }
    case 'visible-response-complete': {
      const n = nodes[action.nodeId];
      if (!n || n.status !== 'streaming' || n.visibleResponseComplete) return nodes;
      let matched = false;
      const messages = n.messages.map((message) => {
        if (message.id !== action.assistantId || message.role !== 'assistant') return message;
        matched = true;
        return finalizeAssistantBlocks(message);
      });
      if (!matched) return nodes;
      return {
        ...nodes,
        [action.nodeId]: {
          ...n,
          status: 'idle',
          visibleResponseComplete: true,
          backgroundTurnAssistantId: action.assistantId,
          streamingStartedAt: undefined,
          streamingIdleMs: undefined,
          messages,
        },
      };
    }
    case 'follow-ups-status': {
      const n = nodes[action.nodeId];
      if (!n) return nodes;
      // `in_progress` is the only interesting transient state — once
      // follow-ups arrive via `set-follow-ups` the flag is cleared there.
      // Terminal statuses (completed/failed) also clear the skeleton, in
      // case follow-ups never actually arrive (e.g. tool errored out).
      const next = action.status === 'in_progress';
      if ((n.followUpsGenerating ?? false) === next) return nodes;
      return { ...nodes, [action.nodeId]: { ...n, followUpsGenerating: next } };
    }
    case 'command-result': {
      const n = nodes[action.nodeId];
      if (!n || (!action.result && !n.commandResult)) return nodes;
      return { ...nodes, [action.nodeId]: { ...n, commandResult: action.result ?? undefined } };
    }
    case 'session-state': {
      const n = nodes[action.nodeId];
      const state = action.state;
      if (!n || (n.runtimeId && n.runtimeId !== state.runtimeId)) return nodes;
      if (state.version !== undefined && n.sessionState?.version !== undefined && state.version < n.sessionState.version) return nodes;
      return { ...nodes, [action.nodeId]: { ...n,
        sessionState: state,
        ...(state.currentModeId !== undefined ? { currentModeId: state.currentModeId } : {}),
        ...(state.modelId !== undefined ? { modelId: state.modelId } : {}),
        ...(state.reasoning !== undefined ? { reasoning: state.reasoning } : {}),
        ...(state.commands !== undefined ? { agentCommands: state.commands } : {}),
        ...(state.mcpErrors !== undefined ? { mcpServerError: state.mcpErrors[0] } : {}),
      } };
    }
    case 'set-commands': {
      const n = nodes[action.nodeId];
      if (!n) return nodes;
      return { ...nodes, [action.nodeId]: { ...n, agentCommands: action.commands } };
    }
    case 'add-comment': {
      const n = nodes[action.nodeId];
      if (!n) return nodes;
      const existing = n.pendingComments ?? [];
      // Idempotency guard: skip if this exact id is already present. Prevents
      // double-submit from the selection composer from creating dupes.
      if (existing.some((c) => c.id === action.comment.id)) return nodes;
      return {
        ...nodes,
        [action.nodeId]: { ...n, pendingComments: [...existing, action.comment] },
      };
    }
    case 'edit-comment': {
      const n = nodes[action.nodeId];
      if (!n || !n.pendingComments || n.pendingComments.length === 0) return nodes;
      const idx = n.pendingComments.findIndex((c) => c.id === action.commentId);
      if (idx === -1) return nodes;
      const trimmed = action.body.trim();
      if (!trimmed || trimmed === n.pendingComments[idx].body) return nodes;
      const next = [...n.pendingComments];
      next[idx] = { ...next[idx], body: trimmed };
      return { ...nodes, [action.nodeId]: { ...n, pendingComments: next } };
    }
    case 'remove-comment': {
      const n = nodes[action.nodeId];
      if (!n || !n.pendingComments || n.pendingComments.length === 0) return nodes;
      const next = n.pendingComments.filter((c) => c.id !== action.commentId);
      if (next.length === n.pendingComments.length) return nodes;
      const updated = { ...n };
      if (next.length === 0) delete updated.pendingComments;
      else updated.pendingComments = next;
      return { ...nodes, [action.nodeId]: updated };
    }
    case 'clear-comments': {
      const n = nodes[action.nodeId];
      if (!n || !n.pendingComments) return nodes;
      const updated = { ...n };
      delete updated.pendingComments;
      return { ...nodes, [action.nodeId]: updated };
    }
    case 'queue-message': {
      const n = nodes[action.nodeId];
      if (!n) return nodes;
      const existing = n.pendingQueued ?? [];
      // Idempotency guard mirroring add-comment: skip on duplicate id.
      if (existing.some((q) => q.id === action.message.id)) return nodes;
      return {
        ...nodes,
        [action.nodeId]: { ...n, pendingQueued: [...existing, action.message] },
      };
    }
    case 'queue-steering': {
      const n = nodes[action.nodeId];
      if (!n?.pendingQueued?.some((q) => q.id === action.queueId)) return nodes;
      return { ...nodes, [action.nodeId]: { ...n, pendingQueued: n.pendingQueued.map((q) => {
        if (q.id !== action.queueId) return q;
        const next = { ...q, steering: action.steering };
        if (action.steerOf === null) delete next.steerOf;
        else if (action.steerOf) next.steerOf = action.steerOf;
        return next;
      }) } };
    }
    case 'dequeue-message': {
      const n = nodes[action.nodeId];
      if (!n || !n.pendingQueued || n.pendingQueued.length === 0) return nodes;
      const next = n.pendingQueued.filter((q) => q.id !== action.messageId);
      if (next.length === n.pendingQueued.length) return nodes;
      const updated = { ...n };
      // The pause ends with the queue it paused.
      if (next.length === 0) { delete updated.pendingQueued; delete updated.queueErrored; delete updated.queueStopped; }
      else updated.pendingQueued = next;
      return { ...nodes, [action.nodeId]: updated };
    }
    case 'resume-queue': {
      const n = nodes[action.nodeId];
      if (!n?.queueErrored) return nodes;
      const updated = { ...n };
      delete updated.queueErrored;
      delete updated.queueStopped;
      return { ...nodes, [action.nodeId]: updated };
    }
    case 'mark-queue-errored': {
      const n = nodes[action.nodeId];
      if (!n) return nodes;
      // Only mark errored when there's actually a queue to pause; matching
      // the spec's "error preserves a non-empty queue" semantics.
      if (!n.pendingQueued || n.pendingQueued.length === 0) return nodes;
      if (n.queueErrored) return nodes;
      return { ...nodes, [action.nodeId]: { ...n, queueErrored: true, ...(action.stopped ? { queueStopped: true } : {}) } };
    }
    case 'set-current-mode': {
      const n = nodes[action.nodeId];
      if (!n) return nodes;
      return { ...nodes, [action.nodeId]: { ...n, currentModeId: action.currentModeId } };
    }
    case 'set-pane-width': {
      const n = nodes[action.nodeId];
      if (!n) return nodes;
      const updated = { ...n };
      if (action.width === undefined) delete updated.paneWidth;
      else updated.paneWidth = action.width;
      return { ...nodes, [action.nodeId]: updated };
    }
    case 'agent-spawn': {
      const copy = { ...nodes };
      const newlyCreated = action.nodes.filter((spawned) => !copy[spawned.nodeId]);
      for (const spawned of newlyCreated) {
        copy[spawned.nodeId] = {
          nodeId: spawned.nodeId,
          kind: 'chat',
          chatId: spawned.chatId,
          runtimeId: spawned.runtimeId,
          projectId: action.projectId,
          parentNodeId: action.parentNodeId,
          messages: [],
          messagesLoaded: true,
          followUps: [],
          title: spawned.title,
          titleNeedsPersistence: true,
          status: 'idle',
          spawnedByAgent: true,
        };
      }
      const parent = copy[action.parentNodeId] ?? nodes[action.parentNodeId];
      if (parent && newlyCreated.length > 0) {
        const msgs = parent.messages.map((m, i, arr) => {
          if (i !== arr.length - 1) return m;
          if (m.role !== 'assistant') return m;
          // Keep the chip's *title* short — the card variant renders it in a
          // non-shrinking column, so a sentence-long title overflows the card.
          // The branch names ride along as `detail` (one truncated line) and
          // `output` (the expandable full list).
          return projectAssistantStreamEvent(m, action.projectId, {
            event: CHAT_STREAM_EVENTS.toolCall,
            data: {
              toolCallId: `spawn-${Date.now()}-${newlyCreated[0]?.nodeId ?? 'na'}`,
              title: `Spawned ${newlyCreated.length} branch${newlyCreated.length === 1 ? '' : 'es'}`,
              status: 'completed',
              kind: 'other',
              detail: newlyCreated.map((n) => n.title).join(', '),
              output: newlyCreated.map((n) => `→ ${n.title}`).join('\n'),
            },
          });
        });
        copy[action.parentNodeId] = { ...parent, messages: msgs };
      }
      return copy;
    }
    case 'subagent-list-update': {
      const n = nodes[action.nodeId];
      if (!n || action.subagents.length === 0) return nodes;
      // The node roster drives live chrome (activity indicator, relayed-tool
      // filter); the message roster is the durable record. Both use the same
      // shared patch fold so replay and hydration converge.
      const targetId = subagentTargetMessageId(n, action.assistantId);
      const subagents = isLatestAssistant(n, targetId) ? mergeSubagentRoster(n.subagents, action.subagents) : n.subagents;
      const messages = targetId
        ? n.messages.map((m) => m.id === targetId
            ? projectAssistantStreamEvent(m, n.projectId, {
                event: CHAT_STREAM_EVENTS.subagentListUpdate,
                data: { subagents: action.subagents },
              })
            : m)
        : n.messages;
      return { ...nodes, [action.nodeId]: { ...n, subagents, messages } };
    }
    case 'subagent-tool-activity': {
      const n = nodes[action.nodeId];
      if (!n) return nodes;
      const { type: _type, nodeId: _nodeId, assistantId, ...payload } = action;
      const targetId = subagentTargetMessageId(n, assistantId);
      const subagents = isLatestAssistant(n, targetId) ? applySubagentActivity(n.subagents, payload) : n.subagents;
      const target = targetId ? n.messages.find((m) => m.id === targetId) : undefined;
      const projected = target?.subagents?.some((entry) => entry.sessionId === payload.subagentSessionId)
        ? projectAssistantStreamEvent(target, n.projectId, {
            event: CHAT_STREAM_EVENTS.subagentToolActivity,
            data: payload,
          })
        : target;
      const messages = projected && projected !== target && projected.subagents !== target?.subagents
        ? n.messages.map((m) => (m === target ? projected : m))
        : n.messages;
      if (subagents === n.subagents && messages === n.messages) return nodes;
      return { ...nodes, [action.nodeId]: { ...n, subagents, messages } };
    }
    case 'background-subagents-ended': {
      const n = nodes[action.nodeId];
      // Only the node of the workspace whose feed said so; not a turn, so
      // status, focus and activity are left alone.
      if (!n || n.projectId !== action.workspaceId || action.subagents.length === 0) return nodes;
      let changed = false;
      const messages = n.messages.map((m) => {
        if (m.role !== 'assistant' || !m.subagents?.length) return m;
        const subagents = endBackgroundSubagents(m.subagents, action.subagents);
        if (subagents === m.subagents) return m;
        changed = true;
        return { ...m, subagents };
      });
      const subagents = n.subagents?.length ? endBackgroundSubagents(n.subagents, action.subagents) : n.subagents;
      if (!changed && subagents === n.subagents) return nodes;
      return { ...nodes, [action.nodeId]: { ...n, messages: changed ? messages : n.messages, subagents } };
    }
    case 'context-usage': {
      const n = nodes[action.nodeId];
      if (!n || n.contextUsagePercentage === action.contextUsagePercentage) return nodes;
      return { ...nodes, [action.nodeId]: { ...n, contextUsagePercentage: action.contextUsagePercentage } };
    }
    case 'usage-summary': {
      const n = nodes[action.nodeId];
      if (!n) return nodes;
      const lastAssistantId = [...n.messages].reverse().find(m => m.role === 'assistant')?.id;
      const { type: _type, nodeId: _nodeId, assistantId: _assistantId, ...usage } = action;
      return { ...nodes, [action.nodeId]: { ...n,
        messages: n.messages.map(m => m.id === (action.assistantId ?? lastAssistantId) ? projectAssistantStreamEvent(m, n.projectId, { event: CHAT_STREAM_EVENTS.usageSummary, data: usage }) : m),
        contextUsagePercentage: !action.assistantId || action.assistantId === lastAssistantId ? action.contextUsagePercentage ?? n.contextUsagePercentage : n.contextUsagePercentage,
        usageSummary: action.assistantId && action.assistantId !== lastAssistantId ? n.usageSummary : {
          totalCredits: action.totalCredits,
          charge: action.charge,
          turnDurationMs: action.turnDurationMs,
          source: action.source,
          totalTokens: action.totalTokens,
          inputTokens: action.inputTokens,
          cachedInputTokens: action.cachedInputTokens,
          outputTokens: action.outputTokens,
          reasoningOutputTokens: action.reasoningOutputTokens,
        },
      } };
    }
    case 'cancel-phase': {
      const n = nodes[action.nodeId];
      if (!n) return nodes;
      return { ...nodes, [action.nodeId]: { ...n, cancelPhase: action.phase } };
    }
    case 'optimistic-cancel': {
      const n = nodes[action.nodeId];
      if (!n || n.status !== 'streaming') return nodes;
      // Immediately move the node to idle so the composer unlocks. The
      // backend turn is cancelled asynchronously. Stream teardown and the
      // turn-scoped cleanup observer own the eventual cancellation result.
      return {
        ...nodes,
        [action.nodeId]: {
          ...n,
          status: 'idle',
          cancelPhase: undefined,
          compacting: undefined,
          runtimeActivity: undefined,
          visibleResponseComplete: false,
          streamingStartedAt: undefined,
          streamingIdleMs: undefined,
          pendingPermission: null,
          pendingUserInput: n.pendingUserInput?.resolved ? n.pendingUserInput : null,
          followUpsGenerating: false,
        },
      };
    }
    case 'compaction': {
      const n = nodes[action.nodeId];
      if (!n) return nodes;
      return { ...nodes, [action.nodeId]: { ...n, compacting: action.active || undefined } };
    }
    case 'runtime-activity': {
      const n = nodes[action.nodeId];
      if (!n || n.status !== 'streaming') return nodes;
      if (action.assistantId && n.messages.at(-1)?.id !== action.assistantId) return nodes;
      return { ...nodes, [action.nodeId]: { ...n, runtimeActivity: action.detail } };
    }
    case 'cancel-recovery': {
      const n = nodes[action.nodeId];
      // A new send owns its own lifecycle, even if the old cancel settles late.
      if (!n || n.status !== 'idle' || n.messages.at(-1)?.id !== action.assistantId) return nodes;
      if (action.state === 'error') {
        return reduceNodes(nodes, {
          type: 'error', nodeId: action.nodeId, assistantId: action.assistantId,
          message: action.detail ?? 'Cancellation cleanup failed. Retry to check the original session.',
        });
      }
      // The Stop is confirmed: the answer says how its turn ended.
      const turnEnd = action.state === 'settled' ? turnEndMarkOf(action.stopReason) : undefined;
      return { ...nodes, [action.nodeId]: { ...n,
        runtimeActivity: action.state === 'pending' ? action.detail : undefined,
        ...(turnEnd ? { messages: n.messages.map((m) => (m.id === action.assistantId ? { ...m, turnEnd } : m)) } : {}),
      } };
    }
    case 'warning': {
      const n = nodes[action.nodeId];
      if (!n) return nodes;
      const lastAssistantId = [...n.messages].reverse().find(m => m.role === 'assistant')?.id;
      return { ...nodes, [action.nodeId]: { ...n, warning: !action.assistantId || action.assistantId === lastAssistantId ? action.warning : n.warning,
        messages: n.messages.map(m => m.id === (action.assistantId ?? lastAssistantId) ? projectAssistantStreamEvent(m, n.projectId, { event: CHAT_STREAM_EVENTS.warning, data: action.warning }) : m) } };
    }
    case 'mcp-server-error': {
      const n = nodes[action.nodeId];
      if (!n) return nodes;
      return { ...nodes, [action.nodeId]: { ...n,
        mcpServerError: { serverName: action.serverName, error: action.error },
      } };
    }
    case 'set-composer-draft': {
      const n = nodes[action.nodeId];
      if (!n) return nodes;
      const draft = action.preserveExisting
        ? mergeComposerDraft(action.draft, n.composerDraft)
        : normalizeComposerDraft(action.draft);
      if (composerDraftEqual(n.composerDraft, draft)) return nodes;
      // An edit here takes over a draft lean metadata deferred.
      const updated = { ...n, ...settleDeferredNodeFields(n, 'composer_draft') };
      if (draft) updated.composerDraft = draft;
      else delete updated.composerDraft;
      return { ...nodes, [action.nodeId]: updated };
    }
    case 'append-composer-line': {
      const n = nodes[action.nodeId];
      if (!n) return nodes;
      return reduceNodes(nodes, { type: 'set-composer-draft', nodeId: action.nodeId,
        draft: appendComposerLine(n.composerDraft ?? { value: '', mentions: [] }, action.text) });
    }
  }
}
