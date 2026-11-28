import React, { useCallback, useEffect, useMemo, useState } from 'react';
import type { ToolCallState } from '../../../state/chatTypes';
import { michiToolNamed, normalizeToolResultEnvelope } from '../../../lib/turnPageReceipt';
import { isLocalConnectionId, LOCAL_BACKEND_CONNECTION_ID } from '../../../config/backendConnections';
import {
  answerDelegationDraft, fetchDelegationDraft, proposedDelegationDraftId, type DelegationDraftView,
} from '../../../services/api/delegationPolicies';
import { Button } from '../../ui/controls';
import { uiOnlyRefusalMessage } from '../pages/settings/uiOnlyRefusal';
import { DelegationKindIcon, DelegationPolicyCard, POLICY_CHANGED } from './DelegationPolicyCard';

const TOOL_NAMES = ['propose_delegation_policy'] as const;

/** The drafts a reply's completed propose calls made, in call order. */
function draftIds(tools: readonly ToolCallState[]): string[] {
  const ids = tools.flatMap((tool) => {
    if (tool.status !== 'completed' || !michiToolNamed(tool, TOOL_NAMES)) return [];
    const id = proposedDelegationDraftId(normalizeToolResultEnvelope(tool.output));
    return id ? [id] : [];
  });
  return [...new Set(ids)];
}

type Load = 'loading' | 'failed' | 'retrying';

/** A draft that could not be fetched: one row, not an empty space under the reply. */
function LoadError({ retrying, onRetry }: { retrying: boolean; onRetry: () => void }) {
  return (
    <article className="workflow-run-card mm-card is-compact" data-testid="delegation-policy-card-error" aria-label="Delegation policy, couldn't load">
      <DelegationKindIcon />
      <h3 className="title ellip">Delegation</h3>
      <span className="gone">Couldn&apos;t load it</span>
      <Button variant="ghost" size="sm" disabled={retrying} onClick={onRetry}>{retrying ? 'Loading…' : 'Retry'}</Button>
    </article>
  );
}

const ConnectedDraftCard = React.memo(function ConnectedDraftCard({ draftId, connectionId, readOnly }: {
  draftId: string;
  connectionId: string;
  readOnly?: boolean;
}) {
  const [view, setView] = useState<DelegationDraftView | null>(null);
  const [load, setLoad] = useState<Load>('loading');
  const [nonce, setNonce] = useState(0);
  const [pending, setPending] = useState<'confirm' | 'discard'>();
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    fetchDelegationDraft(connectionId, draftId, controller.signal).then(setView, () => {
      if (!controller.signal.aborted) setLoad('failed');
    });
    return () => controller.abort();
  }, [connectionId, draftId, nonce]);
  const retry = useCallback(() => { setLoad('retrying'); setNonce((value) => value + 1); }, []);
  const answer = (action: 'confirm' | 'discard') => {
    setPending(action);
    setError(null);
    answerDelegationDraft(connectionId, draftId, action).then((result) => {
      // Answered meanwhile (another window): the card shows that answer.
      const draft = result.ok ? result.value : 'answered' in result.refusal ? result.refusal.answered : null;
      if (draft) setView((previous) => previous && { ...previous, draft });
      else if (!result.ok && 'uiOnly' in result.refusal) setError(uiOnlyRefusalMessage({ remote: !isLocalConnectionId(connectionId) }));
      else setError(POLICY_CHANGED);
    }, () => setError(action === 'confirm' ? 'Could not save. Try again.' : 'Could not discard. Try again.'))
      .finally(() => setPending(undefined));
  };
  if (!view) return load === 'loading' ? null : <LoadError retrying={load === 'retrying'} onRetry={retry} />;
  return (
    <DelegationPolicyCard draft={view.draft} current={view.current} connectionId={connectionId} pending={pending} error={error}
      readOnly={readOnly} onConfirm={() => answer('confirm')} onDiscard={() => answer('discard')} />
  );
});

/** Under a reply: the confirmation card of each delegation policy its tool calls proposed. */
export function DelegationPolicyReceipt({ tools, backendConnectionId, readOnly }: {
  tools: readonly ToolCallState[];
  backendConnectionId?: string;
  readOnly?: boolean;
}) {
  // Every tool event replaces `tools`; the list changes only with the draft ids, so each card's memo holds.
  const ids = useMemo(() => draftIds(tools).join('\u0000'), [tools]);
  if (!ids) return null;
  const connectionId = backendConnectionId ?? LOCAL_BACKEND_CONNECTION_ID;
  return <>{ids.split('\u0000').map((id) => <ConnectedDraftCard key={id} draftId={id} connectionId={connectionId} readOnly={readOnly} />)}</>;
}
