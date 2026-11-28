/**
 * The review workbench's read side: one entry for every source kind, so the Review pane reads a CR, the
 * working tree, a commit, a branch or an agent turn the same way (GET /api/review/source and
 * /api/review/file, routes/review.ts). A ref arrives as JSON from the caller and is checked field by
 * field before anything runs: ids against their patterns (`isCrId`, the workspace id pattern, shas,
 * branch names, node and turn ids), revisions as whole numbers.
 *
 * Local kinds resolve the workspace through the same owner-checked root as routes/diff.ts and read its
 * git repository (localSource.ts). A turn's paths come from its stored assistant message, after the
 * node is checked to belong to the workspace. CR kinds read review service through review provider (remote/crSource.ts),
 * behind the Authentication gate: a session known to be gone answers `auth_expired` without a call.
 */

import fs from 'node:fs';
import type { Request } from 'express';
import type { ReviewFileDiff, ReviewSource, ReviewSourceRef } from 'michi-shared';
import { isCrId } from 'michi-shared';
import { getNodeWorkspaceId, getSavedTurn } from '../dbRepository';
import { NotFoundError } from '../workspaceSandbox';
import { resolveWorkspaceFileRoot, WORKSPACE_FILE_ID_RE } from '../workspaceFiles';
import { ReviewError } from 'michi-review';
import type { GitRunner } from 'michi-review';
import { reviewGit } from './host';
import { localReviewFile, localReviewSource, type LocalReviewRef } from 'michi-review';
import { turnEditedPaths } from './turnPaths';

export const MAX_REF_LENGTH = 2_048;
export const MAX_FILE_PATH_LENGTH = 4_096;
const MAX_REVISION = 9_999;
const SHA = /^[0-9a-f]{7,64}$/i;
const ENTITY_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const REF_NAME = /^[A-Za-z0-9_][A-Za-z0-9._/+-]{0,199}$/;

/** A branch or ref name as git would take it, without revision syntax (`~`, `^`, `@{…}`, `:`) or a leading dash. */
export function isRefName(value: unknown): value is string {
  if (typeof value !== 'string' || !REF_NAME.test(value)) return false;
  if (value.includes('..') || value.includes('//') || value.endsWith('/') || value.endsWith('.') || value.endsWith('.lock')) return false;
  return value.split('/').every((part) => part !== '' && !part.startsWith('.'));
}

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const isRevision = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= MAX_REVISION;

function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const own = Object.keys(value);
  return own.length === keys.length && keys.every((key) => own.includes(key));
}

function invalid(message: string): ReviewError {
  return new ReviewError('invalid_request', message);
}

/** What GET /review/source takes: a ref, or a CR without its pair, which reads base..latest. */
export type ReviewSourceRequest = ReviewSourceRef | { kind: 'cr'; crId: string; pair?: undefined };

/** A serialized ReviewSourceRef → the ref, every field checked; throws `invalid_request`. */
export function parseReviewSourceRef(raw: unknown): ReviewSourceRef {
  return parseRef(raw, false) as ReviewSourceRef;
}

/** As parseReviewSourceRef, and a CR may leave out its pair (its source answers with base..latest). */
export function parseReviewSourceRequest(raw: unknown): ReviewSourceRequest {
  return parseRef(raw, true);
}

function parseRef(raw: unknown, latestCr: boolean): ReviewSourceRequest {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_REF_LENGTH) throw invalid('ref must be a serialized review source');
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw invalid('ref must be JSON');
  }
  if (!isRecord(value) || typeof value.kind !== 'string') throw invalid('ref must name its kind');
  const workspace = () => {
    if (typeof value.workspaceId !== 'string' || !WORKSPACE_FILE_ID_RE.test(value.workspaceId)) throw invalid('workspaceId is not a workspace id');
    return value.workspaceId;
  };
  switch (value.kind) {
    case 'cr': {
      if (latestCr && exactKeys(value, ['kind', 'crId'])) {
        if (!isCrId(value.crId)) throw invalid('crId must be a CR id like CR-12345678');
        return { kind: 'cr', crId: value.crId };
      }
      if (!exactKeys(value, ['kind', 'crId', 'pair'])) throw invalid('a CR ref has kind, crId and pair');
      if (!isCrId(value.crId)) throw invalid('crId must be a CR id like CR-12345678');
      const pair = value.pair;
      if (!isRecord(pair) || !exactKeys(pair, ['from', 'to']) || !isRevision(pair.to) || !(pair.from === 'base' || isRevision(pair.from))) {
        throw invalid('pair must be { from: "base" or a revision, to: a revision }');
      }
      if (pair.from !== 'base' && pair.from >= pair.to) throw invalid('pair.from must come before pair.to');
      return { kind: 'cr', crId: value.crId, pair: { from: pair.from, to: pair.to } };
    }
    case 'worktree': {
      if (!exactKeys(value, ['kind', 'workspaceId', 'against'])) throw invalid('a worktree ref has kind, workspaceId and against');
      const workspaceId = workspace();
      if (value.against !== 'HEAD' && value.against !== 'staged' && value.against !== 'upstream') throw invalid('against must be HEAD, staged or upstream');
      return { kind: 'worktree', workspaceId, against: value.against };
    }
    case 'commit': {
      if (!exactKeys(value, ['kind', 'workspaceId', 'sha'])) throw invalid('a commit ref has kind, workspaceId and sha');
      const workspaceId = workspace();
      if (typeof value.sha !== 'string' || !SHA.test(value.sha)) throw invalid('sha must be a commit id');
      return { kind: 'commit', workspaceId, sha: value.sha.toLowerCase() };
    }
    case 'branch': {
      if (!exactKeys(value, ['kind', 'workspaceId', 'base', 'head'])) throw invalid('a branch ref has kind, workspaceId, base and head');
      const workspaceId = workspace();
      if (!isRefName(value.base) || !isRefName(value.head)) throw invalid('base and head must be branch names or commit ids');
      return { kind: 'branch', workspaceId, base: value.base, head: value.head };
    }
    case 'turn': {
      if (!exactKeys(value, ['kind', 'workspaceId', 'nodeId', 'turnId'])) throw invalid('a turn ref has kind, workspaceId, nodeId and turnId');
      const workspaceId = workspace();
      if (typeof value.nodeId !== 'string' || !ENTITY_ID.test(value.nodeId) || typeof value.turnId !== 'string' || !ENTITY_ID.test(value.turnId)) {
        throw invalid('nodeId and turnId must be ids');
      }
      return { kind: 'turn', workspaceId, nodeId: value.nodeId, turnId: value.turnId };
    }
    default:
      throw invalid('kind must be cr, worktree, commit, branch or turn');
  }
}

/** A file path from the caller: matched against the source's own list, never used as given. */
export function parseReviewFilePath(raw: unknown): string {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_FILE_PATH_LENGTH || raw.includes('\0')) throw invalid('path must name a file of the source');
  return raw;
}

type Caller = Pick<Request, 'user'>;

export interface ReviewServiceOptions {
  /** A workspace's root, owner-checked; throws NotFoundError for an unknown workspace or another owner's. */
  resolveRoot?: (req: Caller, workspaceId: string) => string;
  /** A turn's stored assistant tool calls (JSON) once its node is in the workspace; undefined when there is no such turn. */
  turnToolCalls?: (req: Caller, workspaceId: string, nodeId: string, turnId: string) => string | null | undefined;
  git?: GitRunner;
}

export interface ReviewService {
  /** A CR asked for without its pair reads base..latest; the answer's `ref` carries the pair read. */
  source(req: Caller, ref: ReviewSourceRequest, signal?: AbortSignal): Promise<ReviewSource>;
  file(req: Caller, ref: ReviewSourceRef, path: string, signal?: AbortSignal): Promise<ReviewFileDiff>;
}

function storedTurnToolCalls(req: Caller, workspaceId: string, nodeId: string, turnId: string): string | null | undefined {
  if (getNodeWorkspaceId(nodeId) !== workspaceId) return undefined;
  const saved = getSavedTurn(nodeId, turnId, process.env.MICHI_CLOUD === '1' ? req.user?.id : undefined);
  if (!saved) return undefined;
  return saved.message?.tool_calls ?? null;
}

export function createReviewService(options: ReviewServiceOptions = {}): ReviewService {
  const resolveRoot = options.resolveRoot ?? resolveWorkspaceFileRoot;
  const turnToolCalls = options.turnToolCalls ?? storedTurnToolCalls;

  function local(req: Caller, ref: LocalReviewRef) {
    let root: string;
    try {
      root = resolveRoot(req, ref.workspaceId);
    } catch (error) {
      if (error instanceof NotFoundError) throw new ReviewError('not_found', 'No such workspace');
      throw error;
    }
    let turnPaths: string[] | undefined;
    if (ref.kind === 'turn') {
      const toolCalls = turnToolCalls(req, ref.workspaceId, ref.nodeId, ref.turnId);
      if (toolCalls === undefined) throw new ReviewError('not_found', 'No such turn in this workspace');
      let realRoot = root;
      try {
        realRoot = fs.realpathSync(root);
      } catch {
        // A root that does not exist fails as "not a git repository" below.
      }
      turnPaths = [...new Set([...turnEditedPaths(toolCalls, root), ...(realRoot !== root ? turnEditedPaths(toolCalls, realRoot) : [])])];
    }
    return { root, ...(turnPaths ? { turnPaths } : {}), git: options.git ?? reviewGit };
  }

  return {
    async source(req, ref, signal) {
      if (ref.kind === 'cr') throw new ReviewError('not_found', 'Remote review sources are unavailable');
      return localReviewSource(ref, local(req, ref));
    },
    async file(req, ref, filePath, signal) {
      if (ref.kind === 'cr') throw new ReviewError('not_found', 'Remote review sources are unavailable');
      return localReviewFile(ref, local(req, ref), filePath);
    },
  };
}
