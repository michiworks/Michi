import { tileColumns, tileStyle } from './cardTiles';

describe('tileColumns', () => {
  it('takes every column that fits when the rows come out even', () => {
    expect(tileColumns(4, 4)).toBe(4);
    expect(tileColumns(8, 4)).toBe(4);
    expect(tileColumns(3, 3)).toBe(3);
  });

  it('evens the rows out instead of leaving a short last one', () => {
    expect(tileColumns(6, 4)).toBe(3);
    expect(tileColumns(4, 3)).toBe(2);
    expect(tileColumns(5, 4)).toBe(3);
    expect(tileColumns(9, 4)).toBe(3);
    expect(tileColumns(7, 4)).toBe(4);
  });

  it('never takes more columns than items', () => {
    expect(tileColumns(2, 4)).toBe(2);
    expect(tileColumns(3, 4)).toBe(3);
    expect(tileColumns(1, 3)).toBe(1);
  });
});

describe('tileStyle', () => {
  it('gives the counts where two, three and four fit', () => {
    expect(tileStyle(5)).toEqual({ '--cb-at2': '2', '--cb-at3': '3', '--cb-at4': '3' });
  });
});
