import type {
  ReviewDraftInput, ReviewDraftRecord, ReviewHandoffAck, ReviewSendConflict, ReviewSendPreview, ReviewSendRequest, ReviewSendResult,
} from 'michi-shared';
import { backendApiBase } from '../../config/backendConnections';
import { backendFetch } from './backendRequest';

/**
 * The review tray on this machine's backend (routes/reviewDrafts.ts): always
 * the local one, whose review provider writes to review service with the user's own
 * Authentication. 'unsupported' when it has no such route (a cloud or an older
 * backend) or refuses this window.
 */

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const json = { 'Content-Type': 'application/json' };
const url = (route: string) => `${backendApiBase()}${route}`;

export class ReviewDraftsError extends Error {
  constructor(readonly status: number, readonly code: string | null, message: string) {
    super(message);
    this.name = 'ReviewDraftsError';
  }
}

async function failure(response: Response, what: string): Promise<ReviewDraftsError> {
  let code: string | null = null;
  try {
    const body: unknown = await response.json();
    if (isRecord(body) && typeof body.code === 'string') code = body.code;
  } catch {
    // No JSON body: the status says it.
  }
  return new ReviewDraftsError(response.status, code, `${what}: HTTP ${response.status}`);
}

const isDraft = (value: unknown): value is ReviewDraftRecord =>
  isRecord(value) && typeof value.id === 'string' && typeof value.kind === 'string' && typeof value.chatNodeId === 'string' && typeof value.state === 'string';

export async function fetchReviewDrafts(signal?: AbortSignal): Promise<ReviewDraftRecord[] | 'unsupported'> {
  const response = await backendFetch(url('/review-drafts'), signal ? { signal } : undefined, { mapPayload: false });
  if (response.status === 404 || response.status === 401 || response.status === 403) return 'unsupported';
  if (!response.ok) throw await failure(response, 'Review drafts');
  const body: unknown = await response.json();
  const drafts = isRecord(body) ? body.drafts : null;
  return Array.isArray(drafts) ? drafts.filter(isDraft) : [];
}

export async function addReviewDraft(input: ReviewDraftInput): Promise<ReviewDraftRecord> {
  const response = await backendFetch(url('/review-drafts'), { method: 'POST', headers: json, body: JSON.stringify(input) }, { mapPayload: false });
  if (!response.ok) throw await failure(response, 'Add review draft');
  const body: unknown = await response.json();
  if (!isRecord(body) || !isDraft(body.draft)) throw new ReviewDraftsError(response.status, null, 'Add review draft: unexpected answer');
  return body.draft;
}

export async function editReviewDraft(id: string, text: string): Promise<ReviewDraftRecord> {
  const response = await backendFetch(url(`/review-drafts/${encodeURIComponent(id)}`), { method: 'PATCH', headers: json, body: JSON.stringify({ text }) }, { mapPayload: false });
  if (!response.ok) throw await failure(response, 'Edit review draft');
  const body: unknown = await response.json();
  if (!isRecord(body) || !isDraft(body.draft)) throw new ReviewDraftsError(response.status, null, 'Edit review draft: unexpected answer');
  return body.draft;
}

export async function removeReviewDraft(id: string): Promise<void> {
  const response = await backendFetch(url(`/review-drafts/${encodeURIComponent(id)}`), { method: 'DELETE' }, { mapPayload: false });
  if (response.status === 404) return;
  if (!response.ok) throw await failure(response, 'Remove review draft');
}

export async function prepareReviewSend(chatNodeId: string, signal?: AbortSignal): Promise<ReviewSendPreview> {
  const response = await backendFetch(url('/review-drafts/send/prepare'), {
    method: 'POST', headers: json, body: JSON.stringify({ chatNodeId }), ...(signal ? { signal } : {}),
  }, { mapPayload: false });
  if (!response.ok) throw await failure(response, 'Check review drafts');
  return await response.json() as ReviewSendPreview;
}

export type ReviewSendAnswer = { ok: true; result: ReviewSendResult } | { ok: false; conflict: ReviewSendConflict };

export async function sendReviewDrafts(request: ReviewSendRequest): Promise<ReviewSendAnswer> {
  const response = await backendFetch(url('/review-drafts/send'), { method: 'POST', headers: json, body: JSON.stringify(request) }, { mapPayload: false });
  if (response.status === 409) {
    const error = await failure(response, 'Send');
    return { ok: false, conflict: (error.code as ReviewSendConflict | null) ?? 'tray_changed' };
  }
  if (!response.ok) throw await failure(response, 'Send');
  return { ok: true, result: await response.json() as ReviewSendResult };
}

export async function ackReviewHandoff(ack: ReviewHandoffAck): Promise<void> {
  const response = await backendFetch(url('/review-drafts/handoff/ack'), { method: 'POST', headers: json, body: JSON.stringify(ack) }, { mapPayload: false });
  if (!response.ok) throw await failure(response, 'Hand-off');
}
