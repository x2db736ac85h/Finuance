import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { fmtDay } from '../lib/dates';
import { fmtMoney } from '../lib/format';
import { locale } from '../i18n/locale';
import { parsePrefs } from '../stores/prefs';
import { collectUi, uiDefaults, useUi } from '../stores/uiStore';
import { renderApp, warmUpApp } from '../test/render';
import { account, db, resetDb, server } from '../test/server';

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

describe('Settings → General → Language and formats', () => {
  it('changes the language for this person, on the server, and gives the keyboard its place back', async () => {
    const user = userEvent.setup();
    renderApp('/settings/general');
    const field = await screen.findByRole('combobox', { name: 'Language' });
    expect(field).toHaveProperty('value', 'Automatic (English)');

    await user.click(field);
    expect(screen.getByRole('option', { name: /Polski · Polish/ }).textContent).toContain('beta');
    await user.keyboard('polish{Enter}');

    // the screen is drawn again in Polish, at the same address
    expect(await screen.findByText('Język i formaty')).toBeTruthy();
    expect(db.user.language).toBe('pl');
    expect(document.documentElement.lang).toBe('pl');
    const again = screen.getByRole('combobox', { name: 'Język' });
    expect(again).toHaveProperty('value', 'Polski · Polish');
    await waitFor(() => {
      expect(document.activeElement).toBe(again);
    });
    // the rest of the page is Polish too (a text a language lacks stays English: src/i18n/i18n.test.tsx)
    expect(screen.getByText('Wygląd')).toBeTruthy();

    // back to the instance's language
    await user.keyboard('auto{Enter}');
    expect(await screen.findByText('Language and formats')).toBeTruthy();
    expect(db.user.language).toBe('');
  });

  it('sets the main currency, the one “All accounts” opens in; Automatic follows the accounts', async () => {
    db.accounts = [account({ currency: 'USD' })];
    const user = userEvent.setup();
    renderApp('/settings/general');
    const field = await screen.findByRole('combobox', { name: 'Main currency' });
    // nobody chose: what the accounts give
    await waitFor(() => {
      expect(field).toHaveProperty('value', 'Automatic (USD · US Dollar)');
    });
    await user.click(field);
    await user.keyboard('swiss{Enter}');
    await waitFor(() => {
      expect(db.user.mainCurrency).toBe('CHF');
    });
    expect(screen.getByRole('combobox', { name: 'Main currency' })).toHaveProperty('value', 'CHF · Swiss Franc');
    // back to the accounts' own
    await user.click(screen.getByRole('combobox', { name: 'Main currency' }));
    await user.keyboard('auto{Enter}');
    await waitFor(() => {
      expect(db.user.mainCurrency).toBe('');
    });
  });

  it('starts in the language the person chose', async () => {
    db.user.language = 'de';
    renderApp('/settings/general');
    expect(await screen.findByText('Sprache und Formate')).toBeTruthy();
    expect(screen.getByRole('combobox', { name: 'Sprache' })).toHaveProperty('value', 'Deutsch · German');
  });

  it("follows the instance's language until the person chooses, and their choice wins", async () => {
    db.defaults = { language: 'fr' };
    const first = renderApp('/settings/general');
    expect(await screen.findByText('Langue et formats')).toBeTruthy();
    expect(screen.getByRole('combobox', { name: 'Langue' })).toHaveProperty('value', 'Automatique (Français)');
    first.unmount();

    db.user.language = 'uk';
    renderApp('/settings/general');
    expect(await screen.findByText('Мова і формати')).toBeTruthy();
  });

  it('stays English for a language the interface does not have', async () => {
    db.user.language = 'tlh';
    renderApp('/settings/general');
    expect(await screen.findByText('Language and formats')).toBeTruthy();
    expect(locale().language).toBe('en');
  });

  it('links to the guide for translators, wherever the administrator points it, and not when they hid it', async () => {
    const { unmount } = renderApp('/settings/general');
    const link = await screen.findByRole('link', { name: 'Help translate' });
    expect(link.getAttribute('href')).toBe('https://example.com/translating.md');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toContain('noopener');
    unmount();
    // a stored address that isn't a web page is never a link (the server refuses one anyway)
    for (const hidden of ['', 'javascript:alert(1)']) {
      db.translateUrl = hidden;
      const again = renderApp('/settings/general');
      expect(await screen.findByText('Language and formats')).toBeTruthy();
      expect(screen.queryByRole('link', { name: 'Help translate' })).toBeNull();
      again.unmount();
    }
  });

  it('writes dates and numbers in the chosen patterns and saves them with the preferences', async () => {
    const user = userEvent.setup();
    renderApp('/settings/general');
    const dates = await screen.findByRole('combobox', { name: 'Date format' });
    expect(dates).toHaveProperty('value', 'auto');
    await user.selectOptions(dates, '2026-12-31');
    expect(fmtDay('2025-03-07')).toBe('2025-03-07');
    await user.selectOptions(await screen.findByRole('combobox', { name: 'Number format' }), '1.234,56');
    expect(fmtMoney({ amountMinor: 123456, currency: 'EUR' })).toBe('1.234,56');
    await waitFor(() => {
      expect(db.puts.at(-1)?.prefs).toMatchObject({ dateFormat: 'ymd-dash', numberFormat: 'point-comma' });
    });
    // the screen was drawn again and shows the choices
    expect(screen.getByRole('combobox', { name: 'Date format' })).toHaveProperty('value', 'ymd-dash');

    await user.selectOptions(screen.getByRole('combobox', { name: 'Date format' }), 'auto');
    // 'auto' is saved as a value: a key left out would keep the pattern the server has
    await waitFor(() => {
      expect(db.puts.at(-1)?.prefs).toMatchObject({ dateFormat: 'auto', numberFormat: 'point-comma' });
    });
    expect(fmtDay('2025-03-07')).toBe('07.03.2025');
  });
});

describe('the sign-in page', () => {
  it("is in the instance's language", async () => {
    db.signedIn = false;
    db.defaults = { language: 'pl' };
    renderApp('/login');
    await screen.findByRole('button', { name: 'Sign in' }); // its own texts move in 30.15
    await waitFor(() => {
      expect(document.documentElement.lang).toBe('pl');
    });
  });
});

describe('the two formats as preferences', () => {
  it('are read from a document only when they are patterns the app has', () => {
    expect(parsePrefs({ dateFormat: 'mdy-slash', numberFormat: 'space-comma' })).toMatchObject({
      dateFormat: 'mdy-slash',
      numberFormat: 'space-comma',
    });
    expect(parsePrefs({ dateFormat: 'yesterday', numberFormat: 7 })).toEqual({});
  });

  it('reach the formatters when a document is loaded, and are saved with it', () => {
    useUi.setState(uiDefaults);
    expect(collectUi(useUi.getState())).toMatchObject({ dateFormat: 'auto', numberFormat: 'auto' });
    useUi.getState().hydrate(parsePrefs({ dateFormat: 'ymd-dash', numberFormat: 'comma-point' }));
    expect(locale()).toMatchObject({ dates: 'ymd-dash', numbers: 'comma-point' });
    expect(fmtDay('2026-12-31')).toBe('2026-12-31');
    expect(collectUi(useUi.getState())).toMatchObject({ dateFormat: 'ymd-dash', numberFormat: 'comma-point' });
    // a document from before the setting existed changes nothing
    useUi.getState().hydrate({});
    expect(useUi.getState()).toMatchObject({ dateFormat: 'ymd-dash', numberFormat: 'comma-point' });
    useUi.setState(uiDefaults);
  });
});

describe("the instance's language and currency", () => {
  it("are not copied into a person's own preferences", async () => {
    const user = userEvent.setup();
    db.defaults = { language: 'de', currency: 'USD', noViz: true };
    renderApp('/settings/general');
    await user.selectOptions(await screen.findByRole('combobox', { name: 'Zahlenformat' }), '1,234.56');
    await waitFor(() => {
      expect(db.puts.at(-1)?.prefs).toMatchObject({ numberFormat: 'comma-point' });
    });
    // a view default lies under the preferences and is saved with them, as before
    expect(db.puts.at(-1)?.prefs).toMatchObject({ noViz: true });
    expect(db.puts.at(-1)?.prefs).not.toHaveProperty('language');
    expect(db.puts.at(-1)?.prefs).not.toHaveProperty('currency');
  });
});
