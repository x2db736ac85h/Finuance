import { describe, expect, it } from 'vitest';

import { panelWidth } from './ChatPanel';

describe('the assistant panel’s width while dragging (Phase 28)', () => {
  it('stops at half the room beside it', () => {
    expect(panelWidth(900, 1200, 1)).toBe(600);
    expect(panelWidth(5000, 1001, 1)).toBe(501);
  });
  it('keeps what was asked for in between', () => {
    expect(panelWidth(420.4, 1200, 1)).toBe(420);
  });
  it('never goes under its minimum, which grows with the interface size', () => {
    expect(panelWidth(10, 1200, 1)).toBe(300);
    expect(panelWidth(10, 1200, 1.25)).toBe(375);
  });
});
