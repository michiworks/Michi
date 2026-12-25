import { describe, expect, it } from 'vitest';
import type { PermissionOption } from 'michi-shared';
import { approvalChoices, permissionChoiceWeight, permissionChoices, permissionDecisionLook, permissionOptionLabel } from './permissionCopy';

const option = (kind: string, name = kind): PermissionOption => ({ optionId: kind, kind, name } as PermissionOption);
const kinds = (options: readonly PermissionOption[]) => options.map((o) => o.kind);

describe('an approval\'s choices, on the desktop and the phone (owner 2026-12-23)', () => {
  it('puts Allow once first, then Deny, then the choices that last: a lasting decline before the grants', () => {
    // Claude and Codex send the allows first; ACP sends the declines first.
    expect(kinds(permissionChoices([option('allow_once'), option('reject_once')]))).toEqual(['allow_once', 'reject_once']);
    expect(kinds(permissionChoices([option('reject_once'), option('allow_once'), option('allow_always')])))
      .toEqual(['allow_once', 'reject_once', 'allow_always']);
    expect(kinds(permissionChoices([option('allow_session'), option('reject_always'), option('allow_always'), option('reject_once'), option('allow_once')])))
      .toEqual(['allow_once', 'reject_once', 'reject_always', 'allow_session', 'allow_always']);
    expect(kinds(permissionChoices([option('reject_once')]))).toEqual(['reject_once']);
    // A kind no place answers stays out, an object's own members included.
    expect(kinds(permissionChoices([option('allow_once'), option('something_else'), option('toString')]))).toEqual(['allow_once']);
    // Ordering what is already in order changes nothing (a card orders the choices its caller ordered).
    const ordered = permissionChoices([option('allow_always'), option('reject_once'), option('allow_once')]);
    expect(permissionChoices(ordered)).toEqual(ordered);
  });

  it('draws one primary, one secondary and the rest as small words', () => {
    expect(['allow_once', 'reject_once', 'allow_always', 'allow_session', 'reject_always'].map(permissionChoiceWeight))
      .toEqual(['primary', 'secondary', 'lasting', 'lasting', 'lasting']);
    expect(permissionDecisionLook('allow_once')).toEqual({ variant: 'primary', className: 't-permission-decision t-permission-decision--primary' });
    expect(permissionDecisionLook('reject_once')).toEqual({ variant: 'secondary', className: 't-permission-decision t-permission-decision--secondary' });
    expect(permissionDecisionLook('allow_always')).toEqual({ variant: 'ghost', className: 't-permission-decision t-permission-decision--lasting' });
  });

  it('says how far Always allow reaches, in the one set of words', () => {
    expect(permissionOptionLabel({}, option('allow_always', 'Always'))).toBe('Always allow this tool in this chat');
    expect(['reject_once', 'reject_always', 'allow_once', 'allow_session'].map((kind) => permissionOptionLabel({}, option(kind, 'x'))))
      .toEqual(['Deny', 'Never allow', 'Allow once', 'Trust all tools for this session']);
    // Michi's own prompts keep their names, and one named by the kind's label, or as Michi's tool approval sends it, takes the label.
    expect(permissionOptionLabel({ source: 'michi_policy' }, option('allow_always', 'Send, and stop asking for this conversation')))
      .toBe('Send, and stop asking for this conversation');
    expect(permissionOptionLabel({ source: 'michi_policy' }, option('allow_always', 'Always allow this tool')))
      .toBe('Always allow this tool in this chat');
    expect(permissionOptionLabel({ source: 'michi_policy' }, option('allow_always', 'always allow this tool in this chat')))
      .toBe('Always allow this tool in this chat');
    expect(permissionOptionLabel({ source: 'michi_policy' }, option('reject_once', 'deny'))).toBe('Deny');
  });

  it('orders Michi\'s own approval the same way: approve, decline, then any other as small words', () => {
    expect(approvalChoices({ approve: 'Send', decline: "Don't send" }, ['Send, and stop asking'])).toEqual([
      { label: 'Send', weight: 'primary' },
      { label: "Don't send", weight: 'secondary' },
      { label: 'Send, and stop asking', weight: 'lasting' },
    ]);
  });
});
