import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { Goal } from '../api/hooks/goals';
import { API, account, db, resetDb, server } from '../test/server';
import { goalsChart, goalsParts } from './Goals';

beforeAll(() => {
  server.listen({ onUnhandledFrame: 'error' });
});
beforeEach(() => {
  resetDb();
  db.accounts = [account({ name: 'Konto' })];
  server.use(http.get(`${API}/categories`, () => HttpResponse.json([{ id: 'c1', name: 'Jedzenie', txCount: 4 }])));
});
afterEach(() => {
  server.resetHandlers();
});
afterAll(() => {
  server.close();
});

const goal = (over: Partial<Goal>): Goal => ({
  id: 'g1',
  name: 'Wakacje',
  kind: 'save',
  ...(over.kind === 'reduce' ? {} : { targetMinor: 1_000_000 }),
  currency: 'PLN',
  baselineMonths: 3,
  startsOn: '2026-11-01',
  deadline: '2027-06-30',
  status: 'active',
  version: 1,
  ai: false,
  progress: {
    state: 'on_track',
    percent: 25,
    daysLeft: 236,
    savedMinor: 250_000,
    expectedMinor: 24_793,
    projectedMinor: 0,
  },
  ...over,
});

const cut = goal({
  id: 'g2',
  name: 'Mniej na jedzenie',
  kind: 'reduce',
  category: { id: 'c1', name: 'Jedzenie' },
  reducePct: 20,
  ai: true,
  progress: {
    state: 'behind',
    percent: 25,
    daysLeft: 175,
    baselineMinor: 50_000,
    monthlyLimitMinor: 40_000,
    thisMonthMinor: 10_000,
    allowedSoFarMinor: 8_000,
    monthsKept: 1,
    monthsPast: 2,
  },
});

function show(node: React.ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{node}</QueryClientProvider>);
}

/** The card as the overview draws it (useGoals → parts). */
function Card() {
  const p = goalsChart.use(
    { context: {}, ctxKey: '{}', sort: undefined, sortKey: 'null' },
    {} as Parameters<typeof goalsChart.use>[1],
  );
  return (
    <section>
      <span data-testid="sub">{p.sub}</span>
      {p.body}
    </section>
  );
}

describe('goals card', () => {
  it('draws each goal with its progress and pace; archived goals only in the table', () => {
    const old = goal({ id: 'g3', name: 'Old', status: 'archived' });
    const p = goalsParts([cut, goal({}), old]);
    expect(p.sub).toBe('2 active · 1 archived');
    expect(p.table?.cols).toEqual(['Goal', 'Kind', 'So far', 'Target', 'Deadline', 'Status']);
    expect(p.table?.rows.map((r) => [r[0], r[1], r[4], r[5]])).toEqual([
      ['Mniej na jedzenie', 'Spend 20 % less on Jedzenie', '2027-06-30', 'Behind'],
      ['Wakacje', 'Save', '2027-06-30', 'On track'],
      ['Old', 'Save', '2027-06-30', 'Archived'],
    ]);
    const { container } = show(p.body);
    const rows = [...container.querySelectorAll('.gr')];
    expect(rows).toHaveLength(2);
    const [reduce, save] = rows as [HTMLElement, HTMLElement];
    expect(reduce.textContent).toContain('20 % less on Jedzenie · 1 of 2 months kept · 175 days left');
    expect(reduce.textContent).toContain('this month');
    expect(within(reduce).getByTitle(/Set by the assistant/)).toBeTruthy();
    expect(reduce.querySelector<HTMLElement>('.bfill')?.style.width).toBe('25%');
    expect(reduce.querySelector<HTMLElement>('.bpace')?.style.left).toBe('20%');
    expect(save.textContent).toContain('Wakacje236 days left');
    expect(save.textContent).toContain('On track');
    expect(save.querySelector<HTMLElement>('.bfill')?.style.width).toBe('25%');
    expect(save.querySelector<HTMLElement>('.bpace')?.style.left).toBe('2.5%');
    expect(within(save).queryByTitle(/Set by the assistant/)).toBeNull();
  });

  it('adds a savings goal and a reduction through the form', async () => {
    const user = userEvent.setup();
    show(<Card />);
    expect(await screen.findByText(/No goals yet/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'New goal' }));
    const dialog = await screen.findByRole('dialog', { name: 'New goal' });
    await user.click(within(dialog).getByRole('button', { name: 'Add' }));
    expect(within(dialog).getByRole('alert').textContent).toBe('Give the goal a name.');
    await user.type(within(dialog).getByLabelText('Name'), 'Wakacje');
    await user.type(within(dialog).getByLabelText('Amount (PLN)'), '10 000');
    fireEvent.change(within(dialog).getByLabelText('Deadline'), { target: { value: '2027-06-30' } });
    await user.click(within(dialog).getByRole('button', { name: 'Add' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(db.goalWrites.at(-1)).toMatchObject({
      method: 'POST',
      body: {
        name: 'Wakacje',
        kind: 'save',
        targetMinor: 1_000_000,
        currency: 'PLN',
        baselineMonths: 3,
        deadline: '2027-06-30',
      },
    });
    expect(await screen.findByText('Wakacje')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'New goal' }));
    const d2 = await screen.findByRole('dialog', { name: 'New goal' });
    await user.click(within(d2).getByLabelText('Spend less on a category'));
    await user.type(within(d2).getByLabelText('Name'), 'Mniej na jedzenie');
    await user.selectOptions(await within(d2).findByLabelText('Category'), 'c1');
    fireEvent.change(within(d2).getByLabelText('Deadline'), { target: { value: '2027-04-30' } });
    await user.click(within(d2).getByRole('button', { name: 'Add' }));
    await waitFor(() => {
      expect(db.goalWrites).toHaveLength(2);
    });
    expect(db.goalWrites[1]?.body).toMatchObject({
      kind: 'reduce',
      categoryId: 'c1',
      reducePct: 20,
      baselineMonths: 3,
    });
    expect(db.goalWrites[1]?.body).not.toHaveProperty('targetMinor');
  });

  it('an income goal: received against the amount this month, reached shown as good and under as no fault', () => {
    const reached = goal({
      id: 'e1',
      name: 'Pensja',
      kind: 'earn',
      targetMinor: 300_000,
      category: { id: 'c9', name: 'Wynagrodzenie' },
      progress: {
        state: 'reached',
        percent: 100,
        daysLeft: 236,
        thisMonthMinor: 300_000,
        monthsKept: 1,
        monthsPast: 2,
      },
    });
    const under = goal({
      id: 'e2',
      name: 'Wszystko',
      kind: 'earn',
      targetMinor: 400_000,
      progress: {
        state: 'in_progress',
        percent: 75,
        daysLeft: 236,
        thisMonthMinor: 300_000,
        monthsKept: 0,
        monthsPast: 0,
      },
    });
    const over = goal({
      id: 'e3',
      name: 'Jesień',
      kind: 'earn',
      targetMinor: 300_000,
      progress: { state: 'ended', percent: 90, daysLeft: 0, thisMonthMinor: 270_000, monthsKept: 1, monthsPast: 2 },
    });
    const p = goalsParts([reached, under, over]);
    expect(p.table?.rows).toEqual([
      ['Pensja', 'Earn from Wynagrodzenie', '3,000.00 PLN', '3,000.00 PLN a month', '2027-06-30', 'Reached'],
      ['Wszystko', 'Earn from all income', '3,000.00 PLN', '4,000.00 PLN a month', '2027-06-30', 'In progress'],
      ['Jesień', 'Earn from all income', '2,700.00 PLN', '3,000.00 PLN a month', '2027-06-30', 'Ended'],
    ]);
    const rows = [...show(p.body).container.querySelectorAll<HTMLElement>('.gr')];
    const [a, b, c] = rows as [HTMLElement, HTMLElement, HTMLElement];
    expect(a.textContent).toContain('from Wynagrodzenie · 1 of 2 months reached · 236 days left');
    expect(a.textContent).toContain('3,000 / 3,000 received this month');
    // reached: the good sign with its word, and the bar in the good colour
    expect(a.querySelector('.bst')?.textContent).toBe('✓ Reached');
    expect(a.querySelector<HTMLElement>('.bst b')?.style.color).toBe('var(--st-good)');
    expect(a.querySelector<HTMLElement>('.bfill')?.style.width).toBe('100%');
    // under the amount is no fault: a plain sign and word, never the warning or the critical colour
    expect(b.textContent).toContain('from all income · 236 days left');
    expect(b.querySelector('.bst')?.textContent).toBe('· In progress');
    expect(b.querySelector<HTMLElement>('.bst b')?.style.color).toBe('var(--muted)');
    expect(b.querySelector<HTMLElement>('.bfill')?.style.background).toBe('var(--muted)');
    expect(b.querySelector<HTMLElement>('.bfill')?.style.width).toBe('75%');
    expect(c.querySelector('.bst')?.textContent).toBe('· Ended');
    // an income goal has no pace marker
    for (const row of rows) expect(row.querySelector('.bpace')).toBeNull();
  });

  it('adds an income goal through the form: an amount a month from all income or from one category', async () => {
    const user = userEvent.setup();
    show(<Card />);
    await user.click(await screen.findByRole('button', { name: 'New goal' }));
    const dialog = await screen.findByRole('dialog', { name: 'New goal' });
    await user.click(within(dialog).getByLabelText('Earn an amount a month'));
    await user.type(within(dialog).getByLabelText('Name'), 'Pensja');
    fireEvent.change(within(dialog).getByLabelText('Deadline (optional)'), { target: { value: '2027-06-30' } });
    await user.click(within(dialog).getByRole('button', { name: 'Add' }));
    expect(within(dialog).getByRole('alert').textContent).toBe('Type the amount to earn a month, like 3 000.');
    await user.type(within(dialog).getByLabelText('Amount a month (PLN)'), '3 000');
    // an income goal is over every account and has no percentage
    expect(within(dialog).queryByLabelText('Counted on')).toBeNull();
    expect(within(dialog).queryByLabelText('Spend less by (%)')).toBeNull();
    expect(within(dialog).queryByLabelText('Currency')).toBeNull(); // one currency: nothing to pick
    expect(within(dialog).getByLabelText<HTMLSelectElement>('Income from').value).toBe('');
    await user.click(within(dialog).getByRole('button', { name: 'Add' }));
    await waitFor(() => {
      expect(db.goalWrites).toHaveLength(1);
    });
    expect(db.goalWrites[0]?.body).toEqual({
      name: 'Pensja',
      kind: 'earn',
      targetMinor: 300_000,
      currency: 'PLN',
      baselineMonths: 3,
      startsOn: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) as string,
      deadline: '2027-06-30',
    });

    await user.click(await screen.findByRole('button', { name: 'New goal' }));
    const d2 = await screen.findByRole('dialog', { name: 'New goal' });
    await user.click(within(d2).getByLabelText('Earn an amount a month'));
    await user.type(within(d2).getByLabelText('Name'), 'Z jedzenia');
    await user.type(within(d2).getByLabelText('Amount a month (PLN)'), '150,50');
    await user.selectOptions(await within(d2).findByLabelText('Income from'), 'c1');
    fireEvent.change(within(d2).getByLabelText('Deadline (optional)'), { target: { value: '2027-04-30' } });
    await user.click(within(d2).getByRole('button', { name: 'Add' }));
    await waitFor(() => {
      expect(db.goalWrites).toHaveLength(2);
    });
    expect(db.goalWrites[1]?.body).toMatchObject({
      kind: 'earn',
      targetMinor: 15_050,
      categoryId: 'c1',
      currency: 'PLN',
    });
    expect(db.goalWrites[1]?.body).not.toHaveProperty('reducePct');
    expect(db.goalWrites[1]?.body).not.toHaveProperty('accountId');
  });

  it('an income goal is in the main currency; with accounts in a second one the form asks which', async () => {
    const user = userEvent.setup();
    db.accounts = [account({ name: 'Konto' }), account({ id: 'a-usd', name: 'Dollars', currency: 'USD' })];
    show(<Card />);
    await user.click(await screen.findByRole('button', { name: 'New goal' }));
    const dialog = await screen.findByRole('dialog', { name: 'New goal' });
    // a saving counted on the dollar account, then the kind changed: the income goal does not inherit the account's currency
    await user.selectOptions(await within(dialog).findByLabelText('Counted on'), 'a-usd');
    await user.click(within(dialog).getByLabelText('Earn an amount a month'));
    expect(within(dialog).getByLabelText('Amount a month (PLN)')).toBeTruthy();
    await user.selectOptions(within(dialog).getByLabelText('Currency'), 'USD');
    await user.type(within(dialog).getByLabelText('Name'), 'Dollars in');
    await user.type(within(dialog).getByLabelText('Amount a month (USD)'), '500');
    fireEvent.change(within(dialog).getByLabelText('Deadline (optional)'), { target: { value: '2027-06-30' } });
    await user.click(within(dialog).getByRole('button', { name: 'Add' }));
    await waitFor(() => {
      expect(db.goalWrites).toHaveLength(1);
    });
    expect(db.goalWrites[0]?.body).toMatchObject({ kind: 'earn', targetMinor: 50_000, currency: 'USD' });
    expect(db.goalWrites[0]?.body).not.toHaveProperty('accountId');
  });

  it('an income goal month by month: what came in against the amount, each month said in words', async () => {
    const user = userEvent.setup();
    db.goals = [
      goal({
        id: 'e1',
        name: 'Pensja',
        kind: 'earn',
        targetMinor: 300_000,
        startsOn: '2026-09-15',
        progress: {
          state: 'in_progress',
          percent: 50,
          daysLeft: 236,
          thisMonthMinor: 150_000,
          monthsKept: 1,
          monthsPast: 2,
          months: [
            { month: '2026-09', receivedMinor: 280_000, reached: false },
            { month: '2026-10', receivedMinor: 310_000, reached: true },
            { month: '2026-11', receivedMinor: 150_000, reached: false },
          ],
        },
      }),
    ];
    show(<Card />);
    await user.click(await screen.findByRole('button', { name: 'Change Pensja' }));
    const dialog = await screen.findByRole('dialog', { name: 'Change the goal' });
    const table = within(dialog).getByRole('table', { name: 'Month by month' });
    expect([...table.querySelectorAll('thead th')].map((th) => th.textContent)).toEqual([
      'Month',
      'Received',
      'Target',
      'Status',
    ]);
    // the latest month first; the month we are in is in progress, an earlier one under the amount is said plainly
    expect(
      [...table.querySelectorAll('tbody tr')].map((tr) => [...tr.querySelectorAll('td')].map((td) => td.textContent)),
    ).toEqual([
      ['Nov 2026', '1,500.00 PLN', '3,000.00 PLN', 'In progress'],
      ['Oct 2026', '3,100.00 PLN', '3,000.00 PLN', '✓ Reached'],
      ['Sep 2026', '2,800.00 PLN', '3,000.00 PLN', 'Under the amount'],
    ]);
    // the amount and where it comes from can change; the kind stays
    expect(within(dialog).queryByLabelText('Earn an amount a month')).toBeNull();
    const amount = within(dialog).getByLabelText('Amount a month (PLN)');
    await user.clear(amount);
    await user.type(amount, '3500');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(db.goalWrites.at(-1)).toMatchObject({
        method: 'PATCH',
        id: 'e1',
        body: { name: 'Pensja', targetMinor: 350_000, version: 1, status: 'active' },
      });
    });
    expect(db.goalWrites.at(-1)?.body).not.toHaveProperty('categoryId');
  });

  it('changes a goal with the version it read; a stale one says so', async () => {
    const user = userEvent.setup();
    db.goals = [goal({})];
    show(<Card />);
    await user.click(await screen.findByRole('button', { name: 'Change Wakacje' }));
    const dialog = await screen.findByRole('dialog', { name: 'Change the goal' });
    expect(within(dialog).queryByLabelText('Spend less on a category')).toBeNull(); // the kind stays
    fireEvent.change(within(dialog).getByLabelText('Deadline'), { target: { value: '2027-08-31' } });
    db.goals = [goal({ version: 2 })]; // changed meanwhile (another tab, the assistant)
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(within(dialog).getByRole('alert').textContent).toBe('The goal was changed meanwhile.');
    });
    expect(db.goalWrites.at(-1)).toMatchObject({
      method: 'PATCH',
      id: 'g1',
      body: { version: 1, deadline: '2027-08-31' },
    });
  });

  // The maintainer, 2026-12-26: an income goal's end date is optional, and only an income goal's.
  const openEnded = (): Goal => {
    const g = goal({
      id: 'e9',
      name: 'Bez końca',
      kind: 'earn',
      targetMinor: 300_000,
      progress: { state: 'reached', percent: 100, thisMonthMinor: 300_000, monthsKept: 1, monthsPast: 2 },
    });
    delete g.deadline;
    return g;
  };

  it('an income goal without an end date says so on the card and in the table, in place of the days left', () => {
    const dated = goal({
      id: 'e1',
      name: 'Pensja',
      kind: 'earn',
      targetMinor: 300_000,
      progress: {
        state: 'reached',
        percent: 100,
        daysLeft: 236,
        thisMonthMinor: 300_000,
        monthsKept: 1,
        monthsPast: 2,
      },
    });
    const p = goalsParts([dated, openEnded()]);
    expect(p.table?.rows).toEqual([
      ['Pensja', 'Earn from all income', '3,000.00 PLN', '3,000.00 PLN a month', '2027-06-30', 'Reached'],
      ['Bez końca', 'Earn from all income', '3,000.00 PLN', '3,000.00 PLN a month', 'no end date', 'Reached'],
    ]);
    const [a, b] = [...show(p.body).container.querySelectorAll<HTMLElement>('.gr')] as [HTMLElement, HTMLElement];
    expect(a.querySelector('.gd-t')?.textContent).toBe('from all income · 1 of 2 months reached · 236 days left');
    expect(b.querySelector('.gd-t')?.textContent).toBe('from all income · 1 of 2 months reached · no end date');
    expect(b.textContent).not.toMatch(/until|days? left/);
    expect(b.querySelector('.bst')?.textContent).toBe('✓ Reached');
  });

  it('the form: an income goal may leave the deadline empty and says so in words; the other kinds may not', async () => {
    const user = userEvent.setup();
    show(<Card />);
    await user.click(await screen.findByRole('button', { name: 'New goal' }));
    const dialog = await screen.findByRole('dialog', { name: 'New goal' });
    const hint = 'Leave the deadline empty for a goal with no end date.';
    // a saving: the field is "Deadline", nothing says optional, and an empty one is refused
    expect(within(dialog).getByLabelText('Deadline')).toBeTruthy();
    expect(within(dialog).queryByText(hint)).toBeNull();
    expect(dialog.textContent).not.toContain('optional');
    await user.type(within(dialog).getByLabelText('Name'), 'Pensja');
    await user.type(within(dialog).getByLabelText('Amount (PLN)'), '10 000');
    await user.click(within(dialog).getByRole('button', { name: 'Add' }));
    expect(within(dialog).getByRole('alert').textContent).toBe('Pick the last day of the goal.');
    // a reduction: the same
    await user.click(within(dialog).getByLabelText('Spend less on a category'));
    await user.selectOptions(await within(dialog).findByLabelText('Category'), 'c1');
    expect(within(dialog).getByLabelText('Deadline')).toBeTruthy();
    expect(within(dialog).queryByText(hint)).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: 'Add' }));
    expect(within(dialog).getByRole('alert').textContent).toBe('Pick the last day of the goal.');
    expect(db.goalWrites).toHaveLength(0);
    // an income goal: the label and a line under the fields say it, visibly (no tooltip)
    await user.click(within(dialog).getByLabelText('Earn an amount a month'));
    const field = within(dialog).getByLabelText<HTMLInputElement>('Deadline (optional)');
    expect(field.value).toBe('');
    expect(within(dialog).queryByLabelText('Deadline')).toBeNull();
    expect(within(dialog).getByText(hint).getAttribute('title')).toBeNull();
    // (the form keeps what was typed for the other kinds: the amount and the category are set again)
    const amount = within(dialog).getByLabelText('Amount a month (PLN)');
    await user.clear(amount);
    await user.type(amount, '3 000');
    await user.selectOptions(within(dialog).getByLabelText('Income from'), '');
    await user.click(within(dialog).getByRole('button', { name: 'Add' }));
    await waitFor(() => {
      expect(db.goalWrites).toHaveLength(1);
    });
    expect(db.goalWrites[0]?.body).toEqual({
      name: 'Pensja',
      kind: 'earn',
      targetMinor: 300_000,
      currency: 'PLN',
      baselineMonths: 3,
      startsOn: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) as string,
    });
    expect(db.goalWrites[0]?.body).not.toHaveProperty('deadline');
  });

  it('changing an income goal: no end date stays none, one can be given, and one can be taken away', async () => {
    const user = userEvent.setup();
    db.goals = [openEnded()];
    show(<Card />);
    await user.click(await screen.findByRole('button', { name: 'Change Bez końca' }));
    let dialog = await screen.findByRole('dialog', { name: 'Change the goal' });
    expect(within(dialog).getByLabelText<HTMLInputElement>('Deadline (optional)').value).toBe('');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(db.goalWrites).toHaveLength(1);
    });
    expect(db.goalWrites[0]).toMatchObject({
      method: 'PATCH',
      id: 'e9',
      body: { name: 'Bez końca', targetMinor: 300_000 },
    });
    expect(db.goalWrites[0]?.body).not.toHaveProperty('deadline');
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    // given a date
    await user.click(await screen.findByRole('button', { name: 'Change Bez końca' }));
    dialog = await screen.findByRole('dialog', { name: 'Change the goal' });
    fireEvent.change(within(dialog).getByLabelText('Deadline (optional)'), { target: { value: '2027-08-31' } });
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(db.goalWrites).toHaveLength(2);
    });
    expect(db.goalWrites[1]?.body).toMatchObject({ deadline: '2027-08-31' });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    // the date taken away again: the change leaves the deadline out, which the server reads as none
    await user.click(await screen.findByRole('button', { name: 'Change Bez końca' }));
    dialog = await screen.findByRole('dialog', { name: 'Change the goal' });
    const field = within(dialog).getByLabelText<HTMLInputElement>('Deadline (optional)');
    expect(field.value).toBe('2027-08-31');
    fireEvent.change(field, { target: { value: '' } });
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(db.goalWrites).toHaveLength(3);
    });
    expect(db.goalWrites[2]?.body).not.toHaveProperty('deadline');
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(await screen.findByText(/no end date/)).toBeTruthy();
  });
});
