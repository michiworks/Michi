import { tileColumns } from './cardTiles';

describe('tileColumns', () => {
  it('takes every column that fits while the items fill the last row past one', () => {
    expect(tileColumns(4, 4)).toBe(4);
    expect(tileColumns(6, 4)).toBe(4);
    expect(tileColumns(3, 3)).toBe(3);
    expect(tileColumns(2, 4)).toBe(4);
  });

  it('takes one column fewer where the last row would hold a single item', () => {
    expect(tileColumns(4, 3)).toBe(2);
    expect(tileColumns(5, 4)).toBe(3);
    expect(tileColumns(9, 4)).toBe(3);
  });

  it('never goes under two columns to do so', () => {
    expect(tileColumns(3, 2)).toBe(2);
    expect(tileColumns(5, 2)).toBe(2);
  });
});
