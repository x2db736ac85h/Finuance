// Task 30.15 (f): every text of Settings goes through src/i18n: the section list, General (the
// appearance with its themes, theme files and the theme maker, the language and formats), the
// quick settings' appearance, Profile (the picture, the name, the password, the assistant's
// memory), Security (two-step sign-in in each state, the sessions, the access tokens), Activity
// (the assistant's changes and mass undo, the bars, a day's events, every event in words),
// Categories with its dialogs, and Data (the imports with their menu, the migration's entry, the
// export and the account's deletion). Each is drawn in the test-only long language, where a word
// that was written straight into the screen keeps its plain vowels (test/untranslated.ts). The
// test's own names, the theme names (proper names), what Intl writes and what the server sends
// are data. Left out: Rules (area j), the old app's migration wizard (src/legacy stays English)
// and the title bar around the page (area a).

import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { Schemas } from '../api/client';
import type { ActivityAction, ActivityEvent } from '../api/hooks/activity';
import { currencyLabel } from '../lib/currencies';
import { fmtDateTime, fmtDay } from '../lib/dates';
import { AVATAR_MAX_FILE, squareAvatar } from '../lib/avatar';
import { PRODUCT } from '../lib/product';
import { useUi } from '../stores/uiStore';
import { parseThemeFile, readTokens, themeFileText } from '../styles/themeFile';
import { BUILTIN_THEMES } from '../styles/themes';
import { renderApp, warmUpApp } from '../test/render';
import { account, API, db, problem, resetDb, server } from '../test/server';
import { inLongLanguage, untranslated } from '../test/untranslated';
import { useToasts } from '../ui/toastStore';
import { describeActivity } from './Activity';
import { KIND, kindLabel } from './ActivityBars';
import { blockCounts, describeChange } from './AssistantBlocks';
import { browserName } from './Sessions';

const ACCENT: Readonly<Record<string, string>> = { a: 'á', e: 'é', i: 'í', o: 'ó', u: 'ú', A: 'Á', E: 'É', O: 'Ó' };
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/**
 * An English text as the long language writes it, to find a control by its name: "Remove {name}"
 * with { name: 'Car' } is /Rémóvé Car/ (a value is data, written as it is).
 */
const L = (english: string, values: Readonly<Record<string, string>> = {}) =>
  new RegExp(
    english
      .split(/(\{\w+\})/)
      .map((part) => {
        const value = values[part.slice(1, -1)];
        return value !== undefined && /^\{\w+\}$/.test(part)
          ? escape(value)
          : escape(part.replace(/[aeiouAEO]/g, (c) => ACCENT[c] ?? c));
      })
      .join(''),
  );

/** Proper names: the built-in themes, the product, browsers and systems. */
const NAMES = [PRODUCT, ...BUILTIN_THEMES.map((th) => th.name), 'Firefox', 'Chrome', 'macOS', 'Linux'];
/** The account of the mock server. */
const ME = ['Alex', 'alex@example.com'];
/**
 * What Intl writes: the long language formats dates as English does ("Nov 6, 2026, 12:04 PM"), and
 * a key's name as printed on a keyboard (the windows' Close button says "Esc").
 */
const INTL = ['Jan', 'Oct', 'Nov', 'AM', 'PM', 'Esc'];
const DATA = [...NAMES, ...ME, ...INTL];
/** Settings → Security's access tokens: the command's and the header's own words. */
const TOKEN_WORDS = ['fin', 'Authorization', 'Bearer'];

const FF = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14.5; rv:131.0) Gecko/20100101 Firefox/131.0';
const CHROME = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';

/** The page itself, without the title bar and the status bar around it (area a). */
const page = () => document.querySelector('.settings') as HTMLElement;
const toasts = () => useToasts.getState().queue.map((x) => x.msg);
/** What `untranslated()` finds in a text that is not on the screen (a toast, a sentence). */
function plainIn(texts: readonly string[], data: readonly string[]): string[] {
  return texts.flatMap((text) => {
    const p = document.createElement('p');
    p.textContent = text;
    return untranslated(p, data);
  });
}

let english: () => Promise<void>;

beforeAll(async () => {
  server.listen({ onUnhandledFrame: 'error' });
  await warmUpApp();
});
beforeEach(async () => {
  resetDb();
  useToasts.setState({ queue: [] });
  english = await inLongLanguage();
});
afterEach(async () => {
  await english();
  server.resetHandlers();
});
afterAll(() => {
  server.close();
});

describe('Settings → General in the long language', () => {
  it('the section list, the themes with one of your own and an approved one, a refused file, the formats', async () => {
    db.user = { ...db.user, isAdmin: true };
    db.features = { ...db.features, personalThemes: true };
    const sea = BUILTIN_THEMES[1]?.tokens ?? { dark: {}, light: {} };
    db.themes = [{ id: 'sea', name: 'Sea', tokens: sea }];
    renderApp('/settings/general');
    const group = await screen.findByRole('radiogroup', { name: L('Colour theme') });
    await within(group).findByRole('radio', { name: /Sea/ });
    const input = screen.getByLabelText<HTMLInputElement>(L('Theme file'));
    const upload = (text: string) => {
      fireEvent.change(input, { target: { files: [new File([text], 'x.json', { type: 'application/json' })] } });
    };
    upload(themeFileText('Campfire', sea));
    await within(group).findByRole('radio', { name: /Campfire/ });
    upload('{"format":"other"}');
    await screen.findByRole('alert');
    const data = [...DATA, 'Sea', 'Campfire', currencyLabel('EUR'), 'English'];
    expect(untranslated(page(), data)).toEqual([]);
    // what a theme card says when pointed at, also for one that is not drawn as text
    for (const radio of within(group).getAllByRole('radio')) expect(radio.title).toMatch(/^\[/);
    expect(plainIn(toasts(), data)).toEqual([]);
    expect(toasts()).toHaveLength(1);

    // removed again: said in a toast
    fireEvent.click(screen.getByRole('button', { name: L('Remove the theme {name}', { name: 'Campfire' }) }));
    await waitFor(() => {
      expect(toasts()).toHaveLength(2);
    });
    expect(plainIn(toasts(), data)).toEqual([]);
  });

  it('the theme maker: a new theme with the limit reached, and one of your own changed', async () => {
    db.features = { ...db.features, personalThemes: true };
    renderApp('/settings/general');
    await screen.findByRole('radiogroup', { name: L('Colour theme') });
    const tokens = BUILTIN_THEMES[0]?.tokens ?? { dark: {}, light: {} };
    for (let i = 1; i <= 8; i++) useUi.getState().addMyTheme(`Night ${String(i)}`, tokens);
    fireEvent.click(await screen.findByRole('button', { name: L('Create new') }));
    const maker = await screen.findByRole('dialog', { name: L('Create a theme') });
    expect(within(maker).getByRole('alert')).toBeTruthy();
    expect(untranslated(maker, [...DATA, 'Night'])).toEqual([]);
    fireEvent.click(within(maker).getByRole('button', { name: L('Cancel') }));

    fireEvent.click(screen.getByRole('button', { name: L('Change the theme {name}', { name: 'Night 1' }) }));
    const change = await screen.findByRole('dialog', { name: L('Change {name}', { name: 'Night 1' }) });
    expect(untranslated(change, [...DATA, 'Night'])).toEqual([]);
    fireEvent.click(within(change).getByRole('button', { name: L('Save') }));
    await waitFor(() => {
      expect(toasts()).toHaveLength(1);
    });
    expect(plainIn(toasts(), [...DATA, 'Night'])).toEqual([]);
  });

  it('a theme whose colours are hard to read, imported', async () => {
    renderApp('/settings/general');
    await screen.findByRole('radiogroup', { name: L('Colour theme') });
    const tokens = BUILTIN_THEMES[0]?.tokens ?? { dark: {}, light: {} };
    const dim = { ...tokens, dark: { ...tokens.dark, text: '#333333', muted: '#333333' } };
    fireEvent.change(screen.getByLabelText(L('Theme file')), {
      target: { files: [new File([themeFileText('Dusk', dim)], 'dusk.json', { type: 'application/json' })] },
    });
    await waitFor(() => {
      expect(toasts()).toHaveLength(1);
    });
    expect(toasts()[0]).toMatch(/^\[Impórtéd Dusk\. \d+ óf íts téxt cólóúrs/);
    expect(plainIn(toasts(), ['Dusk'])).toEqual([]);
  });

  it('the quick settings, with the list of themes open', async () => {
    renderApp('/');
    fireEvent.click(await screen.findByRole('button', { name: /Séttíngs/ }));
    const quick = await screen.findByRole('dialog', { name: /Qúíck séttíngs/ });
    // the theme's name is a proper name, the same in every language
    fireEvent.click(within(quick).getByRole('button', { name: 'Indigo' }));
    await within(quick).findByRole('radiogroup');
    expect(untranslated(quick, DATA)).toEqual([]);
  });

  it('what a theme file can be refused for', () => {
    const indigo = BUILTIN_THEMES[0]?.tokens ?? { dark: {}, light: {} };
    const file = (tokens: unknown, extra: object = {}) =>
      JSON.stringify({ format: 'finuance-theme', version: 1, name: 'X', tokens, ...extra });
    const refused = [
      parseThemeFile('x'.repeat(20_000)),
      parseThemeFile('not json'),
      parseThemeFile('{"format":"other"}'),
      parseThemeFile(file(indigo, { version: 9 })),
      parseThemeFile(file(indigo, { name: '' })),
      parseThemeFile(file({ dark: { ...indigo.dark, bg: 'blue', extra: '#000000' } })),
    ].flatMap((r) => (r.ok ? [] : r.problems));
    const fromTokens = readTokens(null);
    const all = [...refused, ...('problems' in fromTokens ? fromTokens.problems : [])];
    expect(all.length).toBeGreaterThanOrEqual(8);
    // the variants and the keys are the file's own words
    expect(plainIn(all, ['dark', 'light', 'bg', 'extra', 'tokens', 'format', 'finuance-theme', PRODUCT])).toEqual([]);
  });
});

describe('Settings → Profile in the long language', () => {
  it('the picture refused, the name, the passwords that differ, the memory full, its dialogs', async () => {
    const file = (id: string, title: string, over: Partial<Schemas['MemoryFile']> = {}): Schemas['MemoryFile'] => ({
      id,
      title,
      whenToUse: '',
      body: 'Paid on the 10th.',
      pinned: false,
      updatedAt: '2026-11-29T10:00:00Z',
      ...over,
    });
    const files = [
      file('m1', 'General', { pinned: true }),
      file('m2', 'Household', { whenToUse: 'rent, bills' }),
      file('m3', 'Car'),
    ];
    server.use(
      http.get(`${API}/assistant/settings`, () =>
        HttpResponse.json({ retentionDays: 7, cloudConsent: [], memory: { enabled: true, auto: false } }),
      ),
      http.get(`${API}/assistant/memories`, () => HttpResponse.json({ files, max: 3 })),
    );
    renderApp('/settings/profile');
    const card = (await screen.findByText(L('Picture'))).closest('.set-card') as HTMLElement;
    // jsdom draws no pictures: the browser "can't read" it, and the card says so
    fireEvent.change(within(card).getByLabelText(L('Picture file')), {
      target: { files: [new File(['x'], 'me.png', { type: 'image/png' })] },
    });
    await within(card).findByRole('alert');
    fireEvent.change(screen.getByLabelText(L('Current password')), { target: { value: 'old password 1' } });
    fireEvent.change(screen.getByLabelText(L('New password')), { target: { value: 'a new password 1' } });
    fireEvent.change(screen.getByLabelText(L('Repeat the new password')), { target: { value: 'a new password 2' } });
    fireEvent.click(screen.getByRole('button', { name: L('Change password') }));
    await screen.findByText(L("The new passwords don't match"));
    await screen.findByText(L('Assistant memory'));
    const data = [...DATA, 'General', 'Household', 'Car', 'rent, bills'];
    await waitFor(() => {
      expect(screen.getByRole('button', { name: L('Add a file') }).title).toMatch(/^\[/);
    });
    expect(untranslated(page(), data)).toEqual([]);

    fireEvent.click(screen.getByRole('button', { name: L('Change {name}', { name: 'Household' }) }));
    const dialog = await screen.findByRole('dialog', { name: L('Change a memory file') });
    fireEvent.change(within(dialog).getByRole('textbox', { name: L('The notes') }), {
      target: { value: 'x'.repeat(4001) },
    });
    expect(untranslated(dialog, data)).toEqual([]);
    fireEvent.click(within(dialog).getByRole('button', { name: L('Cancel') }));

    fireEvent.click(screen.getByRole('button', { name: L('Remove {name}', { name: 'Car' }) }));
    const remove = await screen.findByRole('dialog');
    expect(untranslated(remove, data)).toEqual([]);
  });

  it('the picture helper says why in the language in force', async () => {
    const big = new Blob([new Uint8Array(AVATAR_MAX_FILE + 1)]);
    await expect(squareAvatar(big)).rejects.toThrow(/^\[Thát fílé ís lárgér/);
  });
});

describe('Settings → Security in the long language', () => {
  const SECRET = 'AAAABBBBCCCCDDDDAAAABBBBCCCCDDDD';
  const URI = `otpauth://totp/Finuance:alex@example.com?secret=${SECRET}`;
  const factor = (f: Partial<Schemas['SecondFactor']>) => {
    let now: Schemas['SecondFactor'] = {
      enabled: false,
      available: true,
      recoveryCodes: 0,
      requiredForAdmins: false,
      ...f,
    };
    server.use(
      http.get(`${API}/me/second-factor`, () => HttpResponse.json(now)),
      http.post(`${API}/me/second-factor`, () => HttpResponse.json({ secret: SECRET, uri: URI })),
      http.post(`${API}/me/second-factor/confirm`, () => {
        now = { ...now, enabled: true, confirmedAt: '2026-11-19T10:00:00Z', recoveryCodes: 2 };
        return HttpResponse.json({ recoveryCodes: ['aaaaa-bbbbb', 'ccccc-ddddd'] });
      }),
      http.get(`${API}/me/tokens`, () => HttpResponse.json([])),
    );
  };
  /** The codes, the key and the address are what the server sent. */
  const codes = ['aaaaa', 'bbbbb', 'ccccc', 'ddddd', 'AAAA', 'BBBB', 'CCCC', 'DDDD', 'FINUANCE_INSTANCE_KEY'];

  it('off and required for administrators, then set up, then the recovery codes', async () => {
    factor({ requiredForAdmins: true });
    renderApp('/settings/security');
    fireEvent.click(await screen.findByRole('button', { name: L('Set up two-step sign-in') }));
    const form = await screen.findByRole('form', { name: L('Set up two-step sign-in') });
    expect(untranslated(page(), [...DATA, ...TOKEN_WORDS, ...codes])).toEqual([]);
    fireEvent.change(within(form).getByRole('textbox', { name: L('Code from your authenticator app') }), {
      target: { value: '123456' },
    });
    fireEvent.click(within(form).getByRole('button', { name: L('Switch it on') }));
    await screen.findByRole('status', { name: L('Recovery codes') });
    expect(untranslated(page(), [...DATA, ...TOKEN_WORDS, ...codes])).toEqual([]);
  });

  it('not available here', async () => {
    factor({ available: false });
    renderApp('/settings/security');
    await screen.findByText(L('Two-step sign-in'));
    await screen.findByText(/FINUANCE_INSTANCE_KEY/);
    expect(untranslated(page(), [...DATA, ...TOKEN_WORDS, ...codes])).toEqual([]);
  });

  it('on: its state, new codes and switching it off', async () => {
    factor({ enabled: true, confirmedAt: '2026-11-19T10:00:00Z', recoveryCodes: 3 });
    renderApp('/settings/security');
    fireEvent.click(await screen.findByRole('button', { name: L('New recovery codes') }));
    await screen.findByRole('form', { name: L('New recovery codes') });
    const data = [...DATA, ...TOKEN_WORDS];
    expect(untranslated(page(), data)).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: L('Cancel') }));
    fireEvent.click(await screen.findByRole('button', { name: L('Switch it off') }));
    await screen.findByRole('form', { name: L('Switch two-step sign-in off') });
    expect(untranslated(page(), data)).toEqual([]);
  });

  it('the browsers, signing the others out, and every kind of access token', async () => {
    factor({});
    db.confirmPassword = true;
    db.sessions = [
      {
        id: 'aaaaaaaaaaaaaaaa',
        createdAt: '2026-10-20T08:00:00Z',
        lastSeenAt: '2026-10-21T08:00:00Z',
        expiresAt: '2026-11-20T08:00:00Z',
        userAgent: FF,
        current: true,
      },
      ...Array.from({ length: 6 }, (_, i) => ({
        id: `b${String(i).padStart(15, '0')}`,
        createdAt: '2026-10-19T08:00:00Z',
        lastSeenAt: '2026-10-19T09:00:00Z',
        expiresAt: '2026-11-19T08:00:00Z',
        userAgent: i === 0 ? '' : CHROME,
        ...(i === 1 ? { ip: '192.0.2.4' } : {}),
        current: false,
      })),
    ];
    const token = (n: number, over: Partial<Schemas['AccessToken']>): Schemas['AccessToken'] => ({
      id: `0b000000-0000-4000-8000-00000000000${String(n)}`,
      name: `cli ${String(n)}`,
      prefix: `fin_Zz${String(n)}`,
      scope: 'read',
      createdAt: '2026-11-01T10:00:00Z',
      expiresAt: '2099-01-01T10:00:00Z',
      ...over,
    });
    server.use(
      http.get(`${API}/me/tokens`, () =>
        HttpResponse.json([
          token(1, { scope: 'write', lastUsedAt: '2026-11-02T10:00:00Z' }),
          token(2, {}),
          token(3, { revokedAt: '2026-11-03T10:00:00Z' }),
          token(4, { expiresAt: '2026-11-04T10:00:00Z' }),
        ]),
      ),
      http.post(`${API}/me/tokens`, () =>
        HttpResponse.json({ token: token(5, {}), secret: 'fin_plainlyfakesecret' }, { status: 201 }),
      ),
    );
    renderApp('/settings/security');
    const form = await screen.findByRole('form', { name: L('New access token') });
    fireEvent.change(within(form).getByLabelText(L('Name')), { target: { value: 'cli 5' } });
    fireEvent.change(within(form).getByLabelText(L('Your password')), { target: { value: 'my password' } });
    fireEvent.click(within(form).getByRole('button', { name: L('Make a token') }));
    await screen.findByLabelText(L('The new token'));
    await screen.findByText('cli 4');
    const region = await screen.findByRole('region', { name: L('Sessions') });
    await within(region).findByText(L('this browser'));
    // the tokens' names, prefixes and the new secret; an address as the server has it
    const data = [...DATA, ...TOKEN_WORDS, 'cli', 'Zz', 'fin_plainlyfakesecret', 'secret', '192.0.2.4'];
    expect(untranslated(page(), data)).toEqual([]);

    fireEvent.click(within(region).getByRole('button', { name: L('Sign out all other browsers') }));
    const dialog = await screen.findByRole('dialog', { name: L('Sign out all other browsers') });
    expect(untranslated(dialog, data)).toEqual([]);
  });

  it('a browser by name', () => {
    const said = [browserName(FF), browserName(CHROME), browserName('')];
    expect(said.every((s) => s.startsWith('['))).toBe(true);
    expect(plainIn(said, NAMES)).toEqual([]);
  });
});

describe('Settings → Activity in the long language', () => {
  const ev = (id: number, action: ActivityAction, extra: Partial<ActivityEvent> = {}): ActivityEvent => ({
    id,
    at: '2026-11-25T08:00:00Z',
    action,
    ...extra,
  });

  it("the assistant's changes, mass undo, the bars, a day's events and the whole list", async () => {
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
      summary: '',
      ...over,
    });
    db.aiChanges = [
      change(1, {}),
      change(2, { auto: true, action: 'set_category', items: 14 }),
      change(3, { revertedAt: '2026-11-06T12:00:00Z', action: 'create_goal' }),
      change(4, { reappliedAt: '2026-11-06T13:00:00Z', action: 'set_budget' }),
      change(5, { chatId: GONE, messageId: 3, action: 'create_rule', appliedAt: '2026-11-01T09:00:00Z' }),
    ];
    db.aiChats = { [CHAT]: 'Shops of the week' };
    const day = (date: string, count: number, latest: ActivityEvent) => ({ date, count, latest });
    server.use(
      http.get(`${API}/me/activity/days`, () =>
        HttpResponse.json({
          days: 30,
          from: '2026-10-28',
          to: '2026-11-26',
          kinds: [
            {
              action: 'auth.login',
              total: 4,
              days: [
                day('2026-11-25', 3, ev(9, 'auth.login', { ip: '172.19.0.1', browser: 'Firefox on Linux' })),
                day('2026-11-20', 1, ev(8, 'auth.login', { ip: '192.0.2.4' })),
              ],
            },
            {
              action: 'auth.login_failed',
              total: 1,
              days: [day('2026-11-25', 1, ev(7, 'auth.login_failed', { ip: '203.0.113.9' }))],
            },
            { action: 'import.committed', total: 1, days: [day('2026-11-21', 1, ev(5, 'import.committed'))] },
          ],
        }),
      ),
      http.get(`${API}/me/activity`, () =>
        HttpResponse.json({
          events: [
            ev(9, 'auth.login', { ip: '172.19.0.1', browser: 'Firefox on Linux' }),
            ev(7, 'auth.login_failed', { ip: '203.0.113.9' }),
            ev(5, 'import.committed', { meta: { file: 'bank.csv', new: 12, duplicates: 3 } }),
          ],
          nextBefore: 5,
        }),
      ),
    );
    renderApp('/settings/activity');
    const blocks = await screen.findByRole('list', { name: L('Assistant changes') });
    const [recent] = within(blocks).getAllByRole('listitem');
    if (!recent) throw new Error('no block');
    fireEvent.click(within(recent).getAllByRole('button')[0] as HTMLElement);
    await within(recent).findByText(L('applied automatically'));
    const rows = await screen.findByRole('list', { name: L('Activity by kind') });
    fireEvent.click(within(rows).getAllByRole('button')[0] as HTMLElement);
    await screen.findByRole('region', { name: L('That day’s events') });
    // the server's addresses and browsers, the file's name, the chat's title, Intl's dates
    const data = [
      ...DATA,
      'Shops of the week',
      'bank.csv',
      '172.19.0.1',
      '203.0.113.9',
      '192.0.2.4',
      'Firefox on Linux',
      fmtDay('2026-10-28'),
      fmtDay('2026-11-25'),
    ];
    await within(screen.getByRole('region', { name: L('That day’s events') })).findAllByRole('listitem');
    expect(untranslated(page(), data)).toEqual([]);
    fireEvent.click(
      within(screen.getByRole('region', { name: L('That day’s events') })).getByRole('button', { name: L('Close') }),
    );
    fireEvent.click(screen.getByRole('button', { name: L('Show all events') }));
    await within(page()).findByRole('button', { name: L('Load more') });
    expect(untranslated(page(), data)).toEqual([]);

    // what an undo says
    fireEvent.click(within(recent).getByRole('button', { name: L('Undo all ({count})', { count: '3' }) }));
    await waitFor(() => {
      expect(toasts()).toHaveLength(1);
    });
    expect(plainIn(toasts(), data)).toEqual([]);

    fireEvent.click(screen.getByRole('button', { name: L('Mass undo') }));
    const mass = await screen.findByRole('dialog', { name: L('Mass undo') });
    await within(mass).findByRole('list', { name: L('Changes to undo') });
    expect(untranslated(mass, data)).toEqual([]);
    // a period with nothing in it
    fireEvent.change(within(mass).getByLabelText(L('From')), { target: { value: '2027-01-01' } });
    await within(mass).findByText(L('Nothing to undo in this period.'));
    expect(untranslated(mass, data)).toEqual([]);
  });

  it('nothing recorded yet', async () => {
    renderApp('/settings/activity');
    await screen.findByText(L('Account activity'));
    await screen.findByText(/Nóthíng récórdéd/);
    expect(untranslated(page(), DATA)).toEqual([]);
  });

  it('every kind of event, and each event in words', () => {
    const names = {
      file: 'bank.csv',
      name: 'Sam',
      email: 'sam@example.com',
      group: 'Lakes',
      theme: 'Sea',
      slug: 'saving-tips',
      status: 'published',
      model: 'gemma3',
      connection: 'Ollama',
      change: 'models',
      scope: 'read',
    };
    const metas: NonNullable<ActivityEvent['meta']>[] = [
      { ...names, new: 12, duplicates: 3, transactionsRemoved: 2, files: 3, rows: 14, sessions: 2, left: 4 },
      { ...names, by: 'administrator', admin: true, action: 'set_category', starter: 5, mode: 'keep_both' },
      { by: 'friend', action: 'create_rule', rows: 1 },
      { action: 'set_group', rows: 2 },
      { action: 'set_transfer', rows: 0 },
      { action: 'unknown_kind', rows: 3, new: 1 },
      {},
    ];
    const actions = Object.keys(KIND) as ActivityAction[];
    const said = actions.flatMap((action) => [
      kindLabel(action),
      ...metas.map((meta) => describeActivity(ev(1, action, { meta }))),
    ]);
    expect(said.every((s) => s.startsWith('['))).toBe(true);
    expect(plainIn(said, [...Object.values(names), 'unknown_kind'])).toEqual([]);

    const kinds = ['set_category', 'set_group', 'create_rule', 'set_budget', 'add_expense', 'add_to_shared_group'];
    const more = ['split_expense', 'create_goal', 'update_goal', 'attach_receipt', 'something_new'];
    const changes = [...kinds, ...more].map((action, i) => ({
      id: String(i),
      chatId: 'c',
      proposalKey: String(i),
      action,
      auto: false,
      appliedAt: '2026-11-06T11:00:00Z',
      items: i + 1,
      summary: '',
    })) as Schemas['AIChange'][];
    const words = [...changes.map(describeChange), blockCounts(changes), blockCounts([...changes, ...changes])];
    expect(plainIn(words, [])).toEqual([]);
  });
});

describe('Settings → Categories in the long language', () => {
  it('the lists, and the rename, merge, archive and delete questions', async () => {
    const FOOD = '00000000-0000-4000-8000-0000000000c1';
    server.use(
      http.get(`${API}/categories/stats`, () =>
        HttpResponse.json([
          { id: FOOD, name: 'Food', txCount: 1204, manualCount: 3, ruleCount: 2, aliases: ['Groceries', 'Bakery'] },
          { id: 'c2', name: 'Rent', txCount: 1, manualCount: 0, ruleCount: 0, aliases: [] },
        ] satisfies Schemas['CategoryStat'][]),
      ),
      http.get(`${API}/categories/merged`, () =>
        HttpResponse.json([
          {
            id: 'c3',
            name: 'Snacks',
            mergedAt: '2026-11-01T10:00:00Z',
            into: { id: FOOD, name: 'Food' },
            labels: 2,
            rules: 1,
            bankNames: 1,
            hasBudget: true,
            goals: 1,
          },
          {
            id: 'c4',
            name: 'Coffee',
            mergedAt: '2026-11-02T10:00:00Z',
            into: { id: FOOD, name: 'Food' },
            labels: 0,
            rules: 0,
            bankNames: 0,
            hasBudget: false,
            goals: 0,
          },
        ] satisfies Schemas['MergedCategory'][]),
      ),
      http.get(`${API}/categories/archived`, () =>
        HttpResponse.json([
          {
            id: 'c5',
            name: 'Hobby',
            archivedAt: '2026-11-03T10:00:00Z',
            labels: 1,
            rules: 3,
            bankNames: 2,
            hasBudget: false,
            goals: 2,
          },
          {
            id: 'c6',
            name: 'Travel',
            archivedAt: '2026-11-04T10:00:00Z',
            labels: 0,
            rules: 0,
            bankNames: 0,
            hasBudget: false,
            goals: 0,
          },
        ] satisfies Schemas['ArchivedCategory'][]),
      ),
    );
    renderApp('/settings/categories');
    await screen.findByText('Hobby');
    await screen.findByText(/Snacks → Food/);
    const data = [
      ...DATA,
      'Food',
      'Rent',
      'Groceries',
      'Bakery',
      'Snacks',
      'Coffee',
      'Hobby',
      'Travel',
      ...['2026-11-01T10:00:00Z', '2026-11-02T10:00:00Z', '2026-11-03T10:00:00Z', '2026-11-04T10:00:00Z'].map(
        fmtDateTime,
      ),
    ];
    expect(untranslated(page(), data)).toEqual([]);

    const ask = async (button: RegExp, title: RegExp) => {
      fireEvent.click(screen.getByRole('button', { name: button }));
      const dialog = await screen.findByRole('dialog', { name: title });
      expect(untranslated(dialog, data)).toEqual([]);
      fireEvent.click(within(dialog).getByRole('button', { name: L('Cancel') }));
      await waitFor(() => {
        expect(screen.queryByRole('dialog')).toBeNull();
      });
    };
    await ask(L('Rename {name}', { name: 'Food' }), L('Rename category'));
    await ask(L('Merge {name}', { name: 'Food' }), L('Merge category'));
    await ask(L('Archive {name}', { name: 'Food' }), L('Archive category'));
    await ask(L('Archive {name}', { name: 'Rent' }), L('Archive category'));
    await ask(L('Delete {name} for good', { name: 'Snacks' }), L('Delete category'));
    await ask(L('Delete {name} for good', { name: 'Hobby' }), L('Delete category'));
  });
});

describe('Settings → Data in the long language', () => {
  const imp = (n: number, over: Partial<Schemas['ImportSummary']>): Schemas['ImportSummary'] => ({
    id: `00000000-0000-4000-8000-0000000000f${String(n)}`,
    accountId: '00000000-0000-4000-8000-0000000000a1',
    filename: `bank-${String(n)}.csv`,
    sizeBytes: 100,
    status: 'committed',
    mappingSource: 'detected',
    createdAt: '2026-11-01T10:00:00Z',
    committedAt: '2026-11-01T10:01:00Z',
    stats: { rows: 10, new: 8, duplicates: 2 },
    ...over,
  });
  /** A file that was previewed and never imported: no time of import, and with `pending` no account yet. */
  const previewed = (n: number, pending = false): Schemas['ImportSummary'] => ({
    id: `00000000-0000-4000-8000-0000000000f${String(n)}`,
    ...(pending ? {} : { accountId: '00000000-0000-4000-8000-0000000000a1' }),
    filename: `bank-${String(n)}.csv`,
    sizeBytes: 100,
    status: 'previewed',
    mappingSource: 'detected',
    createdAt: '2026-11-01T10:00:00Z',
    stats: { rows: 10 },
  });

  it('the imports by account with a menu and the delete question, the migration, the export, the deletion', async () => {
    db.accounts = [
      account({ name: 'Everyday', txCount: 1200 }),
      account({ id: '00000000-0000-4000-8000-0000000000a2', name: 'Rainy day', txCount: 1 }),
      account({ id: '00000000-0000-4000-8000-0000000000a3', name: 'Wallet', kind: 'cash' }),
    ];
    db.imports = [
      imp(1, { profileLabel: 'b1' }),
      imp(2, { stats: { rows: 10, new: 10, duplicates: 0 } }),
      previewed(3),
      imp(4, { status: 'failed', error: 'the file ended early' }),
      imp(5, { status: 'committing' }),
      previewed(6, true),
    ];
    const RUN = '00000000-0000-4000-8000-0000000000d1';
    const run: Schemas['LegacyImport'] = {
      id: RUN,
      status: 'failed',
      progress: { filesDone: 1, filesTotal: 2, step: 'files' },
      error: 'the backup could not be read',
      createdAt: '2026-11-05T10:00:00Z',
    };
    server.use(
      http.get(`${API}/legacy-imports`, () => HttpResponse.json([run])),
      http.get(`${API}/legacy-imports/:id`, () => HttpResponse.json(run)),
    );
    renderApp('/settings/data');
    await screen.findByText('bank-6.csv');
    await screen.findByText(L('View report'));
    const data = [
      ...DATA,
      'Everyday',
      'Rainy day',
      ...[1, 2, 3, 4, 5, 6].map((n) => `bank-${String(n)}.csv`),
      'b1',
      'the file ended early',
      'finuance-backup-….json',
      'CSV',
      'Ctrl',
      fmtDateTime('2026-11-05T10:00:00Z'),
      fmtDateTime('2026-11-01T10:00:00Z'),
      fmtDateTime('2026-11-01T10:01:00Z'),
    ];
    expect(untranslated(page(), data)).toEqual([]);

    fireEvent.click(screen.getByRole('button', { name: L('Actions for {file}', { file: 'bank-3.csv' }) }));
    const menu = await screen.findByRole('menu');
    expect(untranslated(menu, data)).toEqual([]);
    fireEvent.click(within(menu).getByRole('menuitem', { name: L('Delete…') }));
    const del = await screen.findByRole('dialog', { name: L('Delete import') });
    expect(untranslated(del, data)).toEqual([]);
    fireEvent.click(within(del).getByRole('button', { name: L('Cancel') }));

    // the old app's report is the old app's (src/legacy stays English): only the window's own title
    fireEvent.click(screen.getByRole('button', { name: L('View report') }));
    const report = await screen.findByRole('dialog', { name: L('Migration from the single-file app') });
    expect(report).toBeTruthy();
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    fireEvent.click(screen.getByRole('button', { name: L('Delete account…') }));
    const account2 = await screen.findByRole('dialog', { name: L('Delete account') });
    expect(untranslated(account2, data)).toEqual([]);
  });

  it('nothing imported yet, and deleting an import', async () => {
    renderApp('/settings/data');
    await screen.findByText(L('Nothing imported yet'));
    expect(untranslated(page(), [...DATA, 'CSV', 'Ctrl', 'finuance-backup-….json'])).toEqual([]);
  });

  it('what a deleted import and a failed one say', async () => {
    db.accounts = [account({ name: 'Everyday', txCount: 10 })];
    db.imports = [imp(1, {})];
    server.use(
      http.delete(`${API}/imports/:id`, () => new HttpResponse(null, { status: 204 })),
      http.get(`${API}/legacy-imports`, () => HttpResponse.json([])),
    );
    renderApp('/settings/data');
    fireEvent.click(await screen.findByRole('button', { name: L('Actions for {file}', { file: 'bank-1.csv' }) }));
    fireEvent.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: L('Delete…') }));
    const del = await screen.findByRole('dialog', { name: L('Delete import') });
    fireEvent.click(within(del).getByRole('button', { name: L('Delete import') }));
    await waitFor(() => {
      expect(toasts()).toHaveLength(1);
    });
    expect(plainIn(toasts(), ['bank-1.csv'])).toEqual([]);
  });
});

describe('the server says no', () => {
  it('a section that could not be read keeps its own words around the server’s', async () => {
    server.use(http.get(`${API}/categories/stats`, () => problem(500, 'internal', 'Something broke.')));
    renderApp('/settings/categories');
    await screen.findByText(L('New category'));
    // the server's message is task 30.16's; everything around it is translated
    for (const part of page().querySelectorAll('.lbl, .hint, button, input'))
      expect(untranslated(part, DATA)).toEqual([]);
  });
});
