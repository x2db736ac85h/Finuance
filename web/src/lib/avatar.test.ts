import { describe, expect, it } from 'vitest';

import { AVATAR_SIDE, cropSquare, initialsOf, squareAvatar } from './avatar';

describe('profile pictures', () => {
  it('takes the middle square and never scales up', () => {
    // landscape: the square is cut from the middle of the width
    expect(cropSquare(4000, 3000)).toEqual({ sx: 500, sy: 0, side: 3000, out: AVATAR_SIDE });
    // portrait: from the middle of the height
    expect(cropSquare(1080, 1920)).toEqual({ sx: 0, sy: 420, side: 1080, out: AVATAR_SIDE });
    // already square and small: sent at its own size
    expect(cropSquare(120, 120)).toEqual({ sx: 0, sy: 0, side: 120, out: 120 });
    expect(cropSquare(257, 256)).toEqual({ sx: 0, sy: 0, side: 256, out: 256 });
  });

  it('makes initials from a name', () => {
    expect(initialsOf('Alex')).toBe('A');
    expect(initialsOf('  alex   kowalska ')).toBe('AK');
    expect(initialsOf('Anna Maria Nowak')).toBe('AM');
    expect(initialsOf('')).toBe('?');
  });

  it('refuses a file that is too large before reading it', async () => {
    const big = new Blob([new Uint8Array(1)]);
    Object.defineProperty(big, 'size', { value: 16 * 1024 * 1024 });
    await expect(squareAvatar(big)).rejects.toThrow(/larger than 15 MB/);
  });
});
