import { describe, expect, it } from 'vitest';
import { companionRaiseUntil, type CompanionItemDto } from 'michi-shared';
import {
  COMPANION_TODAY_ROWS,
  companionTodayHeadline,
  companionTodayPlace,
  companionTodayView,
  type CompanionTodayInput,
} from './companionToday';
import { companionItem, companionSnapshot } from '../../test/companionFixtures';

const NOW = Date.UTC(2026, 10, 16, 10, 0, 0);
const minutes = (count: number) => count * 60_000;
/** A check-in's raise given at `at`, holding until the local midnight after it. */
const raise = (reason: string, at = NOW) => ({ reason, at, until: companionRaiseUntil(at) });

function view(items: CompanionItemDto[] = [], overrides: Partial<CompanionTodayInput> = {}) {
  const snapshot = companionSnapshot({ items });
  return companionTodayView({ items: snapshot.items, settings: snapshot.settings, activity: [], ...overrides }, NOW);
}

describe('where Today puts what Michi watches', () => {
  it('keeps a kind this window does not know out of sight, like a muted one', () => {
    // Every subtype it knows has a place: PLACE is a Record<CompanionItemSubtype, …>,
    // so a new one in shared/ fails the typecheck instead of vanishing silently here.
    expect(companionTodayPlace(companionItem('x', { subtype: 'something_newer' as never }), NOW)).toBeNull();
    const { waiting, mine, aside, health } = view([companionItem('x', { subtype: 'something_newer' as never })]);
    expect([waiting.count, mine.count, aside.count, health.length]).toEqual([0, 0, 0, 0]);
  });

  it('ranks what blocks someone first, whatever source it came from', () => {
    const { waiting } = view([
      companionItem('review', { subtype: 'cr_review_requested', bucket: 'needs_you', severity: 'digest', title: 'Review requested: CR-9', facts: { cr: 'CR-9', idleWorkdays: 2 } }),
      companionItem('clash', { source: 'calendar', subtype: 'calendar_conflict', bucket: 'needs_you', severity: 'now', title: 'Calendar conflict at 11:00' }),
      companionItem('prod', { source: 'pipeline', subtype: 'pipeline_blocked', bucket: 'needs_you', severity: 'now', title: 'Pipeline Checkout is blocked', facts: { pipeline: 'Checkout', failing: true, failingProd: true } }),
      companionItem('answer', { source: 'michi', subtype: 'michi_waiting', bucket: 'needs_you', severity: 'digest', title: 'Fix the flaky test', facts: { wait: 'question' } }),
    ]);
    expect(waiting.rows.map((row) => row.title)).toEqual([
      'Checkout failed in production',
      'Two meetings clash at 11:00',
      'Fix the flaky test',
      'CR-9 is waiting for your review',
    ]);
    // A lone overflow row takes the space its fold toggle would occupy.
    expect(waiting.spill).toEqual([]);
    expect(waiting.count).toBe(4);
    expect(waiting.spillCount).toBe(0);
    expect(waiting.rows.length).toBe(COMPANION_TODAY_ROWS + 1);
  });

  it('reads one row for several items of a kind, with its members behind it', () => {
    const { waiting } = view([
      companionItem('r1', { subtype: 'cr_review_requested', bucket: 'needs_you', title: 'Review requested: CR-1', changedAt: NOW - minutes(30), facts: { cr: 'CR-1', idleWorkdays: 1 } }),
      companionItem('r2', { subtype: 'cr_review_stale', bucket: 'stalled', title: 'CR-2 has waited 4 workdays for your review', changedAt: NOW - minutes(90), facts: { cr: 'CR-2', idleWorkdays: 4 } }),
    ]);
    const [row] = waiting.rows;
    expect(row.title).toBe('2 CRs to review');
    expect(row.summary).toBe('CR-2, CR-1');
    expect(row.meta).toBe('1–4 days');
    // The oldest is first.
    expect(row.action?.kind === 'open' && row.action.item.id).toBe('r2');
    expect(row.members?.map((member) => member.title)).toEqual(['CR-2 is waiting for your review', 'CR-1 is waiting for your review']);
  });

  it('names a review by the CR’s own title and who asked, with its revision and wait as tags', () => {
    const { waiting } = view([
      companionItem('r1', { subtype: 'cr_review_requested', bucket: 'needs_you', title: 'Review requested: CR-1', changedAt: NOW - minutes(30),
        // A check-in may reword the summary; the title comes from the facts.
        summary: 'kim is waiting on your review of the planner', facts: { cr: 'CR-1', author: 'kim', title: 'Trim the planner', revision: 2, idleWorkdays: 1 } }),
      companionItem('r2', { subtype: 'cr_review_stale', bucket: 'stalled', title: 'CR-2 has waited 4 workdays for your review', changedAt: NOW - minutes(90),
        facts: { cr: 'CR-2', author: 'lee', title: 'Fix retries', revision: 1, idleWorkdays: 4 } }),
      companionItem('r3', { subtype: 'cr_review_requested', bucket: 'needs_you', title: 'Review requested: CR-3', changedAt: NOW - minutes(10), facts: { cr: 'CR-3', author: 'lee', title: 'Drop the flag' } }),
    ]);
    const [row] = waiting.rows;
    expect([row.title, row.summary, row.people]).toEqual(['3 CRs to review', 'lee, kim', ['lee', 'kim']]);
    expect(row.members?.map((member) => [member.title, member.summary, member.people, member.tags])).toEqual([
      ['Fix retries', 'lee · CR-2', ['lee'], [{ tone: 'wait', text: '4 days' }]],
      ['Trim the planner', 'kim · CR-1', ['kim'], [{ tone: 'plain', text: 'rev 2' }, { tone: 'wait', text: '1 day' }]],
      ['Drop the flag', 'lee · CR-3', ['lee'], []],
    ]);
  });

  it('says why a review is back with you as one tag: a reply, or a revision after the one you commented on (owner, 2026-12-09)', () => {
    const tags = (facts: CompanionItemDto['facts']) => view([companionItem('r1', {
      subtype: 'cr_review_requested', bucket: 'needs_you', severity: 'digest', title: 'Review requested: CR-1',
      facts: { cr: 'CR-1', author: 'kim', title: 'Trim the planner', ...facts },
    })]).waiting.rows[0].tags;
    // Someone answered your comment: that is the reason, whatever the revisions say.
    expect(tags({ revision: 2, reviewedRevision: 1, answered: true })).toEqual([
      { tone: 'wait', icon: 'reply', text: 'Replied', title: 'Someone replied to your comment on rev 2' },
    ]);
    // A revision after the one you commented on takes the plain revision's place; the wait and the channel stay.
    expect(tags({ revision: 3, reviewedRevision: 1, answered: false, lastTouchedAt: NOW - minutes(12 * 60), idleWorkdays: 2, channel: 'demo-dev' })).toEqual([
      { tone: 'wait', text: 'rev 1→3', title: 'You commented on rev 1 · now rev 3' },
      { tone: 'wait', text: '2 days' },
      { tone: 'plain', text: '#demo-dev' },
    ]);
    // You never commented, or commented on this revision: no revision to compare, so none is shown.
    expect(tags({ revision: 2, reviewedRevision: null, answered: false, idleWorkdays: 3 })).toEqual([{ tone: 'wait', text: '3 days' }]);
    expect(tags({ revision: 2, reviewedRevision: 2, answered: false })).toEqual([]);
    // A backend that does not send the fact keeps the plain revision.
    expect(tags({ revision: 2, answered: false })).toEqual([{ tone: 'plain', text: 'rev 2' }]);
  });

  it('says what a conversation waits for as a tag, and keeps only its subject in the words', () => {
    const waiting = (id: string, wait: string, summary: string) => companionItem(id, { source: 'michi', subtype: 'michi_waiting', bucket: 'needs_you', severity: 'digest', title: id, summary, facts: { wait } });
    const rows = (item: CompanionItemDto) => view([item]).waiting.rows.map((row) => [row.summary, row.tags]);
    expect(rows(waiting('a', 'block', 'Waiting for your answer: 读书会：需要你定的事'))).toEqual([['读书会：需要你定的事', [{ tone: 'wait', text: 'Your answer' }]]]);
    expect(rows(waiting('b', 'approval', 'Waiting for your approval: run rm -rf build'))).toEqual([['run rm -rf build', [{ tone: 'wait', text: 'Your approval' }]]]);
    expect(rows(waiting('c', 'asked', 'Asked you a question'))).toEqual([[null, [{ tone: 'wait', text: 'Your answer' }]]]);
    expect(rows(waiting('d', 'failed', 'Failed: the model refused'))).toEqual([['the model refused', [{ tone: 'fail', text: 'Failed' }]]]);
  });

  it('lists a new thread another machine asks to start as an approval its row opens, though it has no conversation yet', () => {
    const { waiting } = view([companionItem('peer', {
      source: 'michi', subtype: 'michi_waiting', bucket: 'needs_you', severity: 'digest', title: 'Start a thread in michi-dev', target: null,
      summary: 'Waiting for your approval: From Mac · “Release prep”', facts: { peerApproval: 'mac-id:req-1', wait: 'approval' },
    })]);
    const [row] = waiting.rows;
    expect([row.title, row.summary, row.tags, row.action?.kind, row.action?.label]).toEqual([
      'Start a thread in michi-dev', 'From Mac · “Release prep”', [{ tone: 'wait', text: 'Your approval' }], 'open', 'Go approve',
    ]);
  });

  it('marks a row that interrupts, and gives a reminder Done instead of somewhere to go', () => {
    const { waiting } = view([
      companionItem('rem', { source: 'system', subtype: 'reminder_due', bucket: 'needs_you', severity: 'now', title: 'Ask Casey about the launch', target: { kind: 'companion', tab: 'today' } }),
    ]);
    expect(waiting.rows[0].now).toBe(true);
    expect(waiting.rows[0].action).toEqual({ kind: 'done', label: 'Done' });
  });

  it('separates a pipeline that waits for an approval from one that failed, the longer wait first', () => {
    const { waiting } = view([
      companionItem('a', { source: 'pipeline', subtype: 'pipeline_blocked', bucket: 'needs_you', severity: 'digest', title: 'Pipeline Pay is waiting for manual approval', changedAt: NOW - minutes(60), facts: { pipeline: 'Pay', approvalsWaiting: true, failing: false } }),
      companionItem('b', { source: 'pipeline', subtype: 'pipeline_blocked', bucket: 'needs_you', severity: 'digest', title: 'Pipeline Ship is blocked', changedAt: NOW - minutes(5), facts: { pipeline: 'Ship', failing: true } }),
    ]);
    expect(waiting.rows.map((row) => [row.title, row.action?.label])).toEqual([
      ['Pay waits for a manual approval', 'Go approve'],
      ['Ship is stuck', 'See the failure'],
    ]);
  });

  it('calls a pipeline failure a production failure only when the facts say so', () => {
    const { waiting } = view([
      // The backend calls a disabled pipeline urgent as well: that is not a production failure.
      companionItem('off', { source: 'pipeline', subtype: 'pipeline_blocked', bucket: 'needs_you', severity: 'now', title: 'Pipeline Pay is blocked', changedAt: NOW - minutes(5), facts: { pipeline: 'Pay', disabled: true, failing: false } }),
      companionItem('prod', { source: 'pipeline', subtype: 'pipeline_blocked', bucket: 'needs_you', severity: 'now', title: 'Pipeline Ship is blocked', changedAt: NOW - minutes(60), facts: { pipeline: 'Ship', failing: true, failingProd: true } }),
    ]);
    expect(waiting.rows.map((row) => [row.title, row.action?.label, row.now])).toEqual([
      ['Ship failed in production', 'See the failure', true],
      ['Pay is disabled', 'Open the pipeline', true],
    ]);
  });

  it('orders what waits by how long it has waited, what interrupts on top, the kind only breaking ties', () => {
    const conversation = (id: string, wait: string, waitingSince: number) => companionItem(id, { source: 'michi', subtype: 'michi_waiting', bucket: 'needs_you', severity: 'digest',
      title: id, changedAt: NOW - minutes(1), facts: { wait, nodeId: id, waitingSince } });
    const { waiting } = view([
      conversation('Push dev', 'approval', NOW - minutes(8)),
      companionItem('review', { subtype: 'cr_review_requested', bucket: 'needs_you', severity: 'digest', title: 'Review requested: CR-9', changedAt: NOW - minutes(2),
        facts: { cr: 'CR-9', lastTouchedAt: NOW - 3 * 24 * minutes(60) } }),
      conversation('Weekly report', 'question', NOW - minutes(130)),
      companionItem('rem', { source: 'system', subtype: 'reminder_due', bucket: 'needs_you', severity: 'now', title: 'Call Casey', changedAt: NOW - minutes(1), target: { kind: 'companion', tab: 'today' } }),
    ]);
    expect(waiting.rows.map((row) => row.title)).toEqual(['Call Casey', 'CR-9 is waiting for your review', '2 conversations need you']);
    const conversations = waiting.rows[2];
    expect(conversations.meta).toBe('2h ago');
    expect(conversations.members?.map((member) => member.title)).toEqual(['Weekly report', 'Push dev']);
    expect(conversations.action?.kind === 'open' && conversations.action.item.id).toBe('Weekly report');
  });

  it('names what waits as what it is: a conversation, or a request from another machine', () => {
    const conversation = (id: string) => companionItem(id, { source: 'michi', subtype: 'michi_waiting', bucket: 'needs_you', severity: 'digest',
      title: id, changedAt: NOW - minutes(1), facts: { wait: 'question', nodeId: id, waitingSince: NOW - minutes(5) } });
    const request = (id: string, title: string) => companionItem(id, { source: 'michi', subtype: 'michi_waiting', bucket: 'needs_you', severity: 'digest',
      title, target: null, changedAt: NOW - minutes(1), facts: { peerApproval: `mac-id:${id}`, wait: 'approval', waitingSince: NOW - minutes(4) } });
    const titles = (items: ReturnType<typeof companionItem>[]) => view(items).waiting.rows.map((row) => row.title);
    expect(titles([request('run', 'Start an agent in michi-dev'), request('job', 'Create a scheduled job in michi-dev')])).toEqual(['2 requests need you']);
    expect(titles([conversation('Weekly report'), request('run', 'Start an agent in michi-dev')])).toEqual(['1 conversation and 1 request need you']);
    expect(titles([conversation('Weekly report'), conversation('Push dev')])).toEqual(['2 conversations need you']);
  });

  it('puts the user’s own work on their plate, folded, each line with its own step', () => {
    const { mine, waiting } = view([
      companionItem('ap', { subtype: 'cr_approved', bucket: 'update', severity: 'now', title: 'CR-5 is approved', summary: 'Approved and not merged yet · Trim the planner', changedAt: NOW - minutes(120), facts: { cr: 'CR-5' } }),
      companionItem('st', { source: 'michi', subtype: 'michi_stalled', bucket: 'stalled', title: 'Old plan', summary: 'Waiting on you for 5 days · asked about the rate', facts: { waitingDays: 5 } }),
    ]);
    expect(waiting.count).toBe(0);
    expect(mine.count).toBe(2);
    expect(mine.folds.map((fold) => [fold.summary, fold.meta, fold.count])).toEqual([
      ['Approved, not merged', '2h ago', 1],
      ['Unanswered conversations', '5 days', 1],
    ]);
    expect(mine.folds[0].entries[0]).toMatchObject({ title: 'CR-5', summary: 'Trim the planner', action: { label: 'Merge it' } });
    expect(mine.folds[1].entries[0]).toMatchObject({ action: { label: 'Back to it' } });
  });

  it('tags CRs found by a script and groups asks with requested reviews', () => {
    const watched = companionItem('tickets', { subtype: 'cr_watched', facts: { sourceName: 'Ticket reviews', cr: 'CR-1' } });
    const tag = { tone: 'plain', text: 'Ticket reviews' };
    expect(view([watched]).aside.entries[0].tags).toEqual([tag]);
    const asked = { ...watched, facts: { ...watched.facts, relation: 'asks' } };
    expect(companionTodayPlace(asked, NOW)).toEqual(companionTodayPlace({ ...asked, subtype: 'cr_review_requested' }, NOW));
    expect(view([asked]).waiting.rows[0]).toMatchObject({ kind: 'cr-review', tags: [tag], action: { label: 'Review it' } });
  });

  it('groups mail by sender, leaves one-offs together, and keeps every row actionable', () => {
    const mail = (id: string, sender: string, topic: string) => companionItem(id, {
      source: 'email', subtype: 'email_unread', bucket: 'update', severity: 'digest',
      title: `Email from ${sender}`, summary: `${topic} — a line of preview`, changedAt: NOW - minutes(10),
      target: { kind: 'url', url: 'https://outlook.office.com' },
    });
    const { aside } = view([
      mail('m1', 'AWS Notifications', 'Fargate retirement'),
      mail('m2', 'AWS Notifications', 'ECS task retirement'),
      mail('m3', 'Morgan, Alex', 'Gentle reminder'),
      mail('m4', 'Lee, Casey', 'Launch check'),
    ]);
    expect(aside.count).toBe(4);
    expect(aside.entries.map((entry) => [entry.title, entry.meta, entry.action?.label])).toEqual([
      ['AWS Notifications', '2 mails', 'Clear them all'],
      ['2 mails, one from each sender', '2 mails', 'Clear them all'],
    ]);
    expect(aside.entries[0].members?.map((member) => member.title)).toEqual(['Fargate retirement', 'ECS task retirement']);
    expect(aside.entries[1].members?.every((member) => member.action?.label === 'Open the mail')).toBe(true);
  });

  it('a CR by someone the user watches is worth a look, never waiting on them', () => {
    const watched = (id: string, cr: string) => companionItem(id, {
      subtype: 'cr_watched', bucket: 'update', severity: 'now', title: `${cr} by caseylee`, summary: 'Revision 2 · Add the validator',
      facts: { cr, author: 'caseylee', title: 'Add the validator' }, changedAt: NOW - minutes(10),
    });
    const one = view([watched('w1', 'CR-5')]);
    expect([one.waiting.count, one.aside.count]).toEqual([0, 1]);
    expect(one.aside.entries.map((entry) => [entry.title, entry.summary, entry.action?.label])).toEqual([['CR-5 · caseylee', 'Add the validator', 'Open the CR']]);
    expect(view([watched('w1', 'CR-5'), watched('w2', 'CR-6')]).aside.entries[0].title).toBe('2 CRs you watch');
  });

  it('a CR a watched Slack channel linked says the channel as a tag, in what the user watches and in what waits on their review', () => {
    const posted = companionItem('w1', {
      subtype: 'cr_watched', bucket: 'update', severity: 'digest', title: 'CR-5 by author-b', summary: 'Revision 1 · Buffer Limits adapter',
      facts: { cr: 'CR-5', author: 'author-b', title: 'Buffer Limits adapter', channel: 'demo-dev', channelOnly: true }, changedAt: NOW - minutes(10),
    });
    const person = companionItem('w2', {
      subtype: 'cr_watched', bucket: 'update', severity: 'digest', title: 'CR-6 by caseylee', summary: 'Revision 1 · Add the validator',
      facts: { cr: 'CR-6', author: 'caseylee', title: 'Add the validator' }, changedAt: NOW - minutes(20),
    });
    const group = view([posted, person]).aside.entries[0];
    expect(group.title).toBe('2 CRs you watch');
    expect(group.members?.map((member) => [member.title, member.tags])).toEqual([
      ['CR-6 · caseylee', []],
      ['CR-5 · author-b', [{ tone: 'plain', text: '#demo-dev' }]],
    ]);
    const asked = companionItem('r1', {
      subtype: 'cr_review_requested', bucket: 'needs_you', severity: 'digest', title: 'Review requested: CR-7', summary: 'author-a · Bump the SDK',
      facts: { cr: 'CR-7', author: 'author-a', revision: 2, title: 'Bump the SDK', channel: 'demo-dev' }, changedAt: NOW - minutes(30),
    });
    expect(view([asked]).waiting.rows[0].tags).toEqual([{ tone: 'plain', text: 'rev 2' }, { tone: 'plain', text: '#demo-dev' }]);
  });

  const mail = (overrides: Partial<CompanionItemDto> = {}) => companionItem('m', {
    source: 'email', subtype: 'email_unread', bucket: 'update', severity: 'digest',
    title: 'Email from Morgan, Alex', summary: 'Gentle reminder — the deadline is today',
    target: { kind: 'url', url: 'https://outlook.office.com' }, ...overrides,
  });

  it('keeps mail out of what waits until a check-in raised it with a reason', () => {
    expect(view([mail()]).waiting.count).toBe(0);
    const raised = view([mail({ raised: raise('The deadline is today', NOW - minutes(5)) })]);
    // The reason waits behind Why; the row keeps the mail's own words.
    expect(raised.waiting.rows.map((row) => [row.title, row.summary, row.reason, row.action?.label])).toEqual([
      ['Gentle reminder', 'Morgan, Alex', 'Michi raised this — The deadline is today', 'Open the mail'],
    ]);
    expect(raised.aside.count).toBe(0);
  });

  it('raises any kind, in its own words, and never pushes a blocked thing down', () => {
    const { waiting } = view([
      mail({ raised: raise('The deadline is today') }),
      companionItem('merged', {
        subtype: 'cr_merged', bucket: 'fyi', severity: 'silent', title: 'CR-7 merged', summary: 'Checkout · Fix the retry',
        facts: { cr: 'CR-7' }, raised: raise('It changed the file you are editing'),
      }),
      companionItem('prod', {
        source: 'pipeline', subtype: 'pipeline_blocked', bucket: 'needs_you', severity: 'now', title: 'Pipeline Checkout is blocked',
        facts: { pipeline: 'Checkout', failing: true, failingProd: true },
      }),
    ]);
    expect(waiting.rows.map((row) => row.title)).toEqual(['Checkout failed in production', '2 things Michi raised']);
    expect(waiting.rows[1].summary).toBe('Gentle reminder, CR-7');
    expect(waiting.rows[1].members?.map((member) => member.reason)).toEqual([
      'Michi raised this — The deadline is today',
      'Michi raised this — It changed the file you are editing',
    ]);
    expect(waiting.count).toBe(3);
  });

  it('keeps a raised item that already waits in its own row, and lets it climb with its reason', () => {
    const prod = (id: string, pipeline: string, overrides: Partial<CompanionItemDto> = {}) => companionItem(id, {
      source: 'pipeline', subtype: 'pipeline_blocked', bucket: 'needs_you', severity: 'now', title: `Pipeline ${pipeline} is blocked`,
      facts: { pipeline, failing: true, failingProd: true }, ...overrides,
    });
    const { waiting } = view([
      prod('checkout', 'Checkout'),
      prod('payments', 'Payments', { raised: raise('Your release train leaves at 15:00') }),
      companionItem('clash', { source: 'calendar', subtype: 'calendar_conflict', bucket: 'needs_you', severity: 'digest', title: 'Calendar conflict at 16:00' }),
      companionItem('review', {
        subtype: 'cr_review_requested', bucket: 'needs_you', severity: 'digest', title: 'Review requested: CR-9', facts: { cr: 'CR-9' },
        raised: raise('Alex is blocked on it before the freeze'),
      }),
    ]);
    // The raised production failure shares its kind's row; the raised review climbs over a later clash (8 to 5, over 7).
    expect(waiting.rows.map((row) => [row.kind, row.title])).toEqual([
      ['pipeline-prod', '2 pipelines failed in production'],
      ['cr-review', 'CR-9 is waiting for your review'],
      ['conflict', 'Two meetings clash at 16:00'],
    ]);
    expect(waiting.rows[0].members?.map((member) => member.reason)).toEqual([null, 'Michi raised this — Your release train leaves at 15:00']);
    expect(waiting.rows[1].reason).toBe('Michi raised this — Alex is blocked on it before the freeze');
  });

  it('lets a raise go at the local midnight after it: yesterday\u2019s reason is not today\u2019s', () => {
    const yesterday = NOW - 24 * minutes(60);
    const stale = mail({ raised: raise('The deadline is today', yesterday) });
    expect(companionTodayPlace(stale, NOW)?.place).toBe('aside');
    expect(companionTodayPlace(stale, yesterday)?.place).toBe('waiting');
    const { waiting, aside } = view([stale]);
    expect([waiting.count, aside.count]).toEqual([0, 1]);
  });

  it('never raises Michi\u2019s own trouble: a health line stays a health line', () => {
    const { health, waiting } = view([companionItem('mw', {
      source: 'system', subtype: 'system_auth', bucket: 'needs_you', severity: 'now', title: 'Auth session expired',
      target: { kind: 'settings' }, raised: raise('Nothing can be checked'),
    })]);
    expect(health.map((line) => line.key)).toEqual(['auth']);
    expect(waiting.count).toBe(0);
  });

  it('counts the header from the rows themselves, so the two cannot disagree', () => {
    expect(companionTodayHeadline(0)).toBe('Nothing needs you');
    expect(companionTodayHeadline(1)).toBe('1 need you');
    expect(companionTodayHeadline(4)).toBe('4 need you');
  });

  it('puts a deadline a mail states in front as a tag, and Michi’s judgement behind Why', () => {
    const judged = mail({ triage: { choice: 'keep', reason: 'A filing task due 11/24 18:00; it can wait until then.', ask: 'What do I file?', by: 'model', due: '11/24 18:00' } });
    const [row] = view([judged]).waiting.rows;
    expect([row.title, row.summary, row.tags, row.reason]).toEqual([
      'Gentle reminder', 'Morgan, Alex', [{ tone: 'due', text: 'Due 11/24 18:00' }], 'A filing task due 11/24 18:00; it can wait until then.',
    ]);
    const digest = view([mail({ triage: { choice: 'digest', reason: 'A newsletter.', ask: 'Summarize?', by: 'model' } })]).aside.entries[0];
    expect([digest.summary, digest.tags, digest.reason]).toEqual(['Gentle reminder', [], 'A newsletter.']);
  });
});

describe('what Today says when Michi cannot see or cannot think', () => {
  const trouble = (id: string, source: string, title: string, summary: string, error = 'error') => companionItem(id, {
    source: 'system', subtype: 'system_source_error', bucket: 'fyi', severity: 'silent', title, summary, facts: { source, error },
  });
  const run = (id: string, overrides: Record<string, unknown> = {}) => ({
    id, kind: 'heartbeat' as const, trigger: 'schedule', outcome: 'error' as const, detail: 'The check-in’s session could not open: Kiro is not signed in. Run kiro-cli login, then try again.',
    startedAt: NOW - minutes(20), finishedAt: NOW - minutes(19), ...overrides,
  });

  it('says since when Michi has not been able to think, and why, with its own line', () => {
    const { health } = view([], { activity: [run('r3'), run('r2', { startedAt: NOW - minutes(80), finishedAt: NOW - minutes(79) }), run('r1', { startedAt: NOW - minutes(140), finishedAt: NOW - minutes(139), outcome: 'quiet' })] });
    expect(health.map((line) => line.key)).toEqual(['cannot-think']);
    expect(health[0].text).toContain('2 check-ins failed');
    expect(health[0].text).toContain('Kiro is not signed in');
    expect(health[0].text).toContain('ranked by rule');
  });

  it('says nothing about thinking once a check-in got through, and reports when Michi last looked', () => {
    const activity = [run('ok', { outcome: 'quiet', detail: 'Quiet: nothing new' }), run('bad', { startedAt: NOW - minutes(90), finishedAt: NOW - minutes(89) })];
    const { health, lastLookAt } = view([], { activity });
    expect(health).toEqual([]);
    expect(lastLookAt).toBe(NOW - minutes(19));
  });

  it('offers one retry for one broken source and one for several', () => {
    const one = view([trouble('e1', 'cr', 'Couldn’t check your CRs', 'Outlook took too long', 'timeout')]);
    expect(one.health[0]).toMatchObject({ text: 'Michi can’t check your CRs right now: it took too long.', remedy: { kind: 'check', label: 'Try again', sources: ['cr'] } });
    const many = view([
      trouble('e1', 'cr', 'Couldn’t check your CRs', 'Outlook took too long', 'timeout'),
      trouble('e2', 'calendar', 'Couldn’t check your calendar', 'Outlook reported an error'),
    ]);
    expect(many.health[0].text).toBe('Michi can’t check 2 sources right now: CRs (it took too long), calendar (outlook reported an error).');
    expect(many.health[0].remedy).toMatchObject({ label: 'Try them all', sources: ['cr', 'calendar'] });
  });
});

it('leads the row of the user\'s own CR with its title, then the CR and the reason', () => {
  const row = (facts: CompanionItemDto['facts'], summary: string) => view([companionItem('own', {
    subtype: 'cr_needs_attention', bucket: 'needs_you', summary, facts: { cr: 'CR-42', ...facts },
  })]).waiting.rows[0];
  expect(row({ title: '[Widgets] Fix focus' }, '2 reviewer threads waiting · [Widgets] Fix focus')).toMatchObject({
    title: 'Fix focus', summary: 'CR-42 · 2 reviewer threads waiting',
  });
  expect(row({ title: null }, 'A required analyzer failed')).toMatchObject({
    title: 'CR-42 has 1 comment waiting for your reply', summary: 'A required analyzer failed',
  });
  expect(row({ title: 'Known title' }, 'Reason · Not the title')).toMatchObject({ title: 'Known title', summary: 'CR-42 · Reason · Not the title' });
});
