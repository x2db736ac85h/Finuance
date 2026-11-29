import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { Icon } from './Icon';
import { ALL_ICONS, APP_ICONS, ICONS, type IconName } from './icons';

/**
 * The icons the app started with (the single-file app's set, read from its source until that app was
 * retired in Phase 28). The list is frozen here: components name these icons, so none is renamed.
 */
const FIRST_ICONS = [
  'search',
  'file',
  'layers',
  'upload',
  'folder',
  'plus',
  'x',
  'filter',
  'up',
  'down',
  'columns',
  'download',
  'sun',
  'moon',
  'copy',
  'table',
  'sidebar',
  'cal',
  'tag',
  'pen',
  'shrink',
  'chev',
  'ai',
  'send',
  'stop',
  'plug',
  'cog',
  'lock',
  'expand',
  'dash',
  'type',
  'book',
  'chart',
  'left',
  'right',
  'chevup',
  'sliders',
  'eyeoff',
] as const;

describe('Icon', () => {
  it('keeps the first set of icons under their names', () => {
    expect(Object.keys(ICONS).sort()).toEqual([...FIRST_ICONS].sort());
  });

  it('adds new icons without renaming one of the first set', () => {
    for (const k of Object.keys(APP_ICONS)) expect(Object.keys(ICONS)).not.toContain(k);
  });

  it.each(Object.keys(ALL_ICONS) as IconName[])('%s renders its shapes', (name) => {
    const { container } = render(<Icon name={name} />);
    const svg = container.querySelector('span.ico > svg');
    expect(svg?.getAttribute('viewBox')).toBe('0 0 24 24');
    expect(svg?.children.length).toBe(ALL_ICONS[name].length);
  });
});
