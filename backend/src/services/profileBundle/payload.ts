import { ProfileBundleError } from './errors';

/**
 * The decrypted content of a profile bundle (payloadVersion 1). Workspace
 * ids are the exporting Michi's, used only as references (`workspaceRef`)
 * between its items: an import matches them to its own workspaces by name.
 */
export interface ProfilePayloadV1 {
  app: 'michi';
  kind: 'profile';
  payloadVersion: 1;
  exportedAt: number;
  source: { appVersion: string | null };
  workspaces: PortableWorkspace[];
  sections: ProfileSections;
}

export interface ProfileSections {
  prefs?: Record<string, unknown>;
  agent?: Record<string, unknown>;
  memory?: { mode: string | null; items: PortableMemory[] };
  skills?: { items: PortableSkill[] };
  delegation?: { items: PortableDelegation[] };
  instructions?: { items: PortableInstructions[] };
  scheduledJobs?: { items: PortableJob[] };
  companion?: Record<string, unknown>;
}

export interface PortableWorkspace {
  ref: string;
  name: string;
  backend: string;
  archived: boolean;
}

export interface PortableMemory {
  id: string;
  workspaceRef: string | null;
  kind: string;
  body: string;
  origin: string;
  sourceRisk: string | null;
  keywords: string[];
  topic: string | null;
  eventAt: number | null;
  observedAt: number | null;
  validUntil: number | null;
  createdAt: number;
}

export interface PortableSkillFile {
  /** POSIX path relative to the skill folder; SKILL.md is one of them. */
  path: string;
  /** Base64. */
  data: string;
}

export interface PortableSkill {
  name: string;
  enabled: boolean;
  files: PortableSkillFile[];
}

export interface PortableDelegation {
  /** null: the user's policy. */
  workspaceRef: string | null;
  /** The policy body (validateDelegationPolicyBody's input). */
  policy: Record<string, unknown>;
}

export interface PortableInstructions {
  workspaceRef: string;
  text: string;
}

export interface PortableJob {
  workspaceRef: string;
  name: string;
  prompt: string;
  schedule: unknown;
  runtimeId: string | null;
  providerId: string | null;
  modelId: string | null;
  reasoning: string | null;
  permissionMode: string;
  sessionMode: string;
  visibility: string;
  notify: boolean;
  timeoutSeconds: number;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const str = (value: unknown): value is string => typeof value === 'string';
const optStr = (value: unknown): string | null => (typeof value === 'string' ? value : null);
const optNum = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);

/** Items of an array section; what is not an object is dropped (and counted as invalid by the plan). */
function items(section: unknown): unknown[] {
  return isObject(section) && Array.isArray(section.items) ? section.items : [];
}

function workspace(value: unknown): PortableWorkspace | null {
  if (!isObject(value) || !str(value.ref) || !str(value.name) || !value.name.trim()) return null;
  return { ref: value.ref, name: value.name.trim().slice(0, 200), backend: str(value.backend) ? value.backend : 'kiro', archived: value.archived === true };
}

function memory(value: unknown): PortableMemory | null {
  if (!isObject(value) || !str(value.id) || !str(value.body) || !str(value.kind)) return null;
  return {
    id: value.id,
    workspaceRef: optStr(value.workspaceRef),
    kind: value.kind,
    body: value.body,
    origin: str(value.origin) ? value.origin : 'explicit',
    sourceRisk: optStr(value.sourceRisk),
    keywords: Array.isArray(value.keywords) ? value.keywords.filter(str) : [],
    topic: optStr(value.topic),
    eventAt: optNum(value.eventAt),
    observedAt: optNum(value.observedAt),
    validUntil: optNum(value.validUntil),
    createdAt: optNum(value.createdAt) ?? Date.now(),
  };
}

function skill(value: unknown): PortableSkill | null {
  if (!isObject(value) || !str(value.name) || !Array.isArray(value.files)) return null;
  const files = value.files.filter((file): file is PortableSkillFile => isObject(file) && str(file.path) && str(file.data));
  return { name: value.name, enabled: value.enabled !== false, files };
}

function delegation(value: unknown): PortableDelegation | null {
  if (!isObject(value) || !isObject(value.policy)) return null;
  return { workspaceRef: optStr(value.workspaceRef), policy: value.policy };
}

function instructions(value: unknown): PortableInstructions | null {
  if (!isObject(value) || !str(value.workspaceRef) || !str(value.text)) return null;
  return { workspaceRef: value.workspaceRef, text: value.text };
}

function job(value: unknown): PortableJob | null {
  if (!isObject(value) || !str(value.workspaceRef) || !str(value.name) || !str(value.prompt)) return null;
  return {
    workspaceRef: value.workspaceRef,
    name: value.name,
    prompt: value.prompt,
    schedule: value.schedule,
    runtimeId: optStr(value.runtimeId),
    providerId: optStr(value.providerId),
    modelId: optStr(value.modelId),
    reasoning: optStr(value.reasoning),
    permissionMode: str(value.permissionMode) ? value.permissionMode : 'ask',
    sessionMode: str(value.sessionMode) ? value.sessionMode : 'fresh',
    visibility: str(value.visibility) ? value.visibility : 'workspace',
    notify: value.notify !== false,
    timeoutSeconds: optNum(value.timeoutSeconds) ?? 1800,
  };
}

export interface ParsedPayload {
  payload: ProfilePayloadV1;
  /** Items per section that were not readable and were dropped. */
  dropped: Partial<Record<keyof ProfileSections, number>>;
}

function list<T>(raw: unknown[], read: (value: unknown) => T | null): { values: T[]; dropped: number } {
  const values: T[] = [];
  for (const entry of raw) {
    const value = read(entry);
    if (value) values.push(value);
  }
  return { values, dropped: raw.length - values.length };
}

/** A payload's shape, checked; unreadable items are dropped and counted. */
export function parseProfilePayload(raw: unknown): ParsedPayload {
  if (!isObject(raw) || raw.app !== 'michi' || raw.kind !== 'profile') {
    throw new ProfileBundleError('invalid_file', 'This is not a Michi profile file');
  }
  if (raw.payloadVersion !== 1) {
    throw new ProfileBundleError('unsupported_version', 'This profile was written by a newer Michi; update this one first');
  }
  const rawSections = isObject(raw.sections) ? raw.sections : {};
  const sections: ProfileSections = {};
  const dropped: ParsedPayload['dropped'] = {};
  const take = <K extends keyof ProfileSections, T>(key: K, read: (value: unknown) => T | null, wrap: (values: T[]) => ProfileSections[K]) => {
    if (!(key in rawSections)) return;
    const result = list(items(rawSections[key]), read);
    sections[key] = wrap(result.values);
    if (result.dropped) dropped[key] = result.dropped;
  };
  if (isObject(rawSections.prefs)) sections.prefs = rawSections.prefs;
  if (isObject(rawSections.agent)) sections.agent = rawSections.agent;
  if (isObject(rawSections.companion)) sections.companion = rawSections.companion;
  take('memory', memory, (values) => ({ mode: isObject(rawSections.memory) ? optStr(rawSections.memory.mode) : null, items: values }));
  take('skills', skill, (values) => ({ items: values }));
  take('delegation', delegation, (values) => ({ items: values }));
  take('instructions', instructions, (values) => ({ items: values }));
  take('scheduledJobs', job, (values) => ({ items: values }));
  const source = isObject(raw.source) ? raw.source : {};
  return {
    payload: {
      app: 'michi',
      kind: 'profile',
      payloadVersion: 1,
      exportedAt: optNum(raw.exportedAt) ?? 0,
      source: { appVersion: optStr(source.appVersion) },
      workspaces: list(Array.isArray(raw.workspaces) ? raw.workspaces : [], workspace).values,
      sections,
    },
    dropped,
  };
}
