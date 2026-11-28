import React, { useMemo, useState } from 'react';
import type { WorkflowScriptSource } from 'michi-shared';
import { backendConnectionIdForWorkspace, LOCAL_BACKEND_CONNECTION_ID } from '../../../../config/backendConnections';
import { useCachedRead } from '../../../../state/cachedRead';
import { resourceKey } from '../../../../state/pages/resourceCache';
import { SettingsEmpty, SettingsErrorRow, SettingsSkeleton } from './SettingsStatus';
import { Button } from '../../../ui/controls';
import { ModalShell } from '../../../ui/ModalShell';
import { ErrorDetails } from '../../../ui/ErrorDetails';
import { DiffView } from '../../diff/DiffView';
import { diffTextToReviewFileDiff } from 'michi-review/diff';
import { useWorkflowLibrarySource, type WorkflowLibraryEntry, type WorkflowLibrarySource } from '../../workflows/workflowScriptCommands';
import { useOpenSettingsPage } from './settingsPhone';
import { SettingsNavRow, SettingsSection } from './SettingsSection';
import './workflowsSettings.css';


/**
 * Settings › Workflows (Settings › Experimental › Workflows on): the
 * templates of this repo's .michi/workflows/, the user's ~/.michi/workflows/
 * and Michi's built-ins, a same-name one higher up hiding the rest. Each
 * says where it comes from and whether this version is trusted: a trusted
 * one runs without a plan card, typed as /name or picked by an agent. A file
 * changed since it was trusted shows a plan card again until its changes are
 * reviewed and trusted. This page is the only place trust changes.
 */

const SOURCE_LABEL: Record<WorkflowScriptSource, string> = { repo: 'Repo', personal: 'Personal', builtin: 'Built-in' };

/** What failed, in plain words, and the raw text for Details (UX-CT-03). */
type Failure = { title: string; detail?: string };
type Review = { entry: WorkflowLibraryEntry; diff: string | null; sha256?: string; whole?: boolean; error?: Failure; trusting?: boolean };

function detail(error: unknown): string | undefined {
  return error instanceof Error && error.message ? error.message : undefined;
}

function TrustCell({ entry, busy, onReview, onRevoke }: {
  entry: WorkflowLibraryEntry;
  busy: boolean;
  onReview: () => void;
  onRevoke?: () => void;
}) {
  if (entry.shadowed) return <span className="wf-lib-dim" aria-label="Not used">—</span>;
  if (entry.source === 'builtin') {
    return <span className="wf-lib-note">Shows a plan card: the agent picks the models</span>;
  }
  if (entry.trust === 'trusted') {
    return (
      <>
        <span className="wf-lib-tag" data-tone="ok">Trusted</span>
        {onRevoke && <Button size="sm" disabled={busy} aria-busy={busy || undefined} onClick={onRevoke}>{busy ? 'Revoking…' : 'Revoke'}</Button>}

      </>
    );
  }
  return (
    <>
      <span className="wf-lib-tag" data-tone="wait">{entry.trust === 'changed' ? 'Changed since trusted' : 'Not trusted'}</span>

      <Button size="sm" onClick={onReview}>{entry.trust === 'changed' ? 'Review changes' : 'Review and trust'}</Button>
    </>
  );
}

function ReviewDialog({ review, onTrust, onRetry, onClose }: { review: Review; onRetry: () => void; onTrust: () => void; onClose: () => void }) {
  const { entry } = review;
  const diff = useMemo(() => (review.diff === null ? null : diffTextToReviewFileDiff(review.diff)), [review.diff]);
  return (
    <ModalShell open onClose={onClose} title={<span className="wf-lib-review-title">Review /{entry.name}</span>} titleGlyph="±" aria-label={`Review /${entry.name}`} width={880} maxHeight="84vh" captureEscape>
      <div className="wf-lib-review">
        <p className="wf-lib-review-intro">
          {entry.trust === 'changed' ? (review.whole ? 'It changed since you trusted it. This is the whole script as it is now.' : 'What changed since you trusted it.') : 'The whole script.'} Once
          you trust this version, /{entry.name} runs without a plan card, whether you type it or an agent picks it.
        </p>
        <div className="wf-lib-review-diff term-scrollbar" data-testid="workflow-review-diff">
          {review.diff === null && !review.error && <SettingsSkeleton rows={2} />}
          {review.error && <SettingsErrorRow message={review.error.title} detail={review.error.detail} onRetry={onRetry} />}
          {diff && <DiffView diff={diff} />}
        </div>
        <div className="wf-lib-review-actions">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={review.diff === null} busy={review.trusting} busyLabel="Trusting…" onClick={onTrust}>Trust this version</Button>
        </div>
      </div>
    </ModalShell>
  );
}

function Library({ source, workspaceId, cacheKey }: { source: WorkflowLibrarySource; workspaceId: string | null; cacheKey: string }) {
  const { data: entries, error, refresh: load } = useCachedRead(cacheKey, () => source.list(workspaceId).catch((cause: unknown) => {
    throw new Error(detail(cause));
  }));
  const [review, setReview] = useState<Review | null>(null);
  const [revoking, setRevoking] = useState<string | null>(null);
  const [actionError, setActionError] = useState<{ key: string; detail?: string } | null>(null);
  const openReview = (entry: WorkflowLibraryEntry) => {
    setReview({ entry, diff: null });
    source.review(entry, workspaceId).then(
      ({ diff, sha256, whole }) => setReview((value) => (value?.entry === entry ? { ...value, diff, sha256, whole } : value)),
      (error: unknown) => setReview((value) => (value?.entry === entry ? { ...value, error: { title: 'Couldn’t load the script', detail: detail(error) } } : value)),
    );
  };
  const trust = () => {
    if (!review) return;
    const { entry } = review;
    const sha256 = review.sha256 ?? entry.sha256;
    if (!sha256) return;
    setReview({ ...review, trusting: true, error: undefined });
    source.trust(entry, workspaceId, sha256).then(
      () => { setReview(null); load(); },
      (error: unknown) => setReview((value) => (value?.entry === entry ? { ...value, trusting: false, error: { title: 'Couldn’t trust this version', detail: detail(error) } } : value)),
    );
  };
  const revoke = (entry: WorkflowLibraryEntry) => {
    const key = `${entry.source}:${entry.name}`;
    setRevoking(key);
    setActionError(null);
    source.revoke(entry, workspaceId).then(
      () => { setRevoking(null); load(); },
      (error: unknown) => { setRevoking(null); setActionError({ key, detail: detail(error) }); },
    );
  };

  const failure = error !== null && <SettingsErrorRow message="Couldn’t load the workflows" detail={error} onRetry={load} />;
  if (!entries) return failure || <SettingsSkeleton />;
  if (entries.length === 0) {
    return <>{failure}<SettingsEmpty size="card">No workflows yet. Save one from a finished run&apos;s card, or put a .js file in .michi/workflows/.</SettingsEmpty></>;
  }
  return (
    <>
      {failure}
      <ul className="wf-lib" aria-label="Workflows" data-testid="workflow-library">
        {entries.map((entry) => (
          <li key={`${entry.source}:${entry.name}`} className="wf-lib-row" data-testid="workflow-library-entry" data-source={entry.source} data-trust={entry.trust}
            data-shadowed={entry.shadowed ? '' : undefined}>
            <span className="wf-lib-main">
              <b className="wf-lib-name">{entry.name}</b>
              <span className="wf-lib-from"><span className="wf-lib-tag">{SOURCE_LABEL[entry.source]}</span></span>
              <span className="wf-lib-note">{entry.shadowed ? `Hidden by the ${entry.source === 'personal' ? 'repo' : 'repo or personal'} version` : entry.description}</span>
            </span>
            <span className="wf-lib-trust">
              <TrustCell entry={entry} busy={revoking === `${entry.source}:${entry.name}`} onReview={() => openReview(entry)}
                onRevoke={entry.trustId ? () => revoke(entry) : undefined} />
              {actionError?.key === `${entry.source}:${entry.name}` && (
                <div>
                  <div role="alert" className="wf-lib-error">Couldn’t revoke trust</div>
                  <ErrorDetails text={actionError.detail} />
                </div>
              )}
            </span>
          </li>
        ))}
      </ul>
      {review && <ReviewDialog review={review} onRetry={review.diff === null ? () => openReview(review.entry) : trust} onTrust={trust} onClose={() => setReview(null)} />}
    </>
  );
}

export function WorkflowsPane({ workspaceId }: { workspaceId: string | null }) {
  const source = useWorkflowLibrarySource();
  const open = useOpenSettingsPage();
  const connectionId = workspaceId ? backendConnectionIdForWorkspace(workspaceId) : LOCAL_BACKEND_CONNECTION_ID;
  const cacheKey = resourceKey('workflow-library', connectionId, workspaceId);
  return (
    <>
      <SettingsSection
        title="Library"
        intro={<p>Scripts in <code>.michi/workflows/</code> of this repo, <code>~/.michi/workflows/</code>, and Michi&apos;s built-ins. Trusted versions run without a plan card.</p>}
      >
        {source
          ? <Library key={cacheKey} cacheKey={cacheKey} source={source} workspaceId={workspaceId} />
          : <SettingsNavRow label="Experimental" description="This backend has not loaded its workflows." onOpen={() => open('experimental', 'Workflows')} />}
      </SettingsSection>

    </>
  );
}
