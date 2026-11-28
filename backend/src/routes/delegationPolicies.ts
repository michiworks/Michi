import express, { type Request, type Response } from 'express';
import { DELEGATION_SCOPES, type DelegationScope } from 'michi-shared';
import { requestAgentOwnerOrNull } from '../services/agentOwner';
import { requireUiRequest } from './middleware/uiToken';
import {
  confirmDelegationDraft,
  deleteDelegationPolicy,
  discardDelegationDraft,
  effectiveDelegationPolicyForChat,
  readDelegationDraft,
  readDelegationPolicy,
  readDelegationPolicyView,
  readDelegationUsage,
  writeDelegationPolicy,
  type DelegationTarget,
  type ResolveDelegationDraftResult,
} from '../services/delegationPolicies';

export interface DelegationPolicyRouteDeps {
  /** The Agent Runs gate: every route answers 404 while it is off. */
  isEnabled: () => boolean;
  /** While true (Settings › Experimental › Workflows on), every write needs the UI (middleware/uiToken.ts). */
  uiOnlyWrites?: () => boolean;
}

function param(req: Request, key: string): string {
  const value = req.params[key];
  return Array.isArray(value) ? value[0] ?? '' : value ?? '';
}

/** The target a /delegation-policies/<scope>[/<id>] path names, or null. */
function target(req: Request): DelegationTarget | null {
  const scope = param(req, 'scope') as DelegationScope;
  const id = param(req, 'id');
  if (!DELEGATION_SCOPES.includes(scope) || (scope === 'user') !== !id) return null;
  if (scope === 'user') return { scope };
  return scope === 'workspace' ? { scope, workspaceId: id } : { scope, nodeId: id };
}

/** An optional revision: undefined when absent, null when it is not a revision. */
function revision(value: unknown): number | null | undefined {
  if (value === undefined) return undefined;
  const parsed = typeof value === 'string' ? Number(value) : value;
  return Number.isSafeInteger(parsed) && (parsed as number) >= 1 ? parsed as number : null;
}

function sendDraftResult(res: Response, result: ResolveDelegationDraftResult): void {
  if (result.ok) res.json(result.policy ? { draft: result.draft, policy: result.policy } : { draft: result.draft });
  else if (result.code === 'not_found') res.status(404).json({ error: 'not_found' });
  else if (result.code === 'draft_not_pending') res.status(409).json({ error: result.code, draft: result.draft });
  else res.status(409).json({ error: result.code, current: result.current });
}

/** Delegation policies and the drafts agents propose (shared/src/delegationPolicy.ts documents the routes). */
export function setupDelegationPolicyRoutes(deps: DelegationPolicyRouteDeps): express.Router {
  const router = express.Router();
  const roots = ['/delegation-policies', '/delegation-policies-usage', '/delegation-policies-view', '/delegation-policy-drafts'];
  router.use(roots, (_req, res, next) => {
    if (!deps.isEnabled()) { res.status(404).json({ error: 'custom_agents_disabled' }); return; }
    next();
  });
  // The owner a request acts for, or a 401 answered.
  const owner = (req: Request, res: Response): string | null => {
    const id = requestAgentOwnerOrNull((req as Request & { user?: { id?: string } }).user?.id);
    if (!id) res.status(401).json({ error: 'unauthenticated' });
    return id;
  };
  // A recipe that runs without a plan card relies on the policy being the user's, so an agent's shell cannot write it.
  const uiOnly = requireUiRequest({ when: () => deps.uiOnlyWrites?.() === true });

  router.get('/delegation-policies/effective', (req, res) => {
    const ownerUserId = owner(req, res);
    if (!ownerUserId) return;
    const nodeId = typeof req.query.nodeId === 'string' ? req.query.nodeId : '';
    if (!nodeId) { res.status(400).json({ error: 'nodeId is required' }); return; }
    res.json({ policy: effectiveDelegationPolicyForChat(ownerUserId, nodeId) });
  });

  router.get(['/delegation-policies-usage/:scope', '/delegation-policies-usage/:scope/:id'], (req, res) => {
    const ownerUserId = owner(req, res);
    if (!ownerUserId) return;
    const scopeTarget = target(req);
    const usage = scopeTarget ? readDelegationUsage(ownerUserId, scopeTarget) : undefined;
    if (usage === undefined) { res.status(404).json({ error: 'not_found' }); return; }
    res.json(usage);
  });

  router.get(['/delegation-policies-view/:scope', '/delegation-policies-view/:scope/:id'], (req, res) => {
    const ownerUserId = owner(req, res);
    if (!ownerUserId) return;
    const scopeTarget = target(req);
    const view = scopeTarget ? readDelegationPolicyView(ownerUserId, scopeTarget) : undefined;
    if (view === undefined) { res.status(404).json({ error: 'not_found' }); return; }
    res.json(view);
  });

  const scoped = ['/delegation-policies/:scope', '/delegation-policies/:scope/:id'];
  router.get(scoped, (req, res) => {
    const ownerUserId = owner(req, res);
    if (!ownerUserId) return;
    const scopeTarget = target(req);
    const policy = scopeTarget ? readDelegationPolicy(ownerUserId, scopeTarget) : undefined;
    if (policy === undefined) { res.status(404).json({ error: 'not_found' }); return; }
    res.json({ policy });
  });
  router.put(scoped, uiOnly, (req, res) => {
    const ownerUserId = owner(req, res);
    if (!ownerUserId) return;
    const scopeTarget = target(req);
    if (!scopeTarget) { res.status(404).json({ error: 'not_found' }); return; }
    const expectedRevision = req.body?.expectedRevision === null ? null : revision(req.body?.expectedRevision);
    if (expectedRevision === undefined) { res.status(400).json({ error: 'expectedRevision must be a revision, or null to create the policy' }); return; }
    const result = writeDelegationPolicy(ownerUserId, scopeTarget, req.body?.policy, expectedRevision);
    if (result.ok) res.json({ policy: result.policy });
    else if (result.code === 'not_found') res.status(404).json({ error: 'not_found' });
    else if (result.code === 'invalid_policy') res.status(400).json({ error: result.code, problems: result.problems });
    else res.status(409).json({ error: result.code, current: result.current });
  });
  router.delete(scoped, uiOnly, (req, res) => {
    const ownerUserId = owner(req, res);
    if (!ownerUserId) return;
    const scopeTarget = target(req);
    const expectedRevision = revision(req.query.expectedRevision);
    if (expectedRevision === null) { res.status(400).json({ error: 'expectedRevision must be a revision' }); return; }
    const result = scopeTarget ? deleteDelegationPolicy(ownerUserId, scopeTarget, expectedRevision) : { ok: false as const, code: 'not_found' as const };
    if (result.ok) res.status(204).end();
    else if (result.code === 'not_found') res.status(404).json({ error: 'not_found' });
    else res.status(409).json({ error: result.code, current: result.current });
  });

  router.get('/delegation-policy-drafts/:draftId', (req, res) => {
    const ownerUserId = owner(req, res);
    if (!ownerUserId) return;
    const found = readDelegationDraft(ownerUserId, param(req, 'draftId'));
    if (!found) { res.status(404).json({ error: 'not_found' }); return; }
    res.json(found);
  });
  router.post('/delegation-policy-drafts/:draftId/confirm', uiOnly, (req, res) => {
    const ownerUserId = owner(req, res);
    if (ownerUserId) sendDraftResult(res, confirmDelegationDraft(ownerUserId, param(req, 'draftId')));
  });
  router.post('/delegation-policy-drafts/:draftId/discard', uiOnly, (req, res) => {
    const ownerUserId = owner(req, res);
    if (ownerUserId) sendDraftResult(res, discardDelegationDraft(ownerUserId, param(req, 'draftId')));
  });
  return router;
}
