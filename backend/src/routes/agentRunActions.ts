import type express from 'express';
import { AgentRunActionsService, type AgentRunChangesRequestV1, type SaveAgentRunAsDefinitionRequestV1 } from '../services/agentRunActions';
import { agentRouteError } from './agentRouteErrors';

export interface AgentRunActionRouteDeps {
  actions: AgentRunActionsService;
  operationId(req: express.Request): string;
}

function owner(req: express.Request): string {
  const value = req.user?.id;
  if (!value) throw new Error('authentication required');
  return value;
}

function routeId(req: express.Request, key: string): string {
  const value = req.params[key];
  return Array.isArray(value) ? value[0] ?? '' : value;
}

function saveRequest(value: unknown): SaveAgentRunAsDefinitionRequestV1 {
  const raw = object(value);
  if (raw.version !== 1 || typeof raw.workspaceId !== 'string' || !raw.workspaceId.trim()) throw new Error('invalid Save request');
  if (raw.name !== undefined && typeof raw.name !== 'string') throw new Error('name must be a string');
  return { version: 1, workspaceId: raw.workspaceId.trim(), ...(typeof raw.name === 'string' ? { name: raw.name } : {}) };
}

function changesRequest(value: unknown): AgentRunChangesRequestV1 {
  const raw = object(value);
  if (raw.version !== 1 || typeof raw.workspaceId !== 'string' || !raw.workspaceId.trim()) throw new Error('invalid Run changes request');
  return { version: 1, workspaceId: raw.workspaceId.trim() };
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('request body must be an object');
  return value as Record<string, unknown>;
}

function sendError(req: express.Request, res: express.Response, error: unknown): void {
  const { status, code, message } = agentRouteError(error, `${req.method} ${req.path}`);
  res.status(status).json({ error: code, message });
}

export function mountAgentRunActionRoutes(router: express.Router, deps: AgentRunActionRouteDeps): void {
  router.post('/agent-runs/:runId/open-as-chat', async (req, res) => {
    try {
      const result = await deps.actions.openAsChat(owner(req), routeId(req, 'runId'), changesRequest(req.body), deps.operationId(req));
      res.status(result.created ? 201 : 200).json(result);
    } catch (error) { sendError(req, res, error); }
  });
  router.post('/agent-runs/:runId/save-as-agent', async (req, res) => {
    try {
      const result = await deps.actions.saveAsAgent(owner(req), routeId(req, 'runId'), saveRequest(req.body), deps.operationId(req));
      res.status(201).json(result);
    } catch (error) { sendError(req, res, error); }
  });
  // A worktree Run's changes (U12): list them, apply them into the workspace's checkout, or discard them.
  router.get('/agent-runs/:runId/changes', async (req, res) => {
    try {
      const request = changesRequest({ version: 1, workspaceId: req.query.workspaceId });
      res.json(await deps.actions.changes(owner(req), routeId(req, 'runId'), request));
    } catch (error) { sendError(req, res, error); }
  });
  router.post('/agent-runs/:runId/apply', async (req, res) => {
    try {
      res.json(await deps.actions.apply(owner(req), routeId(req, 'runId'), changesRequest(req.body)));
    } catch (error) { sendError(req, res, error); }
  });
  router.post('/agent-runs/:runId/discard', async (req, res) => {
    try {
      res.json(await deps.actions.discard(owner(req), routeId(req, 'runId'), changesRequest(req.body)));
    } catch (error) { sendError(req, res, error); }
  });
}
