import { describe, expect, it } from 'vitest';

import { pageNumbers } from './Pager';

describe('pageNumbers', () => {
  it('shows every page while there are few', () => {
    expect(pageNumbers(1, 1)).toEqual([1]);
    expect(pageNumbers(3, 7)).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });
  it('keeps the ends and the pages around the current one, with gaps between (0)', () => {
    expect(pageNumbers(1, 20)).toEqual([1, 2, 0, 19, 20]);
    expect(pageNumbers(10, 20)).toEqual([1, 2, 0, 9, 10, 11, 0, 19, 20]);
    expect(pageNumbers(20, 20)).toEqual([1, 2, 0, 19, 20]);
  });
  it('shows a single hidden page instead of a gap for it', () => {
    // 3 would be alone behind a gap: it is shown
    expect(pageNumbers(5, 20)).toEqual([1, 2, 3, 4, 5, 6, 0, 19, 20]);
    expect(pageNumbers(4, 8)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });
  it('never repeats a page and stays in range', () => {
    for (let pages = 1; pages <= 40; pages++) {
      for (let page = 1; page <= pages; page++) {
        const shown = pageNumbers(page, pages).filter((n) => n !== 0);
        expect(new Set(shown).size).toBe(shown.length);
        expect(shown).toContain(page);
        expect(shown.every((n) => n >= 1 && n <= pages)).toBe(true);
        expect([...shown].sort((a, b) => a - b)).toEqual(shown);
      }
    }
  });
});
