import { finalizeTurnContent } from 'michi-shared';
import fs from 'fs';
import path from 'path';
import { createHash } from 'crypto';
import { writeFileAtomicSync } from 'michi-runtime/internal/core/atomicFile';
import type { PiSessionDeps } from './PiSession';
import { getMichiDataDir } from '../../services/dataDir';
import { loadPiAi, loadPiBundle } from './piAi';
import type { ChatMessage } from '../types';
import { unfinishedToolResults } from './piToolInterruption';
import { createPiExtensionUi, PI_EXTENSION_UI_MODE, type PiExtensionUiHost } from './piExtensionUi';
import { PiToolApprovalLedger } from './piToolApproval';
import { log } from '../../services/logger';
import { PI_TOOL_SEARCH_TOOL_NAME, renderDeferredMcpSection } from './mcpToolBridge';
import { chatOwner, isRunOwner, readOnlyRunOwner, runIdOfOwner, runOwner } from '../ownerMapping';
import { NativeResumeUnavailableError } from 'michi-runtime/internal/contract/errors';

/** Dialogs without a running turn: every one returns Pi's cancel value. */
const NO_TURN_UI: PiExtensionUiHost = { activeTurn: () => undefined, requestUserInput: async () => null, notify: () => {} };

declare const __MICHIBUNDLE__: boolean | undefined;
const nativeImport = new Function('m', 'return import(m)') as (m: string) => Promise<any>;
export async function loadPiCodingAgent(): Promise<any> {
  if (typeof __MICHIBUNDLE__ !== 'undefined' && __MICHIBUNDLE__) {
    return (await loadPiBundle()).coding;
  }
  return nativeImport('@earendil-works/pi-coding-agent');
}

/**
 * The scope a session writes to: its own id, owner and profile, except for a
 * Run session that resumes an earlier Attempt's transcript (deps.runScope):
 * that one writes to the scope directory of the Attempt that made it. The
 * Run id and read-only flag come from the session's own owner, never from the
 * token, so a forged Attempt id names a directory that does not exist.
 */
export function piSdkScopeOf(id: string, deps: Pick<PiSessionDeps, 'owner' | 'profileHash' | 'runScope'>):
  { id: string; owner: PiSessionDeps['owner']; profileHash: string | null } {
  const { runScope, owner } = deps;
  const runId = runScope && isRunOwner(owner) ? runIdOfOwner(owner) : null;
  if (!runScope || !runId) return { id, owner, profileHash: deps.profileHash ?? null };
  return { id: runScope.attemptId, owner: runOwner(runId, runScope.attemptId, readOnlyRunOwner(owner)), profileHash: runScope.profileHash };
}

/** Hash every security boundary; public node ids alone are never a storage scope. */
export function piSdkSessionDirectory(id: string, deps: Pick<PiSessionDeps, 'ownerUserId' | 'workspaceId' | 'owner' | 'profileHash' | 'runScope'>): string {
  const scoped = piSdkScopeOf(id, deps);
  const scope = JSON.stringify([deps.ownerUserId, deps.workspaceId, scoped.owner, scoped.profileHash, scoped.id]);
  return path.join(getMichiDataDir(), 'pi-sessions', createHash('sha256').update(scope).digest('hex'));
}

/** Whether a Run scope holds a transcript a new Attempt of the same Run could resume. */
export function piRunScopeResumable(id: string, deps: Pick<PiSessionDeps, 'ownerUserId' | 'workspaceId' | 'owner' | 'profileHash' | 'runScope'>): boolean {
  const directory = piSdkSessionDirectory(id, deps);
  return fs.existsSync(path.join(directory, 'session.jsonl')) && !fs.existsSync(path.join(directory, 'invalidated'));
}

/** Where every Pi SDK scope directory lives: the parent of piSdkSessionDirectory's results. */
export function piSdkSessionsRoot(): string {
  return path.join(getMichiDataDir(), 'pi-sessions');
}

/** A scope directory's name: the hex SHA-256 piSdkSessionDirectory makes. */
const SCOPE_ID_FORMAT = /^[0-9a-f]{64}$/;
const PI_SCOPE_INDEX_FILE = 'scope.json';

/**
 * What a scope's transcript lives as long as: the chat node, the Run or the
 * Run Attempt it names. Once that is over, nothing reads the transcript again.
 */
export type PiScopeLifetime =
  | { kind: 'chat'; nodeId: string }
  | { kind: 'run'; runId: string }
  | { kind: 'attempt'; attemptId: string };

/**
 * What a scope directory records about itself (`scope.json`), so a sweep can
 * tell whose it is without the one-way hash: the chat node or Run Attempt it
 * belongs to, the boundaries the hash was made from, and its lifetime.
 */
export interface PiScopeIndex {
  version: 1;
  /** The session's public id: the chat node id, or the Run Attempt id. */
  id: string;
  ownerKind: 'chat' | 'run';
  ownerKey: string;
  runId?: string;
  ownerUserId: string | null;
  workspaceId: string | null;
  profileHash: string | null;
  createdAt: number;
  /**
   * Stated by whoever opens the scope (scopeIndexFor); the sweep decides from
   * it alone. An older build's index has none: readPiScopeIndex derives it.
   */
  lifetime?: PiScopeLifetime;
}

/** Writes a scope's index atomically, owner-readable only. */
export function writePiScopeIndex(directory: string, index: PiScopeIndex): void {
  writeFileAtomicSync(path.join(directory, PI_SCOPE_INDEX_FILE), JSON.stringify(index), { mode: 0o600 });
}

const nullableString = (value: unknown): value is string | null => value === null || typeof value === 'string';
const nonEmptyString = (value: unknown): value is string => typeof value === 'string' && value !== '';

function isPiScopeLifetime(value: unknown): value is PiScopeLifetime {
  if (!value || typeof value !== 'object') return false;
  const lifetime = value as Record<string, unknown>;
  switch (lifetime.kind) {
    case 'chat': return nonEmptyString(lifetime.nodeId);
    case 'run': return nonEmptyString(lifetime.runId);
    case 'attempt': return nonEmptyString(lifetime.attemptId);
    default: return false;
  }
}

/**
 * The lifetime of an index written before indexes stated one (or with one
 * this build cannot read), by the rule the sweep followed then: a chat lives
 * as long as its node, a Run scope as long as the Run it names, and one that
 * names no Run as long as its Attempt. Kept as it was, whatever new scopes state.
 */
function legacyPiScopeLifetime(index: Pick<PiScopeIndex, 'id' | 'ownerKind' | 'ownerKey' | 'runId'>): PiScopeLifetime {
  if (index.ownerKind !== 'run') return { kind: 'chat', nodeId: index.id };
  return index.runId ? { kind: 'run', runId: index.runId } : { kind: 'attempt', attemptId: index.ownerKey };
}

/** An index as readPiScopeIndex returns it: its lifetime always set. */
type PiReadScopeIndex = PiScopeIndex & { lifetime: PiScopeLifetime };

/**
 * A scope's index, its lifetime always set; null when it has none, or one that
 * is not a regular file or does not parse. Fields it does not know are kept.
 */
export function readPiScopeIndex(directory: string): PiReadScopeIndex | null {
  try {
    const file = path.join(directory, PI_SCOPE_INDEX_FILE);
    if (!fs.lstatSync(file).isFile()) return null;
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<PiScopeIndex> | null;
    if (!parsed || parsed.version !== 1 || typeof parsed.id !== 'string' || typeof parsed.ownerKey !== 'string'
      || (parsed.ownerKind !== 'chat' && parsed.ownerKind !== 'run') || !nullableString(parsed.ownerUserId)
      || !nullableString(parsed.workspaceId) || !nullableString(parsed.profileHash) || typeof parsed.createdAt !== 'number') return null;
    const index = parsed as PiScopeIndex;
    return { ...index, lifetime: isPiScopeLifetime(index.lifetime) ? index.lifetime : legacyPiScopeLifetime(index) };
  } catch { return null; }
}

/**
 * The one builder of a scope's index, for whoever opens the scope (every
 * session open, a fork's seed), keeping the first open's creation time. The
 * lifetime is the scope's own: a chat's lasts as long as its node; a Run's as
 * long as the Run, since a later Attempt may resume it (deps.runScope); a Run
 * owner without a Run id gets its Attempt's.
 */
function scopeIndexFor(id: string, deps: Pick<PiSessionDeps, 'ownerUserId' | 'workspaceId' | 'owner' | 'profileHash' | 'runScope'>, directory: string): PiScopeIndex {
  const scoped = piSdkScopeOf(id, deps);
  id = scoped.id;
  const run = isRunOwner(deps.owner);
  let runId: string | undefined;
  if (run) { try { runId = runIdOfOwner(deps.owner) ?? undefined; } catch { /* an owner without a Run id */ } }
  const ownerKey = scoped.owner?.key ?? id;
  const lifetime: PiScopeLifetime = !run ? { kind: 'chat', nodeId: id }
    : runId ? { kind: 'run', runId } : { kind: 'attempt', attemptId: ownerKey };
  return {
    version: 1, id, ownerKind: run ? 'run' : 'chat', ownerKey, ...(runId ? { runId } : {}),
    ownerUserId: deps.ownerUserId, workspaceId: deps.workspaceId, profileHash: scoped.profileHash,
    createdAt: readPiScopeIndex(directory)?.createdAt ?? Date.now(), lifetime,
  };
}

interface PiScope { directory: string; index: PiReadScopeIndex | null }

/** The scope directories under the root: real directories named like a scope id, never symlinks. */
function listPiScopes(root: string): PiScope[] {
  let entries: fs.Dirent[];
  try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { return []; }
  return entries.filter(entry => entry.isDirectory() && SCOPE_ID_FORMAT.test(entry.name)).map((entry) => {
    const directory = path.join(root, entry.name);
    return { directory, index: readPiScopeIndex(directory) };
  });
}

/** Removes the chat scopes (every profile) an index names for `id`, for a node whose row is gone; how many. */
export function discardPiChatScopesById(id: string, ownerUserId: string | null): number {
  let removed = 0;
  for (const { directory, index } of listPiScopes(piSdkSessionsRoot())) {
    if (!index || index.ownerKind !== 'chat' || index.id !== id || index.ownerUserId !== ownerUserId) continue;
    fs.rmSync(directory, { recursive: true, force: true });
    removed++;
  }
  return removed;
}

/** Removes the Run scopes an index names for Attempt `scopeId` of `runId`, for a released Run's discard; how many. */
export function discardPiRunScopes(scopeId: string, runId: string, ownerUserId: string | null): number {
  let removed = 0;
  for (const { directory, index } of listPiScopes(piSdkSessionsRoot())) {
    if (!index || index.ownerKind !== 'run' || index.id !== scopeId || index.runId !== runId || index.ownerUserId !== ownerUserId) continue;
    fs.rmSync(directory, { recursive: true, force: true });
    removed++;
  }
  return removed;
}

/** What a sweep needs to know of the host; every lookup is synchronous so a check and its removal are one step. */
export interface PiSdkSweepOptions {
  root?: string;
  now: number;
  /** Retired transcripts older than this go. */
  retiredTtlMs: number;
  /** A scope without an index goes once its newest file is older than this. */
  legacyTtlMs: number;
  /** A live or opening session's id: its scope is left alone. */
  isHeld(id: string): boolean;
  /** A chat lifetime's node: trashed rows are live, purged and missing ones gone. */
  chatNodeState(id: string): 'live' | 'gone';
  /** An attempt lifetime's Run Attempt. */
  runAttemptState(attemptId: string): 'active' | 'terminal' | 'gone';
  /** A run lifetime's Run. */
  runState(runId: string): 'active' | 'terminal' | 'gone';
}

export interface PiSdkSweepResult {
  scanned: number;
  retiredRemoved: number;
  removed: { chat: number; run: number; superseded: number; legacy: number };
  held: number;
  failed: number;
}

/** Whether what a scope lives as long as still is: anything but a live node or an active Run or Attempt is over. */
function lifetimeState(lifetime: PiScopeLifetime, options: PiSdkSweepOptions): 'live' | 'over' {
  switch (lifetime.kind) {
    case 'chat': return options.chatNodeState(lifetime.nodeId) === 'live' ? 'live' : 'over';
    case 'run': return options.runState(lifetime.runId) === 'active' ? 'live' : 'over';
    case 'attempt': return options.runAttemptState(lifetime.attemptId) === 'active' ? 'live' : 'over';
  }
}

/** When the scope's transcript last changed; falls back to when it was made. */
function transcriptTime(directory: string, index: PiScopeIndex): number {
  try { return fs.lstatSync(path.join(directory, 'session.jsonl')).mtimeMs; } catch { return index.createdAt; }
}

/** The newest change to anything directly in the scope directory (and the directory itself); 0 when unreadable. */
function newestFileTime(directory: string): number {
  try {
    let newest = fs.lstatSync(directory).mtimeMs;
    for (const name of fs.readdirSync(directory)) newest = Math.max(newest, fs.lstatSync(path.join(directory, name)).mtimeMs);
    return newest;
  } catch { return Number.POSITIVE_INFINITY; }
}

/** When a retired transcript was retired: the stamp in its name, else its mtime. */
function retiredTime(name: string, mtimeMs: number): number {
  const stamp = Number(/^retired-(\d+)-/.exec(name)?.[1]);
  return Number.isFinite(stamp) && stamp > 0 ? stamp : mtimeMs;
}

/**
 * Keeps <data>/pi-sessions from growing without bound. Removes what nothing
 * can read again: retired transcripts past their TTL, the scopes whose
 * lifetime (PiScopeIndex.lifetime, as its opener stated it) is over, chat
 * scopes a profile change superseded (all but the newest), and scopes with no
 * index that nobody touched for the legacy TTL. Each scope's index says what
 * it lives as long as, so a new reader of a scope changes what its opener
 * writes, never this sweep. A trashed chat's scope stays (it can be restored),
 * as does an indexed live chat's however old (text replay is lossy) and every
 * held one. Each decision and its removal run in one synchronous step.
 */
export function sweepPiSdkSessions(options: PiSdkSweepOptions): PiSdkSweepResult {
  const result: PiSdkSweepResult = { scanned: 0, retiredRemoved: 0, removed: { chat: 0, run: 0, superseded: 0, legacy: 0 }, held: 0, failed: 0 };
  const remove = (scope: PiScope, reason: keyof PiSdkSweepResult['removed']): boolean => {
    try {
      if (scope.index && options.isHeld(scope.index.id)) return false;
      fs.rmSync(scope.directory, { recursive: true, force: true });
      result.removed[reason]++;
      return true;
    } catch { result.failed++; return false; }
  };
  const survivors: Array<PiScope & { index: PiReadScopeIndex }> = [];
  for (const scope of listPiScopes(options.root ?? piSdkSessionsRoot())) {
    result.scanned++;
    const { directory, index } = scope;
    if (index && options.isHeld(index.id)) {
      result.held++;
      // Still the newest of its owner's scopes when a profile change superseded older ones.
      if (index.ownerKind === 'chat') survivors.push({ directory, index });
      continue;
    }
    try {
      for (const name of fs.readdirSync(directory)) {
        const file = path.join(directory, name);
        if (!/^retired-.*\.jsonl$/.test(name) || !fs.lstatSync(file).isFile()) continue;
        if (options.now - retiredTime(name, fs.lstatSync(file).mtimeMs) > options.retiredTtlMs) { fs.rmSync(file, { force: true }); result.retiredRemoved++; }
      }
    } catch { result.failed++; }
    if (!index) {
      if (options.now - newestFileTime(directory) > options.legacyTtlMs) remove(scope, 'legacy');
      continue;
    }
    try {
      if (lifetimeState(index.lifetime, options) === 'over') remove(scope, index.lifetime.kind === 'chat' ? 'chat' : 'run');
      else if (index.ownerKind === 'chat') survivors.push({ directory, index });
    } catch { result.failed++; }
  }
  const owners = new Map<string, Array<PiScope & { index: PiReadScopeIndex }>>();
  for (const scope of survivors) {
    const { ownerUserId, workspaceId, ownerKey } = scope.index;
    const key = JSON.stringify([ownerUserId, workspaceId, ownerKey]);
    owners.set(key, [...(owners.get(key) ?? []), scope]);
  }
  for (const scopes of owners.values()) {
    if (scopes.length < 2) continue;
    const newest = Math.max(...scopes.map(scope => transcriptTime(scope.directory, scope.index)));
    const keep = scopes.find(scope => transcriptTime(scope.directory, scope.index) === newest)!;
    for (const scope of scopes) if (scope !== keep && scope.index.profileHash !== keep.index.profileHash) remove(scope, 'superseded');
  }
  return result;
}

type ChatMessageLike = { role: string; content: any };

function historyHash(messages: ChatMessageLike[]): string {
  return createHash('sha256').update(JSON.stringify(messages.map(message => {
    const text = typeof message.content === 'string' ? message.content : message.content[0]?.text ?? '';
    return { role: message.role, content: message.role === 'assistant' ? finalizeTurnContent(text) : text.trim() };
  }))).digest('hex');
}

/**
 * The host history a native transcript was last settled against: its hash, how
 * many messages it covered and the transcript leaf at that point. Older
 * checkpoints hold only the hash and match the whole history exactly.
 */
interface HostCheckpoint { hash: string; count?: number; leafId?: string | null }

function readHostCheckpoint(file: string): HostCheckpoint | null {
  if (!fs.existsSync(file)) return null;
  const raw = fs.readFileSync(file, 'utf8');
  try {
    const parsed = JSON.parse(raw) as Partial<HostCheckpoint> | null;
    if (parsed && typeof parsed === 'object' && typeof parsed.hash === 'string') {
      return {
        hash: parsed.hash,
        ...(Number.isSafeInteger(parsed.count) && parsed.count! >= 0 ? { count: parsed.count } : {}),
        ...(typeof parsed.leafId === 'string' || parsed.leafId === null ? { leafId: parsed.leafId } : {}),
      };
    }
  } catch { /* the original hash-only format */ }
  return { hash: raw };
}

/**
 * Whether the native transcript still describes the host history. Every
 * settled turn checkpoints, so host rows past the checkpointed prefix belong
 * to turns that never settled: a process that died mid-turn. Those rows are
 * the only difference allowed; any other edit (cut, rollback, retry) retires
 * the transcript.
 */
function matchHostCheckpoint(saved: HostCheckpoint | null, host: ChatMessageLike[]): 'exact' | 'interrupted' | null {
  if (!saved) return null;
  if (saved.hash === historyHash(host)) return 'exact';
  if (saved.count === undefined || saved.count >= host.length) return null;
  return saved.hash === historyHash(host.slice(0, saved.count)) ? 'interrupted' : null;
}

/** Native entries after the checkpointed leaf; null when that leaf is not on the current branch. */
function entriesAfterLeaf(manager: any, leafId: string | null | undefined): any[] | null {
  if (leafId === undefined) return null;
  const branch: any[] = manager.getBranch();
  if (leafId === null) return branch;
  const index = branch.findIndex((entry) => entry.id === leafId);
  return index < 0 ? null : branch.slice(index + 1);
}

/** The scope file a forked child's directory records the parent in; its presence means the transcript began as a branch of that leaf. */
const FORK_ORIGIN_FILE = 'fork-origin.json';
const FORK_SOURCE_FILE = 'fork-src.jsonl';

/** Moves a transcript aside the way a retired one is kept: renamed, its retention window starting now. */
function retireTranscript(directory: string, transcript: string): void {
  const retiredAt = Date.now();
  const retired = path.join(directory, `retired-${retiredAt}-${process.hrtime.bigint()}.jsonl`);
  fs.renameSync(transcript, retired);
  // rename keeps the last write's mtime; the retention window starts now.
  fs.utimesSync(retired, retiredAt / 1000, retiredAt / 1000);
}

export interface PiForkTranscriptInput {
  parentId: string;
  childId: string;
  ownerUserId: string | null;
  workspaceId: string | null;
  cwd: string;
  /** The parent's stored history as onTurnSettled hashes it (piHostHistory). */
  parentHostHistory: ChatMessageLike[];
}

/**
 * Gives a new chat the parent's native SDK transcript, branched at the leaf
 * the parent last settled on (tool calls and thinking included), so the child
 * needs no text replay of it. Only an idle parent whose checkpoint matches its
 * stored history exactly can lend it; anything else throws
 * NativeResumeUnavailableError and the child is built from text. The parent's
 * own transcript is only read, from a snapshot taken before any await, and its
 * SessionManager is never opened. Returns the leaf the child branched from.
 */
export async function seedPiForkTranscript(input: PiForkTranscriptInput): Promise<string> {
  const { parentId, childId, ownerUserId, workspaceId, cwd, parentHostHistory } = input;
  const unavailable = (why: string) => new NativeResumeUnavailableError(`Pi transcript of ${parentId} cannot be forked: ${why}`);
  const parentDirectory = piSdkSessionDirectory(parentId, { ownerUserId, workspaceId, owner: chatOwner(parentId), profileHash: null });
  const parentTranscript = path.join(parentDirectory, 'session.jsonl');
  if (!fs.existsSync(parentTranscript)) throw unavailable('it has no transcript');
  if (fs.existsSync(path.join(parentDirectory, 'invalidated'))) throw unavailable('it was invalidated');
  const saved = readHostCheckpoint(path.join(parentDirectory, 'host-history.sha256'));
  if (typeof saved?.leafId !== 'string') throw unavailable('its checkpoint names no leaf');
  if (matchHostCheckpoint(saved, parentHostHistory) !== 'exact') throw unavailable('its checkpoint does not match its stored history');
  const leafId = saved.leafId;
  // Snapshot before the first await: nothing may append to the parent's file between the checks and the copy.
  const bytes = fs.readFileSync(parentTranscript);
  const sdk = await loadPiCodingAgent();
  const childScope = { ownerUserId, workspaceId, owner: chatOwner(childId), profileHash: null };
  const childDirectory = piSdkSessionDirectory(childId, childScope);
  const source = path.join(childDirectory, FORK_SOURCE_FILE);
  const transcript = path.join(childDirectory, 'session.jsonl');
  fs.mkdirSync(childDirectory, { recursive: true, mode: 0o700 });
  let file: string | undefined;
  let placed = false;
  try {
    writePiScopeIndex(childDirectory, scopeIndexFor(childId, childScope, childDirectory));
    fs.writeFileSync(source, bytes, { mode: 0o600 });
    let branched: any;
    try {
      branched = sdk.SessionManager.open(source, childDirectory, cwd);
      file = branched.createBranchedSession(leafId);
    } catch (error) {
      throw unavailable(error instanceof Error ? error.message : String(error));
    }
    // The SDK writes nothing for a branch without an assistant turn.
    if (!file || !fs.existsSync(file)) throw unavailable('its leaf holds no conversation');
    if (fs.existsSync(transcript)) retireTranscript(childDirectory, transcript);
    fs.renameSync(file, transcript);
    placed = true;
    const state: HostCheckpoint = { hash: historyHash([]), count: 0, leafId: branched.getLeafId() };
    writeFileAtomicSync(path.join(childDirectory, 'host-history.sha256'), JSON.stringify(state));
    writeFileAtomicSync(path.join(childDirectory, FORK_ORIGIN_FILE), JSON.stringify({ parentId, leafId }), { mode: 0o600 });
    return leafId;
  } catch (error) {
    // A half-made child must not look resumable: the text path rebuilds it.
    if (file) fs.rmSync(file, { force: true });
    if (placed) {
      for (const name of ['session.jsonl', 'host-history.sha256', FORK_ORIGIN_FILE]) fs.rmSync(path.join(childDirectory, name), { force: true });
    }
    throw error;
  } finally {
    fs.rmSync(source, { force: true });
  }
}

/** Rollback runs invalidate the native view before another model request. */
export function invalidatePiSdkTranscript(id: string, deps: PiSessionDeps): void {
  const directory = piSdkSessionDirectory(id, deps);
  if (fs.existsSync(directory)) fs.writeFileSync(path.join(directory, 'invalidated'), 'agent-core');
}

/**
 * PiSessionDeps of an ephemeral session (NewAgentSessionOptions.ephemeral,
 * DESIGN-v2 §3.2), as PiRuntime builds them: the SDK session keeps its
 * transcript in memory only (SessionManager.inMemory) and writes nothing
 * under the scope directory: no session.jsonl, no host checkpoint, no
 * retired transcript. A process exit loses it; it is never restored.
 */
export interface PiEphemeralSessionDeps extends PiSessionDeps {
  ephemeral?: true;
}

/** Whether `deps` are an ephemeral session's (PiEphemeralSessionDeps). */
export function isPiEphemeralSession(deps: PiSessionDeps): boolean {
  return (deps as PiEphemeralSessionDeps).ephemeral === true;
}

/**
 * Removes a session's scope directory (its SDK transcript, checkpoint and
 * retired transcripts); whether there was one. For a released session
 * (AgentRuntime.discardNativeSession).
 */
export function discardPiSdkSessionDirectory(id: string, scope: Pick<PiSessionDeps, 'ownerUserId' | 'workspaceId' | 'owner' | 'profileHash' | 'runScope'>): boolean {
  const directory = piSdkSessionDirectory(id, scope);
  if (!fs.existsSync(directory)) return false;
  fs.rmSync(directory, { recursive: true, force: true });
  return true;
}

/** Host-chosen SDK features; the agent-core engine has neither. */
export interface PiSdkFeatures {
  /** Load AGENTS.md / CLAUDE.md from cwd and its ancestors (never ~/.pi). */
  projectContext?: boolean;
  /**
   * Skill folders Pi names in its prompt (<available_skills>, with each
   * SKILL.md path for the read tool). Pi's own skill discovery stays off.
   */
  skillPaths?: string[];
}

const MCP_SERVERS_SECTION = 'mcp_servers';
const isDeferred = (tool: any) => tool.exposure === 'deferred';

/** Deferred tools tool_search loaded on this branch, from the transcript's loadout. */
function loadedDeferredTools(ai: any, manager: any, tools: readonly any[]): string[] {
  const deferred = new Set(tools.filter(isDeferred).map(tool => tool.name));
  if (deferred.size === 0) return [];
  const systemMessages = manager.getBranch().flatMap((entry: any) =>
    entry.type === 'message' && entry.message.role === 'system' ? [entry.message] : []);
  if (systemMessages.length === 0) return [];
  return ai.getCurrentTools(systemMessages).map((tool: any) => tool.name).filter((name: string) => deferred.has(name));
}

/**
 * A full SDK lifecycle around Michi's Agent. No default discovery, auth files,
 * provider config, built-in shell tools, or user-global packages are inherited.
 * Project context files are opt-in. Host MCP tools with `deferred` exposure
 * stay undeclared until Pi's tool_search loads them.
 * Extension factories below are an explicit host-owned lifecycle entry point;
 * their UI is Michi's (piExtensionUi, passed in as `options.extensionUi`).
 */
export async function createPiSdkHarness(
  id: string, deps: PiSessionDeps, core: any, { extensionUi, ...options }: any, features: PiSdkFeatures = {},
): Promise<any> {
  const sdk = await loadPiCodingAgent();
  const ai = await loadPiAi();
  const ephemeral = isPiEphemeralSession(deps);
  const directory = piSdkSessionDirectory(id, deps);
  // An ephemeral session never creates its scope directory; the resource
  // loader below only reads its agentDir, so a missing one contributes nothing.
  if (!ephemeral) {
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    // On every open, so a scope from before the index gains one.
    try { writePiScopeIndex(directory, scopeIndexFor(id, deps, directory)); }
    catch (error) { log.warn('chat', `Pi scope index for ${id} not written: ${error instanceof Error ? error.message : String(error)}`); }
  }
  const transcript = path.join(directory, 'session.jsonl');
  const settings = sdk.SettingsManager.inMemory({
    retry: { enabled: false }, // Michi/provider retry policy owns retries.
    compaction: { enabled: true },
    cacheWarming: 'off',
    images: { autoResize: false }, // Michi already enforces attachment budgets.
  });
  const modelRuntime = await sdk.ModelRuntime.create({
    credentials: new (ai as any).InMemoryCredentialStore(), modelsPath: null,
    modelsStorePath: path.join(directory, 'models-cache.json'), refreshOnCreate: false,
  });
  const checkpoint = path.join(directory, 'host-history.sha256');
  const invalidated = path.join(directory, 'invalidated');
  const host = deps.initialMessages ?? [];
  const saved = deps.restoreNative && !ephemeral ? readHostCheckpoint(checkpoint) : null;
  const match = matchHostCheckpoint(saved, host);
  // A Run has no authoritative host history (its events are a projection), so
  // the transcript of a scope it resumes (runScope) is opened as it stands.
  const runResume = !ephemeral && deps.runScope !== undefined;
  let manager = !ephemeral && fs.existsSync(transcript) && (match !== null || runResume) && !fs.existsSync(invalidated)
    ? sdk.SessionManager.open(transcript, directory, deps.cwd)
    : undefined;
  // Host rows past the checkpoint: the turn the process died in, and any
  // turns another runtime ran on this node since.
  const tail = match === 'interrupted' && saved?.count !== undefined ? host.slice(saved.count) : [];
  let carryTail = false;
  if (manager && tail.length > 0) {
    const recorded = entriesAfterLeaf(manager, saved?.leafId);
    if (recorded && !recorded.some((entry: any) => entry.type === 'message' && entry.message?.role === 'user')) {
      // The SDK recorded no prompt after the checkpoint: carry those rows as text.
      carryTail = true;
    } else if (!recorded || tail.filter((message) => message.role === 'user').length > 1) {
      // Its native record covers one interrupted turn at most; anything more
      // cannot be lined up with the host rows, so start from them instead.
      manager = undefined;
    }
  }
  if (!ephemeral && fs.existsSync(transcript) && !manager) {
    // SQLite replay/cut/rollback is authoritative. Retain the original native
    // tree for recovery; never silently resume an older view or erase it
    // (sweepPiSdkSessions drops it once it is old enough to be of no use).
    retireTranscript(directory, transcript);
  }
  if (!ephemeral) fs.rmSync(invalidated, { force: true });
  // A transcript that began as a branch of its parent already holds the
  // parent's turns, so its prompt omits the text of them. Once it is retired
  // the rebuilt one starts from text again, with the ancestors.
  const forkOrigin = path.join(directory, FORK_ORIGIN_FILE);
  if (!ephemeral && !manager) fs.rmSync(forkOrigin, { force: true });
  const systemPrompt: string = options.initialState.systemPrompt;
  if (manager && deps.nativeForkPreamble !== undefined && fs.existsSync(forkOrigin) && systemPrompt.startsWith(deps.preamble)) {
    options.initialState.systemPrompt = deps.nativeForkPreamble + systemPrompt.slice(deps.preamble.length);
  }
  // The SDK's own sessions convert its transcript-only roles (compaction and
  // branch summaries, custom messages) for the model. agent-core's default
  // drops them, which would discard every compaction summary from the context.
  const agent = new core.Agent({ convertToLlm: sdk.convertToLlm, ...options });
  let hostExtension: any;
  // Every tool runs only with the arguments Michi approved (piToolApproval).
  const approvals = new PiToolApprovalLedger();
  const guardTool = approvals.guard;
  const ui = createPiExtensionUi((extensionUi as PiExtensionUiHost | undefined) ?? NO_TURN_UI);
  // Handlers run in this order: Michi's host, the explicit extensions (each
  // with ctx.ui attributed to its SDK path), then Michi's approval, last, so
  // it decides on the arguments every other tool_call handler left.
  const extensions = (deps.sdkExtensionFactories ?? []).map((factory, index) =>
    ui.scope(factory, `<inline:${index + 2}>${factory.name ? ` (${factory.name})` : ''}`, guardTool));
  const baseTools: Record<string, any> = Object.fromEntries(options.initialState.tools.map((tool: any) => [tool.name, tool]));
  const loader = new sdk.DefaultResourceLoader({
    // agentDir is this session's private directory, so only cwd and its
    // ancestors can contribute context files, never a user-global ~/.pi one.
    cwd: deps.cwd, agentDir: directory, settingsManager: settings,
    noExtensions: true, disabledBuiltinExtensions: ['mcp'],
    // noSkills still loads the additional paths, and only those.
    noSkills: true, additionalSkillPaths: features.skillPaths ?? [],
    noPromptTemplates: true, noThemes: true, noContextFiles: features.projectContext !== true,
    systemPrompt: options.initialState.systemPrompt,
    extensionFactories: [{ name: 'michi-host', factory: (pi: any) => {
      hostExtension = pi;
      for (const tool of options.initialState.tools) pi.registerTool(guardTool(tool));
      pi.on('tool_result', async (event: any) => options.afterToolCall?.({
        toolCall: { name: event.toolName, id: event.toolCallId }, args: event.input,
        result: { content: event.content, details: event.details }, isError: event.isError,
      }, agent.signal));
      // tool_search lists no servers; name them so the model knows what to load.
      pi.on('before_agent_start', (event: any) => {
        const sections = event.systemPromptOptions.sections;
        const section = renderDeferredMcpSection(Object.values(baseTools));
        if (section) sections[MCP_SERVERS_SECTION] = section;
        else delete sections[MCP_SERVERS_SECTION];
      });
      // Pi's tool_search goes through the same approval ledger as every tool.
    } }, { name: 'michi-tool-search', factory: ui.scope(sdk.createToolSearchExtension(), '<builtin:tool_search>', guardTool) },
    ...extensions, { name: 'michi-approval', factory: (pi: any) => {
      pi.on('tool_call', (event: any) => approvals.decide(event, (name, args) => options.beforeToolCall?.({
        toolCall: { name, id: event.toolCallId }, args,
      }, agent.signal)));
    } }],
  });
  await loader.reload();
  const resumed = !!manager;
  if (!manager && ephemeral) {
    manager = sdk.SessionManager.inMemory(deps.cwd);
    for (const message of options.initialState.messages ?? []) manager.appendMessage(message);
  } else if (!manager) {
    manager = sdk.SessionManager.create(deps.cwd, directory);
    manager.setSessionFile(transcript);
    for (const message of options.initialState.messages ?? []) manager.appendMessage(message);
  } else {
    // Calls still running when the process died get a result that says so,
    // not the provider adapter's "No result provided", which reads as not run.
    for (const result of unfinishedToolResults(manager.buildSessionContext().messages)) manager.appendMessage(result);
    if (carryTail) for (const message of tail) manager.appendMessage(message);
  }
  agent.state.messages = manager.buildSessionContext().messages;
  const hostTools = Object.values(baseTools);
  // Explicit initial names bypass the SDK's own transcript restore, so carry
  // over the deferred tools this branch already loaded.
  const initialActive = [
    ...hostTools.filter(tool => !isDeferred(tool)).map(tool => tool.name),
    ...(hostTools.some(isDeferred) ? [PI_TOOL_SEARCH_TOOL_NAME] : []),
    ...(resumed ? loadedDeferredTools(ai, manager, hostTools) : []),
  ];
  const extensionRunnerRef: { current?: any } = {};
  const session = new sdk.AgentSession({
    agent, cwd: deps.cwd, modelRuntime, sessionManager: manager, settingsManager: settings,
    resourceLoader: loader, baseToolsOverride: {},
    initialActiveToolNames: initialActive, extensionRunnerRef,
  });
  await session.bindExtensions({
    uiContext: ui.context, mode: PI_EXTENSION_UI_MODE,
    onError: (error: any) => log.warn('chat', `Pi extension ${error?.extensionPath} failed in ${error?.event}: ${error?.error}`),
  });
  const listeners = new Set<(event: any) => void>();
  // SDK can compact/retry after agent_end. The durable turn ends only once
  // prompt() settles, after all SDK-owned work and transcript writes finish.
  let endEvent: any;
  session.subscribe((event: any) => {
    if (event.type === 'agent_end') { endEvent = event; return; }
    const mapped = event.type === 'auto_compaction_start' ? { ...event, type: 'compaction_start' }
      : event.type === 'auto_compaction_end' ? { ...event, type: 'compaction_end' } : event;
    for (const listener of listeners) listener(mapped);
  });
  return {
    get state() { return agent.state; },
    set streamFunction(stream: any) { agent.streamFunction = stream; },
    async configureAuth(provider: string, apiKey: string | null) {
      // SDK preflight requires a configured auth entry even for a custom
      // stream. Bedrock's actual AWS chain stays in Michi's stream adapter.
      await modelRuntime.setRuntimeApiKey(provider, apiKey ?? 'michi-host-managed-auth');
    },
    subscribe(listener: (event: any) => void) { listeners.add(listener); return () => listeners.delete(listener); },
    async prompt(text: string, images?: any[]) {
      endEvent = undefined;
      try { await session.prompt(text, { images, expandPromptTemplates: false }); }
      finally { approvals.clear(); }
      // An input extension may handle the prompt without starting an Agent.
      // Successful SDK settlement still closes the owning durable turn; a
      // listener that fails to see the end must reject prompt(), so no isolation.
      for (const listener of listeners) listener(endEvent ?? { type: 'agent_end', messages: [] });
    },
    steer(message: any) {
      return session.steer(message.content.filter((block: any) => block.type === 'text').map((block: any) => block.text).join('\n'));
    },
    abort() { void session.abort(); },
    /** Manual compaction; resolves with the SDK's CompactionResult once the transcript records it. */
    compact(instructions?: string) { return session.compact(instructions); },
    checkpoint(messages: ChatMessage[]) {
      // Nothing to restore an ephemeral session from, so nothing to settle against.
      if (ephemeral) return;
      const state: HostCheckpoint = { hash: historyHash(messages), count: messages.length, leafId: manager.getLeafId() };
      writeFileAtomicSync(checkpoint, JSON.stringify(state));
    },
    async dispose() {
      try {
        // dispose() only invalidates contexts; explicitly deliver shutdown
        // before resources are retired, including extension cleanup handlers.
        const runner = extensionRunnerRef.current;
        if (runner?.hasHandlers('session_shutdown')) await runner.emit({ type: 'session_shutdown', reason: 'exit' });
      } finally { session.dispose(); }
    },
    async updateTools(tools: any[]) {
      // Failed MCP setup may add tools on a later turn. Refresh the SDK's
      // registry as well as the Agent's current loadout.
      const entries = Object.fromEntries(tools.map((tool: any) => [tool.name, tool]));
      // registerTool refreshes the session-local registry, including same-name
      // schema/handler changes, without reload() resetting global providers.
      const previouslyRegistered = new Set(Object.keys(baseTools));
      const active = new Set<string>(session.getActiveToolNames());
      for (const name of previouslyRegistered) if (!(name in entries)) active.delete(name);
      for (const tool of tools) {
        hostExtension.registerTool(guardTool(tool));
        // Refreshing an existing definition must preserve an extension's
        // deliberate tool hiding. Newly connected direct MCP tools become
        // active; deferred ones wait for tool_search.
        if (!previouslyRegistered.has(tool.name) && !isDeferred(tool)) active.add(tool.name);
      }
      if (tools.some(isDeferred)) active.add(PI_TOOL_SEARCH_TOOL_NAME);
      else active.delete(PI_TOOL_SEARCH_TOOL_NAME);
      for (const name of Object.keys(baseTools)) delete baseTools[name];
      Object.assign(baseTools, entries);
      session.setActiveToolsByName([...active]);
    },
  };
}
