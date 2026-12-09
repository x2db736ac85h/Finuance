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
/** The commit request itself is refused once (503), the import staying a preview. */
let refuseNextCommit: boolean;
/** The next PATCH that gives the import an account is refused (500). */
let failNextAttach: boolean;
/** The server's fast path (autoCommit=true commits a known layout). */
let fastPath: boolean;
let uploads: number;
/** What POST /accounts was sent, and the order of the requests that make and commit an import. */
let created: { name: string; currency?: string }[];
let log: ('account' | 'patch' | 'commit')[];

/** The account the fake server makes. */
const NEW_ID = '00000000-0000-4000-8000-0000000000a9';
/** What the window says of an account it made when the import then went wrong. */
const madeLine = (name: string) =>
  `The account “${name}” was created and stays selected: importing again does not create another.`;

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
  refuseNextCommit = false;
  failNextAttach = false;
  fastPath = false;
  uploads = 0;
  created = [];
  log = [];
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
      log.push('patch');
      if (ch.accountId && failNextAttach) {
        failNextAttach = false;
        return problem(500, 'internal', 'The server could not read the file again.');
      }
      if (ch.mapping?.bookedOn?.index === 9) {
        return problem(422, 'validation_failed', 'Invalid mapping.', {
          errors: [{ field: 'mapping.bookedOn', message: 'Column 10 does not exist in this file.' }],
        });
      }
      // null takes the import's account away
      const { accountId: had, ...rest } = cur.import;
      const accountId = ch.accountId === null ? undefined : (ch.accountId ?? had);
      cur = {
        ...cur,
        import: {
          ...rest,
          ...(accountId ? { accountId } : {}),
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
      log.push('commit');
      if (refuseNextCommit) {
        refuseNextCommit = false;
        return problem(503, 'unavailable', 'The server is busy. Try again in a moment.');
      }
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
      const body = (await request.json()) as { name: string; currency?: string };
      created.push(body);
      log.push('account');
      const a = account({ id: NEW_ID, name: body.name, ...(body.currency ? { currency: body.currency } : {}) });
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

/** The text an element is described by (aria-describedby), '' without one. */
const describedBy = (el: HTMLElement): string => {
  const id = el.getAttribute('aria-describedby');
  return (id && document.getElementById(id)?.textContent) || '';
};

/** The footer's chip for a required field: "✓ Account" or "! Account". */
const chip = (dlg: HTMLElement, label: string): string =>
  [...dlg.querySelectorAll('.imp-req span')].find((s) => s.textContent.endsWith(` ${label}`))?.textContent ?? '';

/** Opens a file while the person has accounts: the table is on the screen, not the empty state. */
async function openUploadOverTable() {
  const user = userEvent.setup();
  const view = renderApp('/');
  await waitFor(() => {
    expect(document.querySelector('.toolbar')).not.toBeNull();
  });
  act(() => {
    importFiles([csv()]);
  });
  const dlg = await screen.findByRole('dialog', { name: 'Import' });
  return { user, dlg, ...view };
}

describe('import window', () => {
  it('with no account yet, names a new one, and Import makes it and then imports', async () => {
    const { user, dlg, router } = await openUpload();
    expect(router.state.location.pathname).toBe(`/imports/${IMPORT_ID}`);
    expect(within(dlg).getByText(/wyciag\.csv/)).toBeTruthy();

    // the window opens on "New account", with the name the server made from the file's account number
    const name = within(dlg).getByRole<HTMLInputElement>('textbox', { name: 'New account name' });
    expect(name.value).toBe('Account ••0001');
    // the line under the name says what Import will do; the account is not made by a button of its own
    expect(describedBy(name)).toBe('This account is created when you import.');
    expect(name.getAttribute('aria-invalid')).toBeNull();
    expect(within(dlg).queryByRole('button', { name: 'Create' })).toBeNull();
    expect(within(dlg).queryByRole('button', { name: 'Pick existing' })).toBeNull();
    expect(chip(dlg, 'Account')).toBe('✓ Account');
    // ready to confirm: nothing stands in the way of Import, and nothing was made yet
    const importBtn = within(dlg).getByRole<HTMLButtonElement>('button', { name: 'Import 3 transactions' });
    expect(importBtn.disabled).toBe(false);
    expect(describedBy(importBtn)).toBe('');
    expect(created).toEqual([]);

    await user.click(importBtn);
    expect(await screen.findByText('Imported 2 transactions · 1 duplicate skipped')).toBeTruthy();
    await waitFor(() => {
      expect(router.state.location.pathname).toBe(`/transactions/${NEW_ID}`);
    });
    // the account first, in the currency the preview was read in; the import takes it; the commit: once each
    expect(created).toEqual([{ name: 'Account ••0001', currency: 'PLN' }]);
    expect(patches).toEqual([{ accountId: NEW_ID }]);
    expect(log).toEqual(['account', 'patch', 'commit']);
    expect(commits).toBe(1);
  });

  it("with no account yet and no name from the server, proposes one from the file's name", async () => {
    // what the sample statements are like: no column names the person's own account
    cur = preview({ suggestedAccount: {} });
    const { user, dlg } = await openUpload();
    const name = within(dlg).getByRole<HTMLInputElement>('textbox', { name: 'New account name' });
    expect(name.value).toBe('Wyciag');
    const importBtn = within(dlg).getByRole<HTMLButtonElement>('button', { name: 'Import 3 transactions' });
    expect(importBtn.disabled).toBe(false);
    expect(describedBy(name)).toBe('This account is created when you import.');
    // a name typed over the proposal is the one the account gets
    await user.clear(name);
    await user.type(name, 'Everyday');
    await user.click(importBtn);
    expect(await screen.findByText('Imported 2 transactions · 1 duplicate skipped')).toBeTruthy();
    expect(created).toEqual([{ name: 'Everyday', currency: 'PLN' }]);
  });

  it("proposes the word Account when the file's name says nothing", async () => {
    cur = preview({ suggestedAccount: {}, import: { ...preview().import, filename: '_.csv' } });
    const { dlg } = await openUpload();
    expect(within(dlg).getByRole<HTMLInputElement>('textbox', { name: 'New account name' }).value).toBe('Account');
    expect(within(dlg).getByRole<HTMLButtonElement>('button', { name: 'Import 3 transactions' }).disabled).toBe(false);
  });

  it('a new account without a name: the line under it and the text beside Import say so', async () => {
    const { user, dlg } = await openUpload();
    const name = within(dlg).getByRole<HTMLInputElement>('textbox', { name: 'New account name' });
    await user.clear(name);
    expect(name.getAttribute('aria-invalid')).toBe('true');
    expect(describedBy(name)).toBe('Give the new account a name.');
    const importBtn = within(dlg).getByRole<HTMLButtonElement>('button', { name: 'Import 3 transactions' });
    expect(importBtn.disabled).toBe(true);
    expect(importBtn.title).toBe('');
    expect(describedBy(importBtn)).toBe('Name the new account first');
    expect(chip(dlg, 'Account')).toBe('! Account');
    // Enter in the name makes no account
    await user.type(name, 'Daily{Enter}');
    expect(importBtn.disabled).toBe(false);
    expect(describedBy(importBtn)).toBe('');
    expect(created).toEqual([]);
  });

  it('with accounts but none chosen, says so under the list and beside Import', async () => {
    db.accounts = [account()];
    cur = preview({ suggestedAccount: {} });
    const { user, dlg } = await openUpload();
    await within(dlg).findByText('Shop 0');
    // the list, as before: nothing is proposed while the person has accounts
    const list = within(dlg).getByRole<HTMLSelectElement>('combobox', { name: 'Account' });
    expect(list.selectedOptions[0]?.textContent).toBe('Choose an account…');
    expect(within(dlg).queryByRole('textbox', { name: 'New account name' })).toBeNull();
    expect(list.getAttribute('aria-invalid')).toBe('true');
    expect(describedBy(list)).toBe('Choose an account or create a new one.');
    const importBtn = within(dlg).getByRole<HTMLButtonElement>('button', { name: 'Import 3 transactions' });
    expect(importBtn.disabled).toBe(true);
    // the reason is text on the screen, tied to the button; no hover text holds it
    expect(importBtn.title).toBe('');
    expect(describedBy(importBtn)).toBe('Choose or create an account first');
    expect(within(dlg).getByText('Choose or create an account first')).toBeTruthy();
    expect(chip(dlg, 'Account')).toBe('! Account');

    await user.selectOptions(list, db.accounts[0]?.id ?? '');
    await waitFor(() => {
      expect(importBtn.disabled).toBe(false);
    });
    expect(list.getAttribute('aria-invalid')).toBeNull();
    expect(describedBy(list)).toBe('');
    expect(describedBy(importBtn)).toBe('');
    expect(within(dlg).queryByText('Choose or create an account first')).toBeNull();
    expect(chip(dlg, 'Account')).toBe('✓ Account');
  });

  it('"New account…" with none chosen waits for Import; "Pick existing" goes back to the list', async () => {
    db.accounts = [account()];
    cur = preview({ suggestedAccount: {} });
    const { user, dlg } = await openUpload();
    await within(dlg).findByText('Shop 0');
    await user.selectOptions(within(dlg).getByRole('combobox', { name: 'Account' }), 'New account…');
    const name = within(dlg).getByRole<HTMLInputElement>('textbox', { name: 'New account name' });
    // nothing is proposed beside the person's own accounts: the name is theirs to give
    expect(name.value).toBe('');
    expect(describedBy(name)).toBe('Give the new account a name.');
    expect(within(dlg).queryByRole('button', { name: 'Create' })).toBeNull();
    await user.type(name, 'Savings');
    expect(describedBy(name)).toBe('This account is created when you import.');
    await user.click(within(dlg).getByRole('button', { name: 'Pick existing' }));
    expect(within(dlg).getByRole('combobox', { name: 'Account' })).toBeTruthy();
    expect(created).toEqual([]);

    // and again, through to the import
    await user.selectOptions(within(dlg).getByRole('combobox', { name: 'Account' }), 'New account…');
    await user.click(within(dlg).getByRole('button', { name: 'Import 3 transactions' }));
    expect(await screen.findByText('Imported 2 transactions · 1 duplicate skipped')).toBeTruthy();
    expect(created).toEqual([{ name: 'Savings', currency: 'PLN' }]);
    expect(log).toEqual(['account', 'patch', 'commit']);
  });

  /** A file dropped into an account that has payments: the list, with that account chosen. */
  async function openOverChosen() {
    const existing = account({ txCount: 3 });
    db.accounts = [existing];
    cur = preview({ import: { ...preview().import, accountId: existing.id }, suggestedAccount: {} });
    const opened = await openUploadOverTable();
    await within(opened.dlg).findByText('Shop 0');
    return { existing, ...opened };
  }

  it('over a chosen account, "New account…" takes the account from the import and waits for Import', async () => {
    const { user, dlg } = await openOverChosen();
    await user.selectOptions(within(dlg).getByRole('combobox', { name: 'Account' }), 'New account…');
    // the import lets go of its account, so that the file is read as for a new one; nothing is made
    await waitFor(() => {
      expect(patches).toEqual([{ accountId: null }]);
    });
    const name = within(dlg).getByRole<HTMLInputElement>('textbox', { name: 'New account name' });
    expect(within(dlg).queryByRole('button', { name: 'Create' })).toBeNull();
    const importBtn = within(dlg).getByRole<HTMLButtonElement>('button', { name: 'Import 3 transactions' });
    expect(importBtn.disabled).toBe(true);
    expect(describedBy(importBtn)).toBe('Name the new account first');
    expect(describedBy(name)).toBe('Give the new account a name.');
    await user.type(name, 'Second');
    expect(describedBy(name)).toBe('This account is created when you import.');
    // Enter in the name makes nothing either
    await user.keyboard('{Enter}');
    expect(created).toEqual([]);
    expect(commits).toBe(0);

    await waitFor(() => {
      expect(importBtn.disabled).toBe(false);
    });
    await user.click(importBtn);
    await waitFor(() => {
      expect(commits).toBe(1);
    });
    // Import made the account, gave it to the import and committed, in that order
    expect(created).toEqual([{ name: 'Second', currency: cur.currency }]);
    expect(patches).toEqual([{ accountId: null }, { accountId: NEW_ID }]);
    expect(log).toEqual(['patch', 'account', 'patch', 'commit']);
    // the import ends before the next test starts (the fake server commits a moment later)
    expect(await screen.findByText('Imported 2 transactions · 1 duplicate skipped')).toBeTruthy();
  });

  it('over a chosen account, "Pick existing" puts the account back, and nothing was made', async () => {
    const { user, dlg, existing } = await openOverChosen();
    await user.selectOptions(within(dlg).getByRole('combobox', { name: 'Account' }), 'New account…');
    await waitFor(() => {
      expect(patches).toEqual([{ accountId: null }]);
    });
    await user.type(within(dlg).getByRole('textbox', { name: 'New account name' }), 'Second');
    await user.click(within(dlg).getByRole('button', { name: 'Pick existing' }));
    await waitFor(() => {
      expect(patches).toEqual([{ accountId: null }, { accountId: existing.id }]);
    });
    expect(within(dlg).getByRole<HTMLSelectElement>('combobox', { name: 'Account' }).value).toBe(existing.id);
    expect(within(dlg).getByRole<HTMLButtonElement>('button', { name: 'Import 3 transactions' }).disabled).toBe(false);
    expect(created).toEqual([]);
  });

  it('over a chosen account, a new account that is cancelled leaves no account behind', async () => {
    const { user, dlg } = await openOverChosen();
    await user.selectOptions(within(dlg).getByRole('combobox', { name: 'Account' }), 'New account…');
    await waitFor(() => {
      expect(patches).toEqual([{ accountId: null }]);
    });
    await user.type(within(dlg).getByRole('textbox', { name: 'New account name' }), 'Second');
    await user.click(within(dlg).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => {
      expect(deleted).toEqual([IMPORT_ID]);
    });
    expect(created).toEqual([]);
    expect(commits).toBe(0);
  });

  it('a new account named over a chosen one whose import could not let go: Import asks again first', async () => {
    const { user, dlg } = await openOverChosen();
    let refused = false;
    server.use(
      http.patch(`${API}/imports/:id`, async ({ request }) => {
        const ch = (await request.json()) as ImportChanges;
        patches.push(ch);
        log.push('patch');
        if (ch.accountId === null && !refused) {
          refused = true;
          return problem(500, 'internal', 'The server could not read the file again.');
        }
        const { accountId: had, ...rest } = cur.import;
        const accountId = ch.accountId === null ? undefined : (ch.accountId ?? had);
        cur = { ...cur, import: { ...rest, ...(accountId ? { accountId } : {}) } };
        return HttpResponse.json(cur);
      }),
    );
    await user.selectOptions(within(dlg).getByRole('combobox', { name: 'Account' }), 'New account…');
    await within(dlg).findByText('The server could not read the file again.');
    await user.type(within(dlg).getByRole('textbox', { name: 'New account name' }), 'Second');
    await user.click(within(dlg).getByRole('button', { name: 'Import 3 transactions' }));
    await waitFor(() => {
      expect(commits).toBe(1);
    });
    // the account is let go first, then the new one is made and given: never into the old account
    expect(patches).toEqual([{ accountId: null }, { accountId: null }, { accountId: NEW_ID }]);
    expect(log).toEqual(['patch', 'patch', 'account', 'patch', 'commit']);
    // the import ends before the next test starts (the fake server commits a moment later)
    expect(await screen.findByText('Imported 2 transactions · 1 duplicate skipped')).toBeTruthy();
    expect(created).toHaveLength(1);
  });

  it('a commit refused after the account was made keeps the account, and Import makes no second one', async () => {
    refuseNextCommit = true;
    const { user, dlg, router } = await openUpload();
    const importBtn = within(dlg).getByRole<HTMLButtonElement>('button', { name: 'Import 3 transactions' });
    await user.click(importBtn);
    // the refusal, and what became of the account
    expect(await within(dlg).findByText(/The server is busy/)).toBeTruthy();
    expect(within(dlg).getByText(madeLine('Account ••0001'))).toBeTruthy();
    // the window can be used: the list of accounts with the new one chosen, and Import again
    await waitFor(() => {
      expect(within(dlg).getByRole<HTMLSelectElement>('combobox', { name: 'Account' }).value).toBe(NEW_ID);
    });
    expect(within(dlg).queryByRole('textbox', { name: 'New account name' })).toBeNull();
    expect(importBtn.disabled).toBe(false);
    await user.click(importBtn);
    expect(await screen.findByText('Imported 2 transactions · 1 duplicate skipped')).toBeTruthy();
    await waitFor(() => {
      expect(router.state.location.pathname).toBe(`/transactions/${NEW_ID}`);
    });
    expect(created).toHaveLength(1);
    expect(log).toEqual(['account', 'patch', 'commit', 'commit']);
  });

  it('an import that fails in the worker after the account was made: Try again makes no second one', async () => {
    failNextCommit = true;
    const { user, dlg } = await openUpload();
    await user.click(within(dlg).getByRole('button', { name: 'Import 3 transactions' }));
    const err = await screen.findByText(/The database went away/);
    expect(screen.getByText(madeLine('Account ••0001'))).toBeTruthy();
    await user.click(within(err).getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Imported 2 transactions · 1 duplicate skipped')).toBeTruthy();
    expect(created).toHaveLength(1);
    expect(commits).toBe(2);
  });

  it('an account the import could not take yet stays chosen, and Import gives it again', async () => {
    failNextAttach = true;
    const { user, dlg } = await openUpload();
    const importBtn = within(dlg).getByRole<HTMLButtonElement>('button', { name: 'Import 3 transactions' });
    await user.click(importBtn);
    expect(await within(dlg).findByText(/The server could not read the file again/)).toBeTruthy();
    expect(within(dlg).getByText(madeLine('Account ••0001'))).toBeTruthy();
    expect(commits).toBe(0);
    await waitFor(() => {
      expect(within(dlg).getByRole<HTMLSelectElement>('combobox', { name: 'Account' }).value).toBe(NEW_ID);
    });
    expect(importBtn.disabled).toBe(false);
    await user.click(importBtn);
    expect(await screen.findByText('Imported 2 transactions · 1 duplicate skipped')).toBeTruthy();
    expect(created).toHaveLength(1);
    expect(log).toEqual(['account', 'patch', 'patch', 'commit']);
    expect(patches).toEqual([{ accountId: NEW_ID }, { accountId: NEW_ID }]);
  });

  it('an account the server refuses is said under its name, and nothing is imported', async () => {
    let refuse = true;
    server.use(
      http.post(`${API}/accounts`, async ({ request }) => {
        const body = (await request.json()) as { name: string; currency?: string };
        if (refuse) return problem(409, 'conflict', 'You have an account with this name already.');
        created.push(body);
        const a = account({ id: NEW_ID, name: body.name });
        db.accounts = [...db.accounts, a];
        return HttpResponse.json(a, { status: 201 });
      }),
    );
    const { user, dlg } = await openUpload();
    const importBtn = within(dlg).getByRole<HTMLButtonElement>('button', { name: 'Import 3 transactions' });
    await user.click(importBtn);
    const alert = await within(dlg).findByRole('alert');
    expect(alert.textContent).toBe('You have an account with this name already.');
    const name = within(dlg).getByRole<HTMLInputElement>('textbox', { name: 'New account name' });
    expect(describedBy(name)).toBe('You have an account with this name already.');
    expect(patches).toEqual([]);
    expect(commits).toBe(0);
    // the window is still on the new account: another name, and Import again
    refuse = false;
    await user.clear(name);
    await user.type(name, 'Second');
    expect(within(dlg).queryByRole('alert')).toBeNull();
    await user.click(importBtn);
    expect(await screen.findByText('Imported 2 transactions · 1 duplicate skipped')).toBeTruthy();
    expect(created).toEqual([{ name: 'Second', currency: 'PLN' }]);
  });

  it('does not commit a file that reads differently in the account just made', async () => {
    server.use(
      http.patch(`${API}/imports/:id`, async ({ request }) => {
        const ch = (await request.json()) as ImportChanges;
        patches.push(ch);
        cur = {
          ...cur,
          import: { ...cur.import, ...(ch.accountId ? { accountId: ch.accountId } : {}) },
          currency: 'EUR',
        };
        return HttpResponse.json(cur);
      }),
    );
    const { user, dlg } = await openUpload();
    await user.click(within(dlg).getByRole('button', { name: 'Import 3 transactions' }));
    expect(
      await within(dlg).findByText(
        'The file reads differently in the new account. Check the preview, then import again.',
      ),
    ).toBeTruthy();
    expect(within(dlg).getByText(madeLine('Account ••0001'))).toBeTruthy();
    expect(created).toHaveLength(1);
    expect(commits).toBe(0);
  });

  it('says beside Reprocess why a stored import cannot be read again', async () => {
    db.accounts = [account()];
    status = 'committed';
    const base = preview();
    cur = {
      ...base,
      import: { ...base.import, accountId: db.accounts[0]?.id ?? '' },
      stats: { ...base.stats, rows: 0 },
    };
    renderApp(`/imports/${IMPORT_ID}`);
    const dlg = await screen.findByRole('dialog', { name: 'Import settings' });
    const reprocess = await within(dlg).findByRole<HTMLButtonElement>('button', { name: 'Reprocess' });
    expect(reprocess.disabled).toBe(true);
    expect(describedBy(reprocess)).toBe('No row of this file can be imported');
    // a stored import has its account: nothing is asked of it
    expect(chip(dlg, 'Account')).toBe('✓ Account');
    expect(dlg.querySelector('.imp-acc-note')).toBeNull();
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

  it('with no account chosen, a new account for the rows left out waits for Import: the file is read in its currency first', async () => {
    db.accounts = [account({ txCount: 3 })];
    const base = preview();
    const leftOut = (currency: string) => ({
      currency: currency === 'EUR' ? 'EUR' : 'USD',
      stats: { ...base.stats, otherCurrencies: [{ currency: currency === 'EUR' ? 'USD' : 'EUR', rows: 2 }] },
      warnings: [{ code: 'other_currencies', message: 'rows in another currency were left out' }],
    });
    cur = preview({ suggestedAccount: {}, fileCurrency: 'USD', ...leftOut('USD') });
    // the fake server reads the file in the currency chosen for the import, as the real one does
    server.use(
      http.patch(`${API}/imports/:id`, async ({ request }) => {
        const ch = (await request.json()) as ImportChanges;
        patches.push(ch);
        log.push('patch');
        const chosen = ch.options?.currencyFallback;
        cur = {
          ...cur,
          import: {
            ...cur.import,
            ...(ch.accountId ? { accountId: ch.accountId } : {}),
            ...(ch.options ? { options: ch.options } : {}),
          },
          ...(chosen === undefined ? {} : leftOut(chosen || 'USD')),
        };
        return HttpResponse.json(cur);
      }),
    );
    const { user, dlg } = await openUploadOverTable();
    await within(dlg).findByText('Shop 0');
    await user.click(within(dlg).getByRole('button', { name: 'Import into a new EUR account' }));
    // the name of the new account is asked for, and the file is read in euro: no account is made for that
    expect(within(dlg).getByRole('textbox', { name: 'New account name' })).toBeTruthy();
    expect(within(dlg).getByText('New EUR account')).toBeTruthy();
    expect(within(dlg).queryByRole('button', { name: 'Create' })).toBeNull();
    await waitFor(() => {
      expect(patches).toHaveLength(1);
    });
    expect(patches[0]?.options).toMatchObject({ currencyFallback: 'EUR', encoding: 'auto' });
    expect(patches[0]?.accountId).toBeUndefined();
    await within(dlg).findByRole('button', { name: 'Import into a new USD account' });

    // "Pick existing" takes the offer back, and the currency with it
    await user.click(within(dlg).getByRole('button', { name: 'Pick existing' }));
    await waitFor(() => {
      expect(patches).toHaveLength(2);
    });
    expect(patches[1]?.options).toMatchObject({ currencyFallback: '' });
    expect(within(dlg).getByRole('combobox', { name: 'Account' })).toBeTruthy();
    expect(created).toEqual([]);

    // again, and through: Import makes the account in euro and imports into it
    await user.click(await within(dlg).findByRole('button', { name: 'Import into a new EUR account' }));
    await user.type(within(dlg).getByRole('textbox', { name: 'New account name' }), 'Euro card');
    const importBtn = within(dlg).getByRole<HTMLButtonElement>('button', { name: 'Import 3 transactions' });
    await waitFor(() => {
      expect(importBtn.disabled).toBe(false);
    });
    expect(created).toEqual([]);
    log = [];
    await user.click(importBtn);
    expect(await screen.findByText('Imported 2 transactions · 1 duplicate skipped')).toBeTruthy();
    expect(created).toEqual([{ name: 'Euro card', currency: 'EUR' }]);
    expect(patches.at(-1)).toEqual({ accountId: NEW_ID });
    expect(log).toEqual(['account', 'patch', 'commit']);
  });

  it('over a chosen account, a new account for the rows left out: the import lets go of its account, is read in their currency and waits for Import', async () => {
    const existing = account({ txCount: 3 });
    db.accounts = [existing];
    const base = preview();
    const inZloty = preview({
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
    cur = inZloty;
    // the fake server reads the file as the real one does: in the account's zloty, or in dollars
    server.use(
      http.patch(`${API}/imports/:id`, async ({ request }) => {
        const ch = (await request.json()) as ImportChanges;
        patches.push(ch);
        log.push('patch');
        const { accountId: had, ...rest } = cur.import;
        const accountId = ch.accountId === null ? undefined : (ch.accountId ?? had);
        const options = ch.options ?? cur.import.options;
        const zloty = accountId === existing.id;
        cur = {
          ...(zloty ? inZloty : preview({ suggestedAccount: {}, currency: 'USD', fileCurrency: 'USD' })),
          import: { ...rest, ...(accountId ? { accountId } : {}), options },
        };
        return HttpResponse.json(cur);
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

    // nothing to import, and the text beside the button says the real reason
    const none = within(dlg).getByRole<HTMLButtonElement>('button', { name: 'Import 0 transactions' });
    expect(none.disabled).toBe(true);
    expect(none.title).toBe('');
    expect(describedBy(none)).toBe('No row of this file is in PLN, the currency of this import');

    await user.click(within(dlg).getByRole('button', { name: 'Import into a new USD account' }));
    // the account control asks for the new account's name; no Create button, nothing made
    expect(within(dlg).getByRole('textbox', { name: 'New account name' })).toBeTruthy();
    expect(within(dlg).getByText('New USD account')).toBeTruthy();
    expect(within(dlg).queryByRole('button', { name: 'Create' })).toBeNull();
    // one change: the account goes, and the import is read in dollars
    await waitFor(() => {
      expect(patches).toHaveLength(1);
    });
    expect(patches[0]?.accountId).toBeNull();
    expect(patches[0]?.options).toMatchObject({ currencyFallback: 'USD', encoding: 'auto' });
    expect(created).toEqual([]);
    const importBtn = await within(dlg).findByRole<HTMLButtonElement>('button', { name: 'Import 3 transactions' });
    expect(describedBy(importBtn)).toBe('Name the new account first');

    // "Pick existing" puts the account and the currency setting back
    await user.click(within(dlg).getByRole('button', { name: 'Pick existing' }));
    await waitFor(() => {
      expect(patches).toHaveLength(2);
    });
    expect(patches[1]?.accountId).toBe(existing.id);
    expect(patches[1]?.options).toMatchObject({ currencyFallback: '' });
    expect(within(dlg).queryByText('New USD account')).toBeNull();
    expect(created).toEqual([]);

    // asked for again, named and imported: the account is made in dollars by Import
    await user.click(await within(dlg).findByRole('button', { name: 'Import into a new USD account' }));
    await user.type(within(dlg).getByRole('textbox', { name: 'New account name' }), 'Dollars');
    const go = await within(dlg).findByRole<HTMLButtonElement>('button', { name: 'Import 3 transactions' });
    await waitFor(() => {
      expect(go.disabled).toBe(false);
    });
    expect(created).toEqual([]);
    await user.click(go);
    await waitFor(() => {
      expect(commits).toBe(1);
    });
    expect(created).toEqual([{ name: 'Dollars', currency: 'USD' }]);
    expect(patches).toHaveLength(4);
    expect(patches[3]).toEqual({ accountId: NEW_ID });
    expect(log.slice(-3)).toEqual(['account', 'patch', 'commit']);
    // the import ends before the next test starts (the fake server commits a moment later)
    expect(await screen.findByText('Imported 2 transactions · 1 duplicate skipped')).toBeTruthy();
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
    expect(describedBy(importBtn)).toBe('No row of this file is in USD, the currency of this import');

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
    // the account comes first, whatever else is missing
    expect(notReady(preview({ missing: ['amount'] }), 'choose')).toBe('Choose or create an account first');
    expect(notReady(base, 'name')).toBe('Name the new account first');
    expect(notReady(preview({ missing: ['amount'] }), null)).toBe('Map the date and amount columns first');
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
    expect(notReady(none, null)).toBe('No row of this file is in EUR, the currency of this import');
    expect(notReady(preview({ stats: { ...base.stats, rows: 2, errors: 2 } }), null)).toBe(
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

  it('cancel deletes the preview, and leaves no account behind', async () => {
    const { user, dlg, router } = await openUpload();
    // a new account is on the screen with a name, typed over the proposal
    const name = within(dlg).getByRole<HTMLInputElement>('textbox', { name: 'New account name' });
    await user.clear(name);
    await user.type(name, 'Never made');
    await user.click(within(dlg).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/transactions/all');
    });
    expect(deleted).toEqual([IMPORT_ID]);
    expect(created).toEqual([]);
    expect(db.accounts).toEqual([]);
    expect(log).toEqual([]);
  });

  it('closing the window with Esc leaves no account behind either', async () => {
    const { user, dlg } = await openUpload();
    expect(within(dlg).getByRole<HTMLInputElement>('textbox', { name: 'New account name' }).value).toBe(
      'Account ••0001',
    );
    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(deleted).toEqual([IMPORT_ID]);
    });
    expect(created).toEqual([]);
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
