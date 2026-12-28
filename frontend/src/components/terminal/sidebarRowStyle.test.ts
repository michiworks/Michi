import { describe, it, expect } from 'vitest';
import { caretKebabClearance, conversationRowBlock, rowPadding, sidebarRowGeom, spinePadding } from './sidebarRowStyle';

const geom = sidebarRowGeom();

describe('caretKebabClearance', () => {
  it('never goes negative', () => {
    expect(caretKebabClearance(geom)).toBeGreaterThanOrEqual(0);
  });
});

describe('sidebarRowGeom', () => {
  it('starts every label on one spine, on the desktop and in the phone drawer: the row’s fill 4px in, its text at 12, a branch 14 further per level', () => {
    // Where a bleeding row's box starts and ends, from the sidebar's edges.
    expect([geom.inset - geom.bleedLeft, geom.inset - geom.bleedRight]).toEqual([4, 10]);
    expect(rowPadding(geom)).toEqual({ paddingLeft: '8px', paddingRight: '10px' });
    expect(rowPadding(geom, geom.branchStep).paddingLeft).toBe('22px');
    expect(rowPadding(geom, 2 * geom.branchStep).paddingLeft).toBe('36px');
    // A plain element in the list's inset lands on the same spine.
    expect(geom.inset + parseFloat(spinePadding(geom, geom.titleX))).toBe(12);
    // The area sidebars' nested pages keep their own step.
    expect([geom.indentStep, geom.rightGap]).toEqual([12, 20]);
  });
});

describe('conversationRowBlock', () => {
  it('takes the Sidebar\'s --sb-conv-*, and without them (the phone drawer) every row\'s padding and margin', () => {
    expect(conversationRowBlock()).toEqual({
      paddingTop: 'var(--sb-conv-py, var(--sb-row-py, 4px))',
      paddingBottom: 'var(--sb-conv-pb, calc(var(--sb-row-py, 4px) + 1px))',
      marginBlock: 'var(--sb-conv-my, 1px)',
    });
    // A row without sidebar.css's margin (a claimed Scheduled job) gets none here either.
    expect(conversationRowBlock(false).marginBlock).toBeUndefined();
  });
});
