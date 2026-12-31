// Task 30.15 (c): every text of the import goes through src/i18n. The import window (its settings
// bar, raw lines, column meanings, role menu, preview, rows with errors and footer), the window of
// an import already stored, the queue's toasts: each is drawn in the test-only long language, where
// a word written straight into the screen keeps its plain vowels (test/untranslated.ts). What the
// test data puts on the screen (the bank's column names and cells, file and account names, codes,
// what the server writes) is passed as data.

import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { ImportChanges, ImportDetail, ImportPreview } from '../api/hooks/imports';
import { currencyLabel } from '../lib/currencies';
import { fmtDateTime } from '../lib/dates';
import { PRODUCT } from '../lib/product';
import { IMPORT_ID, preview, stagedRow } from '../test/importFixtures';
import { renderApp, warmUpApp } from '../test/render';
import { account, API, db, problem, resetDb, server } from '../test/server';
import { inLongLanguage, untranslated } from '../test/untranslated';
import { committedMessage, importFiles, reprocessedMessage, resetQueue, stepOf } from './queue';

/** The bank's own column names and cells (test/importFixtures.ts), and the file's facts. */
const FILE = ['wyciag.csv', 'Data', 'Opis', 'Kwota', 'Saldo', 'Konto', 'Shop', 'utf-8', 'ISO-8859-2'];
/** The server's words about a currency it doesn't know, shown below the interface's sentence. */
const UNKNOWN = 'the currency column says "Dollars", which is not a currency Finuance knows';
/** What a row's error says is the server's (task 30.16). */
const ROW_ERROR = 'No date in this row';
/**
 * The test's data, the key that closes a window, and the currency's name, which the browser gives
 * in the language in force (Intl), as the currency list's placeholder.
 */
let DATA: string[] = [];

const SAVINGS = '00000000-0000-4000-8000-0000000000a2';

let cur: ImportPreview;
let status: ImportDetail['status'];

/** The import as GET /imports/{id} says; a failed one without the server's words. */
function detail(): ImportDetail {
  return {
    ...cur.import,
    status,
    stats: status === 'committed' ? { rows: cur.stats.rows, new: 2, duplicates: 1 } : { rows: cur.stats.rows },
  };
}

/** Commits and reprocesses finish a moment later, as the worker's do. */
const later = (next: ImportDetail['status']) => {
  status = 'committing';
  setTimeout(() => {
    status = next;
  }, 30);
};

const lines = {
  encoding: 'utf-8',
  delimiter: ';',
  total: 5,
  lines: [
    { record: 1, fields: ['Saldo', '123,45'], status: 'preamble' },
    { record: 2, fields: ['Data', 'Opis', 'Kwota'], status: 'header' },
    { record: 3, fields: ['02.01.2025', 'Shop 0', '-10,00'], status: 'data' },
    { record: 4, fields: [''], status: 'blank' },
    { record: 5, fields: ['Saldo', '123,45'], status: 'footer_dropped' },
  ],
};

let english: () => Promise<void>;

beforeAll(async () => {
  server.listen({ onUnhandledFrame: 'error' });
  await warmUpApp();
});
beforeEach(async () => {
  resetDb();
  resetQueue();
  cur = preview();
  status = 'previewed';
  server.use(
    http.post(`${API}/imports`, () => HttpResponse.json(cur, { status: 201 })),
    http.get(`${API}/imports/:id`, () => HttpResponse.json(detail())),
    http.patch(`${API}/imports/:id`, async ({ request }) => {
      const ch = (await request.json()) as ImportChanges;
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
      // one page of the rows with errors, of more: "Show more" is offered
      const rows = only ? [stagedRow(7, { error: ROW_ERROR })] : cur.sampleRows;
      return HttpResponse.json({ rows, total: only ? 150 : rows.length });
    }),
    http.post(`${API}/imports/:id/commit`, () => {
      later('committed');
      return HttpResponse.json(detail(), { status: 202 });
    }),
    http.post(`${API}/imports/:id/reprocess`, () => {
      later('committed');
      return HttpResponse.json(detail(), { status: 202 });
    }),
    http.delete(`${API}/imports/:id`, () => new HttpResponse(null, { status: 204 })),
  );
  english = await inLongLanguage();
  DATA = [PRODUCT, ...FILE, ROW_ERROR, 'PLN', currencyLabel('PLN'), 'Esc', 'Account ••0001', 'Main account', 'Savings'];
});
afterEach(async () => {
  await english();
  server.resetHandlers();
});
afterAll(() => {
  server.close();
});

const csv = (name = 'wyciag.csv') => new File(['Data;Opis;Kwota\n'], name, { type: 'text/csv' });

/** Uploads files from the empty state and waits for the window's rows. */
async function upload(...files: File[]) {
  const view = renderApp('/');
  await screen.findByRole('heading', { name: /Dróp/ });
  act(() => {
    importFiles(files.length ? files : [csv()]);
  });
  const dlg = await screen.findByRole('dialog', { name: /Impórt/ });
  await within(dlg).findAllByText(/Shop 0/);
  return { dlg, ...view };
}

/** The text beside a button that says why it can't be pressed (aria-describedby); '' without one. */
const why = (button: HTMLElement): string => {
  const id = button.getAttribute('aria-describedby');
  return (id && document.getElementById(id)?.textContent) || '';
};

/** The toast on screen once it says `text`. */
async function toastSaying(text: RegExp): Promise<Element> {
  await screen.findByText(text);
  const el = document.querySelector('.toast');
  if (!el) throw new Error('no toast');
  return el;
}

describe('the import window in the long language', () => {
  it('an upload into a new account, first of a batch: the bar, the raw lines and the footer', async () => {
    // an account of the person's already: a new one can still be left for it
    db.accounts = [account()];
    const { dlg } = await upload(csv(), csv('second.csv'));
    // the batch's step, the new account's field with the line under it, every option of every list
    expect(within(dlg).getByText(/fílé 1 óf 2/)).toBeTruthy();
    expect(within(dlg).getByRole('textbox', { name: /Néw áccóúnt námé/ })).toBeTruthy();
    expect(within(dlg).getByText(/Thís áccóúnt ís créátéd whén yóú ímpórt/)).toBeTruthy();
    expect(within(dlg).getByRole('button', { name: /Píck éxístíng/ })).toBeTruthy();
    const raw = within(dlg).getByRole('listbox', { name: /Ráw fílé línés/ });
    await waitFor(() => {
      expect(within(raw).getAllByRole('option')).toHaveLength(lines.lines.length);
    });
    expect(untranslated(dlg, [...DATA, 'second.csv'])).toEqual([]);

    // the column meanings, as detected, in one signed column
    fireEvent.click(within(dlg).getByRole('button', { name: /Cólúmn méáníngs/ }));
    expect(within(dlg).getByRole('combobox', { name: /Ámóúnt \(sígnéd\)/ })).toBeTruthy();
    expect(within(dlg).getAllByText(/détéctéd/)).toHaveLength(3);
    expect(untranslated(dlg, [...DATA, 'second.csv'])).toEqual([]);
  });

  it('an upload into an existing account, with every count of the preview and the role menu', async () => {
    db.accounts = [account(), account({ id: SAVINGS, name: 'Savings' })];
    const headers = ['Data', 'Opis', 'Kwota', 'Saldo', 'Konto'];
    const rows = Array.from({ length: 50 }, (_, i) =>
      stagedRow(i, i === 1 ? { duplicate: true } : i === 2 ? { error: ROW_ERROR } : {}),
    );
    const base = preview({}, 80);
    cur = {
      ...base,
      import: {
        ...base.import,
        headers,
        columnTypes: ['date', 'text', 'number', 'number', 'text'],
        // the payee left to "Use detected meanings", one column ignored, one not mapped
        mapping: {
          bookedOn: { index: 0, header: 'Data' },
          amount: { index: 2, header: 'Kwota' },
          ignore: [{ index: 3, header: 'Saldo' }],
        },
        options: { ...base.import.options, headerRow: 'none', skipRows: 2 },
      },
      // no account chosen yet: the one the file names is offered
      suggestedAccount: { id: SAVINGS },
      stats: {
        ...base.stats,
        errors: 2,
        dropped: 1,
        duplicatesEstimate: 1,
        newEstimate: 76,
        otherCurrencies: [{ currency: 'USD', rows: 2 }],
        ambiguousSigns: [{ sign: 'kr', rows: 4 }],
      },
      sampleRows: rows,
      dateOrder: 'mdy',
      // every warning: the web app says them from the preview's numbers (task 30.16)
      warnings: [
        'other_currencies',
        'ambiguous_currency_sign',
        'row_errors',
        'rows_dropped',
        'mapping_incomplete',
        'unknown_currency',
      ].map((code) => ({ code, message: code === 'unknown_currency' ? UNKNOWN : `the server's words for ${code}` })),
    };
    // the file doesn't show its decimal mark
    delete cur.decimalMark;
    const { dlg } = await upload();
    expect(within(dlg).getByLabelText(/Dátá stárts át rów/)).toBeTruthy();
    expect(within(dlg).getByText(/25 róws ín bétwéén/)).toBeTruthy();
    expect(within(dlg).getByRole('button', { name: /Usé détéctéd méáníngs/ })).toBeTruthy();
    // what each column means: detected, ignored, not mapped; a row there already
    expect(within(dlg).getByText(/áútó: \[Námé/)).toBeTruthy();
    expect(within(dlg).getByText(/ígnóréd/)).toBeTruthy();
    expect(within(dlg).getByText(/nót máppéd/)).toBeTruthy();
    expect(within(dlg).getByText(/dúplícáté/)).toBeTruthy();
    expect(dlg.querySelectorAll('.conn-err')).toHaveLength(6);
    expect(within(dlg).getByText(/4 róws cárry á sígn thát sévérál cúrréncíés sháré \(kr\)/)).toBeTruthy();
    // the file names no currency of its own: "Automatic" says the one in force
    expect(within(dlg).getByRole<HTMLInputElement>('combobox', { name: /Cúrréncy/ }).value).toMatch(
      /Áútómátíc \(PLN\)/,
    );
    // no account is chosen: the line under the list and the text beside Import say so
    expect(within(dlg).getByText(/Chóósé án áccóúnt ór créáté á néw óné/)).toBeTruthy();
    expect(within(dlg).getByText(/Chóósé ór créáté án áccóúnt fírst/)).toBeTruthy();
    // the second line of the unknown currency's warning is the server's own; "kr" is the file's sign;
    // the dollar's name is the browser's (the import is read in dollars for the new account)
    const data = [...DATA, currencyLabel('USD'), 'USD', UNKNOWN, 'kr'];
    expect(untranslated(dlg, data)).toEqual([]);

    // the rows left out can go into a new account of their currency, which has no name yet; back
    // to the existing ones
    fireEvent.click(within(dlg).getByRole('button', { name: /Impórt íntó á néw USD áccóúnt/ }));
    expect(within(dlg).getByText(/Néw USD áccóúnt/)).toBeTruthy();
    expect(within(dlg).getByText(/Gívé thé néw áccóúnt á námé/)).toBeTruthy();
    expect(within(dlg).getByText(/Námé thé néw áccóúnt fírst/)).toBeTruthy();
    expect(untranslated(dlg, data)).toEqual([]);
    fireEvent.click(within(dlg).getByRole('button', { name: /Píck éxístíng/ }));

    // an account chosen: the footer counts what is new and what is there already
    fireEvent.change(within(dlg).getByRole('combobox', { name: /Áccóúnt/ }), { target: { value: SAVINGS } });
    await within(dlg).findByText(/76 néw/);
    expect(untranslated(dlg, data)).toEqual([]);
    // The choice goes to the server after the editor's pause, while the steps below run. The test
    // waits until the server has it: a request still on its way when the test ended was answered
    // during the next one, whose first import then had this account and showed the list instead
    // of the new account's name.
    await waitFor(() => {
      expect(cur.import.accountId).toBe(SAVINGS);
    });
    expect(cur.import.options.currencyFallback ?? '').toBe('');

    fireEvent.click(within(dlg).getByRole('button', { name: /Opis/ }));
    const menu = await screen.findByRole('menu', { name: /Méáníng óf Opis/ });
    expect(within(menu).getByRole('menuitem', { name: /Námé — páyéé/ }).textContent).toMatch(/áútó/);
    expect(untranslated(menu, DATA)).toEqual([]);
    fireEvent.keyDown(menu, { key: 'Escape' });

    // the rows with errors, one page of more
    fireEvent.click(within(dlg).getByRole('button', { name: /2 róws wíth érrórs/ }));
    await within(dlg).findByRole('button', { name: /Shów móré/ });
    expect(untranslated(dlg, data)).toEqual([]);
  });

  it('a first import, with no account yet: the new account, and an import that goes wrong after it was made', async () => {
    // the file names no account of its own: the name is made from the file's
    cur = { ...cur, suggestedAccount: {} };
    const made = account({ id: SAVINGS, name: 'Wyciag' });
    server.use(
      http.post(`${API}/accounts`, () => {
        db.accounts = [made];
        return HttpResponse.json(made, { status: 201 });
      }),
      // the file reads in another currency once it has its account
      http.patch(`${API}/imports/:id`, async ({ request }) => {
        const ch = (await request.json()) as ImportChanges;
        cur = {
          ...cur,
          import: { ...cur.import, ...(ch.accountId ? { accountId: ch.accountId } : {}) },
          currency: 'EUR',
        };
        return HttpResponse.json(cur);
      }),
    );
    const { dlg } = await upload();
    const name = within(dlg).getByRole<HTMLInputElement>('textbox', { name: /Néw áccóúnt námé/ });
    expect(name.value).toBe('Wyciag');
    expect(within(dlg).getByText(/Thís áccóúnt ís créátéd whén yóú ímpórt/)).toBeTruthy();
    const data = [...DATA, 'Wyciag', 'EUR', currencyLabel('EUR')];
    expect(untranslated(dlg, data)).toEqual([]);

    // without a name: the line under the field and the reason beside the button
    fireEvent.change(name, { target: { value: '' } });
    expect(within(dlg).getByText(/Gívé thé néw áccóúnt á námé/)).toBeTruthy();
    const go = within(dlg).getByRole('button', { name: /Impórt 3 tránsáctíóns/ });
    expect(why(go)).toMatch(/Námé thé néw áccóúnt fírst/);
    expect(untranslated(dlg, data)).toEqual([]);

    // a name again, and Import: the account is made, and the file then reads differently in it
    fireEvent.change(name, { target: { value: 'Wyciag' } });
    fireEvent.click(go);
    await within(dlg).findByText(/Thé fílé réáds dífféréntly ín thé néw áccóúnt/);
    expect(within(dlg).getByText(/Thé áccóúnt “Wyciag” wás créátéd ánd stáys séléctéd/)).toBeTruthy();
    expect(untranslated(dlg, data)).toEqual([]);
  });

  it("the name offered for a first account when the file's name says nothing", async () => {
    cur = { ...cur, suggestedAccount: {}, import: { ...cur.import, filename: '_.csv' } };
    const { dlg } = await upload();
    expect(within(dlg).getByRole<HTMLInputElement>('textbox', { name: /Néw áccóúnt námé/ }).value).toMatch(
      /^\[Áccóúnt/,
    );
  });

  it('a statement in another currency than its account: the fixed currency and why nothing is imported', async () => {
    db.accounts = [account({ txCount: 3 })];
    const base = preview();
    cur = {
      ...base,
      import: { ...base.import, accountId: db.accounts[0]?.id ?? '' },
      suggestedAccount: {},
      currencyFixed: true,
      fileCurrency: 'USD',
      stats: { ...base.stats, rows: 0, newEstimate: 0, otherCurrencies: [{ currency: 'USD', rows: 3 }] },
      warnings: [{ code: 'other_currencies', message: "the server's words for other_currencies" }],
    };
    // an account with transactions: the table is on the screen, not the empty state upload() waits for
    renderApp('/');
    await waitFor(() => {
      expect(document.querySelector('.toolbar')).not.toBeNull();
    });
    act(() => {
      importFiles([csv()]);
    });
    const dlg = await screen.findByRole('dialog', { name: /Impórt/ });
    await within(dlg).findAllByText(/Shop 0/);
    // the line under the currency, and the reason beside the button that can't be pressed
    expect(within(dlg).getByText(/Thís áccóúnt hás tránsáctíóns ín PLN/)).toBeTruthy();
    expect(why(within(dlg).getByRole('button', { name: /Impórt 0 tránsáctíóns/ }))).toMatch(
      /Nó rów óf thís fílé ís ín PLN, thé cúrréncy óf thís ímpórt/,
    );
    const data = [...DATA, 'USD'];
    expect(untranslated(dlg, data)).toEqual([]);

    // a new account over the chosen one waits for Import, like any other: the line and the reason
    fireEvent.click(within(dlg).getByRole('button', { name: /Impórt íntó á néw USD áccóúnt/ }));
    expect(within(dlg).getByText(/Néw USD áccóúnt/)).toBeTruthy();
    expect(within(dlg).getByText(/Gívé thé néw áccóúnt á námé/)).toBeTruthy();
    expect(why(within(dlg).getByRole('button', { name: /Impórt 0 tránsáctíóns/ }))).toMatch(
      /Námé thé néw áccóúnt fírst/,
    );
    expect(untranslated(dlg, data)).toEqual([]);
    fireEvent.click(within(dlg).getByRole('button', { name: /Píck éxístíng/ }));

    // rows that can't be read are another reason; and a file that names its currency says so
    cur = {
      ...base,
      import: { ...base.import, accountId: db.accounts[0]?.id ?? '' },
      suggestedAccount: {},
      fileCurrency: 'PLN',
      stats: { ...base.stats, errors: base.stats.rows },
    };
    fireEvent.click(within(dlg).getByRole('checkbox', { name: /Skíp súmmáry/ }));
    await waitFor(() => {
      expect(why(within(dlg).getByRole('button', { name: /Impórt 0 tránsáctíóns/ }))).toMatch(
        /Nó rów óf thís fílé cán bé ímpórtéd/,
      );
    });
    expect(within(dlg).getByRole<HTMLInputElement>('combobox', { name: /Cúrréncy/ }).value).toMatch(
      /Áútómátíc \(PLN, fróm thé fílé\)/,
    );
    expect(untranslated(dlg, data)).toEqual([]);
  });

  it('the column meanings, read from a profile, in two columns of money out and in', async () => {
    const base = preview();
    cur = {
      ...base,
      import: {
        ...base.import,
        mappingSource: 'profile',
        mapping: { bookedOn: { index: 0, header: 'Data' }, ignore: [] },
        options: { ...base.import.options, amountMode: 'debit_credit', debitColumn: { index: 2, header: 'Kwota' } },
      },
      missing: ['credit'],
    };
    const { dlg } = await upload();
    // a missing meaning opens the column meanings by itself
    expect(within(dlg).getByRole('combobox', { name: /Ámóúnt — óútflów \/ débít/ })).toBeTruthy();
    expect(within(dlg).getByRole('combobox', { name: /Ámóúnt — ínflów \/ crédít/ })).toBeTruthy();
    expect(untranslated(dlg, DATA)).toEqual([]);
  });

  it('a file still being read, then a server that does not answer', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    server.use(
      http.patch(`${API}/imports/:id`, async () => {
        await gate;
        return HttpResponse.error();
      }),
    );
    renderApp(`/imports/${IMPORT_ID}`);
    const dlg = await screen.findByRole('dialog', { name: /Impórt/ });
    await within(dlg).findByText(/Réádíng thé fílé/);
    expect(untranslated(dlg, DATA)).toEqual([]);
    release();
    await within(dlg).findByText(/Cán't réách thé/);
    expect(untranslated(dlg, DATA)).toEqual([]);
  });

  it('an import stored already: its settings and Reprocess', async () => {
    db.accounts = [account()];
    status = 'committed';
    cur = { ...cur, import: { ...cur.import, accountId: db.accounts[0]?.id ?? '' } };
    renderApp(`/imports/${IMPORT_ID}`);
    const dlg = await screen.findByRole('dialog', { name: /Impórt séttíngs/ });
    const reprocess = await within(dlg).findByRole('button', { name: /Réprócéss/ });
    expect(within(dlg).getByText(/Róws ás ímpórtéd/)).toBeTruthy();
    expect(untranslated(dlg, DATA)).toEqual([]);

    fireEvent.click(reprocess);
    const toast = await toastSaying(/Réprócésséd: 2 tránsáctíóns/);
    expect(untranslated(toast, DATA)).toEqual([]);
  });

  it('a failed import, without a word from the server', async () => {
    db.accounts = [account()];
    status = 'failed';
    cur = { ...cur, import: { ...cur.import, accountId: db.accounts[0]?.id ?? '' } };
    renderApp(`/imports/${IMPORT_ID}`);
    const dlg = await screen.findByRole('dialog', { name: /Impórt séttíngs/ });
    const alert = await within(dlg).findByRole('alert');
    expect(alert.textContent).toMatch(/Thé ímpórt fáíléd/);
    expect(untranslated(dlg, DATA)).toEqual([]);
  });

  it('the import committed from the window', async () => {
    db.accounts = [account()];
    cur = { ...cur, import: { ...cur.import, accountId: db.accounts[0]?.id ?? '' } };
    const { dlg } = await upload();
    const go = within(dlg).getByRole('button', { name: /Impórt 3 tránsáctíóns/ });
    await waitFor(() => {
      expect((go as HTMLButtonElement).disabled).toBe(false);
    });
    fireEvent.click(go);
    const toast = await toastSaying(/Impórtéd 2 tránsáctíóns/);
    expect(untranslated(toast, DATA)).toEqual([]);
  });
});

describe("the upload queue's toasts in the long language", () => {
  it('files that are not CSV', async () => {
    renderApp('/');
    await screen.findByRole('heading', { name: /Dróp/ });
    act(() => {
      importFiles([new File(['x'], 'a.png', { type: 'image/png' }), new File(['x'], 'b.png', { type: 'image/png' })]);
    });
    const toast = await toastSaying(/Skíppéd 2 fílés/);
    expect(untranslated(toast, DATA)).toEqual([]);
  });

  it('a file imported before, with and without the date of that import', async () => {
    server.use(
      http.post(`${API}/imports`, () =>
        problem(409, 'duplicate_file', 'Already imported.', { existingImportId: IMPORT_ID }),
      ),
    );
    renderApp('/');
    await screen.findByRole('heading', { name: /Dróp/ });
    act(() => {
      importFiles([csv()]);
    });
    let toast = await toastSaying(/wás álréády ímpórtéd ón/);
    // the date is the browser's (Intl)
    expect(untranslated(toast, [...DATA, fmtDateTime(cur.import.createdAt)])).toEqual([]);

    server.use(http.get(`${API}/imports/:id`, () => problem(404, 'not_found')));
    act(() => {
      importFiles([csv('again.csv')]);
    });
    toast = await toastSaying(/again\.csv wás álréády ímpórtéd\./);
    expect(untranslated(toast, [...DATA, 'again.csv'])).toEqual([]);
  });

  it('a file the server refuses', async () => {
    server.use(http.post(`${API}/imports`, () => problem(422, 'empty_file', 'This file has no rows.')));
    renderApp('/');
    await screen.findByRole('heading', { name: /Dróp/ });
    act(() => {
      importFiles([csv()]);
    });
    // the server's words are its own (task 30.16); the sentence around them is ours
    const toast = await toastSaying(/^\[wyciag\.csv: This file has no rows\./);
    expect(untranslated(toast, [...DATA, 'This file has no rows.'])).toEqual([]);
  });

  it('the fast path: imported at once, with Review and Undo; and one that did not finish', async () => {
    db.accounts = [account({ txCount: 3 })];
    server.use(
      http.post(`${API}/imports`, () => {
        cur = { ...cur, import: { ...cur.import, accountId: db.accounts[0]?.id ?? '' } };
        later('committed');
        return HttpResponse.json(cur, { status: 202 });
      }),
    );
    renderApp('/');
    await waitFor(() => {
      expect(document.querySelector('.toolbar')).not.toBeNull();
    });
    act(() => {
      importFiles([csv()]);
    });
    let toast = await toastSaying(/Impórtéd 2 tránsáctíóns .*\] · \[1 dúplícáté skíppéd fróm wyciag\.csv/);
    expect(untranslated(toast, DATA)).toEqual([]);
    fireEvent.click(within(toast as HTMLElement).getByRole('button', { name: /Undó/ }));
    toast = await toastSaying(/Rémóvéd thé ímpórt óf wyciag\.csv/);
    expect(untranslated(toast, DATA)).toEqual([]);

    // the server failed the commit without a word of its own
    server.use(
      http.post(`${API}/imports`, () => {
        later('failed');
        return HttpResponse.json(cur, { status: 202 });
      }),
    );
    act(() => {
      importFiles([csv('late.csv')]);
    });
    toast = await toastSaying(/late\.csv: \[thé ímpórt díd nót fínísh/);
    expect(untranslated(toast, [...DATA, 'late.csv'])).toEqual([]);
  });

  it('what the queue says in words of its own', () => {
    const imp = { ...preview().import, status: 'committed', stats: { new: 1, duplicates: 0 } } as ImportDetail;
    const said = [
      committedMessage(imp),
      committedMessage(imp, 'wyciag.csv'),
      reprocessedMessage(imp),
      stepOf(
        [
          { key: 1, name: 'a.csv', status: 'preview', importId: IMPORT_ID },
          { key: 2, name: 'b.csv', status: 'waiting' },
        ],
        IMPORT_ID,
      ) ?? '',
    ];
    for (const words of said) expect(words).toMatch(/^\[/);
  });
});
