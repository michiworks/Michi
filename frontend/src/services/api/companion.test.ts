import { afterEach, describe, expect, it, vi } from 'vitest';
import { companionItem, companionSnapshotDto, jsonResponse } from '../../test/companionFixtures';
import {
  CompanionApiError,
  applyCompanionCard,
  stopCompanionDelegationAutoSend,
  undoCompanionRun,
  fetchCompanion,
  isCompanionUnavailable,
  parseCompanionSnapshot,
  parseCompanionWatch,
  postCompanionPresence,
  subscribeCompanionEvents,
} from './companion';

const stream = vi.hoisted(() => ({ fetchStream: vi.fn() }));
vi.mock('./streamTransport', () => ({ fetchStream: stream.fetchStream }));

afterEach(() => {
  vi.unstubAllGlobals();
  stream.fetchStream.mockReset();
});

describe('Companion snapshot shape', () => {
  it('reads a full snapshot as the backend sends it', () => {
    const snapshot = parseCompanionSnapshot({ ...companionSnapshotDto({ items: [companionItem('cmi-1')] }), quietMessageIds: ['self-n-cmp-1'] });
    expect(snapshot?.items.map((item) => item.id)).toEqual(['cmi-1']);
    expect(snapshot?.conversation?.assistant?.treeId).toBe('tree-c');
  });

  it('keeps a CR rule\'s authors and reviewers, which saving the list back needs', () => {
    const rule = { id: 'cr.rule:r-0123456789ab', kind: 'cr.rule', subject: 'r-0123456789ab', authors: ['team:demo-team', 7], reviewers: ['alexdemo'], packages: [], notify: 'now', origin: 'user', note: null, addedAt: 1 };
    const dto = companionSnapshotDto();
    const snapshot = parseCompanionSnapshot({ ...dto, settings: { ...dto.settings, watches: [rule, { kind: 'cr.author', subject: 'robinkay', authors: ['x'] }] } });
    expect(snapshot?.settings.watches.map((watch) => [watch.kind, watch.authors ?? null, watch.reviewers ?? null])).toEqual([
      ['cr.rule', ['team:demo-team'], ['alexdemo']], ['cr.author', null, null],
    ]);
  });

  it('defaults what older backends leave out and drops records it cannot read', () => {
    const { rules, reminders, demotedSubtypes, notesRevision, ...older } = companionSnapshotDto();
    void rules; void reminders; void demotedSubtypes; void notesRevision;
    const snapshot = parseCompanionSnapshot({
      ...older,
      conversation: { workspaceId: 'ws-assistant', nodeId: 'companion-node' },
      counts: { needsYou: 1, newItems: 1 },
      settings: { ...older.settings, workdays: undefined },
      items: [companionItem('ok'), { id: 'broken', title: 7 }, null],
    });
    expect(snapshot).not.toBeNull();
    expect(snapshot!.rules).toBe('');
    expect(snapshot!.reminders).toEqual([]);
    expect(snapshot!.counts.unreadMessages).toBe(0);
    expect(snapshot!.settings.workdays).toEqual([1, 2, 3, 4, 5]);
    expect(snapshot!.conversation).toEqual({ workspaceId: 'ws-assistant', nodeId: 'companion-node', assistant: null });
    expect(snapshot!.items.map((item) => item.id)).toEqual(['ok']);
  });

  it('reads Michi\'s latest line (Q45): none before one was written, absent from older backends, none when it is not one', () => {
    const headline = { text: 'Two reviews came back.', at: 5, kind: 'heartbeat' };
    expect(parseCompanionSnapshot({ ...companionSnapshotDto(), headline })?.headline).toEqual(headline);
    expect(parseCompanionSnapshot({ ...companionSnapshotDto(), headline: null })?.headline).toBeNull();
    expect(parseCompanionSnapshot(companionSnapshotDto())).not.toHaveProperty('headline');
    for (const broken of [{ ...headline, text: '  ' }, { ...headline, at: 'now' }, { ...headline, kind: 'poll' }, 'text']) {
      expect(parseCompanionSnapshot({ ...companionSnapshotDto(), headline: broken })?.headline, JSON.stringify(broken)).toBeNull();
    }
  });

  it('is not a snapshot when the shape is another answer (the e2e mock, another backend)', () => {
    expect(parseCompanionSnapshot({ __unmocked: '/companion' })).toBeNull();
    expect(parseCompanionSnapshot({ ...companionSnapshotDto(), revision: '3' })).toBeNull();
    expect(parseCompanionSnapshot({ ...companionSnapshotDto(), settings: { enabled: 'yes' } })).toBeNull();
    expect(parseCompanionSnapshot(null)).toBeNull();
  });
});

describe('Companion requests', () => {
  it('treats a 404 and a wrong shape as no Companion here', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ error: 'not available', code: 'not_found' }, 404)));
    await expect(fetchCompanion()).rejects.toSatisfy(isCompanionUnavailable);
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ __unmocked: '/companion' })));
    await expect(fetchCompanion()).rejects.toSatisfy(isCompanionUnavailable);
  });

  it('keeps a failing backend apart from a missing one', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ error: 'boom', code: 'internal' }, 500)));
    const error = await fetchCompanion().catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(CompanionApiError);
    expect(isCompanionUnavailable(error)).toBe(false);
  });

  it('reads a sentence as a rule with the teams it names, and says why Michi could not', async () => {
    const watch = { id: 'cr.rule:r-0123456789ab', kind: 'cr.rule', subject: 'r-0123456789ab', authors: ['team:demo-team'], reviewers: [], packages: ['ExamplePortal'], notify: 'digest', origin: 'user', note: 's', addedAt: 1 };
    const fetchMock = vi.fn(async () => jsonResponse({ watch, teams: [{ entry: 'team:demo-team', source: 'directory', team: 'demo-team', members: 51, at: 1 }, { entry: 'x', source: 'Slack' }] }));
    vi.stubGlobal('fetch', fetchMock);
    const parsed = await parseCompanionWatch('demo-team 在 Hub 的 CR');
    expect([parsed.watch.id, parsed.watch.authors, parsed.teams.map((team) => team.members)]).toEqual(['cr.rule:r-0123456789ab', ['team:demo-team'], [51]]);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect([url.endsWith('/companion/watches/parse'), init.method, init.body]).toEqual([true, 'POST', JSON.stringify({ text: 'demo-team 在 Hub 的 CR' })]);
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ error: 'Michi could not find ghost; check the name', code: 'watch_unclear' }, 400)));
    await expect(parseCompanionWatch('ghost 组')).rejects.toThrow('Michi could not find ghost; check the name');
  });

  it('carries the card a refused decision names', async () => {
    const card = { id: 'cmc-1', kind: 'goal.add', payload: { text: 'Ship it' }, summary: 'Add the goal “Ship it”', reason: null, status: 'expired', error: null, createdAt: 1, decidedAt: null, expiresAt: 2 };
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ error: 'expired', code: 'card_expired', card }, 409)));
    const error = await applyCompanionCard('cmc-1').catch((cause: unknown) => cause) as CompanionApiError;
    expect(error.code).toBe('card_expired');
    expect(error.card?.status).toBe('expired');
  });

  it('sends the presence beacon with composing, accepting 204 or an older 200 answer', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(null, 204));
    vi.stubGlobal('fetch', fetchMock);
    await postCompanionPresence({ active: true, companionFocused: true, lastInputAt: 5, composing: true });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toMatch(/\/companion\/presence$/);
    expect(JSON.parse(String(init.body))).toEqual({ active: true, companionFocused: true, lastInputAt: 5, composing: true });
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ catchUp: null })));
    await expect(postCompanionPresence({ active: false, companionFocused: false, lastInputAt: null, composing: false })).resolves.toBeUndefined();
  });
});

describe('the Companion change feed', () => {
  const sse = (text: string) => new Response(new ReadableStream({
    start(controller) { controller.enqueue(new TextEncoder().encode(text)); controller.close(); },
  }), { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
  const notice = { id: 'cmn-1', title: 'Companion', body: 'CR-1 needs attention', target: { kind: 'companion', tab: 'today' }, itemIds: ['cmi-1'], createdAt: 1, expiresAt: 2 };

  it('hands on changes; nothing else (Michi\'s notices are attention records)', async () => {
    stream.fetchStream.mockResolvedValue(sse([
      `event: companion_changed\ndata: ${JSON.stringify({ type: 'companion_changed', revision: 3, reason: 'status' })}\n\n`,
      `event: companion_notice\ndata: ${JSON.stringify(notice)}\n\n`,
      `event: other\ndata: ${JSON.stringify(notice)}\n\n`,
    ].join('')));
    const onEvent = vi.fn();
    const ended = new Promise<Error | undefined>((resolve) => subscribeCompanionEvents({ onEvent, onDisconnect: resolve }));
    expect(await ended).toBeUndefined();
    expect(String(stream.fetchStream.mock.calls[0][0])).toMatch(/\/companion\/events$/);
    expect(onEvent.mock.calls).toEqual([[{ type: 'companion_changed', revision: 3, reason: 'status' }]]);
  });

  it('keeps the item a Companion target names on Today', () => {
    const today = { kind: 'companion', tab: 'today' } as const;
    // An item's own target keeps it (a reminder about another item opens Today there).
    const snapshot = parseCompanionSnapshot(companionSnapshotDto({ items: [companionItem('cmi-r', { target: { ...today, itemId: 'cmi-1' } })] }));
    expect(snapshot?.items[0].target).toEqual({ ...today, itemId: 'cmi-1' });
  });
});

describe('v2 snapshot fields (DESIGN-v2 §8.1)', () => {
  const delegation = {
    id: 'd1', workspaceId: 'ws1', nodeId: 'n1', title: 'Fix CI', state: 'following', origin: 'card', autoSend: true,
    createdAt: 5, lastSentAt: null, lastReportedAt: 7, closedAt: null, closedReason: null,
  };

  it('reads status.firstLook, welcome, delegations, origins, check-in changes and run changes', () => {
    const base = companionSnapshotDto();
    const snapshot = parseCompanionSnapshot({
      ...base,
      settings: { ...base.settings, reasoning: 'medium' },
      status: { ...base.status, working: true, firstLook: true },
      welcome: { wanted: false, nameMe: true },
      delegations: [delegation, { id: 'broken' }],
      notesOrigin: 'checkin',
      goals: [{ id: 'g1', text: 'Ship', progress: null, progressAt: null, createdAt: 1, updatedAt: 1, textOrigin: 'checkin' }],
      checkinChanges: [
        { id: 'c1', runId: 'r1', targetKind: 'item', targetId: 'i1', action: 'dismiss', reason: 'done', title: 'CR 1', at: 9, undoneAt: null },
        { id: 'c2', runId: 'r1', targetKind: 'page', targetId: 'p1', action: 'dismiss', at: 9 },
      ],
      activity: [
        { id: 'r1', kind: 'heartbeat', trigger: 'timer', outcome: 'superseded', detail: null, startedAt: 1, finishedAt: 2,
          postedMessageId: 'cmp-post-r1', undoneAt: 3,
          changes: [{ kind: 'page', id: 'p1', title: 'Tasks', applied: 3, proposed: 0 }, { kind: 'nope', id: 'x', applied: 1, proposed: 0 }] },
      ],
    });
    expect(snapshot?.settings.reasoning).toBe('medium');
    expect(snapshot?.status.firstLook).toBe(true);
    expect(snapshot?.welcome).toMatchObject({ wanted: false });
    expect(snapshot?.delegations).toEqual([delegation]);
    expect(snapshot?.notesOrigin).toBe('checkin');
    expect(snapshot?.goals[0].textOrigin).toBe('checkin');
    expect(snapshot?.checkinChanges?.map((change) => change.id)).toEqual(['c1']);
    // A superseded run is a run (the MVP parser dropped it); its changes keep the good entries.
    expect(snapshot?.activity).toHaveLength(1);
    expect(snapshot?.activity[0]).toMatchObject({ outcome: 'superseded', postedMessageId: 'cmp-post-r1', undoneAt: 3,
      changes: [{ kind: 'page', id: 'p1', title: 'Tasks', applied: 3, proposed: 0 }] });
  });

  it('reads whether a check-in’s change still stands, and when its snooze ends (W3-F3-review #1)', () => {
    const base = companionSnapshotDto();
    const change = { runId: 'r1', targetKind: 'item', targetId: 'i1', reason: 'later', title: 'CR 1', at: 9, undoneAt: null };
    const snapshot = parseCompanionSnapshot({
      ...base,
      checkinChanges: [
        { ...change, id: 'c1', action: 'snooze', standing: true, snoozedUntil: 99 },
        { ...change, id: 'c2', action: 'dismiss', standing: false, snoozedUntil: null },
        // A backend that does not say: nothing stands.
        { ...change, id: 'c3', action: 'dismiss' },
        { ...change, id: 'c4', action: 'dismiss', standing: 'yes', snoozedUntil: 'soon' },
      ],
    });
    expect(snapshot?.checkinChanges?.map(({ id, standing, snoozedUntil }) => [id, standing, snoozedUntil])).toEqual([
      ['c1', true, 99], ['c2', false, null], ['c3', false, null], ['c4', false, null],
    ]);
  });

  it('reads the Get started card: null when there is none or it does not parse (D17)', () => {
    const base = companionSnapshotDto();
    const card = { state: 'started', at: 5, nodeId: 'companion-node', homes: true, watch: null, homesOn: true, firstRunDays: 30 };
    expect(parseCompanionSnapshot({ ...base, getStarted: card })?.getStarted).toEqual(card);
    expect(parseCompanionSnapshot({ ...base, getStarted: null })?.getStarted).toBeNull();
    expect(parseCompanionSnapshot({ ...base, getStarted: { ...card, state: 'welcome' } })?.getStarted).toBeNull();
  });

  it('leaves the v2 fields out when an older backend sends none', () => {
    const snapshot = parseCompanionSnapshot(companionSnapshotDto());
    expect(snapshot?.welcome).toBeUndefined();
    expect(snapshot?.getStarted).toBeUndefined();
    expect(snapshot?.delegations).toBeUndefined();
    expect(snapshot?.status.firstLook).toBeUndefined();
    expect(snapshot?.settings.reasoning).toBeNull();
  });

  it('Undo all posts to the run\'s undo path and reads the result', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ reverted: ['pc1', 'c1'], conflicts: [{ changeId: 'pc2', message: 'Edited since' }] }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(undoCompanionRun('r/1')).resolves.toEqual({ reverted: ['pc1', 'c1'], conflicts: [{ changeId: 'pc2', message: 'Edited since' }] });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toMatch(/\/companion\/runs\/r%2F1\/undo$/);
    expect(init.method).toBe('POST');
  });

  it('turns a delegation\'s auto-send off with PATCH {autoSend:false}', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ ...delegation, autoSend: false }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(stopCompanionDelegationAutoSend('d1')).resolves.toMatchObject({ id: 'd1', autoSend: false });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toMatch(/\/companion\/delegations\/d1$/);
    expect(init.method).toBe('PATCH');
    expect(JSON.parse(String(init.body))).toEqual({ autoSend: false });
  });
});
