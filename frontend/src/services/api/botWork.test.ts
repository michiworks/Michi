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
      snapshot: [{ bots: [], tasks: [], decisions: [], now: {} }, () => api.fetchBotsSnapshot(), 'GET /bots/snapshot', undefined, { bots: [], tasks: [], decisions: [], now: {}, made: [], talk: [], suggestions: [] }],
      open: [{ task }, () => api.openWorkTask('b 1', 'Plan it'), 'POST /bots/b%201/tasks', { text: 'Plan it' }, task],
      start: [{ task }, () => api.startSuggestion('s/1'), 'POST /bots/suggestions/s%2F1/start', {}, task],
      dismiss: [{}, () => api.dismissSuggestion('s/1', false), 'POST /bots/suggestions/s%2F1/dismiss', { dismissed: false }, undefined],
      tree: [{ tasks: [task], decisions: [] }, () => api.fetchWorkTree('t/1'), 'GET /bots/work/t%2F1', undefined, { tasks: [task], decisions: [], talk: [] }],
      place: [{ place: null }, () => api.fetchConversationPlace('n/1'), 'GET /bots/conversations/n%2F1', undefined, null],
      say: [{ how: 'reading' }, () => api.sayToWork('t/1', { text: 'hi', decisionId: 'd' }), 'POST /bots/work/t%2F1/say', { text: 'hi', decisionId: 'd' }, 'reading'],
      halt: [{ task }, () => api.haltWork('t/1'), 'POST /bots/work/t%2F1/halt', {}, task],
      resume: [{ task }, () => api.resumeWork('t/1'), 'POST /bots/work/t%2F1/resume', {}, task],
      close: [{ task }, () => api.closeWork('t/1', 'dropped'), 'POST /bots/work/t%2F1/close', { outcome: 'dropped' }, task],
      seen: [{}, () => api.markWorkSeen({ taskIds: ['t'], decisionIds: [] }), 'POST /bots/seen', { taskIds: ['t'], decisionIds: [] }, undefined],
      answer: [{ decision: { id: 'd' } }, () => api.answerDecision('d', { option: 0 }), 'POST /bots/decisions/d/answer', { option: 0 }, { id: 'd' }],
      profiles: [{ bot }, () => api.createBotProfile({ name: 'Travel' }), 'POST /bots/profiles', { name: 'Travel' }, bot],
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

  it('refuses an answer without its data', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json({ bots: [] })));
    await expect(api.fetchBotsSnapshot()).rejects.toThrow('returned no data');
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
