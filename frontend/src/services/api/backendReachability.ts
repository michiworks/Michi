import { isMichiBackendHealth, MICHI_OVERLOAD_HEADER } from 'michi-shared';
import { backendApiBase, LOCAL_BACKEND_CONNECTION_ID } from '../../config/backendConnections';
import { backendConnectionGeneration, backendConnectionUnavailable, markBackendConnectionUnavailable } from '../../config/backendConnectionState';

type Health = 'ready' | 'busy' | 'unavailable';
type Reachability = Health | 'local-busy';
const checks = new Map<string, { generation: number; result: Promise<Reachability> }>();
export const LOCAL_BUSY_MESSAGE = 'Michi on this computer is slow to respond.';

export function backendOverloaded(response: Response): boolean {
  return response.status === 429 || response.headers.has(MICHI_OVERLOAD_HEADER);
}

export async function probeBackendHealth(connectionId: string, timeoutMs: number): Promise<Health> {
  try {
    const response = await fetch(`${backendApiBase(connectionId)}/health`, { signal: AbortSignal.timeout(timeoutMs), cache: 'no-store' });
    if (!response.ok || backendOverloaded(response)) {
      await response.body?.cancel();
      return backendOverloaded(response) ? 'busy' : 'unavailable';
    }
    return isMichiBackendHealth(await response.json()) ? 'ready' : 'unavailable';
  } catch { return 'unavailable'; }
}

/** A failed request/stream must not evict every loaded chat on a healthy remote. */
export async function confirmBackendConnectionUnavailable(connectionId: string, signal?: AbortSignal | null,
  generation = backendConnectionGeneration(connectionId)): Promise<Reachability | undefined> {
  if (connectionId === LOCAL_BACKEND_CONNECTION_ID || signal?.aborted || backendConnectionUnavailable(connectionId)
    || generation !== backendConnectionGeneration(connectionId)) return;
  let check = checks.get(connectionId);
  if (!check || check.generation !== generation) {
    const result = (async () => {
      const remote = await probeBackendHealth(connectionId, 5000);
      if (remote !== 'unavailable' || generation !== backendConnectionGeneration(connectionId)) return remote;
      return await probeBackendHealth(LOCAL_BACKEND_CONNECTION_ID, 2000) === 'ready' ? 'unavailable' : 'local-busy';
    })();
    check = { generation, result };
    checks.set(connectionId, check);
    const current = check;
    void result.finally(() => { if (checks.get(connectionId) === current) checks.delete(connectionId); });
  }
  const state = await check.result;
  if (signal?.aborted || generation !== backendConnectionGeneration(connectionId)) return;
  if (state === 'unavailable') markBackendConnectionUnavailable(connectionId);
  return state;
}
