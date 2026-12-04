import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { account, API, db, problem, resetDb, server } from '../test/server';
import { useChatDrops } from '../assistant/drops';
import { useImportQueue } from '../import/queue';
import { useUi } from '../stores/uiStore';
import { renderApp, warmUpApp } from '../test/render';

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

const app = () => document.getElementById('app');

describe('shell', () => {
  it('shows the empty state with the sidebar hidden for a new user', async () => {
    renderApp('/');
    expect(await screen.findByRole('heading', { name: 'Drop CSV files here' })).toBeTruthy();
    expect(app()?.className).toContain('no-sb');
    expect(app()?.className).toContain('is-empty');
    expect(screen.getByText(/Ready — drop CSV files anywhere/)).toBeTruthy();
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Search all columns' }).disabled).toBe(true);
  });

  it('offers three sample statements to download, and a click on one does not open the file picker (task 30.12)', async () => {
    renderApp('/');
    await screen.findByRole('heading', { name: 'Drop CSV files here' });
    const links = [
      ['Germany · EUR', '/samples/germany-lindenbank.csv'],
      ['United Kingdom · GBP', '/samples/united-kingdom-hollyhock-bank.csv'],
      ['United States · USD', '/samples/united-states-cedar-ridge-credit-union.csv'],
    ] as const;
    for (const [name, href] of links) {
      const link = screen.getByRole('link', { name });
      expect(link.getAttribute('href')).toBe(href);
      expect(link.hasAttribute('download')).toBe(true);
    }
    const picker = document.querySelector<HTMLInputElement>('input[type=file][accept*=".csv"]');
    let opened = 0;
    picker?.addEventListener('click', (e) => {
      opened++;
      e.preventDefault();
    });
    const link = screen.getByRole('link', { name: 'Germany · EUR' });
    link.addEventListener('click', (e) => {
      e.preventDefault(); // jsdom does not download
    });
    fireEvent.click(link);
    expect(opened).toBe(0);
    // the zone around it still opens the picker
    fireEvent.click(screen.getByRole('heading', { name: 'Drop CSV files here' }));
    expect(opened).toBe(1);
  });

  it('names a lab instance in the title bar, and only a lab', async () => {
    renderApp('/');
    expect(await screen.findByRole('heading', { name: 'Drop CSV files here' })).toBeTruthy();
    expect(screen.queryByText('Lab')).toBeNull();
  });

  it('shows the Lab chip on an instance that is a lab for the simulator', async () => {
    db.simulation = true;
    renderApp('/');
    const chip = await screen.findByText('Lab');
    expect(chip.title).toMatch(/synthetic users/);
  });

  it('leaves Settings, Administration and Shared with the title bar and with T and O (Phase 27)', async () => {
    db.accounts = [account({ txCount: 3 })];
    const { router } = renderApp('/settings/general');
    const at = () => router.state.location.pathname;
    const user = userEvent.setup();
    // the transactions button did nothing here: in Settings the mode read "table" already
    await user.click(await screen.findByRole('button', { name: 'Transactions, with the charts pane (T)' }));
    await waitFor(() => {
      expect(at()).toBe('/transactions/all');
    });
    await router.navigate('/settings/security');
    await user.click(screen.getByRole('button', { name: 'Personal finance overview (O)' }));
    await waitFor(() => {
      expect(at()).toBe('/overview/all');
    });
    // neither button looks pressed away from the views
    await router.navigate('/shared');
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Personal finance overview (O)' }).getAttribute('aria-pressed')).toBe(
        'false',
      );
    });
    expect(
      screen.getByRole('button', { name: 'Transactions, with the charts pane (T)' }).getAttribute('aria-pressed'),
    ).toBe('false');
    // the keys, from anywhere
    await user.keyboard('t');
    await waitFor(() => {
      expect(at()).toBe('/transactions/all');
    });
    await user.keyboard('o');
    await waitFor(() => {
      expect(at()).toBe('/overview/all');
    });
    await router.navigate('/settings/general');
    await user.keyboard('t');
    await waitFor(() => {
      expect(at()).toBe('/transactions/all');
    });
  });

  it('opens Settings with C and returns to the page it came from (Phase 28)', async () => {
    db.accounts = [account({ txCount: 3 })];
    const { router } = renderApp('/overview/all');
    const at = () => router.state.location.pathname;
    const user = userEvent.setup();
    await screen.findByRole('button', { name: 'Personal finance overview (O)' });
    await user.keyboard('c');
    await waitFor(() => {
      expect(at()).toBe('/settings/general');
    });
    // Settings is a chunk of its own: C is pressed again once its page is on the screen
    await screen.findByRole('navigation', { name: 'Settings' });
    // moving inside Settings doesn't change where C leads back to
    await router.navigate('/settings/security');
    await screen.findByRole('region', { name: 'Sessions' });
    await user.keyboard('c');
    await waitFor(() => {
      expect(at()).toBe('/overview/all');
    });
    // from the Shared page and back to it
    await router.navigate('/shared');
    await screen.findByRole('heading', { level: 1, name: 'Shared' });
    await user.keyboard('c');
    await waitFor(() => {
      expect(at()).toBe('/settings/general');
    });
    await screen.findByRole('navigation', { name: 'Settings' });
    await user.keyboard('c');
    await waitFor(() => {
      expect(at()).toBe('/shared');
    });
  });

  it('takes dropped files on the transactions list only, and sends pictures and PDFs to the assistant (Phase 27)', async () => {
    db.accounts = [account({ txCount: 3 })];
    useImportQueue.setState({ items: [] });
    useChatDrops.setState({ files: [] });
    renderApp('/transactions/all');
    const list = await screen.findByRole('region', { name: 'Transactions' });
    const drag = (type: string, on: Element, files: File[]) => {
      const dataTransfer = {
        types: ['Files'],
        files,
        items: files.map((f) => ({ kind: 'file', type: f.type })),
        dropEffect: 'none',
      };
      fireEvent(on, Object.assign(new Event(type, { bubbles: true, cancelable: true }), { dataTransfer }));
      return dataTransfer;
    };
    const png = new File(['x'], 'paragon.png', { type: 'image/png' });
    const pdf = new File(['x'], 'faktura.pdf', { type: 'application/pdf' });
    const csv = new File(['a;b'], 'wyciag.csv', { type: 'text/csv' });
    // over the list: the overlay shows and says where the files go
    expect(drag('dragover', list, [png]).dropEffect).toBe('copy');
    expect(document.body.classList.contains('dragging')).toBe(true);
    expect(document.querySelector('.overlay-card b')?.textContent).toBe('Drop for the assistant');
    drag('dragover', list, [csv]);
    await waitFor(() => {
      expect(document.querySelector('.overlay-card b')?.textContent).toBe('Drop to import');
    });
    // over the title bar (as over the charts pane or Settings): no drop, no overlay
    const elsewhere = screen.getByRole('banner');
    expect(drag('dragover', elsewhere, [png]).dropEffect).toBe('none');
    expect(document.body.classList.contains('dragging')).toBe(false);
    drag('drop', elsewhere, [png, csv]);
    expect(useChatDrops.getState().files).toEqual([]);
    expect(useImportQueue.getState().items).toEqual([]);
    expect(useUi.getState().ai.open).toBe(false);
    // dropped on the list: the statement is imported, the picture and the PDF wait for the
    // assistant, whose panel opens
    drag('drop', list, [png, csv, pdf]);
    expect(useImportQueue.getState().items.map((i) => i.name)).toEqual(['wyciag.csv']);
    expect(useUi.getState().ai.open).toBe(true);
    expect(document.body.classList.contains('dragging')).toBe(false);
    // … where its panel takes them (assistant.test.tsx)
    expect(useChatDrops.getState().files).toEqual([png, pdf]);
    useChatDrops.setState({ files: [] });
    useUi.getState().setAiOpen(false);
  });

  it('opens the transactions first, and the addresses used before Phase 26 lead to the new ones', async () => {
    db.accounts = [account({ txCount: 3 })];
    const first = renderApp('/');
    await waitFor(() => {
      expect(first.router.state.location.pathname).toBe('/transactions/all');
    });
    first.unmount();
    for (const [old, now] of [
      ['/t/all?x=1', '/transactions/all?x=1'],
      ['/o/all', '/overview/all'],
      ['/s', '/shared'],
      ['/s/00000000-0000-4000-8000-0000000000aa', '/shared/00000000-0000-4000-8000-0000000000aa'],
    ] as const) {
      const { router, unmount } = renderApp(old);
      await waitFor(() => {
        expect(router.state.location.pathname + router.state.location.search).toBe(now);
      });
      unmount();
    }
  });

  it('loads demo data: toast, the demo account in the menu on the logo, navigation to it', async () => {
    const demo = account({
      id: '00000000-0000-4000-8000-0000000000d1',
      name: 'Demo account',
      isDemo: true,
      txCount: 412,
    });
    server.use(
      http.post(`${API}/demo-data`, () => {
        db.accounts = [demo];
        return HttpResponse.json({ accountId: demo.id, importId: demo.id, transactions: 412 }, { status: 201 });
      }),
    );
    const user = userEvent.setup();
    const { router } = renderApp('/');
    await user.click(await screen.findByRole('button', { name: 'Load demo data' }));
    expect(await screen.findByText('Loaded demo data: 412 transactions')).toBeTruthy();
    await waitFor(() => {
      expect(router.state.location.pathname).toBe(`/transactions/${demo.id}`);
    });
    // the left pane is gone (Phase 28): the accounts are a menu on the logo, the one in view marked
    expect(screen.queryByRole('button', { name: 'Toggle sidebar' })).toBeNull();
    expect(screen.queryByRole('navigation', { name: 'Explorer' })).toBeNull();
    const brand = screen.getByRole('button', { name: 'Accounts' });
    expect(brand.getAttribute('aria-expanded')).toBe('false');
    await user.click(brand);
    const menu = await screen.findByRole('menu', { name: 'Accounts' });
    expect(brand.getAttribute('aria-expanded')).toBe('true');
    const item = within(menu).getByRole('menuitem', { name: /Demo account/ });
    expect(item.className).toBe('mi on');
    expect(within(item).getByText('demo')).toBeTruthy();
    expect(item.textContent).toContain((412).toLocaleString());
    expect(within(menu).getByRole('menuitem', { name: /All accounts/ }).className).toBe('mi');
    expect(app()?.className).not.toContain('is-empty');
    // choosing an entry goes there and closes the menu
    await user.click(within(menu).getByRole('menuitem', { name: /All accounts/ }));
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/transactions/all');
    });
    expect(screen.queryByRole('menu', { name: 'Accounts' })).toBeNull();
  });

  it('the accounts menu works from the keyboard and leads to importing and a new cash account', async () => {
    db.accounts = [account({ txCount: 3 })];
    const user = userEvent.setup();
    const { router } = renderApp('/');
    const brand = await screen.findByRole('button', { name: 'Accounts' });
    brand.focus();
    await user.keyboard('{Enter}');
    const menu = await screen.findByRole('menu', { name: 'Accounts' });
    await waitFor(() => {
      expect(document.activeElement).toBe(within(menu).getByRole('menuitem', { name: /All accounts/ }));
    });
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('menu', { name: 'Accounts' })).toBeNull();
    expect(document.activeElement).toBe(brand);
    await user.keyboard('{Enter}');
    await user.click(
      within(await screen.findByRole('menu', { name: 'Accounts' })).getByRole('menuitem', { name: 'Import files…' }),
    );
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/settings/data');
    });
    await user.click(screen.getByRole('button', { name: 'Accounts' }));
    await user.click(
      within(await screen.findByRole('menu', { name: 'Accounts' })).getByRole('menuitem', { name: 'New cash account' }),
    );
    const dialog = await screen.findByRole('dialog', { name: /cash account/i });
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: /cash account/i })).toBeNull();
    });
  });

  it('accounts in two currencies: an “All accounts” line for each, the main one first (ADR 0054)', async () => {
    const [E, U1, U2] = ['e1', 'u1', 'u2'].map((x) => `00000000-0000-4000-8000-0000000000${x}`) as [
      string,
      string,
      string,
    ];
    db.accounts = [
      account({ id: U1, name: 'Travel card', currency: 'USD', txCount: 2 }),
      account({ id: U2, name: 'Dollar savings', currency: 'USD', txCount: 1 }),
      account({ id: E, name: 'Everyday', currency: 'EUR', txCount: 5 }),
    ];
    db.user = { ...db.user, mainCurrency: 'EUR' }; // chosen: it goes first although dollars have more accounts
    db.viewCurrency = 'EUR';
    const user = userEvent.setup();
    const { router } = renderApp('/transactions/all');
    await user.click(await screen.findByRole('button', { name: 'Accounts' }));
    let menu = await screen.findByRole('menu', { name: 'Accounts' });
    const lines = within(menu)
      .getAllByRole('menuitem')
      .map((m) => m.textContent);
    // a line per currency with the rows of its accounts, then each account with its currency
    expect(lines.slice(0, 5)).toEqual([
      'All accounts · EUR5',
      'All accounts · USD3',
      'Travel card USD 2',
      'Dollar savings USD 1',
      'Everyday EUR 5',
    ]);
    expect(within(menu).getByRole('menuitem', { name: /All accounts · EUR/ }).className).toBe('mi on');
    // the note is said with each "All accounts" line (a menu holds items only)
    expect(within(menu).getByText('Currencies stay separate').id).toBe(
      within(menu)
        .getByRole('menuitem', { name: /All accounts · USD/ })
        .getAttribute('aria-describedby'),
    );

    // the dollar line is a view of its own: it names its currency to the server and counts its rows
    await user.click(within(menu).getByRole('menuitem', { name: /All accounts · USD/ }));
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/transactions/all-USD');
    });
    await waitFor(() => {
      expect(db.queries.at(-1)?.context).toMatchObject({ currency: 'USD' });
    });
    expect(db.queries.at(-1)?.context.accountIds).toBeUndefined();
    expect(await screen.findByText(/of 3 rows/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Accounts' }));
    menu = await screen.findByRole('menu', { name: 'Accounts' });
    expect(within(menu).getByRole('menuitem', { name: /All accounts · USD/ }).className).toBe('mi on');
    expect(within(menu).getByRole('menuitem', { name: /All accounts · EUR/ }).className).toBe('mi');
    await user.keyboard('{Escape}');

    // the first currency names none (the server takes the same one), under either address; a
    // currency no account has leads to it too
    for (const address of ['/transactions/all-EUR', '/overview/all-CHF']) {
      await router.navigate(address);
      await waitFor(() => {
        expect(router.state.location.pathname).toBe(address.replace(/all-\w+$/, 'all'));
      });
    }
  });

  it('accounts in one currency: one “All accounts”, without a currency or a note', async () => {
    db.accounts = [account({ txCount: 3 }), account({ id: '00000000-0000-4000-8000-0000000000a2', name: 'Drugie' })];
    const user = userEvent.setup();
    const { router } = renderApp('/transactions/all');
    await user.click(await screen.findByRole('button', { name: 'Accounts' }));
    const menu = await screen.findByRole('menu', { name: 'Accounts' });
    expect(within(menu).getAllByRole('menuitem')[0]?.textContent).toBe('All accounts3');
    expect(within(menu).queryByText('Currencies stay separate')).toBeNull();
    expect(db.queries.at(-1)?.context.currency).toBeUndefined();
    await router.navigate('/transactions/all-PLN');
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/transactions/all');
    });
  });

  it('explains a failed demo load', async () => {
    server.use(http.post(`${API}/demo-data`, () => problem(409, 'conflict', 'You already have a demo account.')));
    const user = userEvent.setup();
    renderApp('/');
    await user.click(await screen.findByRole('button', { name: 'Load demo data' }));
    expect((await screen.findByRole('alert')).textContent).toBe('You already have a demo account.');
  });

  it('applies saved preferences before the first render', async () => {
    // sbOpen is an older document's: the left pane it opened is gone, and it changes nothing
    db.prefs = { version: 4, prefs: { theme: 'light', ui: 1.2, sbOpen: true } };
    db.accounts = [account({ txCount: 3 })];
    renderApp('/');
    await screen.findByRole('button', { name: 'Accounts' });
    expect(document.documentElement.dataset['theme']).toBe('light');
    expect(document.documentElement.style.getPropertyValue('--ui-scale')).toBe('1.2');
    expect(screen.queryByRole('navigation', { name: 'Explorer' })).toBeNull();
    expect(db.puts).toHaveLength(0);
  });

  it('saves a theme change from the settings popover', async () => {
    const user = userEvent.setup();
    renderApp('/');
    await user.click(await screen.findByRole('button', { name: 'Settings' }));
    // the switch shows dark (the test browser's system mode) and turns it off
    await user.click(screen.getByRole('switch', { name: 'Dark mode' }));
    expect(document.documentElement.dataset['theme']).toBe('light');
    await waitFor(
      () => {
        expect(db.puts.at(-1)?.prefs).toMatchObject({ theme: 'light' });
      },
      { timeout: 2000 },
    );
    expect(db.puts[0]?.version).toBe(1);
  });

  it('keeps the quick settings to looks, the shortcuts and All settings', async () => {
    const user = userEvent.setup();
    const { router } = renderApp('/');
    await user.click(await screen.findByRole('button', { name: 'Settings' }));
    const pop = screen.getByRole('dialog', { name: 'Quick settings' });
    // the theme as one button, the dark-mode switch and the size slider; no import option, account pages or sign-out
    expect(
      within(pop)
        .getByRole('button', { name: /Indigo/ })
        .getAttribute('aria-expanded'),
    ).toBe('false');
    expect(within(pop).queryByRole('radiogroup')).toBeNull();
    expect(within(pop).getByRole('slider', { name: 'Interface size' })).toBeTruthy();
    // dark or light is one switch here (Phase 26, U4); System, Dark and Light are on Settings → General
    expect(within(pop).queryByRole('button', { name: 'System' })).toBeNull();
    const dark = within(pop).getByRole('switch', { name: 'Dark mode' });
    const was = dark.getAttribute('aria-checked');
    await user.click(dark);
    expect(dark.getAttribute('aria-checked')).toBe(was === 'true' ? 'false' : 'true');
    expect(document.documentElement.dataset['theme']).toBe(was === 'true' ? 'light' : 'dark');
    await user.click(dark);
    expect(document.documentElement.dataset['theme']).toBe(was === 'true' ? 'dark' : 'light');
    // "All settings" sits in the header, outlined; the shortcuts keep their key
    expect(within(pop).getByRole('button', { name: 'All settings' }).className).toContain('outline');
    expect(
      within(pop)
        .getByRole('button', { name: /Keyboard shortcuts/ })
        .querySelector('kbd')?.textContent,
    ).toBe('?');
    expect(within(pop).queryByRole('checkbox')).toBeNull();
    expect(within(pop).queryByRole('menuitem')).toBeNull();
    expect(within(pop).queryByRole('button', { name: 'Sign out' })).toBeNull();
    await user.click(within(pop).getByRole('button', { name: 'All settings' }));
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/settings/general');
    });
    await user.click(screen.getByRole('button', { name: 'Settings' }));
    await user.click(
      within(screen.getByRole('dialog', { name: 'Quick settings' })).getByRole('button', {
        name: /Keyboard shortcuts/,
      }),
    );
    expect(await screen.findByRole('dialog', { name: 'Keyboard shortcuts' })).toBeTruthy();
  });

  it('unfolds the other themes from the quick settings and picks one', async () => {
    const user = userEvent.setup();
    renderApp('/');
    await user.click(await screen.findByRole('button', { name: 'Settings' }));
    const pop = screen.getByRole('dialog', { name: 'Quick settings' });
    await user.click(within(pop).getByRole('button', { name: /Indigo/ }));
    const group = within(pop).getByRole('radiogroup', { name: 'Colour theme' });
    await user.click(within(group).getByRole('radio', { name: /Fjord/ }));
    expect(document.documentElement.dataset['themeId']).toBe('fjord');
    // folded again, now showing the new theme
    expect(within(pop).queryByRole('radiogroup')).toBeNull();
    expect(within(pop).getByRole('button', { name: /Fjord/ })).toBeTruthy();
    await waitFor(
      () => {
        expect(db.puts.at(-1)?.prefs).toMatchObject({ themeId: 'fjord' });
      },
      { timeout: 2000 },
    );
  });

  it('sizes the interface with the slider: Auto in the middle, steps to each side', async () => {
    const user = userEvent.setup();
    renderApp('/');
    await user.click(await screen.findByRole('button', { name: 'Settings' }));
    const slider = within(screen.getByRole('dialog', { name: 'Quick settings' })).getByRole('slider', {
      name: 'Interface size',
    });
    expect((slider as HTMLInputElement).value).toBe('0');
    expect(slider.getAttribute('aria-valuetext')).toMatch(/^Auto · /);
    fireEvent.change(slider, { target: { value: '1' } });
    await waitFor(() => {
      expect(slider.getAttribute('aria-valuetext')).toMatch(/^Larger · /);
    });
    await waitFor(
      () => {
        expect(db.puts.at(-1)?.prefs).toMatchObject({ ui: 'auto', uiStep: 1 });
      },
      { timeout: 2000 },
    );
  });

  it('opens the keyboard shortcuts with ? and closes them with Esc', async () => {
    const user = userEvent.setup();
    renderApp('/');
    await screen.findByRole('heading', { name: 'Drop CSV files here' });
    await user.keyboard('?');
    const dlg = await screen.findByRole('dialog', { name: 'Keyboard shortcuts' });
    expect(within(dlg).getByText('Search all columns')).toBeTruthy();
    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
  });

  it('does not open the shortcuts while typing', async () => {
    db.accounts = [account({ txCount: 3 })];
    const user = userEvent.setup();
    renderApp('/');
    const search = await screen.findByRole('textbox', { name: 'Search all columns' });
    await waitFor(() => {
      expect((search as HTMLInputElement).disabled).toBe(false);
    });
    await user.keyboard('/');
    expect(document.activeElement).toBe(search);
    await user.keyboard('?');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect((search as HTMLInputElement).value).toBe('?');
    await user.keyboard('{Escape}');
    expect((search as HTMLInputElement).value).toBe('');
    await user.keyboard('{Escape}');
    expect(document.activeElement).not.toBe(search);
  });

  it('sends a signed-out visitor to the sign-in page and back', async () => {
    db.signedIn = false;
    const user = userEvent.setup();
    const { router } = renderApp('/settings/profile');
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/login');
    });
    expect(router.state.location.search).toBe('?next=%2Fsettings%2Fprofile');
    server.use(
      http.post(`${API}/auth/login`, () => {
        db.signedIn = true;
        return HttpResponse.json(db.user);
      }),
    );
    // the address changes a moment before the sign-in page has rendered (a race under load)
    await user.type(await screen.findByRole('textbox', { name: 'Email' }), 'alex@example.com');
    await user.type(screen.getByLabelText('Password'), 'correct horse battery');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByRole('heading', { name: 'Profile' })).toBeTruthy();
    expect(router.state.location.pathname).toBe('/settings/profile');
  });

  it('the account menu has who is signed in, Profile and Sign out, nothing else', async () => {
    db.user.isAdmin = true;
    const user = userEvent.setup();
    const { router } = renderApp('/');
    await user.click(await screen.findByRole('button', { name: 'Account menu' }));
    const menu = screen.getByRole('menu', { name: 'Account' });
    expect(within(menu).getByText(db.user.email)).toBeTruthy();
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map((m) => m.textContent),
    ).toEqual(['Profile', 'Sign out']);
    await user.click(within(menu).getByRole('menuitem', { name: 'Profile' }));
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/settings/profile');
    });
  });

  it('signs out from the account menu', async () => {
    const user = userEvent.setup();
    const { router } = renderApp('/');
    await user.click(await screen.findByRole('button', { name: 'Account menu' }));
    await user.click(screen.getByRole('menuitem', { name: 'Sign out' }));
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/login');
    });
    await waitFor(() => {
      expect(db.signedIn).toBe(false);
    });
  });
});

describe('import history (Settings → Data since Phase 28)', () => {
  type Summary = import('../api/client').Schemas['ImportSummary'];
  const imp = (over: Partial<Summary>, withAccount = true): Summary => ({
    id: '00000000-0000-4000-8000-0000000000c1',
    ...(withAccount ? { accountId: '00000000-0000-4000-8000-0000000000a1' } : {}),
    filename: 'styczen.csv',
    sizeBytes: 100,
    status: 'committed' as const,
    mappingSource: 'detected' as const,
    createdAt: '2026-10-20T10:00:00Z',
    committedAt: '2026-10-20T10:00:05Z',
    stats: { rows: 12, new: 10, duplicates: 2 },
    ...over,
  });

  it('lists each account’s imports with counts, labels and a menu', async () => {
    db.accounts = [account({ txCount: 10 })];
    db.imports = [
      imp({ profileLabel: 'b2' }),
      imp({
        id: '00000000-0000-4000-8000-0000000000c2',
        filename: 'luty.csv',
        status: 'failed',
        error: 'Database error',
        stats: { rows: 3 },
      }),
      imp(
        { id: '00000000-0000-4000-8000-0000000000c3', filename: 'draft.csv', status: 'previewed', stats: { rows: 4 } },
        false,
      ),
    ];
    let deleted = '';
    server.use(
      http.delete(`${API}/imports/:id`, ({ params }) => {
        deleted = String(params['id']);
        return new HttpResponse(null, { status: 204 });
      }),
    );
    const user = userEvent.setup();
    renderApp('/settings/data');
    const nav = (await screen.findByText('Imported files')).closest('.set-card') as HTMLElement;
    // previews without an account are listed on their own
    expect(await within(nav).findByText('Not imported yet')).toBeTruthy();
    expect(within(nav).getByText('draft.csv')).toBeTruthy();

    const row = (await within(nav).findByText('styczen.csv')).closest('.fi') as HTMLElement;
    expect(within(row).getByText('b2').className).toBe('tag src');
    expect(within(row).getByText('+10 · 2 dup')).toBeTruthy();
    expect(within(nav).getByText('luty.csv').closest('.fi')?.className).toContain('err');

    await user.click(within(row).getByRole('button', { name: 'Actions for styczen.csv' }));
    const menu = await screen.findByRole('menu', { name: 'Actions for styczen.csv' });
    expect(within(menu).getByRole('menuitem', { name: 'Re-map and reprocess' })).toBeTruthy();
    await user.click(within(menu).getByRole('menuitem', { name: 'Delete…' }));
    const dlg = await screen.findByRole('dialog', { name: 'Delete import' });
    expect(dlg.textContent).toContain('another import of this account also contains');
    await user.click(within(dlg).getByRole('button', { name: 'Delete import' }));
    await waitFor(() => {
      expect(deleted).toBe('00000000-0000-4000-8000-0000000000c1');
    });
    expect(await screen.findByText('Deleted the import of styczen.csv')).toBeTruthy();
  });
});

describe('import settings', () => {
  it('turns the fast path off on Settings → Data and saves it; the drop zone is there', async () => {
    const user = userEvent.setup();
    renderApp('/settings/data');
    expect((await screen.findByRole('button', { name: /Drop CSV files or browse/ })).getAttribute('data-drop')).toBe(
      'files',
    );
    const box = await screen.findByRole('switch', { name: 'Import known layouts without review' });
    expect(box.getAttribute('aria-checked')).toBe('true');
    await user.click(box);
    await waitFor(
      () => {
        expect(db.puts.at(-1)?.prefs).toMatchObject({ importFastPath: false });
      },
      { timeout: 2000 },
    );
  });
});
