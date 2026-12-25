import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BotsSnapshot } from 'michi-shared';
import { fixtureSnapshot, task } from '../../components/terminal/bots/work/workFixtures';
import * as hooks from './workHooks';
import { reloadWork, resetWorkStoreForTests } from './workStore';

const first = fixtureSnapshot();
const old = { ...task('old', 'travel', 'Last year', { outcome: 'done' }), state: 'done' as const, wait: null };
let server: Record<string, unknown>;
let asked: string[];

beforeEach(() => {
  resetWorkStoreForTests();
  asked = [];
  server = {
    '/bots/snapshot': first,
    '/bots/work/old': { tasks: [old], decisions: [] },
    '/bots/travel/routines': { routines: [{ jobId: 'j' }] },
  };
  vi.stubGlobal('fetch', async (url: string) => {
    const path = String(url).replace(/^.*?\/api/, '');
    asked.push(path);
    return new Response(JSON.stringify(server[path] ?? {}), { status: path in server ? 200 : 404 });
  });
});
afterEach(() => { resetWorkStoreForTests(); vi.unstubAllGlobals(); });

const show = async <T,>(use: () => T) => {
  const view = renderHook(() => { hooks.useWorkOpen(); return use(); });
  await act(async () => { await vi.waitFor(() => expect(asked.length).toBeGreaterThan(0)); });
  return view;
};
const reread = (snapshot: BotsSnapshot) => act(async () => { server['/bots/snapshot'] = snapshot; await reloadWork(); });
const rename = (id: string): BotsSnapshot => ({ ...first, tasks: first.tasks.map((row) => (row.id === id ? { ...row, title: `${row.title}!` } : row)) });

describe('work hooks', () => {
  it('give the same object back, without a render, until what they name changed', async () => {
    let renders = 0;
    const { result } = await show(() => {
      renders += 1;
      return { needs: hooks.useNeedsYou(), tree: hooks.useTaskTree('flights'), bot: hooks.useBot('travel') };
    });
    const before = result.current;
    expect(before.needs.map((row) => row.id)).toEqual(['d-flight', 'd-sitter', 'd-ring']);
    expect(before.tree.tasks.map((row) => row.id)).toEqual(['home', 'dates', 'flights', 'sitter', 'pickup', 'gifts']);
    expect(before.tree.decisions.map((row) => row.id)).toEqual(['d-flight', 'd-sitter']);

    // The snapshot has the tree: it is not read again on its own.
    expect(asked).toEqual(['/bots/snapshot']);

    const rendered = renders;
    await reread(rename('ring'));
    expect(renders).toBe(rendered);
    await reread(rename('gifts'));
    expect(result.current.tree).not.toBe(before.tree);
    expect(result.current.needs).toBe(before.needs);
    expect(result.current.bot).toBe(before.bot);
  });

  it('read a tree the snapshot does not carry, and turn to the snapshot once it does', async () => {
    const { result } = await show(() => ({ tree: hooks.useTaskTree('old') }));
    await vi.waitFor(() => expect(result.current.tree.status).toBe('ready'));
    expect(result.current.tree.tasks[0].title).toBe('Last year');
    await reread({ ...first, tasks: [...first.tasks, { ...old, outcome: null, state: 'working', title: 'Again' }] });
    expect(result.current.tree.tasks[0].title).toBe('Again');
    asked = [];
    await reread({ ...first, tasks: [...first.tasks, { ...old, outcome: null, state: 'working', title: 'Again' }] });
    expect(asked).toEqual(['/bots/snapshot']);
  });

  it('read a Bot’s routines', async () => {
    const { result } = await show(() => ({ routines: hooks.useBotRoutines('travel') }));
    await vi.waitFor(() => expect(result.current.routines.status).toBe('ready'));
  });
});
