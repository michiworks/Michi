import { describe, expect, it } from 'vitest';
import { describeTextAnchor, resolveTextAnchor } from './noteAnchors';

const DOC = 'Workflows plan. Eleven phases, about 52–64 days. The review step is still hard to see after a pick. Ship it in March.';
const passage = 'The review step is still hard to see';

function anchorOf(text: string, quote: string) {
  const start = text.indexOf(quote);
  return describeTextAnchor(text, start, start + quote.length)!;
}

describe('pinned note passages', () => {
  it('describes a selection trimmed of its whitespace, with context and where it was', () => {
    const start = DOC.indexOf(passage);
    expect(describeTextAnchor(DOC, start - 1, start + passage.length + 1)).toEqual({
      kind: 'text', exact: passage, start,
      prefix: DOC.slice(start - 32, start), suffix: DOC.slice(start + passage.length, start + passage.length + 32),
    });
    expect(describeTextAnchor(DOC, 5, 5)).toBeNull();
    expect(describeTextAnchor('a   b', 1, 4)).toBeNull();
  });

  it('finds the passage where it was, and after text is added before it', () => {
    const anchor = anchorOf(DOC, passage);
    expect(resolveTextAnchor(DOC, anchor)).toEqual({ start: anchor.start, end: anchor.start! + passage.length, fit: 'pinned' });
    const edited = `A new opening paragraph someone added. ${DOC}`;
    const fit = resolveTextAnchor(edited, anchor)!;
    expect(edited.slice(fit.start, fit.end)).toBe(passage);
    expect(fit.fit).toBe('pinned');
  });

  it('follows a passage moved elsewhere in the file', () => {
    const anchor = anchorOf(DOC, passage);
    const moved = `Ship it in March. ${passage} after a pick. Workflows plan.`;
    const fit = resolveTextAnchor(moved, anchor)!;
    expect(moved.slice(fit.start, fit.end)).toBe(passage);
  });

  it('tells repeats apart by their context, and then by where the passage was', () => {
    const text = 'Plan: Confirm the dates. Review: Confirm the owner. Ship: Confirm the dates.';
    const last = text.lastIndexOf('Confirm the dates');
    const anchor = describeTextAnchor(text, last, last + 'Confirm the dates'.length)!;
    const shifted = `Intro. ${text}`;
    const fit = resolveTextAnchor(shifted, anchor)!;
    expect(fit).toEqual({ start: shifted.lastIndexOf('Confirm the dates'), end: shifted.lastIndexOf('Confirm the dates') + 17, fit: 'pinned' });

    const second = text.indexOf('Confirm the', 30);
    const word = describeTextAnchor(text, second, second + 'Confirm'.length)!;
    const reworded = text.replace(/Plan: |Review: |Ship: /g, '').replace('owner', 'lead');
    expect(resolveTextAnchor(`More. ${reworded}`, word)).toBeNull();
  });

  it('pins a lightly edited passage as changed, and gives up on a rewritten one', () => {
    const anchor = anchorOf(DOC, passage);
    const edited = DOC.replace('is still hard to see', 'is still hard to spot');
    const fit = resolveTextAnchor(edited, anchor)!;
    expect(fit.fit).toBe('changed');
    expect(edited.slice(fit.start, fit.end)).toContain('The review step is still hard to');
    expect(resolveTextAnchor(DOC.replace(passage, 'Picking now opens the next step at once'), anchor)).toBeNull();
  });

  it('finds a short passage only exactly', () => {
    const anchor = anchorOf(DOC, 'March');
    expect(resolveTextAnchor(DOC.replace('March', 'Merch'), anchor)).toBeNull();
    const fit = resolveTextAnchor(`x ${DOC}`, anchor)!;
    expect(fit.fit).toBe('pinned');
  });
});
