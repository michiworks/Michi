import { afterEach, describe, expect, it, vi } from 'vitest';
import { BOT_WORK_ROUTES } from 'michi-shared';
import * as api from './botWork';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

/** Runs one call against a server that answers `body`; returns what was sent and what came back. */
async function sent<T>(body: unknown, call: () => Promise<T>) {
  const fetchMock = vi.fn().mockResolvedValue(json(body));
  vi.stubGlobal('fetch', fetchMock);
  const value = await call();
  const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit | undefined];
  return { line: `${init?.method ?? 'GET'} ${String(url).replace(/^.*?\/api/, '')}`, body: init?.body ? JSON.parse(String(init.body)) : undefined, value };
}

afterEach(() => vi.unstubAllGlobals());

describe('Bot work API client', () => {
  it('calls every BOT_WORK_ROUTES entry with its ids escaped and its body', async () => {
    const task = { id: 't/1' };
    const bot = { id: 'b 1' };
    const calls: Record<keyof typeof BOT_WORK_ROUTES, [answer: unknown, call: () => Promise<unknown>, line: string, body: unknown, value: unknown]> = {
      snapshot: [{ bots: [], tasks: [], decisions: [], now: {} }, () => api.fetchBotsSnapshot('local'), 'GET /bots/snapshot', undefined, { bots: [], tasks: [], decisions: [], now: {}, made: [], talk: [], suggestions: [] }],
      open: [{ task }, () => api.openWorkTask('b 1', 'Plan it'), 'POST /bots/b%201/tasks', { text: 'Plan it' }, task],
      start: [{ task }, () => api.startSuggestion('s/1'), 'POST /bots/suggestions/s%2F1/start', {}, task],
      dismiss: [{}, () => api.dismissSuggestion('s/1', false), 'POST /bots/suggestions/s%2F1/dismiss', { dismissed: false }, undefined],
      tree: [{ tasks: [task], decisions: [] }, () => api.fetchWorkTree('t/1'), 'GET /bots/work/t%2F1', undefined, { tasks: [task], decisions: [], talk: [] }],
      place: [{ place: null }, () => api.fetchConversationPlace('n/1'), 'GET /bots/conversations/n%2F1', undefined, null],
      say: [{ how: 'reading' }, () => api.sayToWork('t/1', { text: 'hi', decisionId: 'd' }), 'POST /bots/work/t%2F1/say', { text: 'hi', decisionId: 'd' }, 'reading'],
      halt: [{ task }, () => api.haltWork('t/1'), 'POST /bots/work/t%2F1/halt', {}, task],
      resume: [{ task }, () => api.resumeWork('t/1'), 'POST /bots/work/t%2F1/resume', {}, task],
      close: [{ task }, () => api.closeWork('t/1', 'dropped'), 'POST /bots/work/t%2F1/close', { outcome: 'dropped' }, task],
      seen: [{}, () => api.markWorkSeen('local', { taskIds: ['t'], decisionIds: [] }), 'POST /bots/seen', { taskIds: ['t'], decisionIds: [] }, undefined],
      answer: [{ decision: { id: 'd' } }, () => api.answerDecision('d', { option: 0 }), 'POST /bots/decisions/d/answer', { option: 0 }, { id: 'd' }],
      profiles: [{ bot }, () => api.createBotProfile('local', { name: 'Travel' }), 'POST /bots/profiles', { name: 'Travel' }, bot],
      profile: [{ bot }, () => api.updateBotProfile('b 1', { hue: 2, expectRevision: 3 }), 'PATCH /bots/profiles/b%201', { hue: 2, expectRevision: 3 }, bot],
      archive: [{ bot }, () => api.archiveBotProfile('b 1', false), 'POST /bots/profiles/b%201/archive', { archived: false }, bot],
      routines: [{ routines: [] }, () => api.fetchBotRoutines('b 1'), 'GET /bots/b%201/routines', undefined, []],
      routine: [{ routines: [] }, () => api.setBotRoutine('b 1', 'j', false), 'PATCH /bots/b%201/routines/j', { enabled: false }, []],
      runRoutine: [{ started: false }, () => api.runBotRoutine('b 1', 'j'), 'POST /bots/b%201/routines/j/run', {}, false],
      comment: [{ taskId: 't', how: 'reading' }, () => api.commentOnMade('p/1', 'n'), 'POST /bots/made/p%2F1/comments', { noteId: 'n' }, { taskId: 't', how: 'reading' }],
      edits: [{ edits: [] }, () => api.fetchMadeEdits('p/1'), 'GET /bots/made/p%2F1/edits', undefined, []],
      pick: [{ edit: { id: 'e' } }, () => api.pickEditVersion('e/1', -1), 'POST /bots/edits/e%2F1/pick', { version: -1 }, { id: 'e' }],
      memory: [{ topics: [], also: [], notes: 0 }, () => api.fetchBotMemory('b 1'), 'GET /bots/b%201/memory', undefined, { topics: [], also: [], notes: 0 }],
    };
    for (const [answer, call, line, body, value] of Object.values(calls)) {
      expect(await sent(answer, call)).toEqual({ line, body, value });
    }
  });

  it('sends a remote Bot’s calls to its machine in that machine’s ids, and names what comes back as this window does', async () => {
    const remote = (id: string) => `remote:dev:${id}`;
    const proxy = (line: string) => line.replace(/ (?:.*\/proxy)?\/bots/, ' <dev>/bots');
    const on = async <T,>(answer: unknown, call: () => Promise<T>) => {
      const got = await sent(answer, call);
      expect(got.line).toContain('/backend-connections/dev/proxy');
      return { ...got, line: proxy(got.line) };
    };
    const task = {
      id: 't', botId: 'b', parentId: 'top', afterId: null, workspaceId: 'w', nodeId: 'n', wait: { on: 'task', taskIds: ['u'] },
      from: { nodeId: 'n0', messageId: 'm0' }, words: [{ id: 'x', turnId: 'turn', on: { pageId: 'p', noteId: 'note', anchor: { id: 'a' } } }],
    };
    const shown = {
      id: remote('t'), botId: remote('b'), parentId: remote('top'), afterId: null, workspaceId: remote('w'), nodeId: remote('n'), wait: { on: 'task', taskIds: [remote('u')] },
      from: { nodeId: remote('n0'), messageId: 'm0' }, words: [{ id: remote('x'), turnId: 'turn', on: { pageId: remote('p'), noteId: 'note', anchor: { id: 'a' } } }],
    };
    expect(await on({ bots: [{ id: 'b', nodeId: 'n', homeWorkspaceId: 'h', scope: [{ workspaceId: 'w' }, { workspaceId: null }], runtime: { runtimeId: 'claude', providerId: 'x' } }],
      tasks: [task], decisions: [{ id: 'd', taskId: 't' }], now: { t: { text: 'Reading', n: 1, at: 1 } }, suggestions: [{ id: 's', from: { kind: 'routine', id: 'job' } }],
    }, () => api.fetchBotsSnapshot('dev'))).toEqual({
      line: 'GET <dev>/bots/snapshot', body: undefined,
      value: {
        bots: [{ id: remote('b'), nodeId: remote('n'), homeWorkspaceId: remote('h'), scope: [{ workspaceId: remote('w') }, { workspaceId: null }], runtime: { runtimeId: 'claude', providerId: 'x' } }],
        tasks: [shown], decisions: [{ id: remote('d'), taskId: remote('t') }], now: { [remote('t')]: { text: 'Reading', n: 1, at: 1 } },
        suggestions: [{ id: remote('s'), from: { kind: 'routine', id: 'job' } }], made: [], talk: [],
      },
    });
    expect(await on({ how: 'reading' }, () => api.sayToWork(remote('t'), { text: 'hi', decisionId: remote('d') })))
      .toEqual({ line: 'POST <dev>/bots/work/t/say', body: { text: 'hi', decisionId: 'd' }, value: 'reading' });
    expect(await on({}, () => api.markWorkSeen('dev', { taskIds: [remote('t')], decisionIds: [] })))
      .toEqual({ line: 'POST <dev>/bots/seen', body: { taskIds: ['t'], decisionIds: [] }, value: undefined });
    expect(await on({ bot: { id: 'b' } }, () => api.createBotProfile('dev', { name: 'Travel', scope: [{ workspaceId: remote('w') }] })))
      .toEqual({ line: 'POST <dev>/bots/profiles', body: { name: 'Travel', scope: [{ workspaceId: 'w' }] }, value: { id: remote('b') } });
    expect(await on({ routines: [] }, () => api.setBotRoutine(remote('b'), 'j', true)))
      .toEqual({ line: 'PATCH <dev>/bots/b/routines/j', body: { enabled: true }, value: [] });
  });

  it('refuses to put two machines’ ids in one call', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await expect((async () => api.sayToWork('remote:dev:t', { text: 'hi', decisionId: 'remote:other:d' }))()).rejects.toThrow('different backend connection');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuses an answer without its data', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json({ bots: [] })));
    await expect(api.fetchBotsSnapshot('local')).rejects.toThrow('returned no data');
  });

  it("says why it failed in the server's first line, or the caller's", async () => {
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(json({ error: 'It is closed.\nReload.', code: 'conflict' }, 409))
      .mockResolvedValueOnce(json({}, 500)));
    const refused = await api.haltWork('t').catch((error: unknown) => error);
    expect(refused).toMatchObject({ status: 409, code: 'conflict' });
    expect(api.workError(refused, 'Couldn’t stop it.')).toBe('It is closed.');
    expect(api.workError(await api.haltWork('t').catch((error: unknown) => error), 'Couldn’t stop it.')).toBe('Couldn’t stop it.');
  });
});
