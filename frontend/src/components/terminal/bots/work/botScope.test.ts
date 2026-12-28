import { describe, expect, it } from 'vitest';
import { bot } from './workFixtures';
import { botsAt, botsOnlyAt, foldersOf, isPicked, togglePlace } from './botScope';

const all = { workspaceId: null };
const michi = { workspaceId: 'michi' };
const front = { workspaceId: 'michi', path: 'frontend' };
const docs = { workspaceId: 'michi', path: 'docs' };
const notes = { workspaceId: 'notes' };

describe('togglePlace', () => {
  it('keeps no two places that overlap', () => {
    expect(togglePlace([front, notes], all)).toEqual([all]);
    expect(togglePlace([all], michi)).toEqual([michi]);
    expect(togglePlace([front, docs, notes], michi)).toEqual([notes, michi]);
    expect(togglePlace([michi, notes], front)).toEqual([notes, front]);
    expect(togglePlace([front], docs)).toEqual([front, docs]);
  });
  it('takes a pressed place away again', () => {
    expect(togglePlace([front, docs], front)).toEqual([docs]);
    expect(togglePlace([all], all)).toEqual([]);
  });
});

it('shows only the place itself as picked, and every project when there is none', () => {
  expect(isPicked([all], all)).toBe(true);
  expect(isPicked([all], michi)).toBe(false);
  expect(isPicked([michi], front)).toBe(false);
  expect(isPicked([], all)).toBe(true);
  expect(isPicked([], michi)).toBe(false);
  expect(isPicked([michi], all)).toBe(false);
});

it('lists a deeper folder the scope already names', () => {
  expect(foldersOf({ id: 'michi', name: 'michi', folders: ['frontend'] }, [{ workspaceId: 'michi', path: 'a/b' }, notes])).toEqual(['frontend', 'a/b']);
});

it('shows every Bot that is there, once', () => {
  const bots = [bot('w', 'Whole', 0, { scope: [michi] }), bot('f', 'Front', 1, { scope: [front] }), bot('d', 'Deep', 2, { scope: [{ workspaceId: 'michi', path: 'x/y' }] }), bot('e', 'All', 3, { scope: [all] })];
  const names = (list: typeof bots) => list.map((item) => item.name);
  expect(names(botsAt(bots, front))).toEqual(['Whole', 'Front']);
  expect(names(botsAt(bots, all))).toEqual(['All']);
  expect(names(botsOnlyAt(bots, 'michi', ['frontend']))).toEqual(['Deep']);
  expect(names(botsOnlyAt(bots, 'michi', []))).toEqual(['Whole', 'Front', 'Deep']);
});
