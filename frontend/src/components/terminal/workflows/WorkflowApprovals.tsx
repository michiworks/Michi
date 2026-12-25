import type { PermissionOption, WorkflowApprovalDto, WorkflowRunDtoV1 } from 'michi-shared';
import { workflowApprovalSource } from './workflowPresentation';
import { RuntimeDot } from './RuntimeDot';
import { Button, type ButtonProps } from '../../ui/controls';
import { useApprovalArm } from '../approvalArm';
import { permissionChoices, permissionDecisionLook, permissionOptionLabel } from '../permissionCopy';
import './WorkflowRunCard.css';

/**
 * What a workflow waits on the user for, answered in place: a step's tool
 * approval, or a script's own ask (a gate's question, a spent budget, a
 * replay that went another way, U3 and U4), which names what asks instead of
 * a step. Mirrors the chat permission card: a select-tinted rule, the
 * request, its detail in mono, and one button per option. A tool approval's
 * buttons are the permission slot's own: Allow once, Deny, then the choices
 * that last, named by kind (UX-AG-02: one set of buttons at every place that
 * answers an approval, on the desktop and the phone). A
 * script's ask keeps its options in the script's order (the first firm,
 * reject quiet). Without a way to answer, the request still shows, without
 * its buttons.
 */

const MONO = 'var(--font-mono)';

/** A script ask's answers as the card's Buttons: the first firm (the primary fill), a rejection quiet. */
const ANSWER_BUTTON = { primary: 'primary', reject: 'ghost', other: 'secondary' } as const;

/** An answer's weight: the first is the one to give, a rejection stays quiet. */
function optionVariant(kind: string | undefined, primary: boolean): 'reject' | 'primary' | undefined {
  if (kind?.startsWith('reject')) return 'reject';
  return primary ? 'primary' : undefined;
}

/**
 * A tool approval's choices in the permission slot's order (permissionChoices:
 * Allow once, Deny, then the lasting ones), or null when the approval is not a tool's or carries an option of
 * another kind: its caller then shows the options as they came.
 */
export function toolApprovalChoices(approval: Pick<WorkflowApprovalDto, 'kind' | 'options'>): PermissionOption[] | null {
  const kinds = approval.options.map((option) => ({ ...option, kind: option.kind ?? '' }));
  const ordered = permissionChoices(kinds);
  return (approval.kind ?? 'tool') === 'tool' && kinds.length > 0 && ordered.length === kinds.length ? ordered : null;
}

/** The permission slot's buttons for a tool approval, at every card that answers one (UX-AG-02). */
export function ToolApprovalButtons({ approvalId, choices, busy, size = 'sm', onAnswer }: {
  approvalId: string;
  size?: ButtonProps['size'];
  choices: readonly PermissionOption[];
  busy: boolean;
  onAnswer: (approvalId: string, optionId: string) => void;
}) {
  // Allow once first and primary, Deny beside it and a lasting choice as small words, on the desktop and the
  // phone (owner 2026-12-23, permissionChoices).
  // The next approval moves up into an answered one's place: single clicks only, after a moment (approvalArm.ts).
  const mayAnswer = useApprovalArm(approvalId);
  return (
    <>
      {permissionChoices(choices).map((option) => {
        const look = permissionDecisionLook(option.kind);
        return (
          <Button key={option.optionId} variant={look.variant} size={size} disabled={busy} className={look.className}
            onClick={(event) => { if (mayAnswer(event)) onAnswer(approvalId, option.optionId); }}>
            {permissionOptionLabel({}, option)}
          </Button>
        );
      })}
    </>
  );
}

/** An approval's answers alone; what it asks is its caller's to say. */
export function ApprovalAnswers({ approval, busy, size, onAnswer }: {
  approval: WorkflowApprovalDto;
  busy: boolean;
  size?: ButtonProps['size'];
  onAnswer: (approvalId: string, optionId: string) => void;
}) {
  // A tool approval whose options are all allow/reject kinds: the slot's order and words.
  const toolChoices = toolApprovalChoices(approval);
  const mayAnswer = useApprovalArm(approval.id);
  if (toolChoices) return <ToolApprovalButtons approvalId={approval.id} choices={toolChoices} busy={busy} size={size ?? 'sm'} onAnswer={onAnswer} />;
  return (
    <>
      {approval.options.map((option, index) => (
        <Button
          key={option.optionId}
          size={size}
          disabled={busy}
          variant={ANSWER_BUTTON[optionVariant(option.kind, index === 0) ?? 'other']}
          onClick={(event) => { if (mayAnswer(event)) onAnswer(approval.id, option.optionId); }}
        >
          {option.name}
        </Button>
      ))}
    </>
  );
}

function ApprovalRow({ run, approval, busy, onAnswer }: {
  run: WorkflowRunDtoV1;
  approval: WorkflowApprovalDto;
  busy: boolean;
  onAnswer?: (approvalId: string, optionId: string) => void;
}) {
  const source = workflowApprovalSource(run, approval);
  return (
    <div
      role="group"
      aria-label={`${approval.kind === 'question' ? 'Answer needed' : approval.kind && approval.kind !== 'tool' ? 'Decision needed' : 'Approval needed'}: ${approval.title}`}
      data-kind={approval.kind ?? 'tool'}
      data-testid="workflow-approval"
      style={{ borderLeft: '2px solid var(--term-select)', background: 'var(--term-alt)', padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 8, minWidth: 0 }}
    >
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', gap: '2px 8px', minWidth: 0 }}>
        <span style={{ fontSize: 'var(--fs-lg)', fontWeight: 600, color: 'var(--term-fg)', overflowWrap: 'anywhere' }}>{approval.title}</span>
        {source.label && (
          <span title={source.title} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontFamily: MONO, fontSize: 'var(--fs-sm)', color: 'var(--term-muted)' }}>
            {source.runtime && <RuntimeDot runtimeId={source.runtime} />}{source.label}
          </span>
        )}
      </div>
      {approval.detail && (
        <pre className="term-scrollbar" style={{ margin: 0, maxHeight: 140, overflow: 'auto', fontFamily: MONO, fontSize: 'var(--fs-sm)', lineHeight: 1.5, color: 'var(--term-mid)', whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
          {approval.detail}
        </pre>
      )}
      {onAnswer && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          <ApprovalAnswers approval={approval} busy={busy} onAnswer={onAnswer} />
        </div>
      )}
    </div>
  );
}

export function WorkflowApprovals({ run, busy = false, onAnswer }: {
  run: WorkflowRunDtoV1;
  busy?: boolean;
  onAnswer?: (approvalId: string, optionId: string) => void;
}) {
  const approvals = run.approvals ?? [];
  if (approvals.length === 0) return null;
  return (
    <div data-testid="workflow-approvals" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      {approvals.map((approval) => (
        <ApprovalRow key={approval.id} run={run} approval={approval} busy={busy} onAnswer={onAnswer} />
      ))}
    </div>
  );
}
