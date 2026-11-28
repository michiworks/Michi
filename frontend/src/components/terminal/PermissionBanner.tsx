import React from 'react';
import { permissionSourceLabel } from 'michi-shared';
import type { PermissionRequest } from '../../state/chatTypes';
import { Button } from '../ui/controls';
import { permissionChoices, permissionOptionLabel as optionLabel, type PermissionCopy } from './permissionCopy';

/** A request as the banner shows it: an Agent Run's requests have no runtime request number. */
export type BannerPermission = Omit<PermissionRequest, 'requestId'> & { requestId?: number };

interface PermissionBannerProps {
  permission: BannerPermission;
  /** The words to show (permissionCopy): the action, then the command and folder. Absent: the request's own title and detail. */
  copy?: PermissionCopy;
  onRespond: (optionId: string) => void;
  readOnly?: boolean;
}

export default function PermissionBanner({ permission, copy, onRespond, readOnly = false }: PermissionBannerProps) {
  const headline = copy?.headline ?? permission.title;
  const detail = copy ? copy.detail : permission.detail;
  const { reject: rejectOptions, allow: allowOptions } = permissionChoices(permission.options);
  const hasTrustChoices = allowOptions.some((o) => o.kind === 'allow_session');

  return (
    <div
      role="group"
      aria-label="Permission request"
      style={{
        borderTop: '1px solid var(--term-line)',
        padding: '12px 14px',
        background: 'var(--term-alt)',
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
        flexShrink: 0,
      }}
    >
      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        style={{
          fontSize: 'var(--fs-md)',
          fontWeight: 600,
          color: 'var(--term-fg)',
          fontFamily: 'var(--ui-font)',
        }}
      >
        {headline}
        {readOnly && <span className="sr-only"> — Viewing only; another window must respond.</span>}
        <div
          data-testid="permission-source"
          style={{ fontWeight: 400, color: 'var(--term-muted)', fontSize: 'var(--fs-sm)', marginTop: 4 }}
        >
          {permissionSourceLabel(permission.source)}
        </div>
      </div>
      {detail && (
        <pre
          style={{
            margin: 0,
            maxHeight: 96,
            overflow: 'auto',
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-word',
            border: '1px solid var(--term-line)',
            borderRadius: 'var(--ui-radius)',
            padding: '8px 10px',
            background: 'var(--term-bg)',
            color: 'var(--term-muted)',
            fontFamily: 'var(--font-mono)',
            fontSize: 'var(--fs-sm)',
            lineHeight: 1.45,
          }}
        >
          {detail}
        </pre>
      )}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
        {readOnly ? (
          <div
            style={{
              fontFamily: 'var(--ui-font)',
              fontSize: 'var(--fs-sm)',
              color: 'var(--term-muted)',
            }}
          >
            Viewing only — another window must respond
          </div>
        ) : (
        <>
        <div style={{ display: 'flex', gap: 6 }}>
          {rejectOptions.map((o) => (
            <Button
              key={o.optionId}
              variant="secondary"
              className="t-permission-choice t-permission-choice--deny"
              disabled={o.disabled}
              onClick={() => onRespond(o.optionId)}
            >
              {optionLabel(permission, o)}
            </Button>
          ))}
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {allowOptions.map((o) => {
            return (
              <Button
                key={o.optionId}
                variant="secondary"
                className="t-permission-choice"
                disabled={o.disabled}
                title={o.disabled ? 'The runtime did not provide a stable tool name. Allow this request once or trust this session.' : undefined}
                onClick={() => onRespond(o.optionId)}
              >
                {optionLabel(permission, o)}
              </Button>
            );
          })}
        </div>
        </>
        )}
      </div>
      {hasTrustChoices && <div style={{ color: 'var(--term-muted)', fontSize: 'var(--fs-sm)', fontFamily: 'var(--ui-font)' }}>
        Trust applies only to this conversation. Session trust ends when the runtime session is recreated. Select Ask to clear trust.
      </div>}
    </div>
  );
}
