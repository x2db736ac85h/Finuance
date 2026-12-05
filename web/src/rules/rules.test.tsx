import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { Schemas } from '../api/client';
import { chipsOf, cleared, withoutChip } from '../table/chips';
import { contextOf } from '../table/context';
import { ruleDraftOf } from '../table/Toolbar';
import { parsePrefs } from '../stores/prefs';
import { collectUi, uiDefaults, useUi } from '../stores/uiStore';
import { newView, useViews, viewOf } from '../stores/viewStore';
import { account, API, db, resetDb, server, txRow } from '../test/server';
import { renderApp, warmUpApp } from '../test/render';
import { matchOf, ruleSummary } from './RuleEditor';

const clientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');
beforeAll(async () => {
  server.listen({ onUnhandledFrame: 'error' });
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
    configurable: true,
    get(this: HTMLElement) {
      return this.classList.contains('grid-wrap') ? 600 : 0;
    },
  });
  await warmUpApp();
});
afterAll(() => {
  server.close();
  if (clientHeight) Object.defineProperty(HTMLElement.prototype, 'clientHeight', clientHeight);
});

const C1 = '00000000-0000-4000-8000-0000000000c1';
const C2 = '00000000-0000-4000-8000-0000000000c2';
const R1 = '00000000-0000-4000-8000-0000000000e1';
const R2 = '00000000-0000-4000-8000-0000000000e2';

let stats: Schemas['CategoryStat'][] = [];
let rules: Schemas['Rule'][] = [];
let calls: { method: string; path: string; body: unknown }[] = [];
let archived: Schemas['ArchivedCategory'][] = [];

const rule = (id: string, name: string, over: Partial<Schemas['Rule']> = {}): Schemas['Rule'] => ({
  id,
  name,
  enabled: true,
  position: 0,
  match: { filters: [{ column: 'payee', cond: 'kawiarnia' }] },
  setCategory: { id: C1, name: 'Kawa' },
  markTransfer: false,
  updatedAt: '2026-10-23T10:00:00Z',
  ...over,
});

const record = async (method: string, path: string, request: Request) => {
  const body: unknown = request.method === 'DELETE' ? null : await request.json().catch(() => null);
  calls.push({ method, path, body });
  return body;
};

beforeEach(() => {
  resetDb();
  useViews.getState().reset();
  useUi.setState(uiDefaults);
  calls = [];
  archived = [];
  stats = [
    { id: C1, name: 'Kawa', txCount: 12, manualCount: 2, ruleCount: 5, aliases: ['kawiarnie'] },
    { id: C2, name: 'Zakupy', txCount: 30, manualCount: 0, ruleCount: 0, aliases: [] },
  ];
  const makler = rule(R2, 'Makler', { position: 1, markTransfer: true });
  delete makler.setCategory;
  rules = [rule(R1, 'Kawiarnie'), makler];
  db.accounts = [account({ txCount: 3 })];
  db.transactions = [
    txRow(1, { payee: 'PRZELEW WLASNY', isTransfer: true }),
    txRow(2, { payee: 'KAWIARNIA ZIARNO' }),
    txRow(3, { payee: 'ZURAWIK' }),
  ];
  server.use(
    http.get(`${API}/categories/stats`, () => HttpResponse.json(stats)),
    http.get(`${API}/categories`, () =>
      HttpResponse.json(stats.map((s) => ({ id: s.id, name: s.name, txCount: s.txCount }))),
    ),
    http.post(`${API}/categories`, async ({ request }) => {
      const b = (await record('POST', '/categories', request)) as { name: string };
      return HttpResponse.json({ id: '00000000-0000-4000-8000-0000000000c3', name: b.name }, { status: 201 });
    }),
    http.patch(`${API}/categories/:id`, async ({ params, request }) => {
      const b = (await record('PATCH', `/categories/${String(params['id'])}`, request)) as { name: string };
      return HttpResponse.json({ id: String(params['id']), name: b.name });
    }),
    http.post(`${API}/categories/:id/merge`, async ({ params, request }) => {
      await record('POST', `/categories/${String(params['id'])}/merge`, request);
      return HttpResponse.json({ moved: 12 });
    }),
    http.delete(`${API}/categories/:id`, async ({ params, request }) => {
      await record('DELETE', `/categories/${String(params['id'])}`, request);
      archived = archived.filter((a) => a.id !== params['id']);
      return new HttpResponse(null, { status: 204 });
    }),
    http.get(`${API}/categories/archived`, () => HttpResponse.json(archived)),
    http.post(`${API}/categories/:id/archive`, async ({ params, request }) => {
      await record('POST', `/categories/${String(params['id'])}/archive`, request);
      const gone = stats.find((c) => c.id === params['id']);
      stats = stats.filter((c) => c.id !== params['id']);
      if (gone)
        archived = [
          {
            id: gone.id,
            name: gone.name,
            archivedAt: '2026-11-25T10:00:00Z',
            labels: gone.manualCount,
            rules: 1,
            bankNames: gone.aliases.length,
            hasBudget: true,
            goals: 0,
          },
        ];
      return new HttpResponse(null, { status: 204 });
    }),
    http.post(`${API}/categories/:id/unarchive`, async ({ params, request }) => {
      await record('POST', `/categories/${String(params['id'])}/unarchive`, request);
      const back = archived.find((a) => a.id === params['id']);
      if (back && stats.some((c) => c.name.toLowerCase() === back.name.toLowerCase()))
        return HttpResponse.json(
          {
            type: 'about:blank',
            title: 'Conflict',
            status: 409,
            code: 'conflict',
            detail: `a category called "${back.name}" is in use; rename or merge it first`,
          },
          { status: 409, headers: { 'Content-Type': 'application/problem+json' } },
        );
      archived = archived.filter((a) => a.id !== params['id']);
      if (back)
        stats = [...stats, { id: back.id, name: back.name, txCount: 12, manualCount: 2, ruleCount: 5, aliases: [] }];
      return HttpResponse.json({ id: String(params['id']), name: back?.name ?? '' });
    }),
    http.get(`${API}/rules`, () => HttpResponse.json(rules)),
    http.post(`${API}/rules/preview`, async ({ request }) => {
      await record('POST', '/rules/preview', request);
      return HttpResponse.json({ matched: 3, manual: 1, sample: [db.transactions[1]] });
    }),
    http.post(`${API}/rules/apply`, async ({ request }) => {
      await record('POST', '/rules/apply', request);
      return new HttpResponse(null, { status: 202 });
    }),
    http.put(`${API}/rules/order`, async ({ request }) => {
      const b = (await record('PUT', '/rules/order', request)) as { ids: string[] };
      rules = b.ids.map((id, i) => ({ ...(rules.find((r) => r.id === id) ?? rule(id, id)), position: i }));
      return HttpResponse.json(rules);
    }),
    http.post(`${API}/rules`, async ({ request }) => {
      const b = (await record('POST', '/rules', request)) as Schemas['RuleInput'];
      return HttpResponse.json(rule('00000000-0000-4000-8000-0000000000e3', b.name), { status: 201 });
    }),
    http.put(`${API}/rules/:id`, async ({ params, request }) => {
      const b = (await record('PUT', `/rules/${String(params['id'])}`, request)) as Schemas['RuleInput'];
      return HttpResponse.json(rule(String(params['id']), b.name, { enabled: b.enabled }));
    }),
    http.delete(`${API}/rules/:id`, async ({ params, request }) => {
      await record('DELETE', `/rules/${String(params['id'])}`, request);
      return new HttpResponse(null, { status: 204 });
    }),
  );
});

const lastCall = (method: string, path: string) => calls.filter((c) => c.method === method && c.path === path).at(-1);

describe('Settings → Categories', () => {
  it('lists the counts and creates, renames and merges categories', async () => {
    const user = userEvent.setup();
    renderApp('/settings/categories');
    const list = await screen.findByRole('list', { name: 'Categories' });
    expect(
      await within(list).findByText(/12 transactions · 2 set by hand · 5 by rules · also gets the bank's “kawiarnie”/),
    ).toBeTruthy();

    await user.type(screen.getByRole('textbox', { name: 'New category name' }), 'Media');
    await user.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => {
      expect(lastCall('POST', '/categories')?.body).toEqual({ name: 'Media' });
    });

    await user.click(screen.getByRole('button', { name: 'Rename Kawa' }));
    const rn = await screen.findByRole('dialog', { name: 'Rename category' });
    const input = within(rn).getByRole('textbox', { name: 'Category name' });
    await user.clear(input);
    await user.type(input, 'Kawiarnie');
    await user.click(within(rn).getByRole('button', { name: 'Rename' }));
    await waitFor(() => {
      expect(lastCall('PATCH', `/categories/${C1}`)?.body).toEqual({ name: 'Kawiarnie' });
    });

    await user.click(screen.getByRole('button', { name: 'Merge Kawa' }));
    const mg = await screen.findByRole('dialog', { name: 'Merge category' });
    expect(within(mg).getByRole<HTMLSelectElement>('combobox', { name: 'Merge into' }).value).toBe(C2);
    await user.click(within(mg).getByRole('button', { name: 'Merge' }));
    await waitFor(() => {
      expect(lastCall('POST', `/categories/${C1}/merge`)?.body).toEqual({ intoId: C2 });
    });
    // earlier toasts are still queued
    expect(
      await screen.findByText('Merged “Kawa” into “Zakupy” · 12 transactions moved', {}, { timeout: 5000 }),
    ).toBeTruthy();
  });

  it('lists merged categories and takes a merge back or deletes the merged one for good (Phase 28)', async () => {
    let merged: Schemas['MergedCategory'][] = [
      {
        id: C1,
        name: 'Kawa',
        mergedAt: '2026-11-28T10:00:00Z',
        into: { id: C2, name: 'Zakupy' },
        labels: 2,
        rules: 1,
        bankNames: 0,
        hasBudget: true,
        goals: 0,
      },
      {
        id: '00000000-0000-4000-8000-0000000000c9',
        name: 'Gry',
        mergedAt: '2026-11-20T10:00:00Z',
        into: { id: C2, name: 'Zakupy' },
        labels: 0,
        rules: 0,
        bankNames: 0,
        hasBudget: false,
        goals: 0,
      },
    ];
    const asked: string[] = [];
    server.use(
      http.get(`${API}/categories/merged`, () => HttpResponse.json(merged)),
      http.post(`${API}/categories/:id/unmerge`, ({ params }) => {
        asked.push(`unmerge ${String(params.id)}`);
        const c = merged.find((m) => m.id === params.id);
        merged = merged.filter((m) => m.id !== params.id);
        return HttpResponse.json({ id: params.id, name: c?.name ?? '' });
      }),
      http.delete(`${API}/categories/:id`, ({ params }) => {
        asked.push(`delete ${String(params.id)}`);
        merged = merged.filter((m) => m.id !== params.id);
        return new HttpResponse(null, { status: 204 });
      }),
    );
    const user = userEvent.setup();
    renderApp('/settings/categories');
    const list = await screen.findByRole('list', { name: 'Merged categories' });
    const items = await within(list).findAllByRole('listitem');
    // what went into what, when, and what the merge moved
    expect(items[0]?.textContent).toContain('Kawa → Zakupy');
    expect(items[0]?.textContent).toContain('with 2 labels set by hand, 1 rule, its budget');
    expect(items[1]?.textContent).toContain('Gry → Zakupy');
    expect(items[1]?.textContent).toContain('with the bank’s own rows');
    // taken back
    await user.click(within(list).getByRole('button', { name: 'Unmerge Kawa from Zakupy' }));
    await waitFor(() => {
      expect(asked).toEqual([`unmerge ${C1}`]);
    });
    expect(await screen.findByText('Category “Kawa” is back', {}, { timeout: 5000 })).toBeTruthy();
    await waitFor(() => {
      expect(within(screen.getByRole('list', { name: 'Merged categories' })).getAllByRole('listitem')).toHaveLength(1);
    });
    // the other one deleted for good, after a question that says what that means here
    await user.click(screen.getByRole('button', { name: 'Delete Gry for good' }));
    const del = await screen.findByRole('dialog', { name: 'Delete category' });
    expect(del.textContent).toContain("can't be unmerged");
    await user.click(within(del).getByRole('button', { name: 'Delete category' }));
    await waitFor(() => {
      expect(asked.at(-1)).toBe('delete 00000000-0000-4000-8000-0000000000c9');
    });
    // nothing merged any more: no list
    await waitFor(() => {
      expect(screen.queryByRole('list', { name: 'Merged categories' })).toBeNull();
    });
  });

  it('archives a category instead of deleting it; the archived list unarchives or deletes for good (U7)', async () => {
    const user = userEvent.setup();
    renderApp('/settings/categories');
    const list = await screen.findByRole('list', { name: 'Categories' });
    await within(list).findByText('Kawa');
    // nothing archived: no list, and no way to delete a category in use
    expect(screen.queryByRole('list', { name: 'Archived categories' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Delete / })).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Archive Kawa' }));
    const dlg = await screen.findByRole('dialog', { name: 'Archive category' });
    expect(dlg.textContent).toContain('12 transactions become uncategorised');
    expect(dlg.textContent).toContain('you can unarchive it');
    await user.click(within(dlg).getByRole('button', { name: 'Archive category' }));
    await waitFor(() => {
      expect(lastCall('POST', `/categories/${C1}/archive`)).toBeTruthy();
    });
    const gone = await screen.findByRole('list', { name: 'Archived categories' });
    expect(
      await within(gone).findByText(/Unarchiving restores 2 labels set by hand, 1 rule, 1 bank name, its budget/),
    ).toBeTruthy();
    await waitFor(() => {
      expect(within(screen.getByRole('list', { name: 'Categories' })).queryByText('Kawa')).toBeNull();
    });

    await user.click(within(gone).getByRole('button', { name: 'Unarchive Kawa' }));
    await waitFor(() => {
      expect(lastCall('POST', `/categories/${C1}/unarchive`)).toBeTruthy();
    });
    expect(await screen.findByText('Category “Kawa” is back', {}, { timeout: 5000 })).toBeTruthy();
    await waitFor(() => {
      expect(screen.queryByRole('list', { name: 'Archived categories' })).toBeNull();
    });
    expect(within(screen.getByRole('list', { name: 'Categories' })).getByText('Kawa')).toBeTruthy();

    // archived again, then gone for good
    await user.click(screen.getByRole('button', { name: 'Archive Kawa' }));
    await user.click(
      within(await screen.findByRole('dialog', { name: 'Archive category' })).getByRole('button', {
        name: 'Archive category',
      }),
    );
    await user.click(await screen.findByRole('button', { name: 'Delete Kawa for good' }));
    const del = await screen.findByRole('dialog', { name: 'Delete category' });
    expect(del.textContent).toContain("can't be unarchived");
    await user.click(within(del).getByRole('button', { name: 'Delete category' }));
    await waitFor(() => {
      expect(lastCall('DELETE', `/categories/${C1}`)).toBeTruthy();
    });
    await waitFor(() => {
      expect(screen.queryByRole('list', { name: 'Archived categories' })).toBeNull();
    });
  });

  it('says why an archived category can not come back while its name is in use', async () => {
    archived = [
      {
        id: '00000000-0000-4000-8000-0000000000c9',
        name: 'Zakupy',
        archivedAt: '2026-11-20T10:00:00Z',
        labels: 0,
        rules: 0,
        bankNames: 0,
        hasBudget: false,
        goals: 0,
      },
    ];
    const user = userEvent.setup();
    renderApp('/settings/categories');
    const gone = await screen.findByRole('list', { name: 'Archived categories' });
    expect(await within(gone).findByText(/Nothing was attached to it/)).toBeTruthy();
    await user.click(within(gone).getByRole('button', { name: 'Unarchive Zakupy' }));
    expect(await screen.findByText(/is in use; rename or merge it first/)).toBeTruthy();
    expect(within(gone).getByText('Zakupy')).toBeTruthy();
  });
});

describe('Settings → Rules', () => {
  it('lists the rules in order and reorders, disables, applies and deletes them', async () => {
    const user = userEvent.setup();
    renderApp('/settings/rules');
    const list = await screen.findByRole('list', { name: 'Rules' });
    expect(await within(list).findByText('Payee kawiarnia → Kawa')).toBeTruthy();
    expect(within(list).getByText('Payee kawiarnia → transfer')).toBeTruthy();
    expect(within(list).getByRole<HTMLButtonElement>('button', { name: 'Move Kawiarnie up' }).disabled).toBe(true);

    await user.click(within(list).getByRole('button', { name: 'Move Makler up' }));
    await waitFor(() => {
      expect(lastCall('PUT', '/rules/order')?.body).toEqual({ ids: [R2, R1] });
    });

    await user.click(within(list).getByRole('checkbox', { name: 'Enable Kawiarnie' }));
    await waitFor(() => {
      expect(lastCall('PUT', `/rules/${R1}`)?.body).toEqual({
        name: 'Kawiarnie',
        enabled: false,
        match: { filters: [{ column: 'payee', cond: 'kawiarnia' }] },
        setCategoryId: C1,
        markTransfer: false,
      });
    });

    await user.click(screen.getByRole('button', { name: 'Apply rules now' }));
    expect(await screen.findByText('Applying rules…')).toBeTruthy();

    await user.click(within(list).getByRole('button', { name: 'Delete Makler' }));
    const del = await screen.findByRole('dialog', { name: 'Delete rule' });
    await user.click(within(del).getByRole('button', { name: 'Delete rule' }));
    await waitFor(() => {
      expect(lastCall('DELETE', `/rules/${R2}`)).toBeTruthy();
    });
  });

  it('creates a rule with a live preview, and needs a match and an action first', async () => {
    const user = userEvent.setup();
    renderApp('/settings/rules');
    await user.click(await screen.findByRole('button', { name: 'New rule' }));
    const dlg = await screen.findByRole('dialog', { name: 'New rule' });
    const create = within(dlg).getByRole<HTMLButtonElement>('button', { name: 'Create rule' });
    expect(create.disabled).toBe(true);
    expect(within(dlg).getByText('Add a search or a condition to see what the rule matches.')).toBeTruthy();

    await user.type(within(dlg).getByRole('textbox', { name: 'Rule name' }), 'Kawiarnie');
    await user.type(within(dlg).getByRole('textbox', { name: 'Condition 1' }), 'kawiarnia');
    expect(await within(dlg).findByText('3 transactions', {}, { timeout: 2000 })).toBeTruthy();
    expect(lastCall('POST', '/rules/preview')?.body).toEqual({
      match: { filters: [{ column: 'payee', cond: 'kawiarnia' }] },
    });
    expect(create.disabled).toBe(true); // no action yet

    await user.selectOptions(within(dlg).getByRole('combobox', { name: 'Category to set' }), C1);
    expect(within(dlg).getByText(/1 with a category set by hand stays as it is/)).toBeTruthy();
    await user.click(create);
    await waitFor(() => {
      expect(lastCall('POST', '/rules')?.body).toEqual({
        name: 'Kawiarnie',
        enabled: true,
        match: { filters: [{ column: 'payee', cond: 'kawiarnia' }] },
        setCategoryId: C1,
        markTransfer: false,
      });
    });
    expect(await screen.findByText('Rule “Kawiarnie” created · applying…')).toBeTruthy();
  });
});

describe('the table', () => {
  it('turns the view filters into a rule', async () => {
    const user = userEvent.setup();
    renderApp('/transactions/all');
    await screen.findByText('ZURAWIK');
    expect(screen.queryByRole('button', { name: 'Save filters as rule…' })).toBeNull();
    act(() => {
      useViews.getState().patch('all', { filters: { payee: { cond: 'kawiarnia', excluded: [] } }, search: 'tapka' });
    });
    await user.click(await screen.findByRole('button', { name: 'Save filters as rule…' }));
    const dlg = await screen.findByRole('dialog', { name: 'New rule from filters' });
    expect(within(dlg).getByRole<HTMLInputElement>('textbox', { name: 'Rule name' }).value).toBe('Payee kawiarnia');
    expect(within(dlg).getByRole<HTMLInputElement>('textbox', { name: 'Search all columns' }).value).toBe('tapka');
    expect(within(dlg).getByRole<HTMLInputElement>('textbox', { name: 'Condition 1' }).value).toBe('kawiarnia');
  });

  it('suggests a rule after manual categorisations; Dismiss and a created rule hide it for good', async () => {
    const suggestion = (payeeGroup: string, cat: { id: string; name: string }): Schemas['RuleSuggestion'] => ({
      payeeGroup,
      category: cat,
      manualCount: 3,
      txCount: 9,
      match: { filters: [{ column: 'payee', cond: payeeGroup }] },
    });
    db.ruleSuggestions = [
      suggestion('ZURAWIK', { id: C2, name: 'Zakupy' }),
      suggestion('KAWIARNIA ZIARNO', { id: C1, name: 'Kawa' }),
    ];
    const user = userEvent.setup();
    renderApp('/transactions/all');
    let card = await screen.findByRole('region', { name: 'Rule suggestion' });
    expect(card.textContent).toBe(
      'You put 3 transactions in a category by hand: ZURAWIK → Zakupy. A rule can do it for all 9 transactions and future imports.Create rule…',
    );
    await user.click(within(card).getByRole('button', { name: 'Dismiss this suggestion' }));
    expect(useUi.getState().ruleHints).toEqual([`${C2}:ZURAWIK`]);
    card = await screen.findByRole('region', { name: 'Rule suggestion' });
    expect(card.textContent).toContain('KAWIARNIA ZIARNO → Kawa');

    await user.click(within(card).getByRole('button', { name: 'Create rule…' }));
    const dlg = await screen.findByRole('dialog', { name: 'New rule' });
    expect(within(dlg).getByRole<HTMLInputElement>('textbox', { name: 'Rule name' }).value).toBe('KAWIARNIA ZIARNO');
    expect(within(dlg).getByRole<HTMLSelectElement>('combobox', { name: 'Column of condition 1' }).value).toBe('payee');
    expect(within(dlg).getByRole<HTMLInputElement>('textbox', { name: 'Condition 1' }).value).toBe('KAWIARNIA ZIARNO');
    expect(within(dlg).getByRole<HTMLSelectElement>('combobox', { name: 'Category to set' }).value).toBe(C1);
    await user.click(await within(dlg).findByRole('button', { name: 'Create rule' }));
    await waitFor(() => {
      expect(lastCall('POST', '/rules')?.body).toEqual({
        name: 'KAWIARNIA ZIARNO',
        enabled: true,
        match: { filters: [{ column: 'payee', cond: 'KAWIARNIA ZIARNO' }] },
        setCategoryId: C1,
        markTransfer: false,
      });
    });
    expect(useUi.getState().ruleHints).toEqual([`${C2}:ZURAWIK`, `${C1}:KAWIARNIA ZIARNO`]);
    await waitFor(() => {
      expect(screen.queryByRole('region', { name: 'Rule suggestion' })).toBeNull();
    });
  });

  it('a suggestion never shows over the overview while the page changes (Phase 26, U2)', async () => {
    db.ruleSuggestions = [
      {
        payeeGroup: 'ZURAWIK',
        category: { id: C2, name: 'Zakupy' },
        manualCount: 3,
        txCount: 9,
        match: { filters: [{ column: 'payee', cond: 'ZURAWIK' }] },
      },
    ];
    const user = userEvent.setup();
    const { router } = renderApp('/transactions/all');
    await screen.findByRole('region', { name: 'Rule suggestion' });
    // every change of the document on the way: the shell is never the overview's while the card is there
    const app = document.getElementById('app') as HTMLElement;
    let together = 0;
    const seen = new MutationObserver(() => {
      if (app.classList.contains('mode-ov') && screen.queryByRole('region', { name: 'Rule suggestion' })) together++;
    });
    seen.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] });
    await user.click(screen.getByRole('button', { name: 'Personal finance overview (O)' }));
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/overview/all');
      expect(app.classList.contains('mode-ov')).toBe(true);
    });
    seen.disconnect();
    expect(together).toBe(0);
    expect(screen.queryByRole('region', { name: 'Rule suggestion' })).toBeNull();
  });

  it('a cancelled suggestion comes back; dismissed ones survive in the preferences', async () => {
    db.ruleSuggestions = [
      {
        payeeGroup: 'ZURAWIK',
        category: { id: C2, name: 'Zakupy' },
        manualCount: 4,
        txCount: 4,
        match: { filters: [{ column: 'payee', cond: 'ZURAWIK' }] },
      },
    ];
    const user = userEvent.setup();
    renderApp('/transactions/all');
    const card = await screen.findByRole('region', { name: 'Rule suggestion' });
    await user.click(within(card).getByRole('button', { name: 'Create rule…' }));
    await user.click(
      within(await screen.findByRole('dialog', { name: 'New rule' })).getByRole('button', { name: 'Cancel' }),
    );
    expect(await screen.findByRole('region', { name: 'Rule suggestion' })).toBeTruthy();
    expect(useUi.getState().ruleHints).toEqual([]);
    expect(parsePrefs({ ruleHints: ['a', 1, 'b'] }).ruleHints).toBeUndefined();
    expect(parsePrefs({ ruleHints: Array.from({ length: 250 }, (_, i) => String(i)) }).ruleHints).toHaveLength(200);
    expect(collectUi(useUi.getState()).ruleHints).toEqual([]);
  });

  it('marks transfers and hides them from the Columns menu, with a chip to show them again', async () => {
    const user = userEvent.setup();
    renderApp('/transactions/all');
    expect((await screen.findAllByText('Transfer')).length).toBeGreaterThan(0);
    expect(db.queries.at(-1)?.context.includeTransfers).toBe(true);
    await user.click(screen.getByRole('button', { name: 'Columns' }));
    await user.click(screen.getByRole('checkbox', { name: 'Show transfers between my accounts' }));
    await waitFor(() => {
      expect(db.queries.at(-1)?.context.includeTransfers).toBe(false);
    });
    await user.keyboard('{Escape}');
    await user.click(await screen.findByRole('button', { name: 'Remove transfers hidden' }));
    await waitFor(() => {
      expect(db.queries.at(-1)?.context.includeTransfers).toBe(true);
    });
  });

  it('Shift+↓ selects a range, and the quick bar sets its category or transfer state', async () => {
    const user = userEvent.setup();
    renderApp('/transactions/all');
    await user.click(await screen.findByText('PRZELEW WLASNY'));
    await user.keyboard('{Shift>}{ArrowDown}{ArrowDown}{/Shift}');
    const bar = within(await screen.findByRole('toolbar', { name: 'Selected transactions' }));
    expect(bar.getByText('3')).toBeTruthy();
    await user.keyboard('{Shift>}{ArrowUp}{/Shift}');
    await waitFor(() => {
      expect(bar.getByText('2')).toBeTruthy();
    });
    await user.click(bar.getByRole('button', { name: 'Category…' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Kawa' }));
    await waitFor(() => {
      expect(db.bulks.at(-1)).toEqual({ ids: [db.transactions[0]?.id, db.transactions[1]?.id], category: { id: C1 } });
    });
    expect(await screen.findByText('2 transactions set to “Kawa”', {}, { timeout: 3000 })).toBeTruthy();

    await user.click(screen.getByText('ZURAWIK'));
    await user.keyboard('{Shift>}{ArrowUp}{/Shift}');
    const bar2 = within(await screen.findByRole('toolbar', { name: 'Selected transactions' }));
    await user.click(bar2.getByRole('button', { name: 'Transfer…' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Mark as transfer' }));
    await waitFor(() => {
      expect(db.bulks.at(-1)).toEqual({ ids: [db.transactions[1]?.id, db.transactions[2]?.id], transfer: 'yes' });
    });
  });

  it('shows the pair in the inspector and unpairs it', async () => {
    const user = userEvent.setup();
    const t = db.transactions[0];
    if (!t) throw new Error('no row');
    const detail = (over: Partial<Schemas['TransactionDetail']> = {}): Schemas['TransactionDetail'] => ({
      ...t,
      origin: 'import',
      raw: [],
      sources: [],
      createdAt: '2026-10-01T10:00:00Z',
      updatedAt: '2026-10-01T10:00:00Z',
      transferSource: 'pair',
      transferPeer: {
        id: '00000000-0000-4000-8000-0000000000d9',
        accountName: 'Oszczędności',
        bookedOn: '2025-01-06',
        amount: { amountMinor: 1001, currency: 'PLN' },
      },
      ...over,
    });
    server.use(
      http.get(`${API}/transactions/:id`, () => HttpResponse.json(detail())),
      http.patch(`${API}/transactions/:id`, async ({ request }) => {
        await record('PATCH', '/transactions', request);
        const unpaired = detail({ isTransfer: false, transferSource: 'manual' });
        delete unpaired.transferPeer;
        return HttpResponse.json(unpaired);
      }),
    );
    renderApp('/transactions/all');
    await user.click(await screen.findByText('PRZELEW WLASNY'));
    const xfer = within(await screen.findByRole('group', { name: 'Transfer' }));
    expect(xfer.getByText(/Transfer · paired with Oszczędności, 06\.01\.2025/)).toBeTruthy();
    await user.click(xfer.getByRole('button', { name: 'Not a transfer' }));
    await waitFor(() => {
      expect(lastCall('PATCH', '/transactions')?.body).toEqual({ transfer: 'no' });
    });
    expect(await xfer.findByText('Not a transfer · decided by you')).toBeTruthy();
    expect(xfer.getByRole('button', { name: 'Automatic' })).toBeTruthy();
  });
});

describe('helpers', () => {
  it('contextOf includes transfers unless the view hides them', () => {
    expect(contextOf('all', newView()).includeTransfers).toBe(true);
    expect(contextOf('all', { ...newView(), hideTransfers: true }).includeTransfers).toBe(false);
  });

  it('the hidden-transfers chip, its removal and Clear all', () => {
    const v = { ...newView(), hideTransfers: true };
    expect(chipsOf('all', v, undefined).map((c) => c.value)).toEqual(['transfers hidden']);
    expect(withoutChip('all', v, 'transfers')).toEqual({ hideTransfers: false });
    expect(cleared('all').hideTransfers).toBe(false);
    expect(viewOf(useViews.getState().views, 'x').hideTransfers).toBe(false);
  });

  it('ruleDraftOf takes the search and filters, nothing else', () => {
    expect(ruleDraftOf({ search: ' ', filters: {} })).toBeNull();
    expect(ruleDraftOf({ search: '', filters: { amount: { cond: '', excluded: ['-1,00'] } } })).toMatchObject({
      name: '',
      filters: [{ column: 'amount', cond: '', excluded: ['-1,00'] }],
    });
    expect(ruleDraftOf({ search: 'tapka', filters: {} })?.name).toBe('tapka');
  });

  it('matchOf drops empty conditions; ruleSummary reads like the list', () => {
    expect(
      matchOf({
        search: '  ',
        filters: [
          { column: 'payee', cond: ' zurawik ', excluded: [] },
          { column: 'amount', cond: '', excluded: [] },
        ],
      }),
    ).toEqual({ filters: [{ column: 'payee', cond: 'zurawik' }] });
    expect(
      ruleSummary({
        match: { search: 'tapka', filters: [{ column: 'category', excluded: ['A', 'B'] }] },
        setCategory: { id: C1, name: 'Kawa' },
        markTransfer: true,
      }),
    ).toBe('search “tapka” · Category −2 values → Kawa, transfer');
  });
});
