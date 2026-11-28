import { Agent } from 'undici';
import { Readable } from 'node:stream';
import { randomUUID } from 'node:crypto';
import express from 'express';
import { isRemoteCredentialWarning, MICHI_REQUEST_HEADERS, type RemoteUpdateJob } from 'michi-shared';
import {
  type BackendConnectionInput,
  deleteBackendConnection,
  getBackendConnection,
  getProxyBackendConnection,
  listBackendConnections,
  normalizeBackendConnection,
  probeBackendConnection,
  saveBackendConnection,
} from '../services/backendConnections';
import { sshTunnelManager, type SshTunnelManager } from '../services/sshTunnelManager';
import { isUiOnlyRemoteRoute, isUiRequest, sendUiTokenRequired } from './middleware/uiToken';
import { requireLocalControlRequest } from './middleware/localControl';
import { RemoteDesktopError, RemoteDesktopSetup, parseRemoteHost } from '../services/remoteDesktopSetup';
import { RemoteDiagnosticLog, readRemoteDiagnostic } from '../services/remoteDiagnostics';
import { RemoteServiceRecovery } from '../services/remoteServiceRecovery';
import { isPhoneRequest, VIA_HEADER } from '../services/accessLog';
import { SettingsSyncError, type SettingsSyncer } from '../services/settingsSyncer';
import { jsonConfigErrorResponse } from './jsonConfigErrorResponse';

// The window header lets a remote's structure frames name this window as their origin.
const FORWARDED_REQUEST_HEADERS = ['accept', 'content-type', 'range', 'last-event-id', ...MICHI_REQUEST_HEADERS] as const;
const SKIPPED_RESPONSE_HEADERS = new Set([
  'connection',
  'content-encoding',
  'content-length',
  'keep-alive',
  'transfer-encoding',
]);

function proxyTimedOut(error: unknown): boolean {
  const err = error as { code?: string; cause?: { code?: string } } | null;
  return ['UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT'].includes(err?.cause?.code ?? err?.code ?? '');
}

function proxySuffix(raw: string | string[] | undefined): string {
  if (Array.isArray(raw)) return raw.join('/');
  return raw ?? '';
}

function optionalNumber(value: unknown): number | null | undefined {
  if (value === null || value === '') return null;
  if (value === undefined) return undefined;
  return Number(value);
}

function connectionInput(body: Record<string, unknown> | undefined, fallbackName: string): BackendConnectionInput {
  return {
    id: typeof body?.id === 'string' ? body.id : undefined,
    name: typeof body?.name === 'string' ? body.name : fallbackName,
    transport: body?.transport === 'ssh' ? 'ssh' : body?.transport === 'direct' ? 'direct' : undefined,
    apiUrl: typeof body?.apiUrl === 'string' ? body.apiUrl : undefined,
    sshHost: typeof body?.sshHost === 'string' ? body.sshHost : undefined,
    sshUser: typeof body?.sshUser === 'string' ? body.sshUser : undefined,
    sshPort: optionalNumber(body?.sshPort),
    remotePort: optionalNumber(body?.remotePort),
    token: typeof body?.token === 'string' ? body.token : undefined,
  };
}

const SETTINGS_SYNC_STATUS = { not_found: 404, unreachable: 409, unsupported: 409, failed: 502 } as const;

export function setupBackendConnectionRoutes(options: {
  tunnelManager?: SshTunnelManager; remoteSetup?: RemoteDesktopSetup; proxyHeaderTimeoutMs?: number;
  /** Settings › Machines › Sync settings; absent where this backend syncs nothing (cloud). */
  settingsSyncer?: Pick<SettingsSyncer, 'enable' | 'disable'>;
} = {}): express.Router {
  const router = express.Router();
  const tunnelManager = options.tunnelManager ?? sshTunnelManager;
  const remoteSetup = options.remoteSetup ?? new RemoteDesktopSetup({ tunnelManager });
  const recovery = new RemoteServiceRecovery(remoteSetup);
  const pools = new Map<string, { url: string; regular: Agent; streams: Agent }>();
  function releasePool(id: string): void {
    const pool = pools.get(id);
    if (!pool) return;
    pools.delete(id);
    void Promise.allSettled([pool.regular.destroy(), pool.streams.destroy()]);
  }
  function proxyPool(id: string, url: string, stream: boolean): Agent {
    let pool = pools.get(id);
    if (pool?.url !== url) {
      releasePool(id);
      const limits = { connectTimeout: 5000, headersTimeout: 15000, pipelining: 1 };
      pool = { url, regular: new Agent({ ...limits, connections: 8, bodyTimeout: 30000 }),
        streams: new Agent({ ...limits, connections: 32, bodyTimeout: 0 }) };
      pools.set(id, pool);
    }
    return stream ? pool.streams : pool.regular;
  }
  // Latest update attempt per saved machine. A running attempt is also the
  // machine's update lock. Views reopened mid-update follow it from here.
  const updates = new Map<string, RemoteUpdateJob>();
  const isUpdating = (id: string) => updates.get(id)?.phase === 'running';

  // These routes can replay a stored remote credential. Apply the same strict
  // local-control boundary used by the Custom Agents backend toggle.
  router.use('/backend-connections', requireLocalControlRequest);

  router.post('/backend-connections/check', (_req, res) => {
    tunnelManager.checkNow();
    res.status(202).json({ ok: true });
  });

  router.get('/backend-connections/:id/version', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const controller = new AbortController();
    res.on('close', () => controller.abort());
    try { res.json(await remoteSetup.checkVersion(req.params.id, controller.signal)); }
    catch (error) { if (!res.destroyed) res.status(502).json({ error: (error as Error).message }); }
  });

  router.get('/backend-connections/:id/update', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ update: updates.get(req.params.id) ?? null });
  });

  router.post('/backend-connections/:id/update', async (req, res) => {
    const connection = getBackendConnection(req.params.id);
    if (!connection || connection.transport !== 'ssh') return res.status(400).json({ error: 'Select a saved SSH connection before updating Michi.' });
    if (isUpdating(connection.id)) return res.status(409).json({ error: 'This machine is already updating.' });
    const diagnostic = new RemoteDiagnosticLog(connection.sshHost!);
    const job: RemoteUpdateJob = {
      connectionId: connection.id, attemptId: diagnostic.report.id, phase: 'running',
      stage: 'request', message: 'Preparing remote update…', startedAt: diagnostic.report.startedAt,
    };
    updates.set(connection.id, job);
    recovery.stop(connection.id);
    res.setHeader('Content-Type', 'application/x-ndjson');
    res.setHeader('Cache-Control', 'no-store');
    res.flushHeaders();
    const emit = (value: unknown) => { if (!res.destroyed && !res.writableEnded) res.write(JSON.stringify(value) + '\n'); };
    emit({ type: 'attempt', id: diagnostic.report.id });
    try {
      // Closing a dialog detaches its progress stream. Once accepted, the
      // update must finish switching/recovering the service independently.
      const result = await remoteSetup.update(connection.id, (stage, message) => {
        diagnostic.stage(stage, message); emit({ type: 'progress', stage, message });
        job.stage = stage; job.message = diagnostic.report.message ?? message;
      }, undefined, diagnostic);
      diagnostic.stage('complete', 'Remote Michi is up to date.');
      Object.assign(job, { phase: 'succeeded', stage: 'complete', message: 'Remote Michi is up to date.', result });
      emit({ type: 'result', result });
    } catch (error) {
      diagnostic.fail(error, error instanceof RemoteDesktopError ? error.code : 'update_failed');
      if (error instanceof RemoteDesktopError && error.code === 'ssh_auth') diagnostic.report.authentication = {
        scope: 'local', host: connection.sshHost!, user: connection.sshUser, port: connection.sshPort,
      };
      Object.assign(job, { phase: 'failed', stage: diagnostic.report.stage, message: diagnostic.report.message ?? 'Remote update failed.', diagnostic: diagnostic.report });
      emit({ type: 'error', message: diagnostic.report.message, diagnostic: diagnostic.report });
    } finally {
      // Always release the machine, even if reporting the outcome failed.
      if (job.phase === 'running') Object.assign(job, { phase: 'failed', message: 'Remote update failed.', diagnostic: diagnostic.report });
      job.finishedAt = new Date().toISOString();
      diagnostic.finish(); res.end();
    }
  });

  router.post('/backend-connections/connect-ssh', async (req, res) => {
    if (typeof req.body?.host !== 'string') return res.status(400).json({ error: 'SSH host is required' });
    const controller = new AbortController();
    res.on('close', () => controller.abort());
    res.setHeader('Content-Type', 'application/x-ndjson');
    res.setHeader('Cache-Control', 'no-store');
    res.flushHeaders();
    const emit = (value: unknown) => {
      if (!res.destroyed && !res.writableEnded) res.write(JSON.stringify(value) + '\n');
    };
    const diagnostic = new RemoteDiagnosticLog(req.body.host);
    emit({ type: 'attempt', id: diagnostic.report.id });
    try {
      const result = await remoteSetup.connect(req.body.host, req.body.install === true,
        (stage, message) => { diagnostic.stage(stage, message); emit({ type: 'progress', stage, message }); }, controller.signal, diagnostic);
      if (result.kind === 'connected') recovery.stop(result.connection.id);
      diagnostic.append('result', result.kind);
      if (result.kind === 'connected' && result.runtimeWarnings.length > 0) {
        const runtimeWarnings = diagnostic.warn(result.runtimeWarnings);
        if (result.runtimeWarnings.some(warning => isRemoteCredentialWarning(warning))) {
          const target = parseRemoteHost(req.body.host);
          diagnostic.report.authentication = { scope: 'remote', host: target.sshHost, user: target.sshUser };
        }
        diagnostic.save();
        emit({ type: 'result', result: { ...result, runtimeWarnings, diagnostic: diagnostic.report } });
      } else emit({ type: 'result', result });
    } catch (error) {
      diagnostic.fail(error, error instanceof RemoteDesktopError ? error.code : 'setup_failed');
      if (error instanceof RemoteDesktopError && error.code === 'ssh_auth') {
        const target = parseRemoteHost(req.body.host);
        diagnostic.report.authentication = { scope: 'local', host: target.sshHost, user: target.sshUser };
      }
      diagnostic.save();
      emit({ type: 'error', code: diagnostic.report.code, message: diagnostic.report.message, diagnostic: diagnostic.report });
    } finally { diagnostic.finish(); res.end(); }
  });

  router.get('/backend-connections/diagnostics/:attemptId', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const diagnostic = readRemoteDiagnostic(req.params.attemptId);
    if (!diagnostic) return res.status(404).json({ error: 'Diagnostic not found or expired.' });
    res.json(diagnostic);
  });

  router.get('/backend-connections/recovery', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ recoveries: recovery.statuses() });
  });

  router.post('/backend-connections/:id/recover', (req, res) => {
    if (isUpdating(req.params.id)) return res.status(409).json({ error: 'This machine is updating.' });
    const status = recovery.start(req.params.id, true);
    res.status(status ? 202 : 404).json(status ?? { error: 'Saved SSH connection not found.' });
  });

  router.get('/backend-connections/:id/directories', async (req, res) => {
    const controller = new AbortController();
    res.on('close', () => controller.abort());
    try {
      const directory = await remoteSetup.browse(req.params.id,
        typeof req.query.path === 'string' ? req.query.path : '~', controller.signal);
      res.json(directory);
    } catch (error) {
      res.status(400).json({ error: error instanceof RemoteDesktopError ? error.message : 'Could not read the remote folder.' });
    }
  });

  router.get('/backend-connections', (_req, res) => {
    res.json({
      connections: listBackendConnections().map((connection) => {
        if (connection.transport !== 'ssh') return connection;
        const status = tunnelManager.status(connection.id);
        return {
          ...connection,
          tunnelStatus: status.phase,
          tunnelError: status.error,
        };
      }),
    });
  });

  router.post('/backend-connections/test', async (req, res) => {
    const existing = typeof req.body?.id === 'string' ? getBackendConnection(req.body.id) : null;
    let candidateId: string | undefined;
    try {
      const normalized = normalizeBackendConnection(
        connectionInput(req.body, existing?.name ?? 'Connection test'),
        existing ?? undefined,
      );
      const candidate = normalized.transport === 'ssh'
        ? { ...normalized, id: `probe-${randomUUID()}` }
        : normalized;
      candidateId = candidate.transport === 'ssh' ? candidate.id : undefined;
      const apiUrl = await tunnelManager.apiUrl(candidate);
      const result = await probeBackendConnection({
        apiUrl,
        token: normalized.token,
      });
      res.status(result.ok ? 200 : 400).json(result);
    } catch (err) {
      res.status(400).json({ ok: false, error: (err as Error).message });
    } finally {
      if (candidateId) tunnelManager.stop(candidateId);
    }
  });

  router.post('/backend-connections', (req, res) => {
    if (typeof req.body?.id === 'string' && isUpdating(req.body.id)) return res.status(409).json({ error: 'This machine is updating.' });
    try {
      const connection = saveBackendConnection({
        ...connectionInput(req.body, ''),
      });
      // An earlier outcome describes the previous connection settings.
      releasePool(connection.id);
      updates.delete(connection.id);
      recovery.stop(connection.id);
      tunnelManager.stop(connection.id);
      res.json({ connection });
    } catch (err) {
      const message = (err as Error).message;
      res.status(/not found/i.test(message) ? 404 : 400).json({ error: message });
    }
  });

  router.delete('/backend-connections/:id', (req, res) => {
    if (isUpdating(req.params.id)) return res.status(409).json({ error: 'This machine is updating.' });
    updates.delete(req.params.id);
    recovery.stop(req.params.id);
    const deleted = deleteBackendConnection(req.params.id);
    if (deleted) { releasePool(req.params.id); tunnelManager.stop(req.params.id); }
    res.status(deleted ? 200 : 404).json(deleted ? { ok: true } : { error: 'Connection not found' });
  });

  // Turning on asks whose settings both machines keep: `this` machine's or the `remote`'s.
  router.post('/backend-connections/:id/settings-sync', async (req, res) => {
    const syncer = options.settingsSyncer;
    if (!syncer) return res.status(404).json({ error: 'Settings sync is not available here' });
    const enabled = req.body?.enabled;
    const source = req.body?.source;
    if (typeof enabled !== 'boolean' || (enabled && source !== 'this' && source !== 'remote')) {
      return res.status(400).json({ error: 'Expected { enabled, source: "this" | "remote" }' });
    }
    try {
      const connection = enabled ? await syncer.enable(req.params.id, source) : syncer.disable(req.params.id);
      res.json({ connection });
    } catch (error) {
      if (error instanceof SettingsSyncError) return res.status(SETTINGS_SYNC_STATUS[error.code]).json({ error: error.message, code: error.code });
      const mapped = jsonConfigErrorResponse(error);
      res.status(mapped?.status ?? 500).json(mapped?.body ?? { error: 'Couldn’t change settings sync.' });
    }
  });

  router.all('/backend-connections/:id/proxy/*splat', async (req, res) => {
    const suffix = proxySuffix(req.params.splat);
    // The bearer token added below passes the remote's own UI check: this desktop's UI token is checked here instead.
    if (isUiOnlyRemoteRoute(req.method, suffix) && !isUiRequest(req, res)) return sendUiTokenRequired(res);
    const connection = await getProxyBackendConnection(req.params.id);
    if (!connection) return res.status(404).json({ error: 'Connection not found' });
    const queryIndex = req.originalUrl.indexOf('?');
    const query = queryIndex >= 0 ? req.originalUrl.slice(queryIndex) : '';
    const headers = new Headers();
    for (const name of FORWARDED_REQUEST_HEADERS) {
      const value = req.headers[name];
      if (typeof value === 'string') headers.set(name, value);
    }
    // Labels the hop for the remote's access log. A phone stays a phone, so
    // the remote's deny-only phone rules (isPhoneRequest) still apply to it.
    headers.set(VIA_HEADER, isPhoneRequest(req.headers) ? 'phone' : 'desktop-proxy');
    if (connection.token) headers.set('authorization', `Bearer ${connection.token}`);

    let body: string | undefined;
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      body = typeof req.body === 'string' ? req.body : JSON.stringify(req.body ?? {});
      if (!headers.has('content-type')) headers.set('content-type', 'application/json');
    }

    const controller = new AbortController();
    res.on('close', () => controller.abort());
    const deadline = AbortSignal.timeout(options.proxyHeaderTimeoutMs ?? 15_000);
    const onDeadline = () => controller.abort(deadline.reason);
    deadline.addEventListener('abort', onDeadline, { once: true });
    const priorFailure = recovery.currentFailure(connection.id);
    try {
      // Tunnel startup is shared by callers. Detach this request on expiry while the tunnel continues.
      const signal = controller.signal;
      const apiUrl = await new Promise<string>((resolve, reject) => {
        const cancel = () => reject(signal.reason);
        if (signal.aborted) { cancel(); return; }
        signal.addEventListener('abort', cancel, { once: true });
        tunnelManager.apiUrl(connection).then(resolve, reject).finally(() => signal.removeEventListener('abort', cancel));
      });
      signal.throwIfAborted();
      const targetUrl = `${apiUrl}/${suffix}${query}`;
      const stream = /(?:^|\/)(?:stream|subscribe|events|message)$/.test(suffix) || /text\/event-stream/.test(headers.get('accept') ?? '');
      const init: RequestInit & { dispatcher: Agent } = {
        dispatcher: proxyPool(connection.id, apiUrl, stream),
        method: req.method,
        headers,
        body,
        redirect: 'manual',
        signal: controller.signal,
      };
      const upstream = await fetch(targetUrl, init);
      deadline.removeEventListener('abort', onDeadline);
      // Any response, and each chunk of a stream below, proves the forward
      // carries bytes, even when its own health probe is slow.
      tunnelManager.noteTraffic(connection.id, apiUrl);
      // The connection can recover without a recovery job, e.g. a reconnected tunnel.
      if (upstream.ok) recovery.markReachable(connection.id, priorFailure);
      res.status(upstream.status);
      upstream.headers.forEach((value, name) => {
        if (!SKIPPED_RESPONSE_HEADERS.has(name.toLowerCase())) res.setHeader(name, value);
      });
      if (!upstream.body) return res.end();
      // Preserve the remote's header boundary for quiet SSE subscriptions;
      // waiting for their first event can hit the gateway's stream deadline.
      res.flushHeaders();
      const upstreamStream = Readable.fromWeb(upstream.body as never);
      // Detaching the local renderer must release the proxy socket. The
      // remote Michi route treats an SSE disconnect as an observer detach,
      // not as a turn cancellation, so the remote agent keeps running.
      res.on('close', () => upstreamStream.destroy());
      upstreamStream.on('error', error => {
        if (!proxyTimedOut(error) && !controller.signal.aborted && !isUpdating(connection.id)) recovery.start(connection.id);
        if (!res.writableEnded && !res.destroyed) res.destroy();
      });
      upstreamStream.pipe(res);
      upstreamStream.on('data', () => tunnelManager.noteTraffic(connection.id, apiUrl));
    } catch (err) {
      if (res.destroyed) return;
      if (deadline.aborted || proxyTimedOut(err)) {
        if (!res.headersSent) res.setHeader('x-michi-overload', 'proxy-timeout').status(504).json({ error: 'Remote Michi was slow to respond.' });
        else res.destroy();
        return;
      }
      if (controller.signal.aborted) return;
      if (!res.headersSent) {
        // Recover the service independently of this renderer's request. Never
        // replay a request: a failed write may already have reached the server.
        const status = isUpdating(connection.id) ? undefined : recovery.start(connection.id);
        res.status(502).json({ error: status && status.phase !== 'ready' ? status.message : `Remote backend unavailable: ${(err as Error).message}`,
          ...(status ? { recovery: status, code: status.phase === 'starting' ? 'remote_starting' : status.diagnostic?.code } : {}),
        });
      } else if (!res.writableEnded) {
        res.end();
      }
    } finally { deadline.removeEventListener('abort', onDeadline); }
  });

  return router;
}
