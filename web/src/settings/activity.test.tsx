import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { Schemas } from '../api/client';
import type { ActivityAction, ActivityEvent } from '../api/hooks/activity';
import { renderApp, warmUpApp } from '../test/render';
import { account, API, db, problem, resetDb, server, txRow } from '../test/server';
import { useViews, viewOf } from '../stores/viewStore';
import { describeActivity } from './Activity';

beforeAll(async () => {
  server.listen({ onUnhandledFrame: 'error' });
  await warmUpApp();
});
beforeEach(() => {
  resetDb();
});
afterEach(() => {
  server.resetHandlers();
});
afterAll(() => {
  server.close();
});

const ev = (id: number, action: ActivityAction, extra: Partial<ActivityEvent> = {}): ActivityEvent => ({
  id,
  at: '2026-10-26T08:00:00Z',
  action,
  ...extra,
});

describe('activity', () => {
  it("lists the assistant's changes as one block per question, with undo, reapply and the rows it changed (Phase 28)", async () => {
    db.accounts = [account({ txCount: 2 })];
    db.transactions = [txRow(1, { ai: true }), txRow(2)];
    server.use(http.get(`${API}/categories`, () => HttpResponse.json([])));
    const CHAT = '00000000-0000-4000-8000-0000000000f1';
    const GONE = '00000000-0000-4000-8000-0000000000f2';
    const change = (n: number, over: Partial<Schemas['AIChange']>): Schemas['AIChange'] => ({
      id: `00000000-0000-4000-8000-0000000000e${String(n)}`,
      chatId: CHAT,
      proposalKey: `00000000000000e${String(n)}`,
      action: 'add_expense',
      auto: false,
      appliedAt: `2026-11-06T11:0${String(n)}:00Z`,
      items: 1,
      messageId: 7,
      summary: `Added Shop ${String(n)}`,
      ...over,
    });
    db.aiChanges = [
      // one question: three added transactions and a category, one of them undone already
      change(1, {}),
      change(2, { auto: true }),
      change(3, { revertedAt: '2026-11-06T12:00:00Z' }),
      change(4, { action: 'set_category', summary: 'Category Rachunki · 14 transactions', items: 14 }),
      // an older question in a chat that is gone, recorded before summaries were
      change(5, { chatId: GONE, messageId: 3, action: 'create_rule', appliedAt: '2026-11-01T09:00:00Z', summary: '' }),
    ];
    db.aiChats = { [CHAT]: 'Shops of the week' };
    const user = userEvent.setup();
    const { router } = renderApp('/settings/activity');
    const list = await screen.findByRole('list', { name: 'Assistant changes' });
    const blocks = within(list).getAllByRole('listitem');
    // two blocks, not five lines; each says what it changed in counts
    expect(blocks).toHaveLength(2);
    const [recent, old] = blocks as [HTMLElement, HTMLElement];
    expect(recent.textContent).toContain('3 added transactions, 1 category change');
    expect(recent.textContent).toContain('1 undone');
    expect(old.textContent).toContain('1 rule');
    // the chat is linked while it exists; a block whose chat is gone says so and stays
    expect(within(recent).getByRole('button', { name: 'chat' }).title).toBe('Open the chat “Shops of the week”');
    expect(within(old).getByText('(removed)')).toBeTruthy();
    expect(within(old).queryByRole('button', { name: 'chat' })).toBeNull();
    expect(within(old).getByRole('button', { name: 'Undo all' })).toBeTruthy();

    // opened, a block lists its changes, each with its own button
    await user.click(within(recent).getByRole('button', { name: /3 added transactions/ }));
    const rows = within(recent).getAllByRole('listitem');
    expect(rows).toHaveLength(4);
    expect(within(recent).getByText('Category Rachunki · 14 transactions')).toBeTruthy();
    expect(within(recent).getByText('applied automatically')).toBeTruthy();
    // one of them undone by itself
    await user.click(within(recent).getByRole('button', { name: 'Undo: Added Shop 1' }));
    await waitFor(() => {
      expect(db.aiChanges[0]?.revertedAt).toBeTruthy();
    });
    await within(recent).findByText('2 undone');
    // the rest at once
    await user.click(within(recent).getByRole('button', { name: 'Undo all (2)' }));
    await waitFor(() => {
      expect(db.aiChanges.filter((c) => c.chatId === CHAT).every((c) => c.revertedAt)).toBe(true);
    });
    await within(recent).findByText('4 undone');
    expect(within(recent).queryByRole('button', { name: /Undo all/ })).toBeNull();
    // and put back: one, then all that are left
    await user.click(within(recent).getByRole('button', { name: 'Reapply: Category Rachunki · 14 transactions' }));
    await waitFor(() => {
      expect(db.aiChanges[3]?.revertedAt).toBeUndefined();
    });
    expect(await within(recent).findByText('reapplied')).toBeTruthy();
    await user.click(within(recent).getByRole('button', { name: 'Reapply (3)' }));
    await waitFor(() => {
      expect(db.aiChanges.filter((c) => c.chatId === CHAT).some((c) => c.revertedAt)).toBe(false);
    });
    // nothing undone is left in the block (the toasts come one at a time, so the block is what tells)
    await waitFor(() => {
      expect(within(recent).queryByText(/undone/)).toBeNull();
    });
    expect(within(recent).getAllByText('reapplied')).toHaveLength(4);
    // the block whose chat is gone works the same from its record
    await user.click(within(old).getByRole('button', { name: 'Undo all' }));
    await waitFor(() => {
      expect(db.aiChanges[4]?.revertedAt).toBeTruthy();
    });
    await user.click(await within(old).findByRole('button', { name: 'Reapply' }));
    await waitFor(() => {
      expect(db.aiChanges[4]?.revertedAt).toBeUndefined();
    });

    await user.click(screen.getByRole('button', { name: 'Show AI in Transactions' }));
    expect(router.state.location.pathname).toBe('/transactions/all');
    expect(viewOf(useViews.getState().views, 'all').aiOnly).toBe(true);
    expect(await screen.findByRole('button', { name: 'Remove ✦ AI assisted' })).toBeTruthy();
    expect(db.queries.at(-1)?.context.aiAssisted).toBe(true);
  });

  it('undoes several of the assistant’s changes: a period or all, chosen from a list, leaving what was changed since (Phase 27, Phase 28)', async () => {
    const change = (n: number, day: string, over: Partial<Schemas['AIChange']> = {}): Schemas['AIChange'] => ({
      id: `00000000-0000-4000-8000-0000000000e${String(n)}`,
      chatId: '00000000-0000-4000-8000-0000000000f1',
      proposalKey: `00000000000000e${String(n)}`,
      action: 'set_category',
      auto: false,
      appliedAt: `${day}T11:00:00Z`,
      items: n,
      ...over,
    });
    db.aiChanges = [
      change(4, '2026-11-20'),
      change(3, '2026-11-12'),
      change(2, '2026-11-10'),
      change(1, '2026-11-01', { revertedAt: '2026-11-02T08:00:00Z' }),
    ];
    // the change of the 12th can't be undone any more: something it touched was changed since
    const asked: string[] = [];
    server.use(
      http.post(`${API}/ai-changes/:id/revert`, ({ params }) => {
        const id = String(params['id']);
        asked.push(id.slice(-2));
        if (id.endsWith('e3')) return problem(409, 'changed_since', 'Something it touched was changed since.');
        const c = db.aiChanges.find((x) => x.id === id);
        if (c) c.revertedAt = '2026-11-26T09:00:00Z';
        return HttpResponse.json({ change: c, rows: 1, deleted: 0, kept: 0 });
      }),
    );
    const user = userEvent.setup();
    renderApp('/settings/activity');
    await screen.findByRole('list', { name: 'Assistant changes' });
    await user.click(screen.getByRole('button', { name: 'Mass undo' }));
    const dlg = await screen.findByRole('dialog', { name: 'Mass undo' });
    // everything still in effect: three (the one undone already doesn't count), each in the list, ticked
    expect(await within(dlg).findByText('3 of 3 changes in effect in all chosen.')).toBeTruthy();
    const listed = () => within(within(dlg).getByRole('list', { name: 'Changes to undo' })).getAllByRole('checkbox');
    expect(listed()).toHaveLength(3);
    expect(listed().every((c) => (c as HTMLInputElement).checked)).toBe(true);
    // a period narrows the list
    fireEvent.change(within(dlg).getByLabelText('From'), { target: { value: '2026-11-10' } });
    fireEvent.change(within(dlg).getByLabelText('To'), { target: { value: '2026-11-12' } });
    expect(within(dlg).getByRole('status').textContent).toBe('2 of 2 changes in effect in this period chosen.');
    expect(listed()).toHaveLength(2);
    fireEvent.change(within(dlg).getByLabelText('To'), { target: { value: '2026-11-09' } });
    expect(within(dlg).getByRole('status').textContent).toBe('Nothing to undo in this period.');
    expect(within(dlg).queryByRole('list', { name: 'Changes to undo' })).toBeNull();
    expect(within(dlg).getByRole<HTMLButtonElement>('button', { name: 'Undo 0 changes' }).disabled).toBe(true);
    // all of time again, with one unticked: it stays, whatever the period
    fireEvent.change(within(dlg).getByLabelText('From'), { target: { value: '' } });
    fireEvent.change(within(dlg).getByLabelText('To'), { target: { value: '' } });
    await user.click(listed()[0] as HTMLElement); // the newest, of the 20th
    expect(within(dlg).getByRole('status').textContent).toBe('2 of 3 changes in effect in all chosen.');
    await user.click(within(dlg).getByRole('button', { name: 'Untick all' }));
    expect(within(dlg).getByRole<HTMLButtonElement>('button', { name: 'Undo 0 changes' }).disabled).toBe(true);
    await user.click(within(dlg).getByRole('button', { name: 'Tick all' }));
    await user.click(listed()[0] as HTMLElement);
    await user.click(within(dlg).getByRole('button', { name: 'Undo 2 changes' }));
    // newest first; one undone, one left and said so
    expect(
      await screen.findByText(/^Undone 1 change\. 1 change left as it is: something it touched was changed since/),
    ).toBeTruthy();
    expect(asked).toEqual(['e3', 'e2']);
    expect(db.aiChanges.find((c) => c.id.endsWith('e2'))?.revertedAt).toBeTruthy();
    expect(db.aiChanges.find((c) => c.id.endsWith('e4'))?.revertedAt).toBeUndefined();
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Mass undo' })).toBeNull();
    });
  });

  it('shows no assistant section before the assistant changed anything', async () => {
    renderApp('/settings/activity');
    await screen.findByText('Account activity');
    expect(screen.queryByRole('list', { name: 'Assistant changes' })).toBeNull();
  });

  it('lists events newest first, flags failed sign-ins and loads more', async () => {
    const first = Array.from({ length: 50 }, (_, i) =>
      ev(100 - i, 'auth.login', { ip: '192.0.2.4', browser: 'Firefox on Linux' }),
    );
    first[0] = ev(100, 'auth.login_failed', { ip: '203.0.113.9', browser: 'Chrome on Windows' });
    first[1] = ev(99, 'import.committed', { meta: { file: 'pekao.csv', new: 12, duplicates: 3 } });
    const asked: (string | null)[] = [];
    server.use(
      http.get(`${API}/me/activity`, ({ request }) => {
        const before = new URL(request.url).searchParams.get('before');
        asked.push(before);
        return before
          ? HttpResponse.json({ events: [ev(10, 'export.data', { ip: '192.0.2.4' })] })
          : HttpResponse.json({ events: first, nextBefore: 51 });
      }),
    );
    const user = userEvent.setup();
    renderApp('/settings/activity');
    // the whole list is behind a button since the bars (Phase 28)
    await user.click(await screen.findByRole('button', { name: 'Show all events' }));
    const list = await screen.findByRole('list', { name: 'Activity' });
    const items = await within(list).findAllByRole('listitem');
    expect(items).toHaveLength(50);
    expect(items[0]?.textContent).toContain('Failed sign-in: wrong password');
    expect(items[0]?.textContent).toContain('attention');
    expect(items[0]?.textContent).toContain('203.0.113.9 · Chrome on Windows');
    expect(items[1]?.textContent).toContain('Imported pekao.csv: 12 new transactions, 3 already there');
    expect(items[1]?.textContent).toContain('in the background');

    await user.click(screen.getByRole('button', { name: 'Load more' }));
    expect(await within(list).findByText('Downloaded all data')).toBeTruthy();
    expect(asked).toEqual([null, '51']);
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
  });

  it('says when nothing is recorded', async () => {
    server.use(http.get(`${API}/me/activity`, () => HttpResponse.json({ events: [] })));
    const user = userEvent.setup();
    renderApp('/settings/activity');
    expect(await screen.findByText('Nothing recorded in these 30 days.')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Show all events' }));
    expect(await screen.findByText('Nothing recorded yet.')).toBeTruthy();
  });

  it('draws each kind of event once with a bar of days, and opens a day (Phase 28)', async () => {
    const day = (date: string, count: number, latest: ActivityEvent) => ({ date, count, latest });
    const asked: { days: string | null; zone: string | null }[] = [];
    const listed: (string | null)[][] = [];
    server.use(
      http.get(`${API}/me/activity/days`, ({ request }) => {
        const q = new URL(request.url).searchParams;
        asked.push({ days: q.get('days'), zone: q.get('timeZone') });
        const week = q.get('days') === '7';
        return HttpResponse.json({
          days: Number(q.get('days')),
          from: week ? '2026-11-20' : '2026-10-28',
          to: '2026-11-26',
          kinds: [
            {
              action: 'auth.login',
              total: 4,
              days: [
                day('2026-11-24', 1, ev(7, 'auth.login', { at: '2026-11-24T08:00:00Z', ip: '192.0.2.4' })),
                day(
                  '2026-11-25',
                  3,
                  ev(9, 'auth.login', { at: '2026-11-25T19:14:00Z', ip: '172.19.0.1', browser: 'Other browser' }),
                ),
              ],
            },
            {
              action: 'auth.login_failed',
              total: 1,
              days: [
                day('2026-11-25', 1, ev(8, 'auth.login_failed', { at: '2026-11-25T09:00:00Z', ip: '203.0.113.9' })),
              ],
            },
            {
              action: 'import.committed',
              total: 1,
              days: [day('2026-11-21', 1, ev(5, 'import.committed', { at: '2026-11-21T10:00:00Z' }))],
            },
          ],
        });
      }),
      http.get(`${API}/me/activity`, ({ request }) => {
        const q = new URL(request.url).searchParams;
        listed.push([q.get('action'), q.get('day'), q.get('timeZone')]);
        return HttpResponse.json({
          events: q.get('action')
            ? [
                ev(9, 'auth.login', { ip: '172.19.0.1', browser: 'Other browser' }),
                ev(6, 'auth.login', { ip: '192.0.2.4' }),
              ]
            : [],
        });
      }),
    );
    const user = userEvent.setup();
    renderApp('/settings/activity');
    const rows = await screen.findByRole('list', { name: 'Activity by kind' });
    const items = within(rows).getAllByRole('listitem');
    // each kind once, in the server's order, with how often; a failed sign-in is marked
    expect(items.map((li) => li.querySelector('b')?.textContent)).toEqual([
      'Signed in',
      'Failed sign-in',
      'Imported a file',
    ]);
    expect(items[0]?.querySelector('.ab-name .hint')?.textContent).toBe('4 times');
    expect(items[1]?.textContent).toContain('attention');
    expect(items[1]?.querySelector('.ab-dot.warn')).toBeTruthy();
    // thirty days: thirty places in each bar, a dot on the days something happened
    expect(items[0]?.querySelectorAll('.ab-bar > *')).toHaveLength(30);
    expect(within(items[0] as HTMLElement).getAllByRole('button')).toHaveLength(2);
    expect(asked[0]?.days).toBe('30');
    expect(asked[0]?.zone).toBeTruthy(); // the browser's time zone goes with the question
    // a dot says when, from where and with what, and how many more; to a screen reader too
    const dot = within(items[0] as HTMLElement).getByRole('button', { name: /25\.11\.2026: 3 events/ });
    expect(dot.getAttribute('aria-label')).toMatch(/172\.19\.0\.1 · Other browser \(and 2 more that day\)/);
    // an event without a request says so
    expect(
      within(items[2] as HTMLElement)
        .getByRole('button')
        .getAttribute('aria-label'),
    ).toContain('in the background');
    // the figures as a table
    const table = screen.getByRole('table', { name: /Account activity of the last 30 days/ });
    expect(within(table).getAllByRole('row')).toHaveLength(5); // the header and four days
    // focus shows the same words in the tooltip, as hovering does
    dot.focus();
    expect(
      await screen.findByText(/172\.19\.0\.1 · Other browser \(and 2 more that day\)/, { selector: '.vtip, .vtip *' }),
    ).toBeTruthy();
    // a click opens that day's events of that kind
    await user.click(dot);
    const region = await screen.findByRole('region', { name: 'That day’s events' });
    expect(region.textContent).toContain('Signed in · 25.11.2026');
    expect(await within(region).findAllByRole('listitem')).toHaveLength(2);
    expect(listed.at(-1)?.slice(0, 2)).toEqual(['auth.login', '2026-11-25']);
    expect(dot.getAttribute('aria-pressed')).toBe('true');
    await user.click(within(region).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('region', { name: 'That day’s events' })).toBeNull();
    // seven days: asked again, seven places
    await user.click(within(screen.getByRole('group', { name: 'Days shown' })).getByRole('button', { name: '7 days' }));
    await waitFor(() => {
      expect(asked.at(-1)?.days).toBe('7');
    });
    await waitFor(() => {
      expect(
        within(screen.getByRole('list', { name: 'Activity by kind' }))
          .getAllByRole('listitem')[0]
          ?.querySelectorAll('.ab-bar > *'),
      ).toHaveLength(7);
    });
  });
});

describe('describeActivity', () => {
  it('words every kind of event', () => {
    const cases: [ActivityEvent, string][] = [
      [ev(1, 'auth.logout'), 'Signed out'],
      [ev(1, 'auth.session_revoked'), 'Signed out another browser'],
      [ev(1, 'auth.sessions_revoked', { meta: { sessions: 3 } }), 'Signed out all other browsers (3)'],
      [
        ev(1, 'import.deleted', { meta: { file: 'a.csv', transactionsRemoved: 1 } }),
        'Deleted the import a.csv (1 transaction removed)',
      ],
      [ev(1, 'import.deleted', { meta: { file: 'a.csv', transactionsRemoved: 0 } }), 'Deleted the import a.csv'],
      [ev(1, 'account.deleted', { meta: { name: 'Konto' } }), 'Deleted the account Konto'],
      [ev(1, 'export.csv', { meta: { file: 'finuance-all.csv' } }), 'Exported transactions to finuance-all.csv'],
      [ev(1, 'legacy.import_started', { meta: { files: 3 } }), 'Started a migration from the old app (3 files)'],
      [ev(1, 'duplicates.decided', { meta: { mode: 'keep_both' } }), 'Kept both versions of a duplicate'],
      [ev(1, 'duplicates.decided', { meta: { mode: 'prefer' } }), 'Chose a version of a duplicate'],
      [ev(1, 'duplicates.reset'), 'Merged a duplicate again'],
      [
        ev(1, 'assistant.action_applied', { meta: { action: 'set_category', rows: 14 } }),
        'Applied an assistant proposal: set a category for 14 transactions',
      ],
      [
        ev(1, 'assistant.action_applied', { meta: { action: 'create_rule', rows: 1 } }),
        'Applied an assistant proposal: created a rule',
      ],
    ];
    for (const [e, want] of cases) expect(describeActivity(e)).toBe(want);
  });
});
