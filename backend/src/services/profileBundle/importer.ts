import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  isMemoryKind,
  isMemoryOrigin,
  isReasoningLevel,
  isValidSkillName,
  MAINTENANCE_INSTRUCTIONS_MAX_LENGTH,
  MEMORY_BODY_MAX_CHARS,
  MEMORY_KEYWORDS_MAX_COUNT,
  PROFILE_SECTION_IDS,
  SCHEDULED_JOB_LIMITS,
  SERVER_PREF_DEFAULTS,
  validateDelegationPolicyBody,
  validateLibrarySkill,
  type ProfileBundlePreview,
  type ProfileImportResult,
  type ProfileNote,
  type ProfileNoteCode,
  type ProfileSectionId,
  type ProfileSectionPlan,
} from 'michi-shared';
import { SKILL_FILE_MAX_BYTES } from 'michi-runtime';
import { listRuntimes } from '../../agents/registry';
import { getAgentConfig, updateAgentConfig, type AgentConfig } from '../agentConfig';
import { getCompanionSettings, patchCompanionSettings, previewCompanionSettings } from '../companion/settings';
import { getDb, runInTransaction } from '../db';
import { readDelegationPolicy, writeDelegationPolicy, type DelegationTarget } from '../delegationPolicies';
import { log } from '../logger';
import { importCarriedMemories, setMemorySettings } from '../memory/memoryService';
import { readMemoryMode } from '../memory/memoryRepository';
import { requestProfileRebuild } from '../memory/userProfile';
import { readSettingsPrefs, writePrefs } from '../prefsConfig';
import { saveWorkspace } from '../repository/workspaces';
import { scheduledJobEvents } from '../scheduledJobs/events';
import { scheduledJobsFeatureEnabled } from '../scheduledJobs/feature';
import { ScheduledJobsRepository } from '../scheduledJobs/repository';
import { parseSchedule } from '../scheduledJobs/schedule';
import { runModeFields } from '../scheduledJobs/validation';
import { isWebSearchProviderId } from '../searchProviders';
import { notifySkillLibraryChanged } from '../skills/events';
import { skillLibraryRoot, skillsAvailable } from '../skills/paths';
import { updateSkillsState } from '../skills/state';
import { companionPatch, ownedWorkspaces, PORTABLE_AGENT_KEYS, PORTABLE_PREF_KEYS, type ProfileOwner } from './collect';
import type {
  PortableDelegation, PortableInstructions, PortableJob, PortableMemory, PortableSkill, PortableWorkspace, ProfilePayloadV1,
} from './payload';
import { collectSkillFiles } from './skillFiles';

/**
 * Plan, then apply, the import of a profile bundle into this Michi, for one
 * owner (owner and workspace isolation: every read and write takes the
 * owner). Merges, never replaces: memories, skills, jobs and workspaces are
 * added beside what is here; settings (prefs, agent, delegation, workspace
 * instructions, Companion) take the bundle's value where it differs.
 *
 *  - A workspace the bundle names is this Michi's workspace of the same name
 *    (letter case aside), else a new empty one that holds what belongs to it.
 *  - A memory already here (same id, or the same words in the same scope),
 *    a job already here (same name and prompt in that workspace) or a skill
 *    with the same files is left as it is; a skill of the same name and other
 *    files is kept as this Michi has it.
 *  - Scheduled jobs arrive paused: two machines must not both run them.
 *
 * Applying plans again, so what it writes matches the state it writes into.
 */

type Kind = 'add' | 'update' | 'same' | 'skip';

interface Step {
  kind: Kind;
  /** Why a skip, or a note to attach (jobs_paused). */
  note?: ProfileNoteCode;
  name?: string;
  /** A section's own setting (memory's mode), not one of its items. */
  setting?: boolean;
  /** Workspace refs an add or update needs. */
  workspaces?: string[];
  run?: (ctx: ApplyContext) => void;
}

interface SectionPlan {
  id: ProfileSectionId;
  steps: Step[];
  /** External sections write config.json or files; the others write the database in one savepoint each. */
  external: boolean;
  /** After its steps ran. */
  finish?: (ctx: ApplyContext) => void;
}

interface WorkspaceTarget {
  workspace: PortableWorkspace;
  /** This Michi's workspace of that name, or null when one is to be created. */
  existingId: string | null;
}

interface ApplyContext {
  owner: ProfileOwner;
  now: number;
  /** This Michi's id for the bundle's workspace ref, creating the workspace the first time. */
  workspaceId(ref: string): string;
  /** Runs once the section's writes are committed (an event about them). */
  afterCommit(fn: () => void): void;
}

const NAMES_SHOWN = 5;

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value as object).sort().filter((key) => (value as Record<string, unknown>)[key] !== undefined)
      .map((key) => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

const same = (a: unknown, b: unknown) => canonical(a) === canonical(b);
const sameText = (a: string, b: string) => a.replace(/\s+/gu, ' ').trim() === b.replace(/\s+/gu, ' ').trim();
const nameKey = (name: string) => name.normalize('NFKC').trim().toLowerCase();

function resolveWorkspaces(payload: ProfilePayloadV1, ownerUserId: string): Map<string, WorkspaceTarget> {
  const byName = new Map<string, { id: string; archived: boolean }>();
  for (const row of ownedWorkspaces(ownerUserId)) {
    const key = nameKey(row.name);
    const existing = byName.get(key);
    // An open workspace wins over an archived one of the same name.
    if (!existing || (existing.archived && row.archived_at === null)) byName.set(key, { id: row.id, archived: row.archived_at !== null });
  }
  const targets = new Map<string, WorkspaceTarget>();
  for (const workspace of payload.workspaces) {
    targets.set(workspace.ref, { workspace, existingId: byName.get(nameKey(workspace.name))?.id ?? null });
  }
  return targets;
}

/** The existing workspace id for a ref, null when it is to be created, undefined when the bundle does not name it. */
function existingFor(targets: Map<string, WorkspaceTarget>, ref: string): string | null | undefined {
  const target = targets.get(ref);
  return target ? target.existingId : undefined;
}

// ── Sections ──────────────────────────────────────────────────────────────────

function planPrefs(payload: ProfilePayloadV1, owner: ProfileOwner): SectionPlan | null {
  const incoming = payload.sections.prefs;
  if (!incoming) return null;
  if (owner.cloud) return { id: 'prefs', external: true, steps: Object.keys(incoming).map(() => ({ kind: 'skip', note: 'unavailable' })) };
  const current = readSettingsPrefs();
  const changed: Record<string, unknown> = {};
  const steps: Step[] = [];
  for (const [key, value] of Object.entries(incoming)) {
    if (!PORTABLE_PREF_KEYS.includes(key)) { steps.push({ kind: 'skip', note: 'unavailable', name: key }); continue; }
    const here = current[key] ?? (SERVER_PREF_DEFAULTS as Record<string, unknown>)[key];
    if (same(here, value)) { steps.push({ kind: 'same', name: key }); continue; }
    changed[key] = value;
    steps.push({ kind: 'update', name: key });
  }
  return {
    id: 'prefs', external: true, steps,
    finish: () => { if (Object.keys(changed).length) writePrefs(changed); },
  };
}

function stringMap(value: unknown, accept: (entry: unknown) => boolean): Record<string, any> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).filter(([key, entry]) => key && accept(entry)));
}

/**
 * The bundle's agent settings this backend accepts, as a patch: only for
 * runtimes registered here (a choice for one this Michi does not run would
 * leave new chats on an unknown runtime), with values of the right type.
 */
function agentPatch(incoming: Record<string, unknown>, registered: ReadonlySet<string>): { patch: Partial<AgentConfig>; unavailable: Set<string> } {
  const patch: Record<string, unknown> = {};
  const unavailable = new Set<string>();
  if (typeof incoming.runtime === 'string' && incoming.runtime) {
    if (registered.has(incoming.runtime)) patch.runtime = incoming.runtime; else unavailable.add('runtime');
  }
  if (typeof incoming.provider === 'string' && incoming.provider) patch.provider = incoming.provider;
  if (incoming.webSearchProvider === null || isWebSearchProviderId(incoming.webSearchProvider)) patch.webSearchProvider = incoming.webSearchProvider;
  const strings = (entry: unknown) => typeof entry === 'string' && entry.length > 0;
  const booleans = (entry: unknown) => typeof entry === 'boolean';
  const maps: Array<[string, (entry: unknown) => boolean]> = [
    ['providerByRuntime', strings], ['modelByRuntime', strings], ['reasoningByRuntime', isReasoningLevel],
    ['nativeResumeByRuntime', booleans], ['nativeForkByRuntime', booleans], ['workflowsByRuntime', booleans],
  ];
  for (const [key, accept] of maps) {
    const typed = stringMap(incoming[key], accept);
    if (!typed || !Object.keys(typed).length) continue;
    const here = Object.fromEntries(Object.entries(typed).filter(([runtime]) => registered.has(runtime)));
    if (Object.keys(here).length) patch[key] = here; else unavailable.add(key);
  }
  return { patch: patch as Partial<AgentConfig>, unavailable };
}

function planAgent(payload: ProfilePayloadV1, owner: ProfileOwner): SectionPlan | null {
  const incoming = payload.sections.agent;
  if (!incoming) return null;
  const { patch, unavailable } = agentPatch(incoming, new Set(listRuntimes().map((runtime) => runtime.id)));
  const current = getAgentConfig(owner.userId) as unknown as Record<string, unknown>;
  const steps: Step[] = [];
  const changed: Record<string, unknown> = {};
  for (const key of PORTABLE_AGENT_KEYS) {
    if (!(key in incoming)) continue;
    const raw = incoming[key];
    // An empty map carries nothing: no runtime has a choice in it.
    if (raw && typeof raw === 'object' && !Array.isArray(raw) && !Object.keys(raw).length) continue;
    if (unavailable.has(key)) { steps.push({ kind: 'skip', note: 'unavailable', name: key }); continue; }
    if (!(key in patch)) { steps.push({ kind: 'skip', note: 'invalid', name: key }); continue; }
    const value = (patch as Record<string, unknown>)[key];
    // Maps merge into this Michi's (updateAgentConfig), so only their entries are compared.
    const here = value && typeof value === 'object'
      ? Object.fromEntries(Object.keys(value).map((entry) => [entry, (current[key] as Record<string, unknown> | undefined)?.[entry]]))
      : current[key];
    if (same(here, value)) { steps.push({ kind: 'same', name: key }); continue; }
    changed[key] = value;
    steps.push({ kind: 'update', name: key });
  }
  return {
    id: 'agent', external: true, steps,
    finish: () => { if (Object.keys(changed).length) updateAgentConfig(changed as Partial<AgentConfig>, owner.userId); },
  };
}

function planMemory(payload: ProfilePayloadV1, owner: ProfileOwner, targets: Map<string, WorkspaceTarget>): SectionPlan | null {
  const section = payload.sections.memory;
  if (!section) return null;
  // Any of the owner's ids, superseded ones too: a memory corrected here must not come back in its old words.
  const rows = getDb().prepare('SELECT id, workspace_id, body, status FROM memories WHERE owner_user_id = ?')
    .all(owner.ownerUserId) as Array<{ id: string; workspace_id: string | null; body: string; status: string }>;
  const ids = new Set(rows.map((row) => row.id));
  const current = rows.filter((row) => row.status !== 'superseded');
  const steps: Step[] = [];
  const mode = section.mode === 'auto' || section.mode === 'off' ? section.mode : null;
  const currentMode = readMemoryMode(owner.ownerUserId) ?? 'auto';
  if (mode && mode !== currentMode) {
    steps.push({ kind: 'update', setting: true, run: () => setMemorySettings(owner.ownerUserId, { mode }) });
  }
  const adds: Array<{ item: PortableMemory }> = [];
  for (const item of section.items) {
    const existing = item.workspaceRef === null ? null : existingFor(targets, item.workspaceRef);
    if (existing === undefined) { steps.push({ kind: 'skip', note: 'workspace_missing' }); continue; }
    const body = item.body.trim();
    if (!isMemoryKind(item.kind) || !isMemoryOrigin(item.origin) || !body || body.length > MEMORY_BODY_MAX_CHARS
      || item.keywords.length > MEMORY_KEYWORDS_MAX_COUNT) {
      steps.push({ kind: 'skip', note: 'invalid' });
      continue;
    }
    if (ids.has(item.id)) { steps.push({ kind: 'same' }); continue; }
    // A new workspace holds no memory yet; anywhere else, the same words in the same scope are this memory.
    if (existing !== null || item.workspaceRef === null) {
      if (current.some((row) => row.workspace_id === existing && sameText(row.body, item.body))) { steps.push({ kind: 'same' }); continue; }
    }
    adds.push({ item });
    steps.push({ kind: 'add', workspaces: item.workspaceRef ? [item.workspaceRef] : [] });
  }
  return {
    id: 'memory', external: false, steps,
    finish: (ctx) => {
      if (!adds.length) return;
      const result = importCarriedMemories(owner.ownerUserId, adds.map(({ item }) => ({
        ...item, workspaceId: item.workspaceRef === null ? null : ctx.workspaceId(item.workspaceRef),
      })));
      if (result.added.length) requestProfileRebuild(owner.ownerUserId, ctx.now);
      if (!result.invalid) return;
      // Counted as they were written: what memoryService refused is not an add.
      let left = result.invalid;
      for (const step of [...steps].reverse()) {
        if (left && step.kind === 'add') { step.kind = 'skip'; step.note = 'invalid'; step.workspaces = []; left -= 1; }
      }
      log.warn('workspace', 'profile import skipped unreadable memories', { count: result.invalid });
    },
  };
}

const SKILL_STAGING_PREFIX = '.import-';

/** A carried path as relative POSIX segments inside the skill folder, or null when it would leave it or is not a file path. */
function skillSegments(relative: string): string[] | null {
  if (!relative || relative.length > 1024 || relative.includes('\0') || relative.includes('\\')
    || path.posix.isAbsolute(relative) || path.win32.isAbsolute(relative)) return null;
  const segments = path.posix.normalize(relative).split('/');
  if (segments.some((segment) => !segment || segment === '.' || segment === '..' || segment === '.git')) return null;
  return segments;
}

/** The skill's files under their normalized paths, or null when one is unsafe, repeated, or SKILL.md is missing or invalid. */
function checkedSkillFiles(skill: PortableSkill): Array<{ segments: string[]; bytes: Buffer }> | null {
  if (!isValidSkillName(skill.name)) return null;
  const files: Array<{ segments: string[]; bytes: Buffer }> = [];
  const seen = new Set<string>();
  for (const file of skill.files) {
    const segments = skillSegments(file.path);
    if (!segments) return null;
    const key = segments.join('/');
    if (seen.has(key)) return null;
    seen.add(key);
    files.push({ segments, bytes: Buffer.from(file.data, 'base64') });
  }
  const main = files.find((file) => file.segments.length === 1 && file.segments[0] === 'SKILL.md');
  if (!main || main.bytes.length > SKILL_FILE_MAX_BYTES
    || validateLibrarySkill({ name: skill.name, content: main.bytes.toString('utf8') }).length) return null;
  return files;
}

function filesDigest(files: ReadonlyArray<{ path: string; data: string }>): string {
  const hash = createHash('sha256');
  for (const file of [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))) {
    hash.update(path.posix.normalize(file.path)).update('\0').update(Buffer.from(file.data, 'base64')).update('\0');
  }
  return hash.digest('hex');
}

function writeSkill(name: string, files: ReadonlyArray<{ segments: string[]; bytes: Buffer }>, enabled: boolean): void {
  const root = skillLibraryRoot();
  const target = path.join(root, name);
  fs.mkdirSync(root, { recursive: true });
  // Staged beside the library and moved whole, as createLibrarySkill does: no half-written skill is ever listed.
  const staged = path.join(root, `${SKILL_STAGING_PREFIX}${name}.${randomBytes(6).toString('hex')}.tmp`);
  try {
    fs.mkdirSync(staged);
    for (const file of files) {
      const full = path.join(staged, ...file.segments);
      if (!full.startsWith(staged + path.sep)) throw new Error('A skill file is outside its folder');
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, file.bytes, { flag: 'wx' });
    }
    if (fs.existsSync(target)) throw new Error(`A skill named ${name} appeared meanwhile`);
    // Off before it is listed, when it was off where it came from.
    if (!enabled) updateSkillsState((state) => ({ ...state, library: { ...state.library, [name]: { enabled: false as const } } }));
    fs.renameSync(staged, target);
  } finally {
    fs.rmSync(staged, { recursive: true, force: true });
  }
}

function planSkills(payload: ProfilePayloadV1, owner: ProfileOwner): SectionPlan | null {
  const section = payload.sections.skills;
  if (!section) return null;
  if (owner.cloud || !skillsAvailable()) {
    return { id: 'skills', external: true, steps: section.items.map((skill) => ({ kind: 'skip', note: 'unavailable', name: skill.name })) };
  }
  const steps: Step[] = [];
  const names = new Set<string>();
  let written = 0;
  for (const skill of section.items) {
    const files = names.has(skill.name) ? null : checkedSkillFiles(skill);
    if (!files) { steps.push({ kind: 'skip', note: 'invalid', name: skill.name }); continue; }
    names.add(skill.name);
    const dir = path.join(skillLibraryRoot(), skill.name);
    if (fs.existsSync(dir)) {
      steps.push(filesDigest(collectSkillFiles(dir)) === filesDigest(skill.files)
        ? { kind: 'same', name: skill.name } : { kind: 'skip', note: 'skills_kept', name: skill.name });
      continue;
    }
    const step: Step = {
      kind: 'add', name: skill.name,
      // One skill that cannot be written does not stop the others.
      run: () => {
        try { writeSkill(skill.name, files, skill.enabled); written += 1; }
        catch (error) {
          step.kind = 'skip';
          step.note = 'invalid';
          log.warn('workspace', 'profile import could not write a skill', { skill: skill.name, error: String(error) });
        }
      },
    };
    steps.push(step);
  }
  return {
    id: 'skills', external: true, steps,
    finish: () => { if (written) notifySkillLibraryChanged(); },
  };
}

function policyBody(policy: Record<string, unknown> | null | undefined): Record<string, unknown> | null {
  if (!policy) return null;
  const { version: _v, scope: _s, scopeId: _id, revision: _r, updatedAt: _u, ...body } = policy;
  return body;
}

function planDelegation(payload: ProfilePayloadV1, owner: ProfileOwner, targets: Map<string, WorkspaceTarget>): SectionPlan | null {
  const section = payload.sections.delegation;
  if (!section) return null;
  const steps: Step[] = [];
  for (const item of section.items as PortableDelegation[]) {
    const validated = validateDelegationPolicyBody(item.policy);
    if (!validated.ok) { steps.push({ kind: 'skip', note: 'invalid' }); continue; }
    const body = validated.policy as unknown as Record<string, unknown>;
    const existing = item.workspaceRef === null ? null : existingFor(targets, item.workspaceRef);
    if (existing === undefined) { steps.push({ kind: 'skip', note: 'workspace_missing' }); continue; }
    const name = item.workspaceRef === null ? undefined : targets.get(item.workspaceRef)!.workspace.name;
    const target: DelegationTarget | null = item.workspaceRef === null ? { scope: 'user' } : existing ? { scope: 'workspace', workspaceId: existing } : null;
    const current = target ? readDelegationPolicy(owner.ownerUserId, target) : null;
    if (current && same(policyBody(current as unknown as Record<string, unknown>), body)) { steps.push({ kind: 'same', name }); continue; }
    steps.push({
      kind: current ? 'update' : 'add', name, workspaces: item.workspaceRef ? [item.workspaceRef] : [],
      run: (ctx) => {
        const writeTarget: DelegationTarget = item.workspaceRef === null ? { scope: 'user' } : { scope: 'workspace', workspaceId: ctx.workspaceId(item.workspaceRef) };
        const now = readDelegationPolicy(owner.ownerUserId, writeTarget);
        const result = writeDelegationPolicy(owner.ownerUserId, writeTarget, body, now?.revision ?? null, ctx.now);
        if (!result.ok) throw new Error(`The delegation policy was not written (${result.code})`);
      },
    });
  }
  return { id: 'delegation', external: false, steps };
}

function planInstructions(payload: ProfilePayloadV1, owner: ProfileOwner, targets: Map<string, WorkspaceTarget>): SectionPlan | null {
  const section = payload.sections.instructions;
  if (!section) return null;
  const steps: Step[] = [];
  for (const item of section.items as PortableInstructions[]) {
    const existing = existingFor(targets, item.workspaceRef);
    if (existing === undefined) { steps.push({ kind: 'skip', note: 'workspace_missing' }); continue; }
    const name = targets.get(item.workspaceRef)!.workspace.name;
    const text = item.text.slice(0, MAINTENANCE_INSTRUCTIONS_MAX_LENGTH);
    const current = existing ? getDb().prepare('SELECT text FROM meta_agent_workspace_instructions WHERE workspace_id = ? AND owner_user_id = ?')
      .get(existing, owner.ownerUserId) as { text: string } | undefined : undefined;
    if (current && current.text === text) { steps.push({ kind: 'same', name }); continue; }
    steps.push({
      kind: current?.text ? 'update' : 'add', name, workspaces: [item.workspaceRef],
      run: (ctx) => {
        getDb().prepare(`INSERT INTO meta_agent_workspace_instructions (workspace_id, owner_user_id, text, revision, updated_at) VALUES (?, ?, ?, 1, ?)
          ON CONFLICT (workspace_id, owner_user_id) DO UPDATE SET text = excluded.text, revision = revision + 1, updated_at = excluded.updated_at`)
          .run(ctx.workspaceId(item.workspaceRef), owner.ownerUserId, text, ctx.now);
      },
    });
  }
  return { id: 'instructions', external: false, steps };
}

const PERMISSION_MODES = new Set(['ask', 'trust', 'yolo']);
const SESSION_MODES = new Set(['fresh', 'persistent']);
const VISIBILITIES = new Set(['workspace', 'scheduled']);

function planJobs(payload: ProfilePayloadV1, owner: ProfileOwner, targets: Map<string, WorkspaceTarget>): SectionPlan | null {
  const section = payload.sections.scheduledJobs;
  if (!section) return null;
  // Rows would never run where the scheduler is off (cloud mode, MICHI_SCHEDULED_JOBS=0).
  if (owner.cloud || !scheduledJobsFeatureEnabled()) {
    return { id: 'scheduledJobs', external: false, steps: section.items.map((item) => ({ kind: 'skip', note: 'unavailable', name: item.name })) };
  }
  const steps: Step[] = [];
  const repository = new ScheduledJobsRepository();
  let room = SCHEDULED_JOB_LIMITS.maxJobs - repository.countJobs();
  for (const item of section.items as PortableJob[]) {
    const existing = existingFor(targets, item.workspaceRef);
    if (existing === undefined) { steps.push({ kind: 'skip', note: 'workspace_missing', name: item.name }); continue; }
    // As the scheduler's own validation (scheduledJobs/validation.ts) would store it.
    const name = item.name.trim().slice(0, SCHEDULED_JOB_LIMITS.name).trim();
    const runMode = item.runMode ?? 'interactive';
    if (runMode !== 'interactive' && runMode !== 'unattended') {
      steps.push({ kind: 'skip', note: 'invalid', name }); continue;
    }
    let schedule;
    try { schedule = parseSchedule(item.schedule, Date.now()); } catch { steps.push({ kind: 'skip', note: 'invalid', name }); continue; }
    if (!PERMISSION_MODES.has(item.permissionMode) || !SESSION_MODES.has(item.sessionMode) || !VISIBILITIES.has(item.visibility)
      || !name || !item.prompt.trim() || item.prompt.length > SCHEDULED_JOB_LIMITS.prompt) {
      steps.push({ kind: 'skip', note: 'invalid', name });
      continue;
    }
    try {
      runModeFields(runMode, { sessionMode: item.sessionMode as never, permissionMode: item.permissionMode as never, visibility: item.visibility as never });
    } catch { steps.push({ kind: 'skip', note: 'invalid', name }); continue; }
    if (existing && getDb().prepare(`SELECT 1 FROM scheduled_jobs WHERE workspace_id = ? AND execution_kind = 'scheduled'
        AND (owner_user_id IS NULL OR owner_user_id = ?) AND name = ? AND prompt = ?`).get(existing, owner.ownerUserId, name, item.prompt)) {
      steps.push({ kind: 'same', name });
      continue;
    }
    if (room <= 0) { steps.push({ kind: 'skip', note: 'invalid', name }); continue; }
    room -= 1;
    const timeoutSeconds = Math.min(SCHEDULED_JOB_LIMITS.maxTimeoutSeconds, Math.max(SCHEDULED_JOB_LIMITS.minTimeoutSeconds, Math.round(item.timeoutSeconds)));
    steps.push({
      kind: 'add', note: 'jobs_paused', name, workspaces: [item.workspaceRef],
      run: (ctx) => {
        const id = `job-${randomBytes(12).toString('hex')}`;
        const workspaceId = ctx.workspaceId(item.workspaceRef);
        repository.insertJob({
          id, ownerUserId: null, workspaceId, name, prompt: item.prompt,
          schedule: schedule!, runtimeId: item.runtimeId, providerId: item.providerId, modelId: item.modelId, reasoning: item.reasoning,
          // Skipping every approval is a choice made on that machine: here a carried job asks to be trusted at most.
          permissionMode: (item.permissionMode === 'yolo' ? 'trust' : item.permissionMode) as never,
          sessionMode: item.sessionMode as never, visibility: item.visibility as never, runMode,
          persistentNodeId: null, notify: item.notify, enabled: false, autoPaused: false, consecutiveFailures: 0,
          timeoutSeconds, nextRunAt: null, lastRunAt: null, lastStatus: null, lastError: null,
          createdAt: ctx.now, updatedAt: ctx.now,
        });
        ctx.afterCommit(() => scheduledJobEvents.publishChange({ change: 'created', jobId: id, workspaceId, at: ctx.now }));
      },
    });
  }
  return { id: 'scheduledJobs', external: false, steps };
}

function planCompanion(payload: ProfilePayloadV1, owner: ProfileOwner): SectionPlan | null {
  const incoming = payload.sections.companion;
  if (!incoming) return null;
  if (owner.cloud) return { id: 'companion', external: false, steps: [{ kind: 'skip', note: 'unavailable' }] };
  const current = companionPatch(getCompanionSettings() as unknown as Record<string, unknown>);
  const patch = companionPatch(incoming);
  let next: Record<string, unknown>;
  // What patchCompanionSettings would make of it (it merges nested sources), through its own validation.
  try { next = companionPatch(previewCompanionSettings(patch) as unknown as Record<string, unknown>); }
  catch { return { id: 'companion', external: false, steps: [{ kind: 'skip', note: 'invalid' }] }; }
  if (same(current, next)) return { id: 'companion', external: false, steps: [{ kind: 'same' }] };
  return { id: 'companion', external: false, steps: [{ kind: 'update', run: (ctx) => { patchCompanionSettings(patch, ctx.now); } }] };
}

// ── Plan and apply ────────────────────────────────────────────────────────────

function planAll(payload: ProfilePayloadV1, owner: ProfileOwner): { targets: Map<string, WorkspaceTarget>; sections: SectionPlan[] } {
  const targets = resolveWorkspaces(payload, owner.ownerUserId);
  const sections = [
    planPrefs(payload, owner),
    planAgent(payload, owner),
    planMemory(payload, owner, targets),
    planSkills(payload, owner),
    planDelegation(payload, owner, targets),
    planInstructions(payload, owner, targets),
    planJobs(payload, owner, targets),
    planCompanion(payload, owner),
  ].filter((section): section is SectionPlan => section !== null);
  return { targets, sections };
}

function summarize(section: SectionPlan, targets: Map<string, WorkspaceTarget>, dropped = 0): ProfileSectionPlan {
  const count = (kind: Kind) => section.steps.filter((step) => step.kind === kind).length;
  const notes = new Map<ProfileNoteCode, ProfileNote>();
  const note = (code: ProfileNoteCode, name?: string) => {
    const entry = notes.get(code) ?? { code, count: 0 };
    entry.count += 1;
    if (name && (entry.names ??= []).length < NAMES_SHOWN && !entry.names.includes(name)) entry.names.push(name);
    notes.set(code, entry);
  };
  const created = new Set<string>();
  for (const step of section.steps) {
    if (step.note) note(step.note, step.name);
    if (step.kind === 'add' || step.kind === 'update') {
      for (const ref of step.workspaces ?? []) if (targets.get(ref)?.existingId === null) created.add(ref);
    }
  }
  if (dropped) for (let i = 0; i < dropped; i += 1) note('invalid');
  if (created.size) {
    notes.set('workspaces_created', {
      code: 'workspaces_created', count: created.size,
      names: [...created].slice(0, NAMES_SHOWN).map((ref) => targets.get(ref)!.workspace.name),
    });
  }
  return {
    id: section.id,
    total: section.steps.filter((step) => !step.setting).length + dropped,
    add: count('add'), update: count('update'), same: count('same'), skip: count('skip') + dropped,
    notes: [...notes.values()],
  };
}

function ordered<T extends { id: ProfileSectionId }>(values: T[]): T[] {
  return [...values].sort((a, b) => PROFILE_SECTION_IDS.indexOf(a.id) - PROFILE_SECTION_IDS.indexOf(b.id));
}

export function previewProfileImport(payload: ProfilePayloadV1, owner: ProfileOwner,
  dropped: Partial<Record<string, number>> = {}): ProfileBundlePreview {
  const { targets, sections } = planAll(payload, owner);
  return {
    exportedAt: payload.exportedAt,
    sourceVersion: payload.source.appVersion,
    sections: ordered(sections.map((section) => summarize(section, targets, dropped[section.id] ?? 0))),
  };
}

/**
 * Applies the chosen sections. Each database section commits on its own (a
 * savepoint), so one that fails leaves the others; a workspace it created is
 * gone with it and is created again by the next section that needs it.
 */
export function applyProfileImport(payload: ProfilePayloadV1, owner: ProfileOwner, chosen: ReadonlySet<ProfileSectionId>,
  now = Date.now()): ProfileImportResult {
  const results: ProfileSectionPlan[] = [];
  const failed: ProfileImportResult['failed'] = [];
  const createdIds = new Map<string, string>();
  const run = (section: SectionPlan, targets: Map<string, WorkspaceTarget>) => {
    const createdHere: string[] = [];
    let after: Array<() => void> = [];
    const planned = section.steps.map((step) => ({ kind: step.kind, note: step.note, workspaces: step.workspaces }));
    const ctx: ApplyContext = {
      owner, now,
      afterCommit: (fn) => { after.push(fn); },
      workspaceId: (ref) => {
        const target = targets.get(ref);
        if (!target) throw new Error('The bundle names no such workspace');
        if (target.existingId) return target.existingId;
        // Two refs of one name (letter case aside) share the workspace, as they would share an existing one.
        const key = nameKey(target.workspace.name);
        const known = createdIds.get(key);
        if (known) return known;
        let id: string;
        do id = `p-${now}-${randomBytes(8).toString('hex')}`;
        while (getDb().prepare('SELECT 1 FROM workspaces WHERE id = ?').get(id));
        saveWorkspace({
          id, name: target.workspace.name, created_at: now, updated_at: now, settings: null,
          archived_at: target.workspace.archived ? now : null, backend: target.workspace.backend,
          owner_user_id: owner.cloud ? owner.ownerUserId : null, folders: '[]',
        });
        createdIds.set(key, id);
        createdHere.push(key);
        return id;
      },
    };
    const forget = () => {
      for (const key of createdHere) createdIds.delete(key);
      createdHere.length = 0;
    };
    // runInTransaction runs this again after a busy rollback: each attempt starts from the plan, with nothing created.
    const write = () => {
      forget();
      after = [];
      section.steps.forEach((step, index) => Object.assign(step, planned[index]));
      for (const step of section.steps) step.run?.(ctx);
      section.finish?.(ctx);
    };
    try {
      if (section.external) write(); else runInTransaction(write);
    } catch (error) {
      forget();
      failed.push({ id: section.id, error: error instanceof Error ? error.message : String(error) });
      log.warn('workspace', 'profile import section failed', { section: section.id, error: String(error) });
      return;
    }
    results.push(summarize(section, targets));
    for (const fn of after) {
      try { fn(); } catch (error) { log.warn('workspace', 'profile import follow-up failed', { section: section.id, error: String(error) }); }
    }
  };
  // Database sections first, each planned against the state the previous ones left; then config files and skills.
  for (const external of [false, true]) {
    for (const id of PROFILE_SECTION_IDS) {
      if (!chosen.has(id)) continue;
      // Planned again for each section: a workspace an earlier one created now matches by name.
      const { targets, sections } = planAll(payload, owner);
      const section = sections.find((candidate) => candidate.id === id && candidate.external === external);
      if (section) run(section, targets);
    }
  }
  return {
    sections: ordered(results),
    failed,
    reload: results.some((section) => section.add + section.update > 0),
  };
}
