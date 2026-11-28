import { Router, type NextFunction, type Request, type Response } from 'express';
import type { ReviewReadStatusDto, ReviewSourceRef } from 'michi-shared';
import { requestOwnerUserId } from '../services/accessPolicy';
import { LOCAL_AGENT_OWNER_ID } from '../services/agentOwner';
import { getWorkspace } from '../services/dbRepository';
import { validateStartRequest, type ReviewReadService } from 'michi-review';
import { ReviewReadError } from 'michi-review';
import { localOnlyGuard } from './middleware/localOnly';
import { requireRequestAccess } from './middleware/sessionAccess';

/** A CR is read with this machine's review provider and Authentication: as GET /review/source, only its own app or its authenticated remote owner. */
const [crHost, crControl] = localOnlyGuard('CR review requires local or authenticated remote access', { allowAuthenticatedRemote: true });

function crGuarded(req: Request, res: Response, isCr: boolean, next: () => void): void {
  if (!isCr) {
    next();
    return;
  }
  crHost(req, res, (() => crControl(req, res, (() => next()) as NextFunction)) as NextFunction);
}

const SOURCE_KEY = /^(cr|worktree|commit|branch|turn):[^\s]{1,390}$/;

const ownerOf = (req: Request): string => requestOwnerUserId(req as Request & { user?: { id: string } }) ?? LOCAL_AGENT_OWNER_ID;

/** A source inside a workspace is the owner's only when the workspace is (cloud: 404 for another's, as ownership.ts answers). */
function workspaceAllowed(workspaceId: string, req: Request): boolean {
  const userId = (req as Request & { user?: { id?: string } }).user?.id;
  return getWorkspace(workspaceId, userId) !== null;
}

function refWorkspace(ref: ReviewSourceRef): string | null {
  return ref.kind === 'cr' ? null : ref.workspaceId;
}

/** `worktree:<workspaceId>:…` → the workspace id; null for a CR key. */
function keyWorkspace(sourceKey: string): string | null {
  if (sourceKey.startsWith('cr:')) return null;
  return sourceKey.split(':')[1] ?? '';
}

function fail(res: Response, error: unknown): void {
  if (error instanceof ReviewReadError) {
    res.status(error.status).json({ error: error.message, code: error.code });
    return;
  }
  if (!res.headersSent) res.status(500).json({ error: 'Michi could not start reading this change', code: 'internal' });
}

/**
 * Michi's reads of a change (services/review/read/). Mount at /api, behind the session gate; every read is
 * its owner's, and a source inside a workspace needs that workspace to be theirs.
 *
 *   GET  /review/reads/latest?sourceKey=…  -> ReviewReadStatusDto
 *   POST /review/reads  ReviewReadStartRequest  -> 202 ReviewReadStatusDto (state reading)
 */
export function setupReviewReadRoutes(deps: { service: () => ReviewReadService }): Router {
  const router = Router();

  router.get('/review/reads/latest', requireRequestAccess, (req, res) => {
    try {
      const sourceKey = req.query.sourceKey;
      const extra = Object.keys(req.query).find((key) => key !== 'sourceKey');
      if (extra !== undefined) throw new ReviewReadError(400, 'invalid_request', `Unknown query parameter: ${extra}`);
      if (typeof sourceKey !== 'string' || !SOURCE_KEY.test(sourceKey)) throw new ReviewReadError(400, 'invalid_request', 'sourceKey must be a review source key');
      const workspaceId = keyWorkspace(sourceKey);
      if (workspaceId !== null && !workspaceAllowed(workspaceId, req)) throw new ReviewReadError(404, 'not_found', 'not_found');
      crGuarded(req, res, workspaceId === null, () => {
        const body: ReviewReadStatusDto = deps.service().status(ownerOf(req), sourceKey);
        res.set('Cache-Control', 'no-store').json(body);
      });
    } catch (error) {
      fail(res, error);
    }
  });

  router.post('/review/reads', requireRequestAccess, (req, res) => {
    try {
      const request = validateStartRequest(req.body);
      const workspaceId = refWorkspace(request.ref);
      if (workspaceId !== null && !workspaceAllowed(workspaceId, req)) throw new ReviewReadError(404, 'not_found', 'not_found');
      crGuarded(req, res, workspaceId === null, () => {
        try {
          const body = deps.service().start(ownerOf(req), request, { origin: 'open' });
          res.status(202).set('Cache-Control', 'no-store').json(body);
        } catch (error) {
          fail(res, error);
        }
      });
    } catch (error) {
      fail(res, error);
    }
  });

  return router;
}
