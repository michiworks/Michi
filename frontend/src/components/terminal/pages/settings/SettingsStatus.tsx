import type { ReactNode } from 'react';
import './history.css';
import { Button } from '../../../ui/controls';
import { ErrorDetails } from '../../../ui/ErrorDetails';

export function SettingsSkeleton({ rows = 3 }: { rows?: number }) {
  return <div role="status" aria-label="Loading">
    {Array.from({ length: rows }, (_, index) => <div key={index} aria-hidden="true" className="settings-skeleton-row">
      <span className="settings-skeleton-row__label" /><span className="settings-skeleton-row__desc" />
      <span className="settings-skeleton-row__control" />
    </div>)}
  </div>;
}

export function SettingsEmpty({ children, icon, size }: { children: ReactNode; icon?: ReactNode; size: 'inline' | 'card' }) {
  return <div className={size === 'card' ? 'settings-history__empty' : 'settings-empty-inline'}>{icon}{children}</div>;
}

/**
 * `detail`: the failure's raw text, under Details on a second line (UX-CT-03).
 * With it, only the message is the alert, so opening Details announces nothing.
 */
export function SettingsErrorRow({ message, detail, onRetry, retryLabel = 'Retry' }: {
  message: ReactNode; detail?: string | null; onRetry: () => void; retryLabel?: string;
}) {
  const details = !!detail?.trim();
  return <div className={details ? 'settings-error-row settings-error-row--details' : 'settings-error-row'} role={details ? undefined : 'alert'}>
    <span role={details ? 'alert' : undefined}>{message}</span><Button size="sm" onClick={onRetry}>{retryLabel}</Button>
    <ErrorDetails text={detail} />
  </div>;
}
