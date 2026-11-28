import { IDEMPOTENCY_KEY_HEADER, randomUuid, readApiError, type WorkflowChangedFileDto } from 'michi-shared';
import { backendApiBase } from '../../config/backendConnections';
import { backendFetch } from './backendRequest';
import type { AgentResourceIdentity } from '../../state/agentIdentity';

export interface ContinueAgentRunActionRequest {
  version: 1;
  workspaceId: string;
  includeTask: boolean;
  includeResult: boolean;
  includeTranscript: boolean;
  fallback: 'error' | 'new_thread';
}

export interface ContinueAgentRunActionResult {
  version: 1;
  runId: string;
  workspaceId: string;
  nodeId: string;
  treeId: string;
  parentNodeId: string | null;
  mode: 'branch' | 'new_thread';
  imported: { task: boolean; result: boolean; transcript: boolean };
}

export class AgentRunActionApiError extends Error {
  constructor(readonly code: string, message: string) { super(message); this.name = 'AgentRunActionApiError'; }
}

export function createAgentRunActionOperationId(): string {
  return randomUuid();
}

async function responseJson(response: Response, operation: string): Promise<Record<string, any>> {
  const body = await response.json().catch(() => null) as Record<string, any> | null;
  if (!response.ok) {
    const { message, code } = readApiError(body);
    throw new AgentRunActionApiError(code ?? 'request_failed', message ?? `${operation} failed: ${response.status}`);
  }
  if (!body || typeof body !== 'object') throw new Error(`${operation} returned a malformed response`);
  return body;
}

export async function continueAgentRunAsBranch(identity: AgentResourceIdentity,
  request: ContinueAgentRunActionRequest, operationId: string, signal?: AbortSignal): Promise<ContinueAgentRunActionResult> {
  const payload = await responseJson(await backendFetch(`${backendApiBase(identity.backendConnectionId)}/agent-runs/${encodeURIComponent(identity.id)}/continue-as-branch`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', [IDEMPOTENCY_KEY_HEADER]: operationId },
    body: JSON.stringify(request), signal,
  }), 'continueAgentRunAsBranch');
  return payload as unknown as ContinueAgentRunActionResult;
}

/** A finished worktree Run's changes and what became of them (GET /agent-runs/:runId/changes). */
export interface AgentRunChanges {
  version: 1;
  runId: string;
  /** Disposition recorded by the backend's worktree actions. */
  status: 'pending' | 'applied' | 'discarded' | 'conflict';
  files: WorkflowChangedFileDto[];
  /** The files that did not apply, when status is conflict. */
  conflicts: string[];
  /** Why Apply could not run at all; the Run stays as it was. */
  error?: string;
}

function parseChanges(body: Record<string, any>): AgentRunChanges {
  const status = ['pending', 'applied', 'discarded', 'conflict'].includes(body.status) ? body.status : 'pending';
  const files = Array.isArray(body.files) ? body.files.filter((file: any) => file && typeof file.path === 'string').map((file: any) => ({
    path: file.path, added: Number(file.added) || 0, removed: Number(file.removed) || 0,
  })) : [];
  const conflicts = Array.isArray(body.conflicts) ? body.conflicts.filter((path: unknown): path is string => typeof path === 'string') : [];
  return { version: 1, runId: String(body.runId ?? ''), status, files, conflicts, ...(typeof body.error === 'string' ? { error: body.error } : {}) };
}

export async function getAgentRunChanges(identity: AgentResourceIdentity, workspaceId: string, signal?: AbortSignal): Promise<AgentRunChanges> {
  const query = new URLSearchParams({ workspaceId });
  const url = `${backendApiBase(identity.backendConnectionId)}/agent-runs/${encodeURIComponent(identity.id)}/changes?${query}`;
  return parseChanges(await responseJson(await backendFetch(url, { signal }), 'getAgentRunChanges'));
}
