import { describe, expect, it } from 'vitest';
import type { MemoryRecord } from 'michi-shared';
import { usageParts } from './delegationUsage';
import { topicParts } from './memoryLibrary';
import { largestParts, partInk } from './summaryParts';

const said = (parts: ReadonlyArray<{ label: string; count: number }>) => parts.map((part) => `${part.label} ${part.count}`);

it('keeps the largest parts, largest first, and what the rest hold together', () => {
  const part = (label: string, count: number) => ({ key: label, label, count });
  const { parts, other } = largestParts([part('b', 2), part('none', 0), part('c', 9), part('a', 2), part('d', 1)], 2);
  expect(said(parts)).toEqual(['c 9', 'a 2']);
  expect(other).toBe(3);
});

it('draws each part lighter than the one before, and none too light to see', () => {
  const inks = Array.from({ length: 12 }, (_, index) => partInk(index, 12));
  expect(inks.every((ink, index) => index === 0 || ink < inks[index - 1])).toBe(true);
  expect(Math.min(...inks)).toBeGreaterThanOrEqual(22);
});

describe('topicParts', () => {
  const memories = (topic: string | null, count: number) => Array.from({ length: count }, (_, index) => ({ id: `${topic}-${index}`, topic, createdAt: index }) as unknown as MemoryRecord);

  it('names the five largest topics, one name in any case once, and puts the rest and the topicless in Other', () => {
    const records = [...memories('Style', 4), ...memories('style', 3), ...memories('Tests', 6), ...memories('Git', 5), ...memories('Docs', 4), ...memories('Tone', 3), ...memories('Tools', 2), ...memories(null, 1), ...memories('Other', 1)];
    const parts = topicParts(records);
    expect(said(parts).map((line) => line.toLowerCase())).toEqual(['style 7', 'tests 6', 'git 5', 'docs 4', 'tone 3', 'other 4']);
    expect(parts.reduce((sum, part) => sum + part.count, 0)).toBe(records.length);
  });

  it('has no Other when every memory is in a named topic', () => {
    expect(said(topicParts(memories('Git', 2)))).toEqual(['Git 2']);
  });
});

describe('usageParts', () => {
  const routes = ['a', 'b', 'c', 'd', 'e', 'f'].map((taskClass, key) => ({ key, taskClass, label: taskClass.toUpperCase() }));

  it('sums 7 days per route, busiest first, with the rest and a removed route’s Runs in Other', () => {
    const usage = { days: 7, byTaskClass: { a: [1, 0, 1], b: [5], c: [4], d: [3], e: [3], f: [1], gone: [2] } } as never;
    const runs = usageParts(routes, usage)!;
    expect(runs.total).toBe(20);
    expect(said(runs.parts)).toEqual(['B 5', 'C 4', 'D 3', 'E 3', 'A 2', 'Other 3']);
  });

  it('is nothing without usage or without Runs', () => {
    expect(usageParts(routes, null)).toBeNull();
    expect(usageParts(routes, { days: 7, byTaskClass: { a: [0, 0] } } as never)).toBeNull();
  });
});
