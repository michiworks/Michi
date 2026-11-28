import {
  reviewSourceKey, type ReviewReadStartRequest, type ReviewReadStatusDto, type ReviewSourceRef,
} from 'michi-shared';
import { backendApiBase, workspaceBackendApiBase } from '../../config/backendConnections';
import { connectionIdFromApiUrl, serverEntityId } from '../../config/backendIdentity';
import { backendFetch } from './backendRequest';

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

/** A ref with its workspace (and node) ids as the backend names them. */
function serverRef(ref: ReviewSourceRef, base: string): ReviewSourceRef {
  if (ref.kind === 'cr') return ref;
  const connectionId = connectionIdFromApiUrl(base);
  const workspaceId = serverEntityId(ref.workspaceId, connectionId);
  return ref.kind === 'turn' ? { ...ref, workspaceId, nodeId: serverEntityId(ref.nodeId, connectionId) } : { ...ref, workspaceId };
}

/** The backend that reads a source: this machine's for a CR (its review provider), the workspace's own for the rest, as services/api/review.ts. */
function readBase(ref: ReviewSourceRef): string {
  return ref.kind === 'cr' ? backendApiBase() : workspaceBackendApiBase(ref.workspaceId);
}

/** The key the backend stores a source's reads under. */
function serverReviewSourceKey(ref: ReviewSourceRef, base = backendApiBase()): string {
  return reviewSourceKey(serverRef(ref, base));
}

function statusOf(body: unknown): ReviewReadStatusDto {
  if (!isRecord(body) || typeof body.sourceKey !== 'string' || typeof body.state !== 'string') throw new Error('Michi\'s read: unexpected answer');
  return body as unknown as ReviewReadStatusDto;
}

async function failure(response: Response, what: string): Promise<Error> {
  let message = `${what}: HTTP ${response.status}`;
  try {
    const body: unknown = await response.json();
    if (isRecord(body) && typeof body.error === 'string') message = body.error;
  } catch { /* the status says enough */ }
  return new Error(message);
}

/** GET /review/reads/latest: the newest read of a source and whether one is being written. */
export async function fetchReviewRead(ref: ReviewSourceRef, signal?: AbortSignal, base = readBase(ref)): Promise<ReviewReadStatusDto> {
  const key = serverReviewSourceKey(ref, base);
  const response = await backendFetch(`${base}/review/reads/latest?sourceKey=${encodeURIComponent(key)}`, signal ? { signal } : {}, { mapPayload: false });
  if (!response.ok) throw await failure(response, 'Michi\'s read');
  return statusOf(await response.json());
}

/** POST /review/reads: start a read of the source (a running one is joined). */
export async function startReviewRead(request: ReviewReadStartRequest, signal?: AbortSignal, base = readBase(request.ref)): Promise<ReviewReadStatusDto> {
  const response = await backendFetch(`${base}/review/reads`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...request, ref: serverRef(request.ref, base) }),
    ...(signal ? { signal } : {}),
  }, { mapPayload: false });
  if (!response.ok) throw await failure(response, 'Starting Michi\'s read');
  return statusOf(await response.json());
}
