import { Router, type Request, type RequestHandler, type Response } from 'express';
import {
  REMOTE_COMMENT_REF, REVIEW_DRAFT_LIMITS, REVIEW_TOGGLE_KINDS, crSourceOf, reviewDraftTarget,
  type ReviewAnchor, type ReviewDraftKind, type ReviewDraftInput, type ReviewHandoffAck, type ReviewSendRequest,
} from 'michi-shared';
import { requestOwnerUserId } from '../services/accessPolicy';
import { getNodeSessionBinding } from '../services/dbRepository';
import {
  countLiveReviewDrafts, deleteReviewDraft, findLiveToggle, getReviewDraft, insertReviewDraft, listReviewDrafts,
  LOCAL_REVIEW_OWNER, updateReviewDraftText, type NewReviewDraft,
} from '../services/review/draftsRepository';
import type { ReviewSendService } from '../services/review/send';
import { localOnlyGuard } from './middleware/localOnly';
import { requireRequestAccess } from './middleware/sessionAccess';

/**
 * The review tray and its one Send (services/review/). Desktop only: Send
 * writes to review service with this machine's review provider, so only this machine's own
 * app, or its authenticated remote owner, may reach these routes, and each
 * draft belongs to the owner and the chat it was made in.
 *
 *   GET    /review-drafts[?chatNodeId=]      the live drafts
 *   POST   /review-drafts                    add one (a toggle already there answers it)
 *   PATCH  /review-drafts/:id                { text }
 *   DELETE /review-drafts/:id
 *   POST   /review-drafts/send/prepare       { chatNodeId } → the approval preview
 *   POST   /review-drafts/send               { chatNodeId, ids, foreign, digest } → results, or 409
 *   POST   /review-drafts/handoff/ack        { chatNodeId, ids, outcome }
 */

const reviewLocalOnly = localOnlyGuard('Review drafts require local or authenticated remote access', { allowAuthenticatedRemote: true });

const KINDS: ReadonlySet<string> = new Set<ReviewDraftKind>(['reply', 'resolve', 'reopen', 'comment', 'post', 'desc', 'fix', 'ask', 'apply', 'dismiss']);
const DRAFT_ID = /^[A-Za-z0-9_-]{8,128}$/;
const NODE_ID = /^[A-Za-z0-9._:-]{1,200}$/;
const SOURCE_KEY = /^(cr|worktree|commit|branch|turn):[^\s]{1,500}$/;
const TEXT_KINDS: ReadonlySet<string> = new Set(['reply', 'comment', 'ask', 'desc', 'post', 'apply']);

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const short = (value: unknown, max: number): value is string => typeof value === 'string' && value.length > 0 && value.length <= max && !/[\u0000-\u001f]/.test(value);

function ownerOf(req: Request): string {
  return requestOwnerUserId(req) ?? LOCAL_REVIEW_OWNER;
}

/** The chat's workspace when the caller may use it, else null (404). */
function chatWorkspace(req: Request, chatNodeId: unknown): string | null {
  if (typeof chatNodeId !== 'string' || !NODE_ID.test(chatNodeId)) return null;
  const binding = getNodeSessionBinding(chatNodeId, req.user?.id ?? null);
  return binding && binding.nodeId === chatNodeId ? binding.workspaceId : null;
}

function lines(value: unknown, what: string): string | null {
  if (!Array.isArray(value) || value.length > REVIEW_DRAFT_LIMITS.contextLinesMax) return `${what} must list at most ${REVIEW_DRAFT_LIMITS.contextLinesMax} lines`;
  return value.every((line) => typeof line === 'string' && line.length <= REVIEW_DRAFT_LIMITS.lineTextMax) ? null : `${what} lines are too long`;
}

const lineNumber = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 10_000_000;

/** A ReviewAnchor with known fields only, or why not. */
function anchorOf(value: unknown): ReviewAnchor | string {
  if (!isRecord(value)) return 'anchor must be an object';
  const allowed = ['remoteLocation', 'path', 'side', 'startLine', 'endLine', 'revision', 'lineText', 'contextBefore', 'contextAfter', 'fileHash'];
  const extra = Object.keys(value).find((key) => !allowed.includes(key));
  if (extra) return `Unknown anchor field: ${extra}`;
  if (!short(value.path, REVIEW_DRAFT_LIMITS.pathMax)) return 'anchor.path is required';
  if (value.side !== 'old' && value.side !== 'new') return 'anchor.side must be old or new';
  if (!lineNumber(value.startLine) || !lineNumber(value.endLine) || value.endLine < value.startLine) return 'anchor lines must be line numbers';
  if (value.revision !== undefined && (!lineNumber(value.revision) || value.revision < 1)) return 'anchor.revision must be a revision';
  if (typeof value.lineText !== 'string' || value.lineText.length > REVIEW_DRAFT_LIMITS.lineTextMax) return 'anchor.lineText is required';
  const context = lines(value.contextBefore, 'contextBefore') ?? lines(value.contextAfter, 'contextAfter');
  if (context) return context;
  if (value.remoteLocation !== undefined && !short(value.remoteLocation, REVIEW_DRAFT_LIMITS.pathMax)) return 'anchor.remoteLocation is too long';
  if (value.fileHash !== undefined && !short(value.fileHash, 128)) return 'anchor.fileHash is too long';
  return {
    path: value.path,
    side: value.side,
    startLine: value.startLine,
    endLine: value.endLine,
    lineText: value.lineText,
    contextBefore: [...value.contextBefore as string[]],
    contextAfter: [...value.contextAfter as string[]],
    ...(value.revision !== undefined ? { revision: value.revision as number } : {}),
    ...(value.remoteLocation !== undefined ? { remoteLocation: value.remoteLocation as string } : {}),
    ...(value.fileHash !== undefined ? { fileHash: value.fileHash as string } : {}),
  };
}

/** The draft a card asked for, or why it cannot be one. */
export function reviewDraftInputOf(body: unknown): ReviewDraftInput | string {
  if (!isRecord(body)) return 'Request body must be a JSON object';
  const allowed = ['id', 'kind', 'sourceKey', 'chatNodeId', 'threadId', 'findingId', 'anchor', 'text', 'fromMichiDraft'];
  const extra = Object.keys(body).find((key) => !allowed.includes(key));
  if (extra) return `Unknown field: ${extra}`;
  if (typeof body.id !== 'string' || !DRAFT_ID.test(body.id)) return 'id must be 8 to 128 letters, digits, - or _';
  if (typeof body.kind !== 'string' || !KINDS.has(body.kind)) return 'kind is not a review draft kind';
  const kind = body.kind as ReviewDraftKind;
  if (typeof body.sourceKey !== 'string' || body.sourceKey.length > REVIEW_DRAFT_LIMITS.sourceKeyMax || !SOURCE_KEY.test(body.sourceKey)) return 'sourceKey must be a review source key';
  if (typeof body.chatNodeId !== 'string' || !NODE_ID.test(body.chatNodeId)) return 'chatNodeId is required';
  if (body.threadId !== undefined && !short(body.threadId, REVIEW_DRAFT_LIMITS.idMax)) return 'threadId is too long';
  if (body.findingId !== undefined && !short(body.findingId, REVIEW_DRAFT_LIMITS.idMax)) return 'findingId is too long';
  if (body.fromMichiDraft !== undefined && typeof body.fromMichiDraft !== 'boolean') return 'fromMichiDraft must be true or false';
  const max = kind === 'desc' ? REVIEW_DRAFT_LIMITS.descriptionMax : REVIEW_DRAFT_LIMITS.textMax;
  if (body.text !== undefined && (typeof body.text !== 'string' || body.text.length > max)) return `text must be at most ${max} characters`;
  const text = typeof body.text === 'string' ? body.text : undefined;
  if (TEXT_KINDS.has(kind) && !text?.trim()) return `A ${kind} draft needs its text`;
  if (!TEXT_KINDS.has(kind) && kind !== 'fix' && text !== undefined) return `A ${kind} draft has no text`;
  let anchor: ReviewAnchor | undefined;
  if (body.anchor !== undefined) {
    const parsed = anchorOf(body.anchor);
    if (typeof parsed === 'string') return parsed;
    anchor = parsed;
  }
  const threadId = body.threadId as string | undefined;
  const findingId = body.findingId as string | undefined;
  // CR items write to review service: they name a CR source, and a thread by its review service ref.
  if (reviewDraftTarget(kind) === 'cr') {
    if (!crSourceOf(body.sourceKey)) return `A ${kind} draft belongs to a CR source`;
    if ((kind === 'reply' || kind === 'resolve' || kind === 'reopen') && !(threadId && REMOTE_COMMENT_REF.test(threadId))) return `A ${kind} draft names its CR thread by its first comment's ref, like r2p6`;
    if (kind === 'post' && !findingId) return 'A post draft names the finding it posts';
  }
  if (kind === 'fix' && !threadId && !findingId) return 'A fix draft names its thread or finding';
  if ((kind === 'apply' || kind === 'dismiss') && !findingId) return `A ${kind} draft names its finding`;
  return {
    id: body.id,
    kind,
    sourceKey: body.sourceKey,
    chatNodeId: body.chatNodeId,
    ...(threadId ? { threadId } : {}),
    ...(findingId ? { findingId } : {}),
    ...(anchor ? { anchor } : {}),
    ...(text !== undefined ? { text } : {}),
    ...(body.fromMichiDraft || kind === 'post' ? { fromMichiDraft: true } : {}),
  };
}

function idList(value: unknown, max: number): string[] | null {
  if (!Array.isArray(value) || value.length > max) return null;
  return value.every((id) => typeof id === 'string' && id.length <= 200) ? value as string[] : null;
}

function sendRequestOf(body: unknown): ReviewSendRequest | string {
  if (!isRecord(body)) return 'Request body must be a JSON object';
  const extra = Object.keys(body).find((key) => !['chatNodeId', 'ids', 'foreign', 'digest'].includes(key));
  if (extra) return `Unknown field: ${extra}`;
  if (typeof body.chatNodeId !== 'string') return 'chatNodeId is required';
  const ids = idList(body.ids, REVIEW_DRAFT_LIMITS.perChatMax);
  const foreign = idList(body.foreign, 500);
  if (!ids || !ids.length) return 'ids must list the approved drafts';
  if (!foreign) return 'foreign must list the review service drafts shown';
  if (typeof body.digest !== 'string' || !/^[0-9a-f]{16,64}$/.test(body.digest)) return 'digest is required';
  return { chatNodeId: body.chatNodeId, ids, foreign, digest: body.digest };
}

const invalid = (res: Response, error: string) => res.status(400).json({ error, code: 'invalid_request' });
const notFound = (res: Response) => res.status(404).json({ error: 'Not found', code: 'not_found' });

export function setupReviewDraftRoutes(deps: { send: () => ReviewSendService }): Router {
  const router = Router();
  const guard: RequestHandler[] = [requireRequestAccess, ...reviewLocalOnly];
  const noStore: RequestHandler = (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); };

  router.get('/review-drafts', ...guard, noStore, (req, res) => {
    const chatNodeId = req.query.chatNodeId;
    if (chatNodeId !== undefined && !chatWorkspace(req, chatNodeId)) { notFound(res); return; }
    res.json({ drafts: listReviewDrafts(ownerOf(req), typeof chatNodeId === 'string' ? { chatNodeId } : {}) });
  });

  router.post('/review-drafts', ...guard, noStore, (req, res) => {
    const input = reviewDraftInputOf(req.body);
    if (typeof input === 'string') { invalid(res, input); return; }
    const workspaceId = chatWorkspace(req, input.chatNodeId);
    if (!workspaceId) { notFound(res); return; }
    const owner = ownerOf(req);
    const existing = getReviewDraft(owner, input.id);
    if (existing) {
      // The same add again (a retried request) answers the draft; another one under its id is refused.
      if (existing.chatNodeId === input.chatNodeId && existing.kind === input.kind && (existing.text ?? '') === (input.text ?? '')) {
        res.json({ draft: existing });
      } else {
        res.status(409).json({ error: 'That draft id is taken', code: 'id_taken' });
      }
      return;
    }
    if (REVIEW_TOGGLE_KINDS.has(input.kind)) {
      const toggle = findLiveToggle(owner, input.chatNodeId, input.kind, input.threadId ?? null, input.findingId ?? null);
      if (toggle) { res.json({ draft: toggle }); return; }
    }
    if (countLiveReviewDrafts(owner, input.chatNodeId) >= REVIEW_DRAFT_LIMITS.perChatMax) {
      res.status(409).json({ error: 'The tray is full', code: 'tray_full' });
      return;
    }
    const row: NewReviewDraft = { ...input, workspaceId };
    const draft = insertReviewDraft(owner, row, Date.now());
    if (!draft) { res.status(409).json({ error: 'That draft id is taken', code: 'id_taken' }); return; }
    res.status(201).json({ draft });
  });

  router.patch('/review-drafts/:id', ...guard, noStore, (req, res) => {
    const body: unknown = req.body;
    if (!isRecord(body) || Object.keys(body).some((key) => key !== 'text')) { invalid(res, 'Only text can change'); return; }
    const owner = ownerOf(req);
    const current = getReviewDraft(owner, String(req.params.id));
    if (!current || !chatWorkspace(req, current.chatNodeId)) { notFound(res); return; }
    const max = current.kind === 'desc' ? REVIEW_DRAFT_LIMITS.descriptionMax : REVIEW_DRAFT_LIMITS.textMax;
    if (typeof body.text !== 'string' || !body.text.trim() || body.text.length > max || !TEXT_KINDS.has(current.kind)) {
      invalid(res, `text must be 1 to ${max} characters, on a draft that has text`);
      return;
    }
    const updated = updateReviewDraftText(owner, current.id, body.text, Date.now());
    if (updated === 'not_found') { notFound(res); return; }
    if (updated === 'busy') { res.status(409).json({ error: 'The draft is being sent', code: 'draft_busy' }); return; }
    res.json({ draft: updated });
  });

  router.delete('/review-drafts/:id', ...guard, noStore, (req, res) => {
    const owner = ownerOf(req);
    const current = getReviewDraft(owner, String(req.params.id));
    if (!current || !chatWorkspace(req, current.chatNodeId)) { notFound(res); return; }
    const removed = deleteReviewDraft(owner, current.id);
    if (removed === 'not_found') { notFound(res); return; }
    if (removed === 'busy') { res.status(409).json({ error: 'The draft is being sent', code: 'draft_busy' }); return; }
    res.status(204).end();
  });

  router.post('/review-drafts/send/prepare', ...guard, noStore, async (req, res) => {
    const chatNodeId = isRecord(req.body) ? req.body.chatNodeId : undefined;
    if (!chatWorkspace(req, chatNodeId)) { notFound(res); return; }
    const controller = new AbortController();
    res.on('close', () => { if (!res.writableEnded) controller.abort(); });
    try {
      res.json(await deps.send().prepare(ownerOf(req), chatNodeId as string, controller.signal));
    } catch {
      if (!res.headersSent) res.status(500).json({ error: 'The tray could not be checked', code: 'internal' });
    }
  });

  router.post('/review-drafts/send', ...guard, noStore, async (req, res) => {
    const request = sendRequestOf(req.body);
    if (typeof request === 'string') { invalid(res, request); return; }
    if (!chatWorkspace(req, request.chatNodeId)) { notFound(res); return; }
    // A Send runs to its end once it starts: a closed window does not cut a write off between its state and its answer.
    try {
      const outcome = await deps.send().send(ownerOf(req), request);
      if (!outcome.ok) {
        res.status(409).json({ error: 'The tray changed or is busy', code: outcome.conflict });
        return;
      }
      res.json(outcome.result);
    } catch {
      if (!res.headersSent) res.status(500).json({ error: 'Send failed', code: 'internal' });
    }
  });

  router.post('/review-drafts/handoff/ack', ...guard, noStore, (req, res) => {
    const body: unknown = req.body;
    if (!isRecord(body) || (body.outcome !== 'delivered' && body.outcome !== 'released')) { invalid(res, 'outcome must be delivered or released'); return; }
    const ids = idList(body.ids, REVIEW_DRAFT_LIMITS.perChatMax);
    if (!ids) { invalid(res, 'ids must list drafts'); return; }
    if (!chatWorkspace(req, body.chatNodeId)) { notFound(res); return; }
    const ack: ReviewHandoffAck = { chatNodeId: body.chatNodeId as string, ids, outcome: body.outcome };
    res.json({ ids: deps.send().ack(ownerOf(req), ack) });
  });

  return router;
}
