import { AnimatePresence } from 'motion/react';
import { SettingsStatusLabel } from './SettingsMotion';
import React, { useId, useMemo, useState } from 'react';
import { toast } from 'sonner';
import type { WorkflowScriptSource } from 'michi-shared';
import { copyText } from '../../../../lib/clipboard';
import { WorkflowScriptsMissingError, WorkflowScriptsOffError } from '../../../../services/api/workflowScripts';
import { useCachedRead } from '../../../../state/cachedRead';
import { resourceKey } from '../../../../state/pages/resourceCache';
import { useWorkflowsSettingsShown } from '../../../../state/workflowScriptsAvailability';
import { SettingsEmpty, SettingsErrorRow, SettingsSkeleton } from './SettingsStatus';
import { Button } from '../../../ui/controls';
import { ModalShell } from '../../../ui/ModalShell';
import { ErrorDetails } from '../../../ui/ErrorDetails';
import { SearchHighlight } from '../../../ui/SearchHighlight';
import { DiffView } from '../../diff/DiffView';
import { diffTextToReviewFileDiff } from 'michi-review/diff';
import { useWorkflowLibrarySource, type WorkflowLibraryEntry, type WorkflowLibrarySource } from '../../workflows/workflowScriptCommands';
import { BranchIcon, ChevronRightIcon, CodeIcon, CopyIcon, EyeOffIcon, RepeatIcon, WorkflowIcon } from '../../icons';
import { WORKFLOWS_TITLE } from '../../rail/settingsPages';
import { HistoryDetail } from './HistoryList';
import { useSettingsPhone } from './settingsPhone';
import { limitsText, shapeWrites, WorkflowShapeStrip, WorkflowStepsGraph } from './WorkflowShape';
import './workflowsSettings.css';

/**
 * The Workflows of Settings › Skills, while Settings › Agents › Use agents
 * is on: the templates of the chosen workspace's .michi/workflows/, the
 * user's ~/.michi/workflows/ and Michi's built-ins, a same-name one higher
 * up hiding the rest. Each is a row with its steps on one line, drawn from
 * meta (WorkflowShape.tsx); opening one shows its graph, its limits and
 * script. Repo and personal ones say whether this version is trusted: an
 * untrusted or changed repo file waits for Start. Personal and built-in
 * templates start directly unless another approval rule applies; Settings ›
 * Agents › Ask before multi-step work makes every one wait that is not
 * trusted. Trust changes only here.
 */

const SOURCE_LABEL: Record<WorkflowScriptSource, string> = { repo: 'Repo', personal: 'Personal', builtin: 'Built-in' };
const SOURCE_DIR: Record<WorkflowScriptSource, string | null> = { repo: '.michi/workflows/', personal: '~/.michi/workflows/', builtin: null };

/** What failed, in plain words, and the raw text for Details (UX-CT-03). */
type Failure = { title: string; detail?: string };
type Review = { entry: WorkflowLibraryEntry; diff: string | null; sha256?: string; whole?: boolean; error?: Failure; trusting?: boolean; viewOnly?: boolean };

/** Names a workflow among the page's rows, skills included. */
export const workflowKey = (entry: WorkflowLibraryEntry) => `workflow:${entry.source}:${entry.name}`;

/** Every word of the query is in the workflow's name, description or when to use it. */
export function workflowMatches(entry: WorkflowLibraryEntry, query: string): boolean {
  const text = [`/${entry.name}`, entry.description, entry.whenToUse].join(' ').toLocaleLowerCase();
  return query.toLocaleLowerCase().split(/\s+/).filter(Boolean).every((word) => text.includes(word));
}

function detail(error: unknown): string | undefined {
  return error instanceof Error && error.message ? error.message : undefined;
}

export interface WorkflowLibrary {
  source: WorkflowLibrarySource;
  workspaceId: string | null;
  /** Null until the first answer. */
  entries: WorkflowLibraryEntry[] | null;
  /** The latest read failed; the last answer stays. */
  error: string | null;
  refresh: () => void;
}

/**
 * The library of one workspace on its backend; null where there is none to
 * show: agents are off in this window, or that backend has workflows off or
 * is from before them.
 */
export function useWorkflowLibrary(workspaceId: string | null, connectionId: string): WorkflowLibrary | null {
  const shown = useWorkflowsSettingsShown();
  const source = useWorkflowLibrarySource();
  const { data, error, refresh } = useCachedRead<{ entries: WorkflowLibraryEntry[] | null }>(
    shown && source ? resourceKey('workflow-library', connectionId, workspaceId) : null,
    async () => {
      try {
        return { entries: await source!.list(workspaceId) };
      } catch (cause) {
        // An answer, not a failure: this backend has no workflows to list.
        if (cause instanceof WorkflowScriptsOffError || cause instanceof WorkflowScriptsMissingError) return { entries: null };
        throw new Error(detail(cause));
      }
    },
  );
  if (!shown || !source || (data && !data.entries)) return null;
  return { source, workspaceId, entries: data?.entries ?? null, error, refresh: () => void refresh() };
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

/** The script in a dialog, to read or to trust; trusting a version reads the library again. */
function useReview({ source, workspaceId, refresh }: WorkflowLibrary) {
  const [review, setReview] = useState<Review | null>(null);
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
      () => { setReview(null); refresh(); },
      (error: unknown) => setReview((value) => (value?.entry === entry ? { ...value, trusting: false, error: { title: 'Couldn’t trust this version', detail: detail(error) } } : value)),
    );
  };
  const dialog = <AnimatePresence>{review && <ReviewDialog key="review" review={review} onRetry={review.diff === null ? () => openReview(review.entry, review.viewOnly) : trust}
    onTrust={trust} onClose={() => setReview(null)} />}</AnimatePresence>;
  return { openReview, dialog };
}

/** Repo and personal templates say whether they are trusted; built-ins come with Michi and have no trust to give, so they say nothing. */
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

function WorkflowRow({ entry, query, onOpen, onReview }: { entry: WorkflowLibraryEntry; query: string; onOpen: () => void; onReview: () => void }) {
  const phone = useSettingsPhone();
  const name = <span className="settings-history__title">/<SearchHighlight text={entry.name} query={query.trim().replace(/^\//, '')} /></span>;
  const lead = (icon: React.ReactNode) => <span className="settings-history__lead"><span className="settings-history__kind" aria-hidden="true">{icon}</span></span>;
  if (entry.shadowed) {
    return (
      <li className="settings-history__row wf-card" data-testid="workflow-library-entry" data-source={entry.source} data-trust={entry.trust} data-shadowed="">
        {lead(<EyeOffIcon />)}
        <div className="wf-card-top">
          {name}
          <span className="wf-lib-tag">{SOURCE_LABEL[entry.source]}</span>
          <span className="wf-lib-note">{`Hidden by the ${entry.source === 'personal' ? 'repo' : 'repo or personal'} version`}</span>
        </div>
      </li>
    );
  }
  const needsReview = entry.source !== 'builtin' && entry.trust !== 'trusted';
  return (
    <li className="settings-history__row wf-card" data-testid="workflow-library-entry" data-source={entry.source} data-trust={entry.trust}>
      {lead(<WorkflowIcon />)}
      <div className="wf-card-main">
        <div className="wf-card-top">
          <button type="button" className="settings-history__open" data-history-open={workflowKey(entry)} onClick={onOpen}>{name}</button>
          <span className="wf-lib-tag">{SOURCE_LABEL[entry.source]}</span>
          <Flags entry={entry} />
          <TrustTag entry={entry} />
        </div>
        {entry.shape ? <WorkflowShapeStrip shape={entry.shape} /> : entry.description && <p className="wf-lib-note">{entry.description}</p>}
      </div>
      {needsReview && <div className="wf-card-end"><Button size="sm" onClick={onReview}>{reviewLabel(entry)}</Button></div>}
      {phone && <span className="settings-history__end"><ChevronRightIcon className="settings-history__chevron" aria-hidden="true" /></span>}
    </li>
  );
}

/** The group at the top of Settings › Skills: the workflows that match the page's search. */
export function WorkflowGroup({ library, query, onOpen }: { library: WorkflowLibrary; query: string; onOpen: (entry: WorkflowLibraryEntry) => void }) {
  const titleId = useId();
  const { openReview, dialog } = useReview(library);
  const { entries, error, refresh } = library;
  const rows = entries?.filter((entry) => workflowMatches(entry, query)) ?? [];
  return <>
    <section className="settings-section skills-section" aria-labelledby={titleId}>
      <div className="settings-section__head"><h2 id={titleId} className="settings-section__title">{WORKFLOWS_TITLE}</h2></div>
      <p className="settings-history__note skills-note">Steps several agents take, started with / in a chat.</p>
      {error !== null && <SettingsErrorRow message="Couldn’t load the workflows" detail={error} onRetry={refresh} />}
      {!entries && error === null && <SettingsSkeleton />}
      {entries?.length === 0 && <SettingsEmpty size="card">No workflows yet. Save one from a finished run’s card, or put a .js file in .michi/workflows/.</SettingsEmpty>}
      {rows.length > 0 && <ul className="settings-history__card" aria-label={WORKFLOWS_TITLE} data-testid="workflow-library">
        {rows.map((entry) => <WorkflowRow key={workflowKey(entry)} entry={entry} query={query} onOpen={() => onOpen(entry)} onReview={() => openReview(entry)} />)}
      </ul>}
    </section>
    {dialog}
  </>;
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

/** One workflow, a level of Settings › Skills as a skill is. */
export function WorkflowDetailLevel({ entry, library, onBack }: { entry: WorkflowLibraryEntry; library: WorkflowLibrary; onBack: () => void }) {
  const { openReview, dialog } = useReview(library);
  const [busy, setBusy] = useState(false);
  const [revokeError, setRevokeError] = useState<{ detail?: string } | null>(null);
  const revoke = () => {
    setBusy(true);
    setRevokeError(null);
    library.source.revoke(entry, library.workspaceId).then(
      () => { setBusy(false); library.refresh(); },
      (error: unknown) => { setBusy(false); setRevokeError({ detail: detail(error) }); },
    );
  };
  const builtin = entry.source === 'builtin';
  const kind = builtin ? 'Built-in workflow'
    : `${SOURCE_LABEL[entry.source]} workflow · ${entry.trust === 'trusted' ? 'Trusted: runs without a plan card' : entry.trust === 'changed' ? 'Changed since trusted' : 'Not trusted'}`;
  const limits = limitsText(entry.shape?.limits);
  const dir = SOURCE_DIR[entry.source];
  const details = [
    ...(limits ? [{ label: 'Limits', value: <span className="wf-detail-mono">{limits}</span> }] : []),
    { label: 'Script', value: dir ? <span className="wf-detail-mono">{dir}{entry.relPath ?? `${entry.name}.js`}</span> : 'Built into Michi' },
  ];
  return <>
    <HistoryDetail backLabel="Skills" onBack={onBack} icon={WorkflowIcon} kind={kind} title={entry.name} pageTitle readOnly={builtin} details={details}
      lead={
        <div className="wf-detail" data-testid="workflow-detail">
          {entry.whenToUse && <p className="wf-detail-when">{entry.whenToUse}</p>}
          <CommandLine entry={entry} />
          {entry.shape ? <WorkflowStepsGraph shape={entry.shape} /> : entry.description && <p className="wf-lib-note">{entry.description}</p>}
        </div>
      }
      actions={<>
        {!builtin && entry.trust !== 'trusted' && <Button variant="primary" onClick={() => openReview(entry)}>{reviewLabel(entry)}</Button>}
        <Button onClick={() => openReview(entry, true)}><CodeIcon size="sm" />View script</Button>
        {entry.trust === 'trusted' && entry.trustId && <Button variant="ghost" disabled={busy} aria-busy={busy || undefined} onClick={revoke}>{busy ? 'Revoking…' : 'Revoke'}</Button>}
        {revokeError && <div className="wf-detail-error"><div role="alert" className="wf-lib-error">Couldn’t revoke trust</div><ErrorDetails text={revokeError.detail} /></div>}
      </>}
    />
    {dialog}
  </>;
}
