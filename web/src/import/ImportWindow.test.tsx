import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { ImportChanges, ImportDetail, ImportPreview } from '../api/hooks/imports';
import { IMPORT_ID, preview, stagedRow } from '../test/importFixtures';
import { renderApp, warmUpApp } from '../test/render';
import { account, API, db, problem, resetDb, server } from '../test/server';
import { importFiles, resetQueue } from './queue';
import { automaticCurrency, dateOrders, decimalMarks } from './ImportBar';
import { leftOutCurrency, notReady } from './ImportWindow';

/** An in-memory import endpoint set around one preview. */
let cur: ImportPreview;
let status: ImportDetail['status'];
let patches: ImportChanges[];
let commits: number;
let deleted: string[];
let failNextCommit: boolean;
/** The server's fast path (autoCommit=true commits a known layout). */
let fastPath: boolean;
let uploads: number;

function detail(): ImportDetail {
  return {
    ...cur.import,
    status,
    stats: status === 'committed' ? { rows: cur.stats.rows, new: 2, duplicates: 1 } : { rows: cur.stats.rows },
    ...(status === 'failed' ? { error: 'The database went away. Try again.' } : {}),
  };
}

const lines = {
  encoding: 'utf-8',
  delimiter: ';',
  total: 4,
  lines: [
    { record: 1, fields: ['Data', 'Opis', 'Kwota'], status: 'header' },
    { record: 2, fields: ['02.01.2025', 'Shop 0', '-10,00'], status: 'data' },
    { record: 3, fields: ['03.01.2025', 'Shop 1', '-11,00'], status: 'data' },
    { record: 4, fields: ['Saldo', '123,45'], status: 'footer_dropped' },
  ],
};

beforeAll(async () => {
  server.listen({ onUnhandledFrame: 'error' });
  await warmUpApp();
});
beforeEach(() => {
  resetDb();
  resetQueue();
  cur = preview();
  status = 'previewed';
  patches = [];
  commits = 0;
  deleted = [];
  failNextCommit = false;
  fastPath = false;
  uploads = 0;
  server.use(
    http.post(`${API}/imports`, ({ request }) => {
      // every upload is a new import: IMPORT_ID first, then …f2, …f3
      cur = {
        ...cur,
        import: { ...cur.import, id: uploads++ ? `${IMPORT_ID.slice(0, -1)}${String(uploads + 1)}` : IMPORT_ID },
      };
      const auto = new URL(request.url).searchParams.get('autoCommit') === 'true';
      if (auto && fastPath && db.accounts.length) {
        status = 'committing';
        cur = { ...cur, import: { ...cur.import, accountId: db.accounts[0]?.id ?? '' } };
        setTimeout(() => {
          status = 'committed';
        }, 30);
        return HttpResponse.json(cur, { status: 202 });
      }
      return HttpResponse.json(cur, { status: 201 });
    }),
    http.get(`${API}/imports/:id`, () => HttpResponse.json(detail())),
    http.patch(`${API}/imports/:id`, async ({ request }) => {
      const ch = (await request.json()) as ImportChanges;
      patches.push(ch);
      if (ch.mapping?.bookedOn?.index === 9) {
        return problem(422, 'validation_failed', 'Invalid mapping.', {
          errors: [{ field: 'mapping.bookedOn', message: 'Column 10 does not exist in this file.' }],
        });
      }
      cur = {
        ...cur,
        import: {
          ...cur.import,
          ...(ch.accountId ? { accountId: ch.accountId } : {}),
          ...(ch.mapping ? { mapping: ch.mapping } : {}),
          ...(ch.options ? { options: ch.options } : {}),
        },
      };
      return HttpResponse.json(cur);
    }),
    http.get(`${API}/imports/:id/lines`, () => HttpResponse.json(lines)),
    http.get(`${API}/imports/:id/rows`, ({ request }) => {
      const only = new URL(request.url).searchParams.get('onlyErrors') === 'true';
      const rows = only
        ? [stagedRow(7, { error: 'No date in this row' }), stagedRow(8, { error: 'Amount is not a number' })]
        : cur.sampleRows;
      return HttpResponse.json({ rows, total: rows.length });
    }),
    http.post(`${API}/imports/:id/commit`, () => {
      commits++;
      status = 'committing';
      const fail = failNextCommit;
      failNextCommit = false;
      setTimeout(() => {
        status = fail ? 'failed' : 'committed';
      }, 30);
      return HttpResponse.json(detail(), { status: 202 });
    }),
    http.delete(`${API}/imports/:id`, ({ params }) => {
      deleted.push(String(params['id']));
      return new HttpResponse(null, { status: 204 });
    }),
    http.post(`${API}/accounts`, async ({ request }) => {
      const { name } = (await request.json()) as { name: string };
      const a = account({ id: '00000000-0000-4000-8000-0000000000a9', name });
      db.accounts = [...db.accounts, a];
      return HttpResponse.json(a, { status: 201 });
    }),
  );
});
afterEach(() => {
  server.resetHandlers();
});
afterAll(() => {
  server.close();
});

const csv = (name = 'wyciag.csv') =>
  new File(['Data;Opis;Kwota\n02.01.2025;Sklep;-10,00\n'], name, { type: 'text/csv' });

async function openUpload() {
  const user = userEvent.setup();
  const view = renderApp('/');
  await screen.findByRole('heading', { name: 'Drop CSV files here' });
  act(() => {
    importFiles([csv()]);
  });
  const dlg = await screen.findByRole('dialog', { name: 'Import' });
  await within(dlg).findByText('Shop 0');
  return { user, dlg, ...view };
}

describe('import window', () => {
  it('previews an upload, creates the account and imports', async () => {
    const { user, dlg, router } = await openUpload();
    expect(router.state.location.pathname).toBe(`/imports/${IMPORT_ID}`);
    expect(within(dlg).getByText(/wyciag\.csv/)).toBeTruthy();
    const importBtn = within(dlg).getByRole('button', { name: 'Import 3 transactions' });
    expect((importBtn as HTMLButtonElement).disabled).toBe(true); // no account yet

    // the suggested name is offered for a new account
    const name = within(dlg).getByRole('textbox', { name: 'New account name' });
    expect((name as HTMLInputElement).value).toBe('Account ••0001');
    await user.click(within(dlg).getByRole('button', { name: 'Create' }));
    await waitFor(() => {
      expect(patches.at(-1)?.accountId).toBe('00000000-0000-4000-8000-0000000000a9');
    });
    await waitFor(() => {
      expect((importBtn as HTMLButtonElement).disabled).toBe(false);
    });

    await user.click(importBtn);
    expect(await screen.findByText('Imported 2 transactions · 1 duplicate skipped')).toBeTruthy();
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/transactions/00000000-0000-4000-8000-0000000000a9');
    });
    expect(commits).toBe(1);
  });

  it('sets a column meaning from the role menu', async () => {
    const { user, dlg } = await openUpload();
    await user.click(within(dlg).getByRole('button', { name: /Opis/ }));
    const menu = await screen.findByRole('menu', { name: 'Meaning of Opis' });
    expect(within(menu).getByRole('menuitem', { name: /Name — payee \/ merchant/ }).textContent).toContain('auto');
    await user.click(within(menu).getByRole('menuitem', { name: 'Description / title' }));
    await waitFor(() => {
      expect(patches.at(-1)?.mapping).toMatchObject({ description: { index: 1, header: 'Opis' } });
    });
    expect(patches.at(-1)?.mapping?.payee).toBeUndefined();
    expect(within(dlg).getByRole('button', { name: /Opis/ }).textContent).toContain('→ Description');
    // the required-fields footer follows
    expect(within(dlg).getByText(/Name$/).textContent).toContain('!');
  });

  it('Use detected meanings restores what detection found', async () => {
    const { user, dlg } = await openUpload();
    await user.click(within(dlg).getByRole('button', { name: /Opis/ }));
    await user.click(await screen.findByRole('menuitem', { name: /Not mapped/ }));
    await waitFor(() => {
      expect(patches.at(-1)?.mapping?.payee).toBeUndefined();
    });
    await user.click(await within(dlg).findByRole('button', { name: 'Use detected meanings' }));
    await waitFor(() => {
      expect(patches.at(-1)?.mapping?.payee).toEqual({ index: 1, header: 'Opis' });
    });
  });

  it('picks the header row from the raw lines and switches to no header', async () => {
    const { user, dlg } = await openUpload();
    const raw = within(dlg).getByRole('listbox', { name: 'Raw file lines' });
    await within(raw).findAllByRole('option');
    expect(within(raw).getAllByRole('option')[0]?.className).toBe('rl hdr');
    expect(within(raw).getAllByRole('option')[3]?.textContent).toContain('summary');
    await user.click(within(raw).getAllByRole('option')[1] as HTMLElement);
    await waitFor(() => {
      expect(patches.at(-1)?.options?.headerRow).toBe(2);
    });
    await user.click(within(dlg).getByRole('button', { name: 'File has no header row' }));
    await waitFor(() => {
      expect(patches.at(-1)?.options).toMatchObject({ headerRow: 'none', skipRows: 1 });
    });
    expect(await within(dlg).findByLabelText('Data starts at row')).toBeTruthy();
  });

  it('debounces option edits into one PATCH with the full options', async () => {
    const { user, dlg } = await openUpload();
    await user.click(within(dlg).getByRole('checkbox', { name: /Invert amount sign/ }));
    await user.selectOptions(within(dlg).getByRole('combobox', { name: 'Dates' }), 'mdy');
    await waitFor(() => {
      expect(patches).toHaveLength(1);
    });
    expect(patches[0]?.options).toMatchObject({
      invertSign: true,
      dateOrder: 'mdy',
      encoding: 'auto',
      amountMode: 'single',
    });
  });

  it('names what "Automatic" read the dates and amounts with, and sends a choice', async () => {
    cur = preview({ dateOrder: 'mdy', decimalMark: 'dot' });
    const { user, dlg } = await openUpload();
    const dates = within(dlg).getByRole<HTMLSelectElement>('combobox', { name: 'Dates' });
    const marks = within(dlg).getByRole<HTMLSelectElement>('combobox', { name: 'Decimal mark' });
    expect(dates.selectedOptions[0]?.textContent).toBe('Automatic — month first');
    expect(marks.selectedOptions[0]?.textContent).toBe('Automatic — 1,234.56');
    const encodings = within(dlg).getByRole<HTMLSelectElement>('combobox', { name: 'Encoding' });
    expect([...encodings.options].map((o) => o.value)).toEqual(
      expect.arrayContaining(['auto', 'windows-1251', 'windows-1254']),
    );
    await user.selectOptions(marks, 'comma');
    await waitFor(() => {
      expect(patches).toHaveLength(1);
    });
    expect(patches[0]?.options).toMatchObject({ decimalMark: 'comma', dateOrder: 'auto', encoding: 'auto' });
  });

  it('says nothing about a decimal mark the file does not show', () => {
    expect(decimalMarks(undefined)[0]?.label).toBe('Automatic');
    expect(decimalMarks('comma')[0]?.label).toBe('Automatic — 1.234,56');
    expect(dateOrders('dmy')[0]?.label).toBe('Automatic — day first');
  });

  it("starts on Automatic with the file's currency, sends another one the person chooses, and goes back", async () => {
    cur = preview({ currency: 'EUR', fileCurrency: 'EUR' });
    const { user, dlg } = await openUpload();
    const currency = within(dlg).getByRole<HTMLInputElement>('combobox', { name: 'Currency' });
    expect(currency.value).toBe('Automatic (EUR, from the file)');
    expect(currency.disabled).toBe(false);
    // nothing says the currency is fixed
    expect(dlg.querySelector('.imp-cur-note')).toBeNull();
    await user.click(currency);
    // "Automatic" is the first of the list
    expect(within(dlg).getAllByRole('option')[0]?.textContent).toBe('Automatic (EUR, from the file)');
    await user.keyboard('usd');
    await user.click(within(dlg).getByRole('option', { name: 'USD · US Dollar' }));
    await waitFor(() => {
      expect(patches).toHaveLength(1);
    });
    expect(patches[0]?.options).toMatchObject({ currencyFallback: 'USD', encoding: 'auto' });
    // the choice shows at once, before the server answers with the rows read again
    expect(currency.value).toBe('USD · US Dollar');

    // back to what the file says: the choice is cleared
    await user.click(currency);
    await user.keyboard('automatic');
    await user.click(within(dlg).getByRole('option', { name: 'Automatic (EUR, from the file)' }));
    await waitFor(() => {
      expect(patches).toHaveLength(2);
    });
    expect(patches[1]?.options).toMatchObject({ currencyFallback: '', encoding: 'auto' });
    expect(currency.value).toBe('Automatic (EUR, from the file)');
  });

  it('names what "Automatic" gives when the file says nothing, and when a currency is chosen', async () => {
    // the fixture's file names no currency: the account's or the person's main one
    const { dlg } = await openUpload();
    expect(within(dlg).getByRole<HTMLInputElement>('combobox', { name: 'Currency' }).value).toBe('Automatic (PLN)');

    expect(automaticCurrency(preview({ currency: 'GBP', fileCurrency: 'GBP' }), '')).toBe(
      'Automatic (GBP, from the file)',
    );
    // an empty account of the file's second currency: the file has rows in it
    expect(automaticCurrency(preview({ currency: 'EUR', fileCurrency: 'EUR' }), '')).toBe(
      'Automatic (EUR, from the file)',
    );
    // with a currency chosen, the preview's currency is the choice: only the file's own is known
    expect(automaticCurrency(preview({ currency: 'USD', fileCurrency: 'GBP' }), 'USD')).toBe(
      'Automatic (GBP, from the file)',
    );
    expect(automaticCurrency(preview({ currency: 'USD' }), 'USD')).toBe('Automatic');
  });

  it('only shows the currency of an account that has transactions, and says which rows were left out', async () => {
    cur = preview({
      currency: 'PLN',
      currencyFixed: true,
      warnings: [
        {
          code: 'other_currencies',
          message:
            '2 rows in EUR were left out: this import is in PLN; import the file into an account of the other currency to get them',
        },
      ],
    });
    const { dlg } = await openUpload();
    const currency = within(dlg).getByRole<HTMLInputElement>('combobox', { name: 'Currency' });
    expect(currency.value).toBe('PLN · Polish Zloty');
    expect(currency.disabled).toBe(true);
    // the reason is on the screen, under the control, not in a hover text
    const note = within(dlg).getByText('This account has transactions in PLN: its currency can no longer change.');
    expect(note.closest('.imp-cur')).toBe(currency.closest('.imp-cur'));
    expect(currency.closest('.imp-cur')?.getAttribute('title')).toBeNull();
    expect(within(dlg).getByText(/2 rows in EUR were left out/)).toBeTruthy();
  });

  it('offers a new account in the currency of the rows left out, and reads the import in it', async () => {
    const existing = account({ txCount: 3 });
    db.accounts = [existing];
    const base = preview();
    cur = preview({
      import: { ...base.import, accountId: existing.id },
      suggestedAccount: {},
      currency: 'PLN',
      currencyFixed: true,
      fileCurrency: 'USD',
      stats: { ...base.stats, rows: 0, newEstimate: 0, otherCurrencies: [{ currency: 'USD', rows: 3 }] },
      warnings: [
        {
          code: 'other_currencies',
          message:
            '3 rows in USD were left out: this import is in PLN; import the file into an account of the other currency to get them',
        },
      ],
    });
    let made: unknown = null;
    server.use(
      http.post(`${API}/accounts`, async ({ request }) => {
        made = await request.json();
        const a = account({ id: '00000000-0000-4000-8000-0000000000b7', name: 'Dollars', currency: 'USD' });
        db.accounts = [...db.accounts, a];
        return HttpResponse.json(a, { status: 201 });
      }),
    );
    const user = userEvent.setup();
    renderApp('/');
    await waitFor(() => {
      expect(document.querySelector('.toolbar')).not.toBeNull();
    });
    act(() => {
      importFiles([csv()]);
    });
    const dlg = await screen.findByRole('dialog', { name: 'Import' });
    await within(dlg).findByText(/3 rows in USD were left out/);

    // nothing to import, and the button says the real reason
    const importBtn = within(dlg).getByRole<HTMLButtonElement>('button', { name: 'Import 0 transactions' });
    expect(importBtn.disabled).toBe(true);
    expect(importBtn.title).toBe('No row of this file is in PLN, the currency of this import');

    await user.click(within(dlg).getByRole('button', { name: 'Import into a new USD account' }));
    // the account control asks for the new account's name; the offer is taken, so it goes
    const name = within(dlg).getByRole('textbox', { name: 'New account name' });
    expect(within(dlg).getByText('New USD account')).toBeTruthy();
    expect(within(dlg).queryByRole('button', { name: 'Import into a new USD account' })).toBeNull();
    await user.type(name, 'Dollars');
    await user.click(within(dlg).getByRole('button', { name: 'Create' }));
    await waitFor(() => {
      expect(patches).toHaveLength(1);
    });
    // the account is made in that currency, and the import is read in it
    expect(made).toEqual({ name: 'Dollars', currency: 'USD' });
    expect(patches[0]?.accountId).toBe('00000000-0000-4000-8000-0000000000b7');
    expect(patches[0]?.options).toMatchObject({ currencyFallback: 'USD', encoding: 'auto' });
    // back at the list of accounts, with the offer again for as long as the warning stands
    await within(dlg).findByRole('button', { name: 'Import into a new USD account' });
    expect(within(dlg).queryByRole('textbox', { name: 'New account name' })).toBeNull();

    // "Pick existing" takes the offer back too
    await user.click(within(dlg).getByRole('button', { name: 'Import into a new USD account' }));
    await user.click(within(dlg).getByRole('button', { name: 'Pick existing' }));
    expect(within(dlg).queryByText('New USD account')).toBeNull();
    expect(within(dlg).getByRole('button', { name: 'Import into a new USD account' })).toBeTruthy();
  });

  it('a currency chosen against the file: nothing to import, and "Automatic" is the way back', async () => {
    const existing = account();
    db.accounts = [existing];
    const base = preview();
    cur = preview({
      import: {
        ...base.import,
        accountId: existing.id,
        options: { ...base.import.options, currencyFallback: 'USD' },
      },
      suggestedAccount: {},
      currency: 'USD',
      currencyFixed: false,
      fileCurrency: 'GBP',
      stats: { ...base.stats, rows: 0, newEstimate: 0, otherCurrencies: [{ currency: 'GBP', rows: 3 }] },
      warnings: [
        {
          code: 'other_currencies',
          message:
            '3 rows in GBP were left out: this import is in USD; import the file into an account of the other currency to get them',
        },
      ],
    });
    const { user, dlg } = await openUpload();
    const currency = within(dlg).getByRole<HTMLInputElement>('combobox', { name: 'Currency' });
    // the choice shows and can still change; the rows it left out are said, with both ways out
    expect(currency.value).toBe('USD · US Dollar');
    expect(currency.disabled).toBe(false);
    expect(dlg.querySelector('.imp-cur-note')).toBeNull();
    expect(within(dlg).getByText(/3 rows in GBP were left out: this import is in USD/)).toBeTruthy();
    expect(within(dlg).getByRole('button', { name: 'Import into a new GBP account' })).toBeTruthy();
    const importBtn = within(dlg).getByRole<HTMLButtonElement>('button', { name: 'Import 0 transactions' });
    expect(importBtn.disabled).toBe(true);
    expect(importBtn.title).toBe('No row of this file is in USD, the currency of this import');

    // "Automatic" names the file's currency and clears the choice
    await user.click(currency);
    await user.click(within(dlg).getByRole('option', { name: 'Automatic (GBP, from the file)' }));
    await waitFor(() => {
      expect(patches).toHaveLength(1);
    });
    expect(patches[0]?.options).toMatchObject({ currencyFallback: '', encoding: 'auto' });
    expect(patches[0]?.accountId).toBeUndefined();
  });

  it('says why nothing can be imported, and offers no account for a text that is no currency', () => {
    const base = preview();
    expect(notReady(base, undefined)).toBe('Choose or create an account first');
    expect(notReady(preview({ missing: ['amount'] }), 'a1')).toBe('Map the date and amount columns first');
    const none = preview({
      currency: 'EUR',
      stats: {
        ...base.stats,
        rows: 0,
        otherCurrencies: [
          { currency: 'DOLLARS', rows: 5 },
          { currency: 'GBP', rows: 2 },
        ],
      },
    });
    expect(notReady(none, 'a1')).toBe('No row of this file is in EUR, the currency of this import');
    expect(notReady(preview({ stats: { ...base.stats, rows: 2, errors: 2 } }), 'a1')).toBe(
      'No row of this file can be imported',
    );
    // the largest group an account can be made for
    expect(leftOutCurrency(none)).toBe('GBP');
    expect(leftOutCurrency(base)).toBeUndefined();
  });

  it('shows the warning about a sign several currencies share with the other warnings', async () => {
    const base = preview();
    const said =
      '2 rows carry a sign that several currencies share ("$"), none of them PLN: they were read as PLN; check that the file belongs in this account';
    cur = preview({
      stats: { ...base.stats, ambiguousSigns: [{ sign: '$', rows: 2 }] },
      warnings: [{ code: 'ambiguous_currency_sign', message: said }],
    });
    const { dlg } = await openUpload();
    const line = within(dlg).getByText(said);
    expect(line.classList.contains('conn-err')).toBe(true);
    // rows were read, not left out: there is no account to offer
    expect(within(dlg).queryByRole('button', { name: /Import into a new/ })).toBeNull();
  });

  it('shows server validation errors and keeps the saved mapping', async () => {
    const headers = ['Data', 'Opis', 'Kwota', 'd', 'e', 'f', 'g', 'h', 'i', 'j'];
    cur = preview({ import: { ...preview().import, headers, columnTypes: headers.map(() => 'text' as const) } });
    const { user, dlg } = await openUpload();
    await user.click(within(dlg).getByRole('button', { name: /Column meanings/ }));
    await user.selectOptions(within(dlg).getByRole('combobox', { name: 'Date' }), '9'); // the fake server rejects it
    expect(await within(dlg).findAllByText('Column 10 does not exist in this file.')).toHaveLength(2); // banner + row
    await waitFor(() => {
      expect(within(dlg).getByRole<HTMLSelectElement>('combobox', { name: 'Date' }).value).toBe('0');
    });
  });

  it('lists the rows with errors', async () => {
    cur = preview({ stats: { ...preview().stats, errors: 2 } });
    const { user, dlg } = await openUpload();
    await user.click(within(dlg).getByRole('button', { name: '2 rows with errors' }));
    expect(await within(dlg).findByText('No date in this row')).toBeTruthy();
    expect(within(dlg).getByText('Amount is not a number')).toBeTruthy();
    await user.click(within(dlg).getByRole('button', { name: 'Show all rows' }));
    expect(await within(dlg).findByText('Shop 0')).toBeTruthy();
  });

  it('cancel deletes the preview', async () => {
    const { user, dlg, router } = await openUpload();
    await user.click(within(dlg).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/transactions/all');
    });
    expect(deleted).toEqual([IMPORT_ID]);
  });

  it('a failed commit offers Try again', async () => {
    db.accounts = [account()];
    cur = { ...cur, import: { ...cur.import, accountId: db.accounts[0]?.id ?? '' } };
    failNextCommit = true;
    const { user, dlg, router } = await openUpload();
    await user.click(within(dlg).getByRole('button', { name: 'Import 3 transactions' }));
    const err = await screen.findByText(/The database went away/);
    await user.click(within(err).getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Imported 2 transactions · 1 duplicate skipped')).toBeTruthy();
    await waitFor(() => {
      expect(router.state.location.pathname).toBe(`/transactions/${db.accounts[0]?.id ?? ''}`);
    });
    expect(commits).toBe(2);
  });
});

describe('upload queue', () => {
  it('reports a file imported before, with a link', async () => {
    server.use(
      http.post(`${API}/imports`, () =>
        problem(409, 'duplicate_file', 'Already imported.', { existingImportId: IMPORT_ID }),
      ),
    );
    const user = userEvent.setup();
    const { router } = renderApp('/');
    await screen.findByRole('heading', { name: 'Drop CSV files here' });
    act(() => {
      importFiles([csv('again.csv')]);
    });
    const msg = await screen.findByText(/again\.csv was already imported on/);
    await user.click(within(msg).getByRole('button', { name: 'Open' }));
    await waitFor(() => {
      expect(router.state.location.pathname).toBe(`/imports/${IMPORT_ID}`);
    });
  });

  it('fast path: a known layout is imported at once, with Undo', async () => {
    db.accounts = [account({ txCount: 3 })];
    fastPath = true;
    const user = userEvent.setup();
    renderApp('/');
    await waitFor(() => {
      expect(document.querySelector('.toolbar')).not.toBeNull();
    });
    act(() => {
      importFiles([csv()]);
    });
    const msg = await screen.findByText(/Imported 2 transactions · 1 duplicate skipped from wyciag\.csv/);
    expect(screen.queryByRole('dialog')).toBeNull();
    await user.click(within(msg).getByRole('button', { name: 'Undo' }));
    await waitFor(() => {
      expect(deleted).toEqual([IMPORT_ID]);
    });
    expect(await screen.findByText('Removed the import of wyciag.csv')).toBeTruthy();
  });

  it('refuses files that are not CSV', async () => {
    renderApp('/');
    await screen.findByRole('heading', { name: 'Drop CSV files here' });
    act(() => {
      importFiles([new File(['x'], 'photo.png', { type: 'image/png' })]);
    });
    expect(await screen.findByText(/Skipped 1 file that isn't CSV, TSV or TXT/)).toBeTruthy();
  });

  it('shows the position in a batch and moves to the next file', async () => {
    const user = userEvent.setup();
    renderApp('/');
    await screen.findByRole('heading', { name: 'Drop CSV files here' });
    act(() => {
      importFiles([csv('a.csv'), csv('b.csv')]);
    });
    const dlg = await screen.findByRole('dialog', { name: 'Import' });
    expect(await within(dlg).findByText(/file 1 of 2/)).toBeTruthy();
    await user.click(await within(dlg).findByRole('button', { name: 'Cancel' }));
    expect(await screen.findByText(/file 2 of 2/)).toBeTruthy();
  });
});

describe('upload target', () => {
  it('uploads into the account in view', async () => {
    db.accounts = [account({ txCount: 3 })];
    let sent: string | null = null;
    server.use(
      http.post(`${API}/imports`, async ({ request }) => {
        sent = (await request.formData()).get('accountId') as string | null;
        return HttpResponse.json(cur, { status: 201 });
      }),
    );
    renderApp(`/transactions/${db.accounts[0]?.id ?? ''}`);
    await waitFor(() => {
      expect(document.querySelector('.toolbar')).not.toBeNull();
    });
    act(() => {
      importFiles([csv()]);
    });
    // What the test is about first, the upload naming the account in view, then the window it opens.
    // As one wait for the window (five seconds for the upload, the move to /imports/:id and the
    // window's first render) it failed under load four times from 2026-11-21 to 12-04.
    await waitFor(() => {
      expect(sent).toBe(db.accounts[0]?.id);
    });
    await screen.findByRole('dialog', { name: 'Import' });
  });
});
