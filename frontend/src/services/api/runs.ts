import { parseRunSummaryV1, sseSilenceTimeoutMs, type RunSummaryV1 } from 'michi-shared';
import { workspaceBackendApiBase } from '../../config/backendConnections';
import { readSseStream, SseHttpError } from './sseParser';
import { fetchStream } from './streamTransport';

/**
 * The unified Run headers of one workspace (backend/src/routes/runsFeed.ts):
 *
 *   GET /runs/subscribe?workspaceId=   SSE
 *     snapshot  { runs: RunSummaryV1[] }  first, once
 *     summary   RunSummaryV1              new, or newer than this feed last sent
 *     removed   { id }
 *     heartbeat {}
 *
 * Workspace and node ids in the frames are mapped to this window's ids the
 * way fetchStream maps every backend payload; Run ids stay as written.
 */

/** runsFeed.ts HEARTBEAT_MS; shared SSE_HEARTBEAT_MS does not list this feed yet. */
const RUNS_FEED_HEARTBEAT_MS = 15_000;

/** The scope's answer for a workspace the backend does not hold (yet): a new one answers it until its first flush lands. */
const WORKSPACE_NOT_FOUND = 'not_found';

export interface RunsFeedHandlers {
  /** The workspace's Runs as the feed opens: they replace what was known. */
  onSnapshot: (runs: RunSummaryV1[]) => void;
  onSummary: (run: RunSummaryV1) => void;
  onRemoved: (id: string) => void;
  /** A frame (or a snapshot entry) that does not parse; the feed goes on. */
  onMalformed?: (error: Error, rawData: string) => void;
  onOpen?: () => void;
  /**
   * Once, never after unsubscribe: the error, an SseHttpError for a non-ok
   * answer (code `not_found` when the workspace is unknown), or undefined
   * when the backend ended the stream.
   */
  onDisconnect?: (error?: Error) => void;
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

/** A 404's body names an unknown workspace; a backend without the route answers its own 404. */
async function notFoundCode(response: Response): Promise<string | undefined> {
  try {
    const body: unknown = JSON.parse(await response.text());
    return body && typeof body === 'object' && (body as { error?: unknown }).error === WORKSPACE_NOT_FOUND ? WORKSPACE_NOT_FOUND : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Whether the feed ended because this backend has no runs feed: its own 404
 * for the route (not the workspace scope's), or an older multiplexing gateway
 * refusing the path. Retrying cannot help.
 */
export function isRunsFeedUnsupported(error: Error | undefined): boolean {
  if (error instanceof SseHttpError) return error.status === 404 && error.code !== WORKSPACE_NOT_FOUND;
  return error?.message === 'Unsupported stream request';
}

function frameHandler(handlers: RunsFeedHandlers) {
  const malformed = (error: unknown, data: string) => handlers.onMalformed?.(asError(error), data);
  return (event: string, data: string) => {
    let json: unknown;
    try {
      json = JSON.parse(data);
    } catch (error) {
      malformed(error, data);
      return;
    }
    try {
      if (event === 'snapshot') {
        const entries = json && typeof json === 'object' ? (json as { runs?: unknown }).runs : undefined;
        if (!Array.isArray(entries)) throw new Error('snapshot.runs must be an array');
        const runs: RunSummaryV1[] = [];
        // One run that does not parse leaves the rest of the snapshot standing.
        for (const entry of entries) {
          try { runs.push(parseRunSummaryV1(entry)); } catch (error) { malformed(error, JSON.stringify(entry)); }
        }
        handlers.onSnapshot(runs);
      } else if (event === 'summary') {
        handlers.onSummary(parseRunSummaryV1(json));
      } else if (event === 'removed') {
        const id = json && typeof json === 'object' ? (json as { id?: unknown }).id : undefined;
        if (typeof id !== 'string' || !id) throw new Error('removed.id must be a nonempty string');
        handlers.onRemoved(id);
      }
      // heartbeat, and frames a later backend adds: nothing to apply.
    } catch (error) {
      malformed(error, data);
    }
  };
}

export function subscribeRuns(workspaceId: string, handlers: RunsFeedHandlers): () => void {
  const controller = new AbortController();
  let stopped = false;
  let silent = false;
  let watchdog: ReturnType<typeof setTimeout> | undefined;
  // A feed that hears nothing, heartbeats included, has stalled: end it so it reconnects.
  const arm = () => {
    clearTimeout(watchdog);
    watchdog = setTimeout(() => { silent = true; controller.abort(); }, sseSilenceTimeoutMs(RUNS_FEED_HEARTBEAT_MS));
  };
  const base = workspaceBackendApiBase(workspaceId);
  const params = new URLSearchParams({ workspaceId });
  const onFrame = frameHandler(handlers);
  void (async () => {
    let disconnectError: Error | undefined;
    try {
      arm();
      const response = await fetchStream(`${base}/runs/subscribe?${params.toString()}`, { signal: controller.signal });
      if (!response.ok) {
        const code = response.status === 404 ? await notFoundCode(response) : undefined;
        if (response.status !== 404) await response.body?.cancel().catch(() => {});
        throw new SseHttpError(response.status, 'subscribeRuns failed', code);
      }
      if (!response.body) throw new Error('subscribeRuns response has no body');
      if (stopped) {
        await response.body.cancel().catch(() => {});
        return;
      }
      handlers.onOpen?.();
      await readSseStream(response.body.getReader(), (event, data) => {
        if (!stopped) onFrame(event, data);
      }, { onRead: arm, shouldStop: () => stopped });
    } catch (error) {
      if (!stopped) disconnectError = asError(error);
    } finally {
      clearTimeout(watchdog);
      if (silent && !stopped) disconnectError = new Error('subscribeRuns stalled — no data received');
      if (!stopped) handlers.onDisconnect?.(disconnectError);
    }
  })();
  // Observing is independent from execution: unsubscribe aborts only this GET.
  return () => {
    stopped = true;
    clearTimeout(watchdog);
    controller.abort();
  };
}
