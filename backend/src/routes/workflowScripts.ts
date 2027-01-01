import express, { type Request, type Response } from 'express';
import {
  WORKFLOW_SCRIPT_SOURCES,
  type WorkflowRunDtoV1,
  type WorkflowScriptSource,
  type WorkflowTemplateSummaryV1,
  type WorkflowTemplateV1,
} from 'michi-shared';
import { requestAgentOwnerOrNull, workspaceOwnerMatches } from '../services/agentOwner';
import { getWorkspace } from '../services/dbRepository';
import { log } from '../services/logger';
import {
  builtinHasPlaceholderRoles,
  listWorkflowTemplates,
  readWorkflowTemplate,
  saveWorkflowTemplate,
  workflowLibraryRoots,
  type WorkflowLibraryRoots,
  type WorkflowTemplateFile,
} from '../services/workflows/library';
import { readMetaShape } from '../services/workflows/scriptMeta';
import {
  isWorkflowTrusted,
  listWorkflowTrust,
  revokeWorkflowTrust,
  trustFor,
  trustWorkflowTemplate,
  type WorkflowTrustRecord,
} from '../services/workflows/trust';
import type { CompareEditOp, ComparePick } from '../services/workflows/compareEdits';
import { ScriptWorkflowError, type ScriptWorkflowService } from '../services/workflows/service';
import { requireRequestAccess } from './middleware/sessionAccess';
import { requireUiRequest } from './middleware/uiToken';
import { workflowRunOwner } from './workflowRunScope';

/**
 * Script workflow templates (services/workflows/library.ts) and the user's
 * trust of them (services/workflows/trust.ts), for Settings › Workflows, the
 * save row of a finished run and the plan card:
 *
 *   GET    /workflows[?workspaceId]                 every source's templates, with trust
 *   GET    /workflows/:source/:name[?workspaceId]   one template with its script
 *   POST   /workflows/save   {workspaceId?, source: repo|personal, name, script, expectedSha256}
 *                            writes <name>.js and trusts it; with {runId} instead of a script,
 *                            the script a finished run ran (its card's save row, U13), and the
 *                            run's card then says it was saved
 *   POST   /workflows/trust  {workspaceId?, source, name, sha256}   trusts that version
 *   DELETE /workflows/trust/:id                     revokes a trust
 *
 * Every route answers 404 while Settings › Experimental › Workflows is off.
 * The writes accept only Michi's UI (middleware/uiToken.ts): a trusted
 * recipe runs without a plan card, so an agent's shell must not be able to
 * write or trust one. A workspace must be the caller's own, and the repo
 * folder comes from the server, never from the request: the workspace's
 * folder on the desktop, its owner's verified sandbox in cloud mode
 * (library.workflowLibraryRoots), where the row's cwd is client-written.
 */
export interface WorkflowScriptRouteDeps {
  /** The Workflows gate (services/workflows/featureGate.ts). */
  isEnabled: () => boolean;
  /** A finished script run's script, and the mark that it was saved (services/workflows/service.ts). */
  runs?: Pick<ScriptWorkflowService, 'savableScript' | 'markSaved'>;
}

const RUN_ID = /^wfr_[0-9a-f]{24}$/;

const SHA256 = /^[0-9a-f]{64}$/;

class RouteError extends Error {
  constructor(readonly status: number, readonly body: Record<string, unknown>) {
    super(String(body.error));
  }
}

const badRequest = (message: string) => new RouteError(400, { error: 'invalid_request', message });
const notFound = (message = 'No such template') => new RouteError(404, { error: 'not_found', message });

function param(req: Request, key: string): string {
  const value = req.params[key];
  return Array.isArray(value) ? value[0] ?? '' : value ?? '';
}

function body(req: Request): Record<string, unknown> {
  const value: unknown = req.body;
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function ownerOf(req: Request): string {
  const owner = requestAgentOwnerOrNull(req.user?.id);
  if (!owner) throw new RouteError(401, { error: 'unauthenticated' });
  return owner;
}

/** The library a request reads: its workspace's (the caller's own, else 404) or, without one, the personal and built-in sources only. */
function libraryFor(owner: string, workspaceId: unknown): { roots: WorkflowLibraryRoots; workspaceId: string | null } {
  if (workspaceId === undefined || workspaceId === null || workspaceId === '') return { roots: workflowLibraryRoots(null, owner), workspaceId: null };
  if (typeof workspaceId !== 'string' || workspaceId.length > 200) throw badRequest('workspaceId must be a workspace id');
  const workspace = getWorkspace(workspaceId, owner);
  if (!workspace || !workspaceOwnerMatches(workspace.owner_user_id ?? null, owner)) throw notFound('Workspace not found');
  return { roots: workflowLibraryRoots(workspace, owner), workspaceId: workspace.id };
}

function sourceOf(value: unknown): WorkflowScriptSource {
  if (typeof value !== 'string' || !(WORKFLOW_SCRIPT_SOURCES as readonly string[]).includes(value)) throw badRequest('source must be repo, personal or builtin');
  return value as WorkflowScriptSource;
}

function summary(template: WorkflowTemplateFile, trust: readonly WorkflowTrustRecord[]): WorkflowTemplateSummaryV1 {
  const row = trustFor(trust, template);
  const shape = readMetaShape(template.script);
  if (shape && template.source === 'builtin' && builtinHasPlaceholderRoles(template.name)) {
    for (const role of Object.values(shape.roles)) delete role.runtime;
  }
  return {
    name: template.name,
    source: template.source,
    relPath: template.relPath,
    sha256: template.sha256,
    bytes: template.bytes,
    ...(shape ? { shape } : {}),
    ...(template.description !== undefined ? { description: template.description } : {}),
    ...(template.whenToUse !== undefined ? { whenToUse: template.whenToUse } : {}),
    trusted: isWorkflowTrusted(trust, template),
    ...(row ? { trust: { id: row.id, trustedAt: row.trustedAt } } : {}),
    ...(template.shadowedBy ? { shadowedBy: template.shadowedBy } : {}),
  };
}

function detail(template: WorkflowTemplateFile, trust: readonly WorkflowTrustRecord[]): WorkflowTemplateV1 {
  return { ...summary(template, trust), script: template.script };
}

/** A handler whose RouteError becomes its answer. */
function route(handler: (req: Request, res: Response) => void): express.RequestHandler {
  return (req, res) => {
    try {
      handler(req, res);
    } catch (error) {
      if (error instanceof RouteError) { res.status(error.status).json(error.body); return; }
      log.warn('http', 'workflow template route failed', { error: error instanceof Error ? error.message : String(error) });
      res.status(500).json({ error: 'internal_error', message: 'The template could not be read or written' });
    }
  };
}

export function setupWorkflowScriptRoutes(deps: WorkflowScriptRouteDeps): express.Router {
  const router = express.Router();
  router.use('/workflows', requireRequestAccess, (_req, res, next) => {
    if (!deps.isEnabled()) { res.status(404).json({ error: 'script_workflows_disabled' }); return; }
    next();
  });
  const uiOnly = requireUiRequest();

  router.get('/workflows', route((req, res) => {
    const owner = ownerOf(req);
    const { roots, workspaceId } = libraryFor(owner, req.query.workspaceId);
    const trust = listWorkflowTrust(owner, workspaceId);
    res.json({ templates: listWorkflowTemplates(roots).map((template) => summary(template, trust)) });
  }));

  router.get('/workflows/:source/:name', route((req, res) => {
    const owner = ownerOf(req);
    const { roots, workspaceId } = libraryFor(owner, req.query.workspaceId);
    const template = readWorkflowTemplate(roots, sourceOf(param(req, 'source')), param(req, 'name'));
    if (!template) throw notFound();
    res.json({ template: detail(template, listWorkflowTrust(owner, workspaceId)) });
  }));

  router.post('/workflows/save', uiOnly, route((req, res) => {
    const owner = ownerOf(req);
    const input = body(req);
    const { roots, workspaceId } = libraryFor(owner, input.workspaceId);
    const source = sourceOf(input.source);
    if (source === 'builtin') throw badRequest('source must be repo or personal: built-in templates cannot be written');
    if (typeof input.name !== 'string') throw badRequest('name is required');
    // A run's script comes from the run as it ran: the card's copy of it may be cut short.
    const fromRun = input.runId === undefined ? null : typeof input.runId === 'string' && RUN_ID.test(input.runId) ? deps.runs?.savableScript(owner, input.runId) ?? null : undefined;
    if (fromRun === undefined) throw badRequest('runId must be a workflow run id');
    if (input.runId !== undefined && !fromRun) throw notFound('No finished workflow run to save');
    const script = fromRun ? fromRun.script : input.script;
    if (typeof script !== 'string') throw badRequest('script is required');
    const expected = input.expectedSha256;
    if (expected !== null && !(typeof expected === 'string' && SHA256.test(expected))) {
      throw badRequest('expectedSha256 must be the sha256 of the file you are replacing, or null to create it');
    }
    const saved = saveWorkflowTemplate(roots, source, input.name, script, expected);
    if (!saved.ok && saved.code === 'template_changed') {
      const trust = listWorkflowTrust(owner, workspaceId);
      res.status(409).json({ error: 'template_changed', current: saved.current ? summary(saved.current, trust) : null });
      return;
    }
    if (!saved.ok) throw new RouteError(400, { error: saved.code === 'invalid' ? 'invalid_template' : 'no_source', message: saved.message });
    trustWorkflowTemplate(owner, workspaceId, saved.template);
    if (fromRun) deps.runs?.markSaved(owner, input.runId as string, source);
    res.json({ template: detail(saved.template, listWorkflowTrust(owner, workspaceId)) });
  }));

  router.post('/workflows/trust', uiOnly, route((req, res) => {
    const owner = ownerOf(req);
    const input = body(req);
    const { roots, workspaceId } = libraryFor(owner, input.workspaceId);
    if (typeof input.sha256 !== 'string' || !SHA256.test(input.sha256)) throw badRequest('sha256 must be the sha256 of the version you reviewed');
    const template = readWorkflowTemplate(roots, sourceOf(input.source), typeof input.name === 'string' ? input.name : '');
    if (!template) throw notFound();
    if (template.sha256 !== input.sha256) {
      res.status(409).json({ error: 'template_changed', current: summary(template, listWorkflowTrust(owner, workspaceId)) });
      return;
    }
    trustWorkflowTemplate(owner, workspaceId, template);
    res.json({ template: summary(template, listWorkflowTrust(owner, workspaceId)) });
  }));

  router.delete('/workflows/trust/:id', uiOnly, route((req, res) => {
    const owner = ownerOf(req);
    if (!revokeWorkflowTrust(owner, param(req, 'id'))) throw notFound('No such trust');
    res.status(204).end();
  }));

  return router;
}

/**
 * A script workflow's plan card and edits (services/workflows/service.ts):
 *
 *   POST /workflow-scripts/:runId/start   { expectedRevision? }          → { run }
 *   POST /workflow-scripts/:runId/edit    { script, expectedRevision? }  → { run }
 *   POST /workflow-scripts/:runId/cancel                                 → { run }
 *   POST /workflow-scripts/:runId/steps/:key/retry                       → { run }
 *   POST /workflow-scripts/:runId/steps/:key/stop                        → { run }
 *   POST /workflow-scripts/:runId/apply | /discard                       → { run }
 *   POST /workflow-scripts/:runId/compare/edit
 *        { expectedRevision?, op: 'add', pick }
 *      | { expectedRevision?, op: 'remove', key }
 *      | { expectedRevision?, op: 'replace', key, pick }               (key may be 'synth')
 *      | { expectedRevision?, op: 'context', key, context: 'fork' | 'fresh' } → { run }
 *   POST /workflow-scripts/:runId/compare/replace  { key, pick }         → { run }
 *
 * start runs a proposed script (the plan card's Start: the user's consent,
 * so only the UI may send it, middleware/uiToken.ts). edit replaces a
 * proposed script (Michi's edit of meta: the version stays) or, while it
 * runs, edits and continues it. cancel is the plan card's Cancel. A step's
 * stop cancels it alone (its turn or Agent Run too), and the script goes on.
 * apply and discard are the ended run's Changes (U12): its worktrees into
 * this checkout, or dropped. compare/edit is the Compare card's edit before
 * Start, and compare/replace gives one branch another model after it (a
 * pick is {runtimeId, providerId?, modelId?}, as list_ready_models names
 * them). Another owner's run or one whose required features are off
 * returns 404. Pause, resume, stop of the run and answers go through
 * /workflow-runs/:id/actions and /approvals as for any workflow run.
 */
export interface WorkflowScriptRunRouteDeps {
  service: Pick<ScriptWorkflowService, 'isScriptRun' | 'start' | 'edit' | 'cancel' | 'changes' | 'retryStep' | 'stopStep' | 'compareEdit' | 'compareReplace'>;
}

function revision(value: unknown): number | null | undefined {
  if (value === undefined) return undefined;
  return Number.isSafeInteger(value) && (value as number) >= 0 ? value as number : null;
}

/** An id-like field of a request body: non-empty text of at most 200 characters. */
function idText(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 && value.length <= 200 ? value : null;
}

/** A Compare card's model pick, or what is wrong with it. */
function pickOf(value: unknown): ComparePick | string {
  const raw = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
  const runtimeId = idText(raw?.runtimeId);
  if (!raw || !runtimeId) return 'pick must be {runtimeId, providerId?, modelId?}';
  const optional = (field: 'providerId' | 'modelId'): string | null | undefined => (raw[field] === undefined || raw[field] === null ? null : idText(raw[field]) ?? undefined);
  const providerId = optional('providerId');
  const modelId = optional('modelId');
  if (providerId === undefined || modelId === undefined) return 'pick.providerId and pick.modelId must be ids, or null';
  return { runtimeId, providerId, modelId };
}

/** A Compare card's edit, or what is wrong with it. */
function compareEditOf(body: Record<string, unknown>): CompareEditOp | string {
  const key = idText(body.key);
  switch (body.op) {
    case 'add': {
      const pick = pickOf(body.pick);
      return typeof pick === 'string' ? pick : { op: 'add', pick };
    }
    case 'remove':
      return key ? { op: 'remove', key } : 'key is required';
    case 'replace': {
      const pick = pickOf(body.pick);
      if (!key) return 'key is required';
      return typeof pick === 'string' ? pick : { op: 'replace', key, pick };
    }
    case 'context':
      if (!key) return 'key is required';
      return body.context === 'fork' || body.context === 'fresh' ? { op: 'context', key, context: body.context } : 'context must be "fork" or "fresh"';
    default:
      return 'op must be add, remove, replace or context';
  }
}

function sendError(res: Response, error: unknown): void {
  if (error instanceof ScriptWorkflowError) {
    res.status(error.status).json({ error: error.message, code: error.code, ...(error.problems ? { problems: error.problems } : {}) });
    return;
  }
  res.status(502).json({ error: error instanceof Error ? error.message : 'The workflow rejected the request' });
}

export function setupWorkflowScriptRunRoutes(deps: WorkflowScriptRunRouteDeps): express.Router {
  const router = express.Router();
  router.use('/workflow-scripts/:runId', (req, res, next) => {
    const owner = workflowRunOwner(req);
    if (!owner) { res.status(401).json({ error: 'unauthorized' }); return; }
    const runId = param(req, 'runId');
    if (!RUN_ID.test(runId) || !deps.service.isScriptRun(owner, runId)) {
      res.status(404).json({ error: 'not_found' });
      return;
    }
    next();
  }, requireUiRequest());

  const command = (req: Request, res: Response, call: (ownerUserId: string, runId: string) => Promise<WorkflowRunDtoV1>): void => {
    const ownerUserId = workflowRunOwner(req);
    if (!ownerUserId) { res.status(401).json({ error: 'unauthorized' }); return; }
    const runId = typeof req.params.runId === 'string' ? req.params.runId : '';
    if (!RUN_ID.test(runId)) { res.status(404).json({ error: 'not_found' }); return; }
    call(ownerUserId, runId).then((run) => { res.json({ run }); }, (error) => sendError(res, error));
  };

  router.post('/workflow-scripts/:runId/start', (req, res) => {
    const expectedRevision = revision(req.body?.expectedRevision);
    if (expectedRevision === null) { res.status(400).json({ error: 'Invalid expectedRevision' }); return; }
    command(req, res, (owner, runId) => deps.service.start(owner, runId, { expectedRevision }));
  });

  router.post('/workflow-scripts/:runId/edit', (req, res) => {
    const expectedRevision = revision(req.body?.expectedRevision);
    if (expectedRevision === null) { res.status(400).json({ error: 'Invalid expectedRevision' }); return; }
    if (typeof req.body?.script !== 'string') { res.status(400).json({ error: 'script is required' }); return; }
    command(req, res, (owner, runId) => deps.service.edit(owner, runId, { script: req.body.script, expectedRevision }));
  });

  router.post('/workflow-scripts/:runId/cancel', (req, res) => {
    command(req, res, (owner, runId) => deps.service.cancel(owner, runId));
  });

  router.post('/workflow-scripts/:runId/steps/:key/retry', (req, res) => {
    command(req, res, (owner, runId) => deps.service.retryStep(owner, runId, param(req, 'key')));
  });

  router.post('/workflow-scripts/:runId/steps/:key/stop', (req, res) => {
    command(req, res, (owner, runId) => deps.service.stopStep(owner, runId, param(req, 'key')));
  });

  router.post('/workflow-scripts/:runId/compare/edit', (req, res) => {
    const input = body(req);
    const expectedRevision = revision(input.expectedRevision);
    if (expectedRevision === null) { res.status(400).json({ error: 'Invalid expectedRevision' }); return; }
    const op = compareEditOf(input);
    if (typeof op === 'string') { res.status(400).json({ error: op }); return; }
    command(req, res, (owner, runId) => deps.service.compareEdit(owner, runId, { ...op, expectedRevision }));
  });

  router.post('/workflow-scripts/:runId/compare/replace', (req, res) => {
    const input = body(req);
    const key = idText(input.key);
    if (!key) { res.status(400).json({ error: 'key is required' }); return; }
    const pick = pickOf(input.pick);
    if (typeof pick === 'string') { res.status(400).json({ error: pick }); return; }
    command(req, res, (owner, runId) => deps.service.compareReplace(owner, runId, { key, pick }));
  });

  for (const action of ['apply', 'discard'] as const) {
    router.post(`/workflow-scripts/:runId/${action}`, (req, res) => {
      command(req, res, (owner, runId) => deps.service.changes(owner, runId, action));
    });
  }

  return router;
}
