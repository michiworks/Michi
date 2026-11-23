import { useCallback, useEffect, useRef, useState } from 'react';
import type { AgentResourceIdentity } from '../../../../state/agentIdentity';
import { HttpResponseError } from '../../../../services/api/httpError';
import {
  fetchMultiModelStepPart,
  type MultiModelStepPart,
  type MultiModelStepPartPage,
} from '../../../../services/api/multiModelRuns';

export type StepPartState =
  | { status: 'loading' }
  | { status: 'ready'; pages: MultiModelStepPartPage[]; nextCursor: string | null; loadingMore: boolean; moreError?: string }
  /** The backend has no step route (404): it is older than workflow plans' step details. */
  | { status: 'unsupported' }
  | { status: 'failed'; message: string };

function failure(error: unknown): StepPartState {
  if (error instanceof HttpResponseError && error.status === 404) return { status: 'unsupported' };
  return { status: 'failed', message: error instanceof Error ? error.message : String(error) };
}

/**
 * One part of a workflow step, page by page (GET
 * /multi-model-runs/:runId/steps/:stepId?part=&cursor=): the first page
 * on mount and whenever `refreshKey` changes, the next on loadMore.
 */
export function useStepPart(identity: AgentResourceIdentity, stepId: string, part: MultiModelStepPart, refreshKey: string): {
  state: StepPartState;
  loadMore: () => void;
  retry: () => void;
} {
  const { backendConnectionId, id } = identity;
  const [state, setState] = useState<StepPartState>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const more = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    setState({ status: 'loading' });
    fetchMultiModelStepPart(backendConnectionId, id, stepId, part, undefined, controller.signal).then(
      (page) => { if (!controller.signal.aborted) setState({ status: 'ready', pages: [page], nextCursor: page.nextCursor, loadingMore: false }); },
      (error: unknown) => { if (!controller.signal.aborted) setState(failure(error)); },
    );
    return () => {
      controller.abort();
      more.current?.abort();
    };
  }, [backendConnectionId, id, stepId, part, refreshKey, attempt]);

  const cursor = state.status === 'ready' && !state.loadingMore ? state.nextCursor : null;
  const loadMore = useCallback(() => {
    if (!cursor) return;
    const controller = new AbortController();
    more.current = controller;
    setState((current) => (current.status === 'ready' ? { ...current, loadingMore: true, moreError: undefined } : current));
    fetchMultiModelStepPart(backendConnectionId, id, stepId, part, cursor, controller.signal).then(
      (page) => {
        if (controller.signal.aborted) return;
        setState((current) => (current.status === 'ready' ? { status: 'ready', pages: [...current.pages, page], nextCursor: page.nextCursor, loadingMore: false } : current));
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        // The pages read so far stay; the next one can be asked for again.
        const message = error instanceof Error ? error.message : String(error);
        setState((current) => (current.status === 'ready' ? { ...current, loadingMore: false, moreError: message } : current));
      },
    );
  }, [backendConnectionId, id, stepId, part, cursor]);

  const retry = useCallback(() => setAttempt((value) => value + 1), []);
  return { state, loadMore, retry };
}
