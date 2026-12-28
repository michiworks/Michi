import { AnimatePresence } from 'motion/react';
import { SettingsStatusLabel } from './SettingsMotion';
import React, { useCallback, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import type { WorkflowScriptSource } from 'michi-shared';
import { backendConnectionIdForWorkspace, LOCAL_BACKEND_CONNECTION_ID } from '../../../../config/backendConnections';
import { backendEntityId } from '../../../../config/backendIdentity';
import { copyText } from '../../../../lib/clipboard';
import type { PageId } from '../../../../state/commands';
import { useCachedRead } from '../../../../state/cachedRead';
import { useOptionalChatActions } from '../../../../state/chatStore';
import { resourceKey } from '../../../../state/pages/resourceCache';
import { SettingsEmpty, SettingsErrorRow, SettingsSkeleton } from './SettingsStatus';
import { Button } from '../../../ui/controls';
import { ModalShell } from '../../../ui/ModalShell';
import { ErrorDetails } from '../../../ui/ErrorDetails';
import { DiffView } from '../../diff/DiffView';
import { diffTextToReviewFileDiff } from 'michi-review/diff';
import { useWorkflowLibrarySource, type WorkflowLibraryEntry, type WorkflowLibrarySource } from '../../workflows/workflowScriptCommands';
import { ArrowUpRightIcon, BranchIcon, CodeIcon, CopyIcon, EyeOffIcon, RepeatIcon, WorkflowIcon } from '../../icons';
import { HistoryDetail } from './HistoryList';
import { useOpenSettingsPage } from './settingsPhone';
import { SettingsNavRow, SettingsSection } from './SettingsSection';
import { SummaryGround } from './SettingsSummary';
import { LastRuns, limitsText, RunOutcome, shapeWrites, WorkflowShapeStrip, WorkflowStepsGraph } from './WorkflowShape';
import './workflowsSettings.css';


/**
 * Settings › Workflows (Settings › Experimental › Workflows on): the
 * templates of this repo's .michi/workflows/, the user's ~/.michi/workflows/
 * and Michi's built-ins, a same-name one higher up hiding the rest. Each is
 * a row with its steps on one line, drawn from meta (WorkflowShape.tsx), and how
 * its last ended run went, which the picture at the top shows for them all; opening one shows its graph, that run on it, its limits
 * and script. Repo and personal ones say whether this version is trusted:
 * an untrusted or changed repo file waits for Start. Personal and built-in
 * templates start directly unless another approval rule applies. The
 * Workflows need approval setting restores the saved-recipe trust rules. This page is the only place trust
 * changes.
 */

const SOURCE_LABEL: Record<WorkflowScriptSource, string> = { repo: 'Repo', personal: 'Personal', builtin: 'Built-in' };
const SOURCE_DIR: Record<WorkflowScriptSource, string | null> = { repo: '.michi/workflows/', personal: '~/.michi/workflows/', builtin: null };

/** What failed, in plain words, and the raw text for Details (UX-CT-03). */
type Failure = { title: string; detail?: string };
type Review = { entry: WorkflowLibraryEntry; diff: string | null; sha256?: string; whole?: boolean; error?: Failure; trusting?: boolean; viewOnly?: boolean };

const keyOf = (entry: WorkflowLibraryEntry) => `${entry.source}:${entry.name}`;

function detail(error: unknown): string | undefined {
  return error instanceof Error && error.message ? error.message : undefined;
}

function ReviewDialog({ review, onTrust, onRetry, onClose }: { review: Review; onRetry: () => void; onTrust: () => void; onClose: () => void }) {
  const { entry } = review;
  const diff = useMemo(() => (review.diff === null ? null : diffTextToReviewFileDiff(review.diff)), [review.diff]);
  const intro = review.viewOnly
    ? 'The whole script.'
    : <>{entry.trust === 'changed' ? (review.whole ? 'It changed since you trusted it. This is the whole script as it is now.' : 'What changed since you trusted it.') : 'The whole script.'} Once
      you trust this version, /{entry.name} runs without a plan card, whether you type it or an agent picks it.</>;
  return (
    <ModalShell open onClose={onClose} title={<span className="wf-lib-review-title">{review.viewOnly ? '' : 'Review '}/{entry.name}</span>} aria-label={`${review.viewOnly ? '' : 'Review '}/${entry.name}`} width={880} maxHeight="84vh" captureEscape>
      <div className="wf-lib-review">
        <p className="wf-lib-review-intro">{intro}</p>
        <div className="wf-lib-review-diff term-scrollbar" data-testid="workflow-review-diff">
          {review.diff === null && !review.error && <SettingsSkeleton rows={2} />}
          {review.error && <SettingsErrorRow message={review.error.title} detail={review.error.detail} onRetry={onRetry} />}
          {diff && <DiffView diff={diff} />}
        </div>
        <div className="wf-lib-review-actions">
          {review.viewOnly
            ? <Button onClick={onClose}>Close</Button>
            : <>
              <Button variant="ghost" onClick={onClose}>Cancel</Button>
              <Button variant="primary" disabled={review.diff === null} busy={review.trusting} busyLabel="Trusting…" onClick={onTrust}>Trust this version</Button>
            </>}
        </div>
      </div>
    </ModalShell>
  );
}

/** Repo and personal templates say whether they are trusted; built-ins always show a plan card, so they say nothing. */
function TrustTag({ entry }: { entry: WorkflowLibraryEntry }) {
  if (entry.source === 'builtin') return null;
  return <SettingsStatusLabel kind={entry.trust}><span className="wf-lib-tag" data-tone={entry.trust === 'trusted' ? 'ok' : 'wait'}>
    {entry.trust === 'trusted' ? 'Trusted' : entry.trust === 'changed' ? 'Changed since trusted' : 'Not trusted'}
  </span></SettingsStatusLabel>;
}

function reviewLabel(entry: WorkflowLibraryEntry): string {
  return entry.trust === 'changed' ? 'Review changes' : 'Review and trust';
}

function Flags({ entry }: { entry: WorkflowLibraryEntry }) {
  const loops = entry.shape?.uses.includes('loop');
  const writes = entry.shape && shapeWrites(entry.shape);
  if (!loops && !writes) return null;
  return (
    <span className="wf-card-flags">
      {loops && <RepeatIcon size="sm" aria-label="Loops" />}
      {writes && <BranchIcon size="sm" aria-label="Writes files" />}
    </span>
  );
}

function WorkflowCard({ entry, onOpen, onReview }: { entry: WorkflowLibraryEntry; onOpen: () => void; onReview: () => void }) {
  if (entry.shadowed) {
    return (
      <li className="wf-card-hidden" data-testid="workflow-library-entry" data-source={entry.source} data-trust={entry.trust} data-shadowed="">
        <EyeOffIcon size="sm" />
        <span className="wf-lib-name">{entry.name}</span>
        <span className="wf-lib-tag">{SOURCE_LABEL[entry.source]}</span>
        <span>{`Hidden by the ${entry.source === 'personal' ? 'repo' : 'repo or personal'} version`}</span>
      </li>
    );
  }
  const needsReview = entry.source !== 'builtin' && entry.trust !== 'trusted';
  return (
    <li className="wf-card" data-testid="workflow-library-entry" data-source={entry.source} data-trust={entry.trust}>
      <div className="wf-card-top">
        <button type="button" className="wf-card-open" onClick={onOpen}><span className="wf-lib-name">{entry.name}</span></button>
        <span className="wf-lib-tag">{SOURCE_LABEL[entry.source]}</span>
        <Flags entry={entry} />
        <TrustTag entry={entry} />
      </div>
      {entry.shape ? <WorkflowShapeStrip shape={entry.shape} /> : entry.description && <p className="wf-lib-note">{entry.description}</p>}
      {(entry.lastRun || needsReview) && <div className="wf-card-end">
        {entry.lastRun && <RunOutcome run={entry.lastRun} />}
        {needsReview && <Button size="sm" onClick={onReview}>{reviewLabel(entry)}</Button>}
      </div>}
    </li>
  );
}

function CommandLine({ entry }: { entry: WorkflowLibraryEntry }) {
  const arg = entry.shape?.args[0];
  const copy = () => {
    void copyText(`/${entry.name} `).then((ok) => { if (ok) toast.success(`/${entry.name} copied`); else toast.error('Couldn’t copy the command.'); });
  };
  return (
    <div className="wf-detail-command">
      <code>/{entry.name}{arg && <em>{` <${arg}>`}</em>}</code>
      <button type="button" className="t-icon-btn wf-detail-copy" aria-label={`Copy /${entry.name}`} title={`Copy /${entry.name}`} onClick={copy}><CopyIcon size="sm" /></button>
    </div>
  );
}

function WorkflowDetail({ entry, workspaceId, busy, revokeError, onBack, onReview, onView, onRevoke, onNav }: {
  entry: WorkflowLibraryEntry;
  workspaceId: string | null;
  busy: boolean;
  revokeError: { detail?: string } | null;
  onBack: () => void;
  onReview: () => void;
  onView: () => void;
  onRevoke?: () => void;
  onNav?: (page: PageId) => void;
}) {
  const chat = useOptionalChatActions();
  const run = entry.lastRun;
  const connectionId = workspaceId ? backendConnectionIdForWorkspace(workspaceId) : LOCAL_BACKEND_CONNECTION_ID;
  const canOpenRun = !!(chat && onNav && workspaceId && run?.nodeId);
  const openRun = () => {
    if (!chat || !onNav || !workspaceId || !run?.nodeId) return;
    if (!chat.revealNode(backendEntityId(connectionId, run.nodeId), { workspaceId })) chat.selectProject(workspaceId);
    onNav('dashboard');
  };
  const builtin = entry.source === 'builtin';
  const kind = builtin ? 'Built-in workflow · Shows a plan card'
    : `${SOURCE_LABEL[entry.source]} workflow · ${entry.trust === 'trusted' ? 'Trusted: runs without a plan card' : entry.trust === 'changed' ? 'Changed since trusted' : 'Not trusted'}`;
  const limits = limitsText(entry.shape?.limits);
  const dir = SOURCE_DIR[entry.source];
  const details = [
    ...(limits ? [{ label: 'Limits', value: <span className="wf-detail-mono">{limits}</span> }] : []),
    { label: 'Script', value: dir ? <span className="wf-detail-mono">{dir}{entry.relPath ?? `${entry.name}.js`}</span> : 'Built into Michi' },
  ];
  return (
    <HistoryDetail backLabel="Workflows" onBack={onBack} icon={WorkflowIcon} kind={kind} title={entry.name} pageTitle readOnly={builtin} details={details}
      lead={
        <div className="wf-detail" data-testid="workflow-detail">
          {entry.whenToUse && <p className="wf-detail-when">{entry.whenToUse}</p>}
          <CommandLine entry={entry} />
          {entry.shape ? <WorkflowStepsGraph shape={entry.shape} run={run} /> : entry.description && <p className="wf-lib-note">{entry.description}</p>}
          {run && (
            <div className="wf-detail-run">
              <RunOutcome run={run} withDuration />
              {canOpenRun && <Button size="sm" onClick={openRun}><ArrowUpRightIcon size="sm" />Open run</Button>}
            </div>
          )}
        </div>
      }
      actions={<>
        {!builtin && entry.trust !== 'trusted' && <Button variant="primary" onClick={onReview}>{reviewLabel(entry)}</Button>}
        <Button onClick={onView}><CodeIcon size="sm" />View script</Button>
        {onRevoke && <Button variant="ghost" disabled={busy} aria-busy={busy || undefined} onClick={onRevoke}>{busy ? 'Revoking…' : 'Revoke'}</Button>}
        {revokeError && <div className="wf-detail-error"><div role="alert" className="wf-lib-error">Couldn’t revoke trust</div><ErrorDetails text={revokeError.detail} /></div>}
      </>}
    />
  );
}

function Library({ source, workspaceId, cacheKey, onNav }: { source: WorkflowLibrarySource; workspaceId: string | null; cacheKey: string; onNav?: (page: PageId) => void }) {
  const { data: entries, error, refresh: load } = useCachedRead(cacheKey, () => source.list(workspaceId).catch((cause: unknown) => {
    throw new Error(detail(cause));
  }));
  const [review, setReview] = useState<Review | null>(null);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<string | null>(null);
  const [actionError, setActionError] = useState<{ key: string; detail?: string } | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const openReview = (entry: WorkflowLibraryEntry, viewOnly = false) => {
    setReview({ entry, diff: null, viewOnly });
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
    const key = keyOf(entry);
    setRevoking(key);
    setActionError(null);
    source.revoke(entry, workspaceId).then(
      () => { setRevoking(null); load(); },
      (error: unknown) => { setRevoking(null); setActionError({ key, detail: detail(error) }); },
    );
  };
  // Back returns to the list with focus on the card it opened (as Skills does).
  const back = useCallback(() => {
    const key = openKey;
    setOpenKey(null);
    setActionError(null);
    requestAnimationFrame(() => {
      const card = [...(root.current?.querySelectorAll<HTMLElement>('[data-testid="workflow-library-entry"]') ?? [])]
        .find((item) => `${item.dataset.source}:${item.querySelector('.wf-lib-name')?.textContent}` === key);
      card?.querySelector<HTMLButtonElement>('.wf-card-open')?.focus({ preventScroll: true });
    });
  }, [openKey]);

  const dialog = <AnimatePresence>{review && <ReviewDialog key="review" review={review} onRetry={review.diff === null ? () => openReview(review.entry, review.viewOnly) : trust} onTrust={trust} onClose={() => setReview(null)} />}</AnimatePresence>;
  const open = openKey ? entries?.find((entry) => keyOf(entry) === openKey && !entry.shadowed) : undefined;
  if (open) {
    return (
      <div ref={root}>
        <WorkflowDetail entry={open} workspaceId={workspaceId} onNav={onNav} busy={revoking === openKey} revokeError={actionError?.key === openKey ? actionError : null}
          onBack={back} onReview={() => openReview(open)} onView={() => openReview(open, true)}
          onRevoke={open.trust === 'trusted' && open.trustId ? () => revoke(open) : undefined} />
        {dialog}
      </div>
    );
  }

  const failure = error !== null && <SettingsErrorRow message="Couldn’t load the workflows" detail={error} onRetry={load} />;
  const runnable = entries?.filter((entry) => !entry.shadowed) ?? [];
  let body: React.ReactNode;
  if (!entries) body = failure || <SettingsSkeleton />;
  else if (entries.length === 0) body = <>{failure}<SettingsEmpty size="card">No workflows yet. Save one from a finished run’s card, or put a .js file in .michi/workflows/.</SettingsEmpty></>;
  else {
    body = <>
      {failure}
      <ul className="wf-lib" aria-label="Workflows" data-testid="workflow-library">
        {entries.map((entry) => (
          <WorkflowCard key={keyOf(entry)} entry={entry} onOpen={() => { setActionError(null); setOpenKey(keyOf(entry)); }} onReview={() => openReview(entry)} />
        ))}
      </ul>
    </>;
  }
  return <div ref={root}>
    {runnable.length > 0 && <SummaryGround label="Last runs" count={runnable.length} unit={runnable.length === 1 ? 'workflow' : 'workflows'}>
      <LastRuns entries={runnable.map((entry) => ({ key: keyOf(entry), name: entry.name, lastRun: entry.lastRun }))} />
    </SummaryGround>}
    <LibrarySection>{body}</LibrarySection>{dialog}</div>;
}

function LibrarySection({ children }: { children: React.ReactNode }) {
  return (
    <SettingsSection
      title="Library"
      intro={<p>Scripts in <code>.michi/workflows/</code> of this repo, <code>~/.michi/workflows/</code>, and Michi’s built-ins. Trusted versions run without a plan card.</p>}
    >
      {children}
    </SettingsSection>
  );
}

export function WorkflowsPane({ workspaceId, onNav }: { workspaceId: string | null; onNav?: (page: PageId) => void }) {
  const source = useWorkflowLibrarySource();
  const open = useOpenSettingsPage();
  const connectionId = workspaceId ? backendConnectionIdForWorkspace(workspaceId) : LOCAL_BACKEND_CONNECTION_ID;
  const cacheKey = resourceKey('workflow-library', connectionId, workspaceId);
  if (source) return <Library key={cacheKey} cacheKey={cacheKey} source={source} workspaceId={workspaceId} onNav={onNav} />;
  return <LibrarySection><SettingsNavRow label="Experimental" description="This backend has not loaded its workflows." onOpen={() => open('experimental', 'Workflows')} /></LibrarySection>;
}
