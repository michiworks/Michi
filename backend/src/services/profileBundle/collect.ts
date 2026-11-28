import { isSystemWorkspaceSettings, SERVER_PREF_KEYS } from 'michi-shared';
import { getAgentConfig } from '../agentConfig';
import { workspaceOwnerMatches } from '../agentOwner';
import { runningBuild } from '../buildInfo';
import { getCompanionSettings } from '../companion/settings';
import { getDb } from '../db';
import { readSettingsPrefs } from '../prefsConfig';
import { listLibrarySkills } from '../skills/library';
import { readMemoryMode } from '../memory/memoryRepository';
import type {
  PortableDelegation, PortableInstructions, PortableJob, PortableMemory, PortableSkill, PortableWorkspace, ProfilePayloadV1,
} from './payload';
import { collectSkillFiles } from './skillFiles';

export interface ProfileOwner {
  ownerUserId: string;
  /** The signed-in user in cloud mode, for per-user agent settings. */
  userId?: string;
  /** Cloud mode: one database and config for many accounts, so no prefs, skills or Companion. */
  cloud: boolean;
}

/**
 * Prefs that describe this machine rather than the person: a runtime that
 * needs a CLI installed here. VS Code keeps such settings (machine scope) out
 * of Settings Sync for the same reason.
 */
export const PORTABLE_PREF_KEYS: readonly string[] = SERVER_PREF_KEYS;

/** Agent settings carried; claudeConfigDir is a path on this machine. */
export const PORTABLE_AGENT_KEYS = [
  'runtime', 'provider', 'webSearchProvider', 'providerByRuntime', 'modelByRuntime', 'reasoningByRuntime',
  'nativeResumeByRuntime', 'nativeForkByRuntime', 'workflowsByRuntime',
] as const;

interface WorkspaceRowLite { id: string; name: string; backend: string | null; archived_at: number | null; settings: string | null; owner_user_id: string | null }

/** The owner's workspaces a profile may refer to: not deleted, not a system workspace (the assistant's). */
export function ownedWorkspaces(ownerUserId: string): WorkspaceRowLite[] {
  return (getDb().prepare(`SELECT id, name, backend, archived_at, settings, owner_user_id FROM workspaces
    WHERE deleted_at IS NULL AND purged_at IS NULL ORDER BY created_at`).all() as unknown as WorkspaceRowLite[])
    .filter((row) => workspaceOwnerMatches(row.owner_user_id, ownerUserId) && !isSystemWorkspaceSettings(row.settings));
}

function pick(source: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of keys) if (source[key] !== undefined) out[key] = source[key];
  return out;
}

function memories(ownerUserId: string, workspaceIds: ReadonlySet<string>): PortableMemory[] {
  const rows = getDb().prepare(`SELECT id, workspace_id, kind, body, origin, source_risk, keywords, topic, event_at, observed_at,
      valid_until, created_at FROM memories
    WHERE owner_user_id = ? AND status = 'active' AND audience = 'all' AND merged_into_id IS NULL ORDER BY row_id`)
    .all(ownerUserId) as Array<Record<string, any>>;
  return rows.filter((row) => row.workspace_id === null || workspaceIds.has(row.workspace_id)).map((row) => ({
    id: row.id,
    workspaceRef: row.workspace_id,
    kind: row.kind,
    body: row.body,
    origin: row.origin,
    sourceRisk: row.source_risk,
    keywords: row.keywords ? String(row.keywords).split('\n').filter(Boolean) : [],
    topic: row.topic,
    eventAt: row.event_at,
    observedAt: row.observed_at,
    validUntil: row.valid_until,
    createdAt: row.created_at,
  }));
}

function skills(): PortableSkill[] {
  return listLibrarySkills().map((skill) => ({ name: skill.name, enabled: skill.enabled, files: collectSkillFiles(skill.dir) }))
    .filter((skill) => skill.files.some((file) => file.path === 'SKILL.md'));
}

function delegation(ownerUserId: string, workspaceIds: ReadonlySet<string>): PortableDelegation[] {
  const rows = getDb().prepare(`SELECT scope, workspace_id, json FROM delegation_policies
    WHERE owner_user_id = ? AND scope IN ('user', 'workspace') ORDER BY scope DESC, updated_at`)
    .all(ownerUserId) as Array<{ scope: string; workspace_id: string | null; json: string }>;
  const out: PortableDelegation[] = [];
  for (const row of rows) {
    if (row.scope === 'workspace' && (!row.workspace_id || !workspaceIds.has(row.workspace_id))) continue;
    try {
      const { version: _version, ...policy } = JSON.parse(row.json) as Record<string, unknown>;
      out.push({ workspaceRef: row.scope === 'user' ? null : row.workspace_id, policy });
    } catch { /* an unreadable policy is not carried */ }
  }
  return out;
}

function instructions(ownerUserId: string, workspaceIds: ReadonlySet<string>): PortableInstructions[] {
  return (getDb().prepare(`SELECT workspace_id, text FROM meta_agent_workspace_instructions
    WHERE owner_user_id = ? AND length(trim(text)) > 0`).all(ownerUserId) as Array<{ workspace_id: string; text: string }>)
    .filter((row) => workspaceIds.has(row.workspace_id))
    .map((row) => ({ workspaceRef: row.workspace_id, text: row.text }));
}

function jobs(ownerUserId: string, workspaceIds: ReadonlySet<string>): PortableJob[] {
  const rows = getDb().prepare(`SELECT * FROM scheduled_jobs WHERE execution_kind = 'scheduled'
    AND (owner_user_id IS NULL OR owner_user_id = ?) ORDER BY created_at`).all(ownerUserId) as Array<Record<string, any>>;
  return rows.filter((row) => workspaceIds.has(row.workspace_id)).map((row) => {
    let schedule: unknown = null;
    try { schedule = JSON.parse(row.schedule); } catch { /* checked on import */ }
    return {
      workspaceRef: row.workspace_id,
      name: row.name,
      prompt: row.prompt,
      schedule,
      runtimeId: row.runtime_id,
      providerId: row.provider_id,
      modelId: row.model_id,
      reasoning: row.reasoning,
      permissionMode: row.permission_mode,
      sessionMode: row.session_mode,
      visibility: row.visibility,
      notify: row.notify === 1,
      timeoutSeconds: row.timeout_seconds,
    };
  });
}

/**
 * Companion settings as a patch patchCompanionSettings takes: without Pause
 * Michi (this machine's state) and without sources.pipeline.watch, which is
 * read from `watches` and may not be patched beside them.
 */
export function companionPatch(settings: Record<string, unknown>): Record<string, unknown> {
  const { enabled: _enabled, paused: _paused, pausedUntil: _until, ...rest } = settings;
  const sources = rest.sources && typeof rest.sources === 'object' ? { ...(rest.sources as Record<string, unknown>) } : null;
  if (sources?.pipeline && typeof sources.pipeline === 'object') {
    const { watch: _watch, ...pipeline } = sources.pipeline as Record<string, unknown>;
    sources.pipeline = pipeline;
  }
  return sources ? { ...rest, sources } : rest;
}

function companion(): Record<string, unknown> {
  return companionPatch(getCompanionSettings() as unknown as Record<string, unknown>);
}

/** Everything a profile bundle carries for this owner, before encryption. */
export function collectProfile(owner: ProfileOwner, now = Date.now()): ProfilePayloadV1 {
  const owned = ownedWorkspaces(owner.ownerUserId);
  const ids = new Set(owned.map((row) => row.id));
  const sections: ProfilePayloadV1['sections'] = {
    agent: pick(getAgentConfig(owner.userId) as unknown as Record<string, unknown>, PORTABLE_AGENT_KEYS),
    memory: { mode: readMemoryMode(owner.ownerUserId), items: memories(owner.ownerUserId, ids) },
    delegation: { items: delegation(owner.ownerUserId, ids) },
    instructions: { items: instructions(owner.ownerUserId, ids) },
    scheduledJobs: { items: jobs(owner.ownerUserId, ids) },
  };
  if (!owner.cloud) {
    sections.prefs = pick(readSettingsPrefs(), PORTABLE_PREF_KEYS);
    sections.skills = { items: skills() };
    sections.companion = companion();
  }
  const referenced = new Set<string>();
  for (const item of [...sections.memory!.items, ...sections.delegation!.items, ...sections.instructions!.items, ...sections.scheduledJobs!.items]) {
    if (item.workspaceRef) referenced.add(item.workspaceRef);
  }
  const workspaces: PortableWorkspace[] = owned.filter((row) => referenced.has(row.id))
    .map((row) => ({ ref: row.id, name: row.name, backend: row.backend ?? 'kiro', archived: row.archived_at !== null }));
  return {
    app: 'michi',
    kind: 'profile',
    payloadVersion: 1,
    exportedAt: now,
    source: { appVersion: runningBuild.version ?? null },
    workspaces,
    sections,
  };
}
