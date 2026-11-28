import { type CrMeta, type ReviewCheckStatus } from 'michi-shared';
import { HoverTip } from '../../ui/Popover';
import { UsersIcon } from '../icons';

/* The CR's own line under the Review caption: its id (a link out), title, whether it merged, who reviews
 * it and where its checks stand. A merged CR's cards take no writes (ReviewCardActions readOnly). */

const STATE_MARK = { approved: '✓', changes: '!', pending: '' } as const;
const STATE_WORD = { approved: 'approved', changes: 'asked for changes', pending: 'has not approved' } as const;
const CHECK_MARK: Record<ReviewCheckStatus, string> = { ok: '✓', fail: '✕', running: '◌', warn: '!', skipped: '–' };
const CHECK_WORD: Record<ReviewCheckStatus, string> = { ok: 'passed', fail: 'failed', running: 'running', warn: 'warning', skipped: 'skipped' };

const initials = (login: string): string => (login.replace(/[^a-z0-9]/gi, '').slice(0, 2) || '?').toUpperCase();

export function ReviewCrHeader({ cr }: { cr: CrMeta }) {
  const passed = cr.checks.filter((check) => check.status === 'ok');
  const others = cr.checks.filter((check) => check.status !== 'ok');
  const checkLine = (check: CrMeta['checks'][number]) => `${check.name}: ${CHECK_WORD[check.status]}${check.detail ? ` — ${check.detail}` : ''}`;
  return (
    <div className="review-crhead" data-merged={cr.merged || undefined}>
      <span className="review-crhead__id">{cr.crId}</span>
      <span className="review-crhead__title" title={cr.title}>{cr.title}</span>
      {cr.merged && <span className="review-crhead__merged">Merged</span>}
      <span className="review-crhead__spacer" />
      <span className="review-crhead__people" aria-label="Reviewers">
        {cr.reviewers.map((reviewer) => {
          // A team has no name in review service, only an id like example.team.…: it is a team, not initials.
          const label = `${reviewer.team ? 'Team' : reviewer.login} ${STATE_WORD[reviewer.state]}${reviewer.revision ? ` r${reviewer.revision}` : ''}`;
          return (
            <HoverTip key={reviewer.login} label={label}>
              <span className="review-crhead__rv" data-state={reviewer.state} role="img" aria-label={label} tabIndex={0}>
                {reviewer.team ? <UsersIcon size="sm" aria-hidden /> : initials(reviewer.login)}
                {STATE_MARK[reviewer.state] && <span className="review-crhead__rv-mark" aria-hidden="true">{STATE_MARK[reviewer.state]}</span>}
              </span>
            </HoverTip>
          );
        })}
      </span>
      {passed.length > 0 && (
        <HoverTip label={passed.map(checkLine).join('\n')}>
          <span className="review-crhead__check" data-status="ok" role="img" aria-label={`${passed.length} checks passed`} tabIndex={0}>✓ {passed.length}</span>
        </HoverTip>
      )}
      {others.map((check) => (
        <HoverTip key={check.name} label={checkLine(check)}>
          <span className="review-crhead__check" data-status={check.status} role="img" aria-label={checkLine(check)} tabIndex={0}>
            {CHECK_MARK[check.status]} {check.name}
          </span>
        </HoverTip>
      ))}
    </div>
  );
}
