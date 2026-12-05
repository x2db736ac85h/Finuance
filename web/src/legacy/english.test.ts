import { describe, expect, it } from 'vitest';

import { fmtSize, plural } from './english';

describe("the old backup wizard's English helpers", () => {
  it('counts and sizes in English', () => {
    expect(plural(1, 'file')).toBe('1 file');
    expect(plural(3, 'file')).toBe('3 files');
    expect(fmtSize(512)).toBe('512 B');
    expect(fmtSize(2048)).toBe('2.0 KB');
    expect(fmtSize(3 * 1048576)).toBe('3.0 MB');
  });
});
