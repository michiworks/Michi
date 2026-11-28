import type { ReviewFileDiff, ReviewSource, ReviewSourceRef } from 'michi-shared';
import { backendApiBase, workspaceBackendApiBase } from '../../config/backendConnections';
import { serverEntityId } from '../../config/backendIdentity';
import { backendFetch } from './backendRequest';

/**
 * The review workbench's read side (GET /api/review/source and /api/review/file): one shape for a CR,
 * the working tree, a commit, a branch or an agent turn. A CR is read by this machine's backend, whose
 * review provider uses the user's own Authentication; a local source by the backend that holds its workspace, with
 * the workspace id that backend knows. The source comes back with the caller's own ref, so
 * reviewSourceKey(source.ref) matches the key the caller computed.
 */

export type ReviewApiErrorCode =
  | 'invalid_request' | 'not_found' | 'auth_expired' | 'unavailable' | 'upstream_error' | 'internal'
  /** The backend has no review routes (an older one), or refuses this window. */
  | 'unsupported';

/** A failed review read: `code` says what to tell the user (auth_expired: refresh your credentials). */
export class ReviewApiError extends Error {
  constructor(message: string, readonly status: number, readonly code: ReviewApiErrorCode) {
    super(message);
    this.name = 'ReviewApiError';
  }
}

const CODES: ReadonlySet<string> = new Set(['invalid_request', 'not_found', 'auth_expired', 'unavailable', 'upstream_error', 'internal']);
const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

/** What a source read may ask for: a ref, or a CR without its pair, which the backend reads as base..latest. */
export type ReviewSourceRequest = ReviewSourceRef | { kind: 'cr'; crId: string; pair?: undefined };

function endpoint(ref: ReviewSourceRequest, route: 'source' | 'file'): string {
  if (ref.kind === 'cr') return `${backendApiBase()}/review/${route}?ref=${encodeURIComponent(JSON.stringify(ref.pair ? ref : { kind: 'cr', crId: ref.crId }))}`;
  const wire: ReviewSourceRef = { ...ref, workspaceId: serverEntityId(ref.workspaceId) };
  return `${workspaceBackendApiBase(ref.workspaceId)}/review/${route}?ref=${encodeURIComponent(JSON.stringify(wire))}`;
}

async function failure(response: Response): Promise<ReviewApiError> {
  const body: unknown = await response.json().catch(() => null);
  const code = isRecord(body) && typeof body.code === 'string' && CODES.has(body.code) ? body.code as ReviewApiErrorCode : null;
  const message = isRecord(body) && typeof body.error === 'string' ? body.error : `Review request failed (${response.status})`;
  if (!code) return new ReviewApiError(message, response.status, response.status === 404 || response.status === 401 || response.status === 403 ? 'unsupported' : 'internal');
  return new ReviewApiError(message, response.status, code);
}

async function read(url: string, signal: AbortSignal | undefined): Promise<unknown> {
  const response = await backendFetch(url, signal ? { signal } : undefined, { mapPayload: false });
  if (!response.ok) throw await failure(response);
  return response.json();
}

/** The pair a base..latest CR answer names, when it is one. */
function answeredCrRef(crId: string, value: unknown): ReviewSourceRef | null {
  if (!isRecord(value) || value.kind !== 'cr' || value.crId !== crId || !isRecord(value.pair)) return null;
  const { from, to } = value.pair;
  const revision = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 1;
  if (!revision(to) || !(from === 'base' || (revision(from) && from < to))) return null;
  return { kind: 'cr', crId, pair: { from, to } };
}

/**
 * The files, threads and (for a CR) its meta; `partial.missing` names what could not be read. A CR asked
 * for without its pair comes back with the pair the backend read (base..latest).
 */
export async function fetchReviewSource(ref: ReviewSourceRequest, signal?: AbortSignal): Promise<ReviewSource> {
  const body = await read(endpoint(ref, 'source'), signal);
  if (!isRecord(body) || !Array.isArray(body.files) || !Array.isArray(body.threads)) throw new ReviewApiError('Review source: unexpected answer', 200, 'internal');
  if (ref.kind === 'cr' && !ref.pair) {
    const answered = answeredCrRef(ref.crId, body.ref);
    if (!answered) throw new ReviewApiError('Review source: unexpected answer', 200, 'internal');
    return { ...(body as unknown as ReviewSource), ref: answered };
  }
  return { ...(body as unknown as ReviewSource), ref };
}

/** One file of the source with full context (`truncated` when it was cut at the size cap). */
export async function fetchReviewFile(ref: ReviewSourceRef, path: string, signal?: AbortSignal): Promise<ReviewFileDiff> {
  const url = `${endpoint(ref, 'file')}&path=${encodeURIComponent(path)}`;
  const body = await read(url, signal);
  if (!isRecord(body) || typeof body.path !== 'string' || !Array.isArray(body.lines)) throw new ReviewApiError('Review file: unexpected answer', 200, 'internal');
  return body as unknown as ReviewFileDiff;
}
