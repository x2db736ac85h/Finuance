// Task 30.15 (a): every text of the shell, the sign-in pages and the shared components goes through
// src/i18n. Each screen is drawn in the test-only long language, where a word that was written
// straight into the screen keeps its plain vowels (test/untranslated.ts). What the test data puts
// on the screen (names, codes, key names, the product's name) is passed as data.

import { fireEvent, render, screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { fmtAgo } from '../lib/dates';
import { PRODUCT } from '../lib/product';
import { renderApp, warmUpApp } from '../test/render';
import { account, API, db, resetDb, server } from '../test/server';
import { inLongLanguage, untranslated } from '../test/untranslated';
import { Pager } from '../ui/Pager';
import { ThemeColours } from '../ui/ThemeColours';
import { BUILTIN_THEMES } from '../styles/themes';
import { dropWords } from './DropOverlay';
import { KEYS } from './KeyboardShortcuts';

/** Key names, as printed on a keyboard: the same in every language. */
const KEY_NAMES = ['Ctrl', 'Alt', 'Shift', 'Enter', 'Esc', 'PgUp', 'PgDn'];
const DATA = [PRODUCT, 'Alex', 'alex@example.com', ...KEY_NAMES];

let english: () => Promise<void>;

beforeAll(async () => {
  server.listen({ onUnhandledFrame: 'error' });
  await warmUpApp();
});
beforeEach(async () => {
  resetDb();
  english = await inLongLanguage();
});
afterEach(async () => {
  await english();
  server.resetHandlers();
});
afterAll(() => {
  server.close();
});

describe('the shell in the long language', () => {
  it('a new account: the title bar, the drop zone and the status bar', async () => {
    renderApp('/');
    await screen.findByRole('heading', { name: /Dróp/ });
    expect(untranslated(document.body, [...DATA, 'EUR', 'GBP', 'USD'])).toEqual([]);
  });

  it('the accounts menu with two currencies, and the demo banner', async () => {
    db.user = { ...db.user, isDemo: true };
    db.accounts = [
      account({ name: 'Everyday', currency: 'EUR', txCount: 12 }),
      account({
        id: '00000000-0000-4000-8000-0000000000a2',
        name: 'Travel card',
        kind: 'cash',
        currency: 'USD',
        txCount: 3,
      }),
    ];
    renderApp('/');
    fireEvent.click(await screen.findByRole('button', { name: /Áccóúnts/ }));
    const data = [...DATA, 'Everyday', 'Travel card', 'EUR', 'USD'];
    expect(untranslated(await screen.findByRole('menu'), data)).toEqual([]);
    // the table and the charts beside them are areas of their own (task 30.15 b and e)
    for (const part of document.querySelectorAll('.titlebar, .demo-banner'))
      expect(untranslated(part, data)).toEqual([]);
    expect(document.querySelector('.demo-banner')).toBeTruthy();
  });

  it('the notifications, the account menu, the quick settings and the shortcuts', async () => {
    const at = '2026-11-01T10:00:00Z';
    const kinds = [
      ['friend.added', {}],
      ['friend.removed', { name: 'Sam' }],
      ['shared.invited', { name: 'Sam', group: 'Lakes' }],
      ['shared.joined', {}],
      ['shared.left', { group: 'Lakes' }],
      ['shared.expense_added', { name: 'Sam' }],
      ['shared.settled', { name: 'Sam', group: 'Lakes' }],
      ['shared.settlement_removed', {}],
      ['assistant.digest', { schedule: 'weekly', proposals: '2' }],
      ['assistant.digest', { schedule: 'daily', failed: 'true' }],
    ] as const;
    db.notifications = kinds.map(([kind, data], i) => ({
      id: `0f000000-0000-4000-8000-00000000000${String(i)}`,
      kind,
      data,
      createdAt: at,
    }));
    renderApp('/');
    fireEvent.click(await screen.findByRole('button', { name: /Nótífícátíóns/ }));
    const list = await screen.findByRole('dialog', { name: /Nótífícátíóns/ });
    expect(within(list).getAllByRole('listitem')).toHaveLength(kinds.length);
    expect(untranslated(list, [...DATA, 'Sam', 'Lakes', fmtAgo(at)])).toEqual([]);

    fireEvent.click(screen.getByRole('button', { name: /Áccóúnt ménú/ }));
    expect(untranslated(await screen.findByRole('menu'), DATA)).toEqual([]);

    // the quick settings' own parts; what they hold is Settings' (task 30.15 f)
    fireEvent.click(screen.getByRole('button', { name: /Séttíngs/ }));
    const quick = await screen.findByRole('dialog', { name: /Qúíck séttíngs/ });
    for (const part of quick.querySelectorAll('.pop-h, .pop-f')) expect(untranslated(part, DATA)).toEqual([]);

    fireEvent.click(within(quick).getByRole('button', { name: /Kéybóárd shórtcúts/ }));
    const keys = await screen.findByRole('dialog', { name: /Kéybóárd shórtcúts/ });
    expect(untranslated(keys, DATA)).toEqual([]);
    expect(KEYS.flatMap(([, rows]) => rows)).toHaveLength(keys.querySelectorAll('.kr').length);
  });

  it('what the drop overlay says', () => {
    const said = [
      dropWords('chat', 'chat', true),
      dropWords('files', 'mixed', true),
      dropWords('files', 'import', false),
    ].flat();
    for (const words of said) expect(words).toMatch(/^\[/);
  });
});

describe('the sign-in pages in the long language', () => {
  beforeEach(() => {
    db.signedIn = false;
  });

  it('sign in, with the demo and sign-up offered', async () => {
    db.demoMode = true;
    renderApp('/login');
    await screen.findByRole('button', { name: /Try thé démó|Trý thé démó/ });
    expect(untranslated(document.body, DATA)).toEqual([]);
    expect(document.title).toMatch(/^\[Sígn ín/);
  });

  it('the second step', async () => {
    server.use(
      http.post(`${API}/auth/login`, () =>
        HttpResponse.json({ challenge: 'challenge-token', expiresAt: '2099-01-01T00:00:00Z' }, { status: 202 }),
      ),
    );
    renderApp('/login');
    fireEvent.change(await screen.findByRole('textbox', { name: /Émáíl/ }), { target: { value: 'alex@example.com' } });
    fireEvent.change(screen.getByLabelText(/Pásswórd/), { target: { value: 'a long password' } });
    fireEvent.click(screen.getByRole('button', { name: /Sígn ín/ }));
    await screen.findByRole('textbox', { name: /Códé/ });
    expect(untranslated(document.body, DATA)).toEqual([]);
  });

  it('sign up, open and turned off', async () => {
    renderApp('/signup');
    await screen.findByRole('button', { name: /Créáté áccóúnt/ });
    fireEvent.click(screen.getByRole('button', { name: /Créáté áccóúnt/ }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(untranslated(document.body, DATA)).toEqual([]);
  });

  it('sign-up turned off', async () => {
    db.signupEnabled = false;
    renderApp('/signup');
    await screen.findByRole('link', { name: /Báck tó sígn ín/ });
    expect(untranslated(document.body, DATA)).toEqual([]);
  });

  it('choosing a new password after a one-time one', async () => {
    db.signedIn = true;
    db.user = { ...db.user, mustChangePassword: true };
    renderApp('/');
    await screen.findByRole('button', { name: /Sávé ánd cóntínúé/ });
    expect(untranslated(document.body, DATA)).toEqual([]);
  });

  it('a server that does not answer', async () => {
    server.use(http.get(`${API}/me`, () => HttpResponse.json({}, { status: 503 })));
    renderApp('/');
    await screen.findByRole('button', { name: /Try ágáín/ });
    const card = screen.getByRole('alert');
    // the server's own message is task 30.16's
    for (const part of card.querySelectorAll('h2, button')) expect(untranslated(part, DATA)).toEqual([]);
  });
});

describe('the shared components in the long language', () => {
  it('the pager', () => {
    render(<Pager page={3} pages={9} label="Accounts" onPage={() => undefined} />);
    expect(untranslated(document.body, ['Accounts'])).toEqual([]);
  });

  it('the colours of a theme, with a pair too hard to read', () => {
    const theme = BUILTIN_THEMES[0];
    if (!theme) throw new Error('no built-in theme');
    const tokens = { ...theme.tokens, light: { ...theme.tokens.light, muted: '#f0f0f0' } };
    render(<ThemeColours tokens={tokens} onChange={() => undefined} />);
    expect(screen.getByRole('table')).toBeTruthy();
    expect(untranslated(document.body, [PRODUCT])).toEqual([]);
  });
});
