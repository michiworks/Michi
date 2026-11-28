import {
  AGENT_RUN_LIMITS, isDelegatedSubagentRun, latestRunPermissionDenial,
  type AgentRunDtoV1, type AgentRunInteractionDtoV1, type JsonValue, type RunPermissionDenial,
} from 'michi-shared';

function fields(value: JsonValue | undefined) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

export function deniedTool(request: JsonValue): string {
  const data = fields(request);
  for (const name of [fields(data.approval).toolName, data.toolName, data.tool, data.title, request]) {
    if (typeof name === 'string' && name.trim()) return name.trim().slice(0, AGENT_RUN_LIMITS.receiptText);
  }
  return 'Unidentified tool';
}

export function permissionDenialFromEvent(payload: JsonValue): RunPermissionDenial | null {
  const { tool, reason } = fields(payload);
  return typeof tool === 'string' && typeof reason === 'string' ? { tool, reason } : null;
}

interface DenialSource {
  latestPermissionDenial(owner: string, runId: string, throughSeq: number): RunPermissionDenial | null;
  listInteractions?(owner: string, runId: string): AgentRunInteractionDtoV1[];
}

/** Broker decisions need no interaction row. Pre-upgrade decisions exist only on those rows. */
export function lastDeniedRunPermission(run: AgentRunDtoV1, source: DenialSource): RunPermissionDenial | null {
  if (!isDelegatedSubagentRun(run)) return null;
  const denial = run.resultBundle?.permissionDenial ?? source.latestPermissionDenial(run.ownerUserId, run.id, run.latestEventSeq);
  if (denial) return denial;
  const legacy = latestRunPermissionDenial(source.listInteractions?.(run.ownerUserId, run.id) ?? []);
  if (!legacy) return null;
  const { reason } = fields(legacy.response);
  const { detail } = fields(legacy.request);
  return { tool: deniedTool(legacy.request), reason: [detail, typeof reason === 'string' ? reason : 'Permission denied.']
    .filter((part): part is string => typeof part === 'string' && !!part).join(' — ') };
}

export function withPermissionDenial(text: string, denial?: RunPermissionDenial | null): string {
  if (!denial) return text;
  return [text, `Permission denied: ${denial.tool} — ${denial.reason}`].filter(Boolean).join('\n');
}
