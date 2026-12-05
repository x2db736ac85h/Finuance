import { describe, expect, it } from 'vitest';

import { SECTIONS as ADMINISTRATION } from '../admin/AdminPage';
import { SECTIONS as SETTINGS } from '../settings/sections';
import { NAV_NAMES } from './SectionNav';

describe('the side lists of Settings and Administration', () => {
  it('are sized by every name either list shows, and nothing else', () => {
    const shown = [
      ...SETTINGS.map((s) => s.label),
      ...ADMINISTRATION.map((s) => s.label),
      // each list ends with a link to the other page
      'Administration',
      'Settings',
    ];
    expect([...NAV_NAMES].sort()).toEqual([...new Set(shown)].sort());
  });
});
