import { useId, useState, type CSSProperties } from 'react';
import { permissionSourceLabel } from 'michi-shared';
import type { PermissionRequest } from '../../state/chatTypes';
import { Button } from '../ui/controls';
import { CommandDetail } from './CommandDetail';
import { WorkRow } from './WorkRow';
import { useApprovalArm } from './approvalArm';
import { useFirstAppearance } from './paneStatusMotion';
import { permissionSlotChoices, type PermissionCopy } from './permissionCopy';

/** A request as the banner shows it: an Agent Run's and a workflow's have no runtime request number. */
export type BannerPermission = Omit<PermissionRequest, 'requestId'> & {
  requestId?: number;
  /** What asks, in place of the runtime's source: "for Review loop · Sonnet 5". */
  from?: string;
  /** The options are the asker's own answers, in its order and words (a script's ask), not a tool approval's. */
  ownAnswers?: boolean;
  /** An answer is on its way: the buttons keep the focus and take no other. */
  busy?: boolean;
};

interface PermissionBannerProps {
  permission: BannerPermission;
  /** The words to show (permissionCopy): the action, then the command and folder. Absent: the request's own title and detail. */
  copy?: PermissionCopy;
  onRespond: (optionId: string) => void;
  /** Why the last answer did not go through. */
  error?: string | null;
  readOnly?: boolean;
  /** The pane's reading column (TPane's innerWrap): the bar lines up with the transcript above it. */
  contentStyle?: CSSProperties;
}

/**
 * What the conversation waits on you to allow or answer, in the composer's
 * place: the raised ground, the waiting mark before what is asked and by
 * whom, the command, then the choices, all from the title's first letter.
 */
export default function PermissionBanner({ permission, copy, onRespond, error, readOnly = false, contentStyle }: PermissionBannerProps) {
  const headline = copy?.headline ?? permission.title;
  const detail = copy ? copy.detail : permission.detail;
  const choices = permissionSlotChoices(permission);
  const hasTrustChoices = choices.some(({ option }) => option.kind === 'allow_session');
  const scopeId = useId();
  // The bar takes the composer's place, and the next request takes this one's: a click answers only once
  // the request has been there a moment, and only a single one (approvalArm.ts). A request is the same
  // one as the store judges it (chatReducers samePermission): number, tool call and title.
  const mayAnswer = useApprovalArm(`${permission.requestId ?? ''}\n${permission.toolCallId ?? ''}\n${permission.title}`);
  const errorArrived = useFirstAppearance(!!error);
  // Which of the buttons sent the answer that is on its way.
  const [sent, setSent] = useState<string | null>(null);

  return (
    <div role="group" aria-label={permission.ownAnswers ? 'Answer needed' : 'Permission request'} className="t-permission">
      <div className="chat-ground t-permission-body" style={contentStyle}>
        <div role="status" aria-live="polite" aria-atomic="true">
          <WorkRow mark="waiting" className="t-permission-title">
            <span className="t-permission-name">{headline}</span>
            {' '}
            {/* Always there: openConversation.ts finds the request by it. */}
            <span data-testid="permission-source" className="t-permission-source">
              {permission.from ?? (permission.source ? permissionSourceLabel(permission.source) : null)}
            </span>
            {readOnly && <span className="sr-only"> — Viewing only; another window must respond.</span>}
          </WorkRow>
        </div>
        {detail && <CommandDetail className="t-permission-detail">{detail}</CommandDetail>}
        {/* Always allow says its reach in its own words; Trust keeps its line. */}
        {hasTrustChoices && (
          <div id={`${scopeId}-trust`} className="t-permission-note">
            Trust covers all tools until this session is recreated or its permissions change.
          </div>
        )}
        {error && <div role="alert" data-pane-notice-arrived={errorArrived || undefined} className="t-permission-note t-permission-note--error">{error}</div>}
        <div className="t-permission-choices">
          {readOnly ? (
            <div className="t-permission-note">Viewing only — another window must respond</div>
          ) : choices.map(({ option, label, look }) => (
            <Button
              key={option.optionId}
              variant={look.variant}
              size="decision"
              className={look.className}
              disabled={option.disabled}
              busy={permission.busy && sent === option.optionId}
              aria-disabled={permission.busy || undefined}
              aria-describedby={option.kind === 'allow_session' ? `${scopeId}-trust` : undefined}
              title={option.disabled ? 'The runtime did not provide a stable tool name. Allow this request once or trust this session.' : undefined}
              onClick={(event) => {
                if (permission.busy || !mayAnswer(event)) return;
                setSent(option.optionId);
                onRespond(option.optionId);
              }}
            >
              {label}
            </Button>
          ))}
        </div>
      </div>
    </div>
  );
}
