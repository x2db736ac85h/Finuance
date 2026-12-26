import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Schemas } from '../api/client';
import { renderApp, warmUpApp } from '../test/render';
import { useUi } from '../stores/uiStore';
import { useToasts } from '../ui/toastStore';
import { API, db, problem, resetDb, server } from '../test/server';
import { themeFileText } from '../styles/themeFile';
import { BUILTIN_THEMES } from '../styles/themes';
import { browserName } from './Sessions';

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

const FF = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14.5; rv:131.0) Gecko/20100101 Firefox/131.0';
const CHROME = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';

describe('settings', () => {
  it('folds the section list to icons and opens it again; the choice is kept (Phase 28)', async () => {
    const user = userEvent.setup();
    renderApp('/settings/general');
    const nav = await screen.findByRole('navigation', { name: 'Settings' });
    expect(nav.className).not.toContain('icons');
    await user.click(within(nav).getByRole('button', { name: 'Show icons only' }));
    expect(nav.className).toContain('icons');
    expect(useUi.getState().navFolded).toBe(true);
    // as icons every section still has its name, for a screen reader and as a tooltip
    const profile = within(nav).getByRole('link', { name: 'Profile' });
    expect(profile.getAttribute('title')).toBe('Profile');
    const open = within(nav).getByRole('button', { name: 'Show the section names' });
    expect(open.getAttribute('aria-expanded')).toBe('false');
    await user.click(profile);
    expect(await screen.findByRole('heading', { name: 'Profile', level: 1 })).toBeTruthy();
    expect(nav.className).toContain('icons');
    await user.click(open);
    expect(nav.className).not.toContain('icons');
    expect(useUi.getState().navFolded).toBe(false);
  });

  it('lists sessions and signs out another browser', async () => {
    db.sessions = [
      {
        id: 'aaaaaaaaaaaaaaaa',
        createdAt: '2026-10-20T08:00:00Z',
        lastSeenAt: '2026-10-21T08:00:00Z',
        expiresAt: '2026-11-20T08:00:00Z',
        userAgent: FF,
        current: true,
      },
      {
        id: 'bbbbbbbbbbbbbbbb',
        createdAt: '2026-10-19T08:00:00Z',
        lastSeenAt: '2026-10-19T09:00:00Z',
        expiresAt: '2026-11-19T08:00:00Z',
        userAgent: CHROME,
        ip: '192.0.2.4',
        current: false,
      },
    ];
    let revoked = '';
    server.use(
      http.delete(`${API}/me/sessions/:id`, ({ params }) => {
        revoked = String(params['id']);
        db.sessions = db.sessions.filter((s) => s.id !== revoked);
        return new HttpResponse(null, { status: 204 });
      }),
    );
    const user = userEvent.setup();
    renderApp('/settings/security');
    // Sessions is a part of Security since Phase 26 (U3)
    const list = await within(await screen.findByRole('region', { name: 'Sessions' })).findByRole('list');
    await within(list).findByText('Chrome on Linux');
    expect(within(list).getByText('this browser')).toBeTruthy();
    expect(within(list).getAllByRole('button', { name: 'Sign out' })).toHaveLength(1);
    await user.click(within(list).getByRole('button', { name: 'Sign out' }));
    await waitFor(() => {
      expect(within(list).queryByText('Chrome on Linux')).toBeNull();
    });
    expect(revoked).toBe('bbbbbbbbbbbbbbbb');
  });

  it('shows five browsers at a time and signs out all the others at once (Phase 28)', async () => {
    const at = (h: number) => `2026-10-${String(10 + h).padStart(2, '0')}T08:00:00Z`;
    db.sessions = Array.from({ length: 12 }, (_, i) => ({
      id: i.toString(16).padStart(16, '0'),
      createdAt: at(i),
      lastSeenAt: at(i),
      expiresAt: '2026-11-20T08:00:00Z',
      userAgent: i === 7 ? FF : CHROME,
      ip: `192.0.2.${String(i)}`,
      // the server lists by last use: this browser is somewhere in the middle
      current: i === 7,
    }));
    let calls = 0;
    server.use(
      http.post(`${API}/me/sessions/revoke-others`, () => {
        calls++;
        const others = db.sessions.filter((s) => !s.current).length;
        db.sessions = db.sessions.filter((s) => s.current);
        return HttpResponse.json({ revoked: others });
      }),
    );
    const user = userEvent.setup();
    renderApp('/settings/security');
    const region = await screen.findByRole('region', { name: 'Sessions' });
    const list = await within(region).findByRole('list');
    await within(list).findByText('this browser');
    // five rows, this browser first whatever its place in the server's order
    let rows = within(list).getAllByRole('listitem');
    expect(rows).toHaveLength(5);
    expect(within(rows[0] as HTMLElement).getByText('this browser')).toBeTruthy();
    await user.click(within(region).getByRole('button', { name: 'Show more (7)' }));
    expect(within(list).getAllByRole('listitem')).toHaveLength(10);
    await user.click(within(region).getByRole('button', { name: 'Show more (2)' }));
    expect(within(list).getAllByRole('listitem')).toHaveLength(12);
    expect(within(region).queryByRole('button', { name: /Show more/ })).toBeNull();

    // asks first, and Cancel sends nothing
    await user.click(within(region).getByRole('button', { name: 'Sign out all other browsers' }));
    let dialog = await screen.findByRole('dialog', { name: 'Sign out all other browsers' });
    expect(dialog.textContent).toContain('11 other browsers');
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(calls).toBe(0);
    await user.click(within(region).getByRole('button', { name: 'Sign out all other browsers' }));
    dialog = await screen.findByRole('dialog', { name: 'Sign out all other browsers' });
    await user.click(within(dialog).getByRole('button', { name: 'Sign out the others' }));
    await waitFor(() => {
      expect(within(list).getAllByRole('listitem')).toHaveLength(1);
    });
    expect(calls).toBe(1);
    rows = within(list).getAllByRole('listitem');
    expect(within(rows[0] as HTMLElement).getByText('this browser')).toBeTruthy();
    // alone again: nothing left to sign out
    expect(within(region).queryByRole('button', { name: 'Sign out all other browsers' })).toBeNull();
    expect(await screen.findByText('Signed out 11 other browsers')).toBeTruthy();
  });

  it('checks that the new passwords match before sending', async () => {
    const user = userEvent.setup();
    renderApp('/settings/profile');
    await user.type(await screen.findByLabelText('Current password'), 'old password 123');
    await user.type(screen.getByLabelText('New password'), 'a new password 1');
    await user.type(screen.getByLabelText('Repeat the new password'), 'a new password 2');
    await user.click(screen.getByRole('button', { name: 'Change password' }));
    expect(screen.getByText("The new passwords don't match. Type the same password twice.")).toBeTruthy();
  });

  it('shows the server message for a wrong current password', async () => {
    server.use(
      http.post(`${API}/me/password`, () => problem(422, 'validation_failed', 'The current password is wrong.')),
    );
    const user = userEvent.setup();
    const { router } = renderApp('/settings/profile');
    await user.type(await screen.findByLabelText('Current password'), 'wrong password 1');
    await user.type(screen.getByLabelText('New password'), 'a new password 1');
    await user.type(screen.getByLabelText('Repeat the new password'), 'a new password 1');
    await user.click(screen.getByRole('button', { name: 'Change password' }));
    expect(await screen.findByText('The current password is wrong.')).toBeTruthy();
    expect(router.state.location.pathname).toBe('/settings/profile');
  });

  it('saves the display name', async () => {
    server.use(
      http.patch(`${API}/me`, async ({ request }) => {
        const { displayName } = (await request.json()) as { displayName: string };
        db.user = { ...db.user, displayName };
        return HttpResponse.json(db.user);
      }),
    );
    const user = userEvent.setup();
    renderApp('/settings/profile');
    const name = await screen.findByLabelText('Name');
    await user.clear(name);
    await user.type(name, 'Alex K.');
    await user.click(screen.getByRole('button', { name: 'Save name' }));
    expect(await screen.findByText('Saved your name')).toBeTruthy();
    expect(db.user.displayName).toBe('Alex K.');
  });

  it('deletes the account after the password and returns to sign-in', async () => {
    let password = '';
    server.use(
      http.delete(`${API}/me`, async ({ request }) => {
        password = ((await request.json()) as { password: string }).password;
        db.signedIn = false;
        return new HttpResponse(null, { status: 204 });
      }),
    );
    const user = userEvent.setup();
    const { router } = renderApp('/settings/data');
    expect((await screen.findByRole('link', { name: 'Download export' })).getAttribute('href')).toBe(
      '/api/v1/me/export',
    );
    await user.click(screen.getByRole('button', { name: 'Delete account…' }));
    const dlg = screen.getByRole('dialog', { name: 'Delete account' });
    await user.type(within(dlg).getByLabelText('Password'), 'my password 123');
    await user.click(within(dlg).getByRole('button', { name: 'Delete account' }));
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/login');
    });
    expect(password).toBe('my password 123');
  });

  it('sends unknown sections to General; the import setting lives in Data since Phase 28', async () => {
    const { router } = renderApp('/settings/nope');
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/settings/general');
    });
    expect(await screen.findByText('Appearance')).toBeTruthy();
    expect(screen.queryByRole('switch', { name: 'Import known layouts without review' })).toBeNull();
  });
});

describe('colour themes', () => {
  it('offers the built-in and approved themes and saves the choice', async () => {
    const tokens = {
      dark: { bg: '#000000', panel: '#111111', text: '#ffffff', accent: '#ffff00' },
      light: { bg: '#ffffff' },
    };
    db.themes = [{ id: 'sea', name: 'Sea', tokens }];
    renderApp('/settings/general');
    const group = await screen.findByRole('radiogroup', { name: 'Colour theme' });
    await waitFor(() => {
      const names = within(group)
        .getAllByRole('radio')
        .map((r) => r.textContent);
      expect(names).toEqual(['AaAaIndigo', 'AaAaFjord', 'AaAaGrove', 'AaAaEmber', 'AaAaSea']);
    });
    expect(
      within(group)
        .getByRole('radio', { name: /Indigo/ })
        .getAttribute('aria-checked'),
    ).toBe('true');
    await userEvent.click(within(group).getByRole('radio', { name: /Grove/ }));
    expect(document.documentElement.dataset['themeId']).toBe('grove');
    await waitFor(() => {
      expect(db.puts.at(-1)?.prefs['themeId']).toBe('grove');
    });
    await userEvent.click(within(group).getByRole('radio', { name: /Sea/ }));
    expect(document.documentElement.style.getPropertyValue('--accent')).toBe('#ffff00');
  });

  it('imports a theme from a file, keeps it with the preferences and removes it again (Phase 27)', async () => {
    renderApp('/settings/general');
    const group = await screen.findByRole('radiogroup', { name: 'Colour theme' });
    const input = screen.getByLabelText<HTMLInputElement>('Theme file');
    const upload = (text: string) => {
      fireEvent.change(input, { target: { files: [new File([text], 'x.json', { type: 'application/json' })] } });
    };
    // not a theme: said, and nothing changes
    upload('{"format":"other"}');
    expect((await screen.findByRole('alert')).textContent).toContain('not a Finuance theme file');
    // Ember's colours under a name of its own
    const ember = BUILTIN_THEMES.find((t) => t.id === 'ember');
    if (!ember) throw new Error('no Ember theme');
    upload(themeFileText('Campfire', ember.tokens));
    const mine = await within(group).findByRole('radio', { name: /Campfire/ });
    expect(screen.queryByRole('alert')).toBeNull();
    // chosen at once, applied as colours, and saved
    expect(mine.getAttribute('aria-checked')).toBe('true');
    expect(document.documentElement.style.getPropertyValue('--bg')).toBe(ember.tokens.dark['bg']);
    await waitFor(() => {
      expect(db.puts.at(-1)?.prefs['themeId']).toBe('my-campfire');
    });
    expect(db.puts.at(-1)?.prefs['myThemes']).toEqual([{ id: 'my-campfire', name: 'Campfire', tokens: ember.tokens }]);
    const list = screen.getByRole('list', { name: 'Your themes' });
    await userEvent.click(within(list).getByRole('button', { name: 'Remove the theme Campfire' }));
    await waitFor(() => {
      expect(within(group).queryByRole('radio', { name: /Campfire/ })).toBeNull();
    });
    // back to the default look, with the imported colours taken off again
    expect(document.documentElement.style.getPropertyValue('--bg')).toBe('');
    expect(
      within(group)
        .getByRole('radio', { name: /Indigo/ })
        .getAttribute('aria-checked'),
    ).toBe('true');
  });

  it('lets people make, change and export their own themes only when the administrator allows it (28.33)', async () => {
    const { unmount } = renderApp('/settings/general');
    await screen.findByRole('radiogroup', { name: 'Colour theme' });
    // managed centrally (the default): no Create new
    expect(screen.queryByRole('button', { name: 'Create new' })).toBeNull();
    unmount();

    db.features = { ...db.features, personalThemes: true };
    renderApp('/settings/general');
    const group = await screen.findByRole('radiogroup', { name: 'Colour theme' });
    await userEvent.click(await screen.findByRole('button', { name: 'Create new' }));
    const maker = await screen.findByRole('dialog', { name: 'Create a theme' });
    // it starts from the theme in use, under a name of its own
    const name = within(maker).getByRole('textbox', { name: 'Name' });
    expect((name as HTMLInputElement).value).toBe('My Indigo');
    await userEvent.clear(name);
    await userEvent.type(name, 'Night');
    const bg = within(maker).getByRole('textbox', { name: 'Page background, dark' });
    fireEvent.change(bg, { target: { value: '#101010' } });
    // Export saves a file and keeps nothing
    const made: Blob[] = [];
    const createUrl = vi.spyOn(URL, 'createObjectURL').mockImplementation((b) => {
      made.push(b as Blob);
      return 'blob:theme';
    });
    await userEvent.click(within(maker).getByRole('button', { name: 'Export' }));
    const file = made[0];
    if (!file) throw new Error('nothing was exported');
    expect(JSON.parse(await file.text())).toMatchObject({ name: 'Night' });
    createUrl.mockRestore();
    expect(useUi.getState().myThemes).toEqual([]);
    // Add keeps it, chooses it and saves it with the preferences
    await userEvent.click(within(maker).getByRole('button', { name: 'Add' }));
    const night = await within(group).findByRole('radio', { name: /Night/ });
    expect(night.getAttribute('aria-checked')).toBe('true');
    expect(document.documentElement.style.getPropertyValue('--bg')).toBe('#101010');
    await waitFor(() => {
      expect(db.puts.at(-1)?.prefs['myThemes']).toMatchObject([{ id: 'my-night', name: 'Night' }]);
    });
    // Change keeps its id
    const list = screen.getByRole('list', { name: 'Your themes' });
    await userEvent.click(within(list).getByRole('button', { name: 'Change the theme Night' }));
    const change = await screen.findByRole('dialog', { name: 'Change Night' });
    fireEvent.change(within(change).getByRole('textbox', { name: 'Page background, dark' }), {
      target: { value: '#202020' },
    });
    await userEvent.click(within(change).getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(document.documentElement.style.getPropertyValue('--bg')).toBe('#202020');
    });
    expect(useUi.getState().myThemes.map((t) => t.id)).toEqual(['my-night']);
    // Cancel drops a new one
    await userEvent.click(screen.getByRole('button', { name: 'Create new' }));
    await userEvent.click(
      within(await screen.findByRole('dialog', { name: 'Create a theme' })).getByRole('button', { name: 'Cancel' }),
    );
    expect(useUi.getState().myThemes).toHaveLength(1);
  });

  it('keeps the assistant’s memory as files in Profile: add, change, switch off, remove (Phase 28)', async () => {
    let settings: Schemas['AssistantSettings'] = {
      retentionDays: 7,
      cloudConsent: ['claude'],
      memory: { enabled: true, auto: true },
    };
    const file = (id: string, f: Schemas['MemoryFileInput']): Schemas['MemoryFile'] => ({
      id,
      title: f.title,
      whenToUse: f.whenToUse ?? '',
      body: f.body,
      pinned: f.pinned ?? false,
      updatedAt: '2026-11-29T10:00:00Z',
    });
    let files = [file('m1', { title: 'General', body: 'Paid on the 10th.', pinned: true })];
    const sent: { method: string; body: unknown }[] = [];
    server.use(
      http.get(`${API}/assistant/settings`, () => HttpResponse.json(settings)),
      http.put(`${API}/assistant/settings`, async ({ request }) => {
        settings = (await request.json()) as Schemas['AssistantSettings'];
        sent.push({ method: 'PUT settings', body: settings });
        return HttpResponse.json(settings);
      }),
      http.get(`${API}/assistant/memories`, () => HttpResponse.json({ files, max: 2 })),
      http.post(`${API}/assistant/memories`, async ({ request }) => {
        const body = (await request.json()) as Schemas['MemoryFileInput'];
        sent.push({ method: 'POST', body });
        if (body.title === 'General')
          return HttpResponse.json(
            {
              type: '/problems/validation_failed',
              code: 'validation_failed',
              status: 422,
              title: 'Validation failed',
              detail: 'you already have a memory file with this title',
            },
            { status: 422 },
          );
        const f = file('m2', body);
        files = [...files, f];
        return HttpResponse.json(f, { status: 201 });
      }),
      http.put(`${API}/assistant/memories/:id`, async ({ request, params }) => {
        const body = (await request.json()) as Schemas['MemoryFileInput'];
        sent.push({ method: `PUT ${String(params.id)}`, body });
        const f = file(String(params.id), body);
        files = files.map((x) => (x.id === f.id ? f : x));
        return HttpResponse.json(f);
      }),
      http.delete(`${API}/assistant/memories/:id`, ({ params }) => {
        sent.push({ method: `DELETE ${String(params.id)}`, body: null });
        files = files.filter((x) => x.id !== params.id);
        return new HttpResponse(null, { status: 204 });
      }),
    );
    const user = userEvent.setup();
    renderApp('/settings/profile');
    const card = async () => (await screen.findByText('Assistant memory')).closest('.set-card') as HTMLElement;
    // what is stored: the file, that it goes with every question, its size
    await waitFor(async () => {
      expect((await card()).textContent).toContain('1 of 2 files');
    });
    expect((await card()).textContent).toContain('With every question · 17 characters, about 5 tokens');
    // a new file: a title that is taken is said in the dialog, which stays open
    await user.click(within(await card()).getByRole('button', { name: 'Add a file' }));
    const dialog = () => screen.getByRole('dialog');
    const saveButton = () => within(dialog()).getByRole<HTMLButtonElement>('button', { name: 'Save' });
    expect(saveButton().disabled).toBe(true); // no title yet
    await user.type(within(dialog()).getByRole('textbox', { name: 'Title' }), 'General');
    await user.click(saveButton());
    expect((await within(dialog()).findByRole('alert')).textContent).toContain('already have a memory file');
    await user.clear(within(dialog()).getByRole('textbox', { name: 'Title' }));
    await user.type(within(dialog()).getByRole('textbox', { name: 'Title' }), ' Household ');
    await user.type(within(dialog()).getByRole('textbox', { name: 'When to use it' }), 'rent, bills');
    const notes = () => within(dialog()).getByRole<HTMLTextAreaElement>('textbox', { name: /^The notes/ });
    // too long: said, and Save is closed
    fireEvent.change(notes(), { target: { value: 'x'.repeat(4001) } });
    expect(saveButton().disabled).toBe(true);
    expect(notes().getAttribute('aria-invalid')).toBe('true');
    fireEvent.change(notes(), { target: { value: 'The rent is split with Kasia. ' } });
    await user.click(saveButton());
    await waitFor(() => {
      expect(sent.at(-1)).toEqual({
        method: 'POST',
        body: { title: 'Household', whenToUse: 'rent, bills', body: 'The rent is split with Kasia.', pinned: false },
      });
    });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    // listed, with what it is for; the list is full now
    await waitFor(async () => {
      expect((await card()).textContent).toContain('For: rent, bills');
    });
    expect(within(await card()).getByRole<HTMLButtonElement>('button', { name: 'Add a file' }).disabled).toBe(true);
    // changed: marked "always", which closes the "when" line
    await user.click(within(await card()).getByRole('button', { name: 'Change Household' }));
    expect(notes().value).toBe('The rent is split with Kasia.');
    await user.click(within(dialog()).getByRole('switch', { name: /Always include/ }));
    expect(within(dialog()).getByRole<HTMLInputElement>('textbox', { name: 'When to use it' }).disabled).toBe(true);
    await user.click(saveButton());
    await waitFor(() => {
      expect(sent.at(-1)).toEqual({
        method: 'PUT m2',
        body: { title: 'Household', whenToUse: 'rent, bills', body: 'The rent is split with Kasia.', pinned: true },
      });
    });
    // said in a toast; looked for here, while it is in the queue (a toast leaves after 2.2 s, so a look at
    // the test's end missed it when the steps after this one were slow)
    await waitFor(() => {
      expect(useToasts.getState().queue.map((t) => t.msg)).toContain('Saved Household');
    });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    // switched off: kept, not used; the other settings travel as they were
    await user.click(within(await card()).getByRole('switch', { name: 'Use my memory in my questions' }));
    await waitFor(() => {
      expect(sent.at(-1)).toEqual({
        method: 'PUT settings',
        body: { retentionDays: 7, cloudConsent: ['claude'], memory: { enabled: false, auto: true } },
      });
    });
    // removed, after a question; Cancel sends nothing
    await user.click(within(await card()).getByRole('button', { name: 'Remove General' }));
    await user.click(within(dialog()).getByRole('button', { name: 'Cancel' }));
    expect(sent.some((s) => s.method.startsWith('DELETE'))).toBe(false);
    await user.click(within(await card()).getByRole('button', { name: 'Remove General' }));
    await user.click(within(dialog()).getByRole('button', { name: 'Remove' }));
    await waitFor(() => {
      expect(sent.at(-1)?.method).toBe('DELETE m1');
    });
    await waitFor(async () => {
      expect((await card()).textContent).toContain('1 of 2 files');
    });
  });

  it('starts from the instance default theme', async () => {
    db.defaults = { themeId: 'ember' };
    renderApp('/settings/general');
    const group = await screen.findByRole('radiogroup', { name: 'Colour theme' });
    await waitFor(() => {
      expect(within(group).getByRole('radio', { name: /Ember/ }).getAttribute('aria-checked')).toBe('true');
    });
    expect(document.documentElement.dataset['themeId']).toBe('ember');
  });
});

describe('browserName', () => {
  it('names common browsers', () => {
    expect(browserName(FF)).toBe('Firefox on macOS');
    expect(browserName(CHROME)).toBe('Chrome on Linux');
    expect(browserName('')).toBe('Unknown browser');
    expect(browserName('curl/8.0')).toBe('curl/8.0');
  });

  it('the sections that moved in Phase 26 still open from their old addresses, without a way "back"', async () => {
    for (const [old, now, hash] of [
      ['/settings/appearance', '/settings/general', '#appearance'],
      ['/settings/sessions', '/settings/security', '#sessions'],
      ['/settings/tokens', '/settings/security', '#tokens'],
    ] as const) {
      const { router, unmount } = renderApp(old);
      await waitFor(() => {
        expect(router.state.location.pathname).toBe(now);
      });
      expect(router.state.location.hash).toBe(hash);
      const nav = await screen.findByRole('navigation', { name: 'Settings' });
      expect(within(nav).queryByRole('link', { name: 'Back to transactions' })).toBeNull();
      for (const gone of ['Appearance', 'Sessions', 'Access tokens'])
        expect(within(nav).queryByRole('link', { name: gone })).toBeNull();
      unmount();
    }
    renderApp('/settings/general');
    expect(await screen.findByText('Appearance')).toBeTruthy();
  });
});
