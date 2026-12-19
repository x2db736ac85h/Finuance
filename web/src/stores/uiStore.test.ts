import { beforeEach, describe, expect, it } from 'vitest';

import { collectUi, uiDefaults, useUi } from './uiStore';
import { collectViews, useViews } from './viewStore';

const ui = () => useUi.getState();

beforeEach(() => {
  useUi.setState(uiDefaults);
  useViews.getState().reset();
});

describe('the left pane (gone since Phase 28)', () => {
  it('reads an older document’s choice and drops it: nothing of the pane is kept or saved', () => {
    ui().hydrate({ sbOpen: true });
    expect(ui()).not.toHaveProperty('sidebarOpen');
    expect(collectUi(ui())).not.toHaveProperty('sbOpen');
  });
});

describe('interface size', () => {
  it('the slider replaces a fixed size from an older document with auto and a step', () => {
    ui().hydrate({ ui: 1.2 });
    expect(ui().uiStep).toBe(0);
    ui().setUiStep(-1);
    expect(ui().uiScalePref).toBe('auto');
    expect(ui().uiStep).toBe(-1);
  });
});

describe('hydrate', () => {
  it('applies stored values and keeps defaults for missing ones', () => {
    ui().hydrate({ theme: 'light', ui: 1.2, sbOpen: true, noViz: true, cfg: { payeeTop: 10 } });
    const s = ui();
    expect(s.themePref).toBe('light');
    expect(s.uiScalePref).toBe(1.2);
    expect(s.vizOpen).toBe(false);
    expect(s.cfg).toEqual({ ...uiDefaults.cfg, payeeTop: 10 });
    expect(s.ai).toEqual(uiDefaults.ai);
  });

  it('round-trips through collectUi', () => {
    ui().hydrate({ theme: 'dark', ui: 'auto', uiStep: 1, mode: 'ov', cardOrder: ['heat'], importFastPath: false });
    const doc = collectUi(ui());
    expect(doc).toMatchObject({
      theme: 'dark',
      ui: 'auto',
      uiStep: 1,
      cardOrder: ['heat'],
      importFastPath: false,
    });
    // table or overview is the address's since Phase 26: an older document's value is not kept
    expect(doc).not.toHaveProperty('mode');
    expect(doc).not.toHaveProperty('keysOpen');
    expect(doc).not.toHaveProperty('sbOpen');
  });

  it('keeps the folded section list of Settings and Administration (Phase 28)', () => {
    expect(collectUi(ui())).not.toHaveProperty('navFolded');
    ui().toggleNavFolded();
    expect(ui().navFolded).toBe(true);
    expect(collectUi(ui()).navFolded).toBe(true);
    ui().toggleNavFolded();
    expect(ui().navFolded).toBe(false);
    ui().hydrate({ navFolded: true });
    expect(ui().navFolded).toBe(true);
  });

  it('showViz shows a hidden pane (the charts button from the overview, legacy), toggleViz flips it', () => {
    ui().hydrate({ noViz: true });
    ui().showViz();
    expect(ui().vizOpen).toBe(true);
    ui().showViz();
    expect(ui().vizOpen).toBe(true);
    ui().toggleViz();
    expect(ui().vizOpen).toBe(false);
  });
});

describe('viewStore', () => {
  it('persists only the legacy view fields', () => {
    useViews.getState().patch('all', {
      search: 'kino',
      filters: { payee: { cond: 'x', excluded: [] } },
      selectedId: 't1',
      hidden: ['note'],
      period: 'l3m',
    });
    expect(collectViews(useViews.getState().views)).toEqual({
      all: { hidden: ['note'], widths: {}, statColumn: 'amount', sort: null, period: 'l3m', custom: null, side: null },
    });
  });

  it('hydrates stored fields and keeps the session-only ones', () => {
    useViews.getState().patch('all', { search: 'kino' });
    useViews.getState().hydrate({ views: { all: { period: 'ytd' }, a1: { hidden: ['x'] } } });
    const v = useViews.getState().views;
    expect(v['all']).toMatchObject({ search: 'kino', period: 'ytd' });
    expect(v['a1']).toMatchObject({ hidden: ['x'], search: '', period: 'all' });
  });
});
