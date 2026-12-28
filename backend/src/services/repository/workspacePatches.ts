import type { SQLInputValue } from 'node:sqlite';
import {
  TREE_PATCH_FIELDS, WORKSPACE_PATCH_FIELDS, WORKSPACE_SETTINGS_PATCH_FIELDS,
  mergeServerOwnedSettings, parseWorkspaceSettings,
} from 'michi-shared';
import { getDb } from '../db';
import { DomainError } from '../domainErrors';
import { recordTreeRowChange, recordWorkspaceRowChange } from '../structureEvents';
import { isWorkspaceTombstoned } from './tombstones';
import type { TreeRow } from './trees';
import type { WorkspaceRow } from './workspaces';

type WorkspaceField = typeof WORKSPACE_PATCH_FIELDS[number];
type TreeField = typeof TREE_PATCH_FIELDS[number];
type SettingsField = typeof WORKSPACE_SETTINGS_PATCH_FIELDS[number];
type Validator = (value: unknown) => boolean;
interface FieldRule<Row> { column: keyof Row; valid: Validator }
type WriteOutcome = 'applied' | 'existing' | 'skipped';

const string: Validator = (value) => typeof value === 'string';
const nullableString: Validator = (value) => value === null || string(value);
const number: Validator = (value) => typeof value === 'number' && Number.isFinite(value);
const nullableNumber: Validator = (value) => value === null || number(value);
const nonBlankString: Validator = (value) => typeof value === 'string' && value.trim().length > 0;

const settingsValidators: Record<SettingsField, Validator> = {
  instructions: nullableString,
  aiGlobalContext: (value) => value === false || value === null,
};

function invalidField(field: string): never {
  throw new DomainError('invalid_argument', 'invalid_workspace_write_field', `invalid workspace write field ${field}`);
}

function validateSettings(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  for (const [key, field] of Object.entries(value)) {
    if (!Object.hasOwn(settingsValidators, key) || !settingsValidators[key as SettingsField](field)) invalidField(`settings.${key}`);
  }
  return true;
}

const workspaceFields: Record<WorkspaceField, FieldRule<WorkspaceRow>> = {
  name: { column: 'name', valid: nonBlankString },
  cwd: { column: 'cwd', valid: nullableString },
  folders: { column: 'folders', valid: nullableString },
  active_tree_id: { column: 'active_tree_id', valid: nullableString },
  pinned_at: { column: 'pinned_at', valid: nullableNumber },
  archived_at: { column: 'archived_at', valid: nullableNumber },
  deleted_at: { column: 'deleted_at', valid: nullableNumber },
  settings: { column: 'settings', valid: validateSettings },
};

const treeFields: Record<TreeField, FieldRule<TreeRow>> = {
  name: { column: 'name', valid: nullableString },
  archived_at: { column: 'archived_at', valid: nullableNumber },
  pinned_at: { column: 'pinned_at', valid: nullableNumber },
  root_node_id: { column: 'root_node_id', valid: nonBlankString },
};

function validateFields<Row, Field extends string>(
  payload: Record<string, unknown>, fields: readonly Field[], rules: Record<Field, FieldRule<Row>>,
): void {
  const allowed = new Set<string>(fields);
  for (const [key, value] of Object.entries(payload)) {
    if (key === 'id') continue;
    if (!allowed.has(key) || !rules[key as Field].valid(value)) invalidField(key);
  }
}

const workspaceCreateFields = [...WORKSPACE_PATCH_FIELDS, 'created_at', 'updated_at'] as const;
const workspaceCreateRules: Record<typeof workspaceCreateFields[number], FieldRule<WorkspaceRow>> = {
  ...workspaceFields,
  settings: { column: 'settings', valid: nullableString },
  created_at: { column: 'created_at', valid: number },
  updated_at: { column: 'updated_at', valid: number },
};
const treeCreateFields = [...TREE_PATCH_FIELDS, 'workspace_id', 'last_active_at', 'created_at'] as const;
const treeCreateRules: Record<typeof treeCreateFields[number], FieldRule<TreeRow>> = {
  ...treeFields,
  workspace_id: { column: 'workspace_id', valid: nonBlankString },
  last_active_at: { column: 'last_active_at', valid: number },
  created_at: { column: 'created_at', valid: number },
};

function readWorkspace(id: string): WorkspaceRow | undefined {
  return getDb().prepare('SELECT * FROM workspaces WHERE id = ?').get(id) as WorkspaceRow | undefined;
}

function readTree(id: string): TreeRow | undefined {
  return getDb().prepare('SELECT * FROM trees WHERE id = ?').get(id) as TreeRow | undefined;
}

/** These writers run inside applyWorkspaceCommands' transaction, including row diffs and settings merges. */
export function createWorkspaceRow(id: string, payload: Record<string, unknown>, ownerUserId?: string | null): WriteOutcome {
  validateFields(payload, workspaceCreateFields, workspaceCreateRules);
  const before = readWorkspace(id);
  if (before?.purged_at != null) return 'skipped';
  if (before) return 'existing';
  getDb().prepare(`
    INSERT INTO workspaces (id, name, cwd, folders, active_tree_id, created_at, updated_at, settings,
      deleted_at, archived_at, pinned_at, backend, owner_user_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'kiro', ?)
    ON CONFLICT(id) DO NOTHING
  `).run(id, (payload.name as string | undefined) ?? 'Untitled', (payload.cwd as SQLInputValue) ?? null,
    (payload.folders as SQLInputValue) ?? null, (payload.active_tree_id as SQLInputValue) ?? null,
    (payload.created_at as number | undefined) ?? Date.now(), (payload.updated_at as number | undefined) ?? Date.now(),
    mergeServerOwnedSettings(null, payload.settings as string | null | undefined),
    (payload.deleted_at as SQLInputValue) ?? null, (payload.archived_at as SQLInputValue) ?? null,
    (payload.pinned_at as SQLInputValue) ?? null, ownerUserId ?? null);
  recordWorkspaceRowChange(null, readWorkspace(id)!);
  return 'applied';
}

export function patchWorkspaceRow(id: string, payload: Record<string, unknown>): WriteOutcome {
  validateFields(payload, WORKSPACE_PATCH_FIELDS, workspaceFields);
  const before = readWorkspace(id);
  if (!before || before.purged_at != null) return 'skipped';
  const sets: string[] = [];
  const params: SQLInputValue[] = [];
  for (const field of WORKSPACE_PATCH_FIELDS) {
    if (!Object.hasOwn(payload, field)) continue;
    sets.push(`${workspaceFields[field].column} = ?`);
    if (field === 'settings') {
      const settings = { ...parseWorkspaceSettings(before.settings) };
      const patch = payload.settings as Record<SettingsField, unknown>;
      for (const key of WORKSPACE_SETTINGS_PATCH_FIELDS) {
        if (!Object.hasOwn(patch, key)) continue;
        if (patch[key] === null || (key === 'instructions' && patch[key] === '')) delete settings[key];
        else settings[key] = patch[key];
      }
      params.push(Object.keys(settings).length > 0 ? JSON.stringify(settings) : null);
    } else params.push(payload[field] as SQLInputValue);
  }
  sets.push('updated_at = ?');
  params.push(Date.now(), id);
  getDb().prepare(`UPDATE workspaces SET ${sets.join(', ')} WHERE id = ?`).run(...params);
  recordWorkspaceRowChange(before, readWorkspace(id)!);
  return 'applied';
}

export function createTreeRow(id: string, workspaceId: string, payload: Record<string, unknown>): WriteOutcome {
  validateFields(payload, treeCreateFields, treeCreateRules);
  if (isWorkspaceTombstoned(workspaceId)) return 'skipped';
  if (readTree(id)) return 'existing';
  getDb().prepare(`
    INSERT INTO trees (id, workspace_id, root_node_id, name, archived_at, pinned_at, last_active_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO NOTHING
  `).run(id, workspaceId, (payload.root_node_id as string | undefined) ?? '',
    (payload.name as SQLInputValue) ?? null, (payload.archived_at as SQLInputValue) ?? null,
    (payload.pinned_at as SQLInputValue) ?? null, (payload.last_active_at as number | undefined) ?? Date.now(),
    (payload.created_at as number | undefined) ?? Date.now());
  recordTreeRowChange(null, readTree(id)!);
  return 'applied';
}

export function patchTreeRow(id: string, workspaceId: string, payload: Record<string, unknown>): WriteOutcome {
  validateFields(payload, TREE_PATCH_FIELDS, treeFields);
  const before = readTree(id);
  if (!before || isWorkspaceTombstoned(workspaceId)) return 'skipped';
  const sets: string[] = [];
  const params: SQLInputValue[] = [];
  for (const field of TREE_PATCH_FIELDS) {
    if (!Object.hasOwn(payload, field)) continue;
    sets.push(`${treeFields[field].column} = ?`);
    params.push(payload[field] as SQLInputValue);
  }
  if (payload.archived_at === null && before.archived_at != null) {
    sets.push('last_active_at = MAX(last_active_at, ?)');
    params.push(Date.now());
  }
  if (sets.length > 0) {
    params.push(id);
    getDb().prepare(`UPDATE trees SET ${sets.join(', ')} WHERE id = ?`).run(...params);
    recordTreeRowChange(before, readTree(id)!);
  }
  return 'applied';
}
