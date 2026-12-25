import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { WorkEdit } from 'michi-shared';
import { HttpResponseError } from '../../../../services/api/httpError';
import { notifyPageChanged } from '../../../../state/pages/pageEvents';
import { openWork, reloadWork, resetWorkStoreForTests } from '../../../../state/bots/workStore';
import { bot, fixtureSnapshot, task } from './workFixtures';

const H = vi.hoisted(() => ({ comment: vi.fn(), edits: vi.fn(), pick: vi.fn(), snapshot: vi.fn() }));
vi.mock('../../../../services/api/botWork', async () => ({
  ...(await vi.importActual<Record<string, unknown>>('../../../../services/api/botWork')),
  commentOnMade: H.comment, fetchMadeEdits: H.edits, pickEditVersion: H.pick, fetchBotsSnapshot: H.snapshot,
}));
import { useMadeNotes } from './useMadeNotes';

const PAGE = { id: 'pg', botId: 'travel', workspaceId: 'ws', title: 'Home', nodeId: 'n-travel', file: null, updatedAt: 1 };
const TRAVEL = bot('travel', 'Travel', 0);
const edit = { id: 'e1', pageId: 'pg', noteId: 'n1', versions: ['a', 'b'], picked: 0 } as WorkEdit;
let stop = () => {};
beforeEach(() => {
  resetWorkStoreForTests();
  for (const mock of Object.values(H)) mock.mockReset();
  H.edits.mockResolvedValue([edit]);
  H.snapshot.mockResolvedValue(fixtureSnapshot());
  stop = openWork();
});
afterEach(() => stop());

it('sends a note once, and again only when it did not go out; then the task says where it stands', async () => {
  H.comment.mockRejectedValueOnce(new HttpResponseError('x', 500, undefined, 'Travel is away.')).mockResolvedValue({ taskId: 'c', how: 'reading' });
  const { result } = renderHook(() => useMadeNotes(PAGE, TRAVEL));
  await act(async () => { expect(await result.current!.comment('n1')).toBe(false); });
  expect(result.current!.standing.get('n1')).toEqual({ failed: 'Travel is away.' });
  await act(async () => { await Promise.all([result.current!.comment('n1'), result.current!.comment('n1')]); });
  expect(H.comment).toHaveBeenCalledTimes(2);
  expect(result.current!.standing.get('n1')).toEqual({ state: 'sent' });

  const said = { id: 'w', text: 'Fewer', at: 1, by: 'user' as const, turnId: null, on: { pageId: 'pg', title: 'Home', noteId: 'n1', anchor: null } };
  H.snapshot.mockResolvedValue({ ...fixtureSnapshot(), tasks: [{ ...task('c', 'travel', 'Fewer', { words: [said] }), state: 'working', wait: null }] });
  await act(async () => { await reloadWork(); });
  expect(result.current!.standing.get('n1')).toEqual({ state: 'working' });
});

it('reads the versions again as pages change, and an answer from before a pick does not undo it', async () => {
  const { result } = renderHook(() => useMadeNotes(PAGE, TRAVEL));
  await waitFor(() => expect(result.current!.edits).toHaveLength(1));
  let late: (edits: WorkEdit[]) => void = () => {};
  H.edits.mockImplementationOnce(() => new Promise((resolve) => { late = resolve; }));
  act(() => notifyPageChanged({ backendConnectionId: 'local', workspaceId: 'ws' }));
  expect(H.edits).toHaveBeenCalledTimes(2);
  H.pick.mockResolvedValue({ ...edit, picked: 1 });
  H.edits.mockResolvedValue([{ ...edit, picked: 1 }]);
  await act(async () => { expect(await result.current!.pick('e1', 1)).toBeNull(); });
  await act(async () => { late([edit]); });
  expect(result.current!.edits[0]!.picked).toBe(1);
  H.pick.mockRejectedValue(new HttpResponseError('x', 409, 'conflict', 'Those words were changed since.'));
  await act(async () => { expect(await result.current!.pick('e1', 0)).toBe('Those words were changed since.'); });
});
