import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderApp, warmUpApp } from '../test/render';
import { API, db, resetDb, server } from '../test/server';

// jsdom draws no pictures: the crop is tested by its numbers (lib/avatar.test.ts), and here the
// prepared picture is a stand-in.
const prepared = new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], { type: 'image/jpeg' });
const squareAvatar = vi.fn<(file: Blob) => Promise<Blob>>();
vi.mock('../lib/avatar', async (original) => ({
  ...(await original<typeof import('../lib/avatar')>()),
  squareAvatar: (file: Blob) => squareAvatar(file),
}));

beforeAll(async () => {
  server.listen({ onUnhandledFrame: 'error' });
  await warmUpApp();
});
beforeEach(() => {
  resetDb();
  squareAvatar.mockReset();
  squareAvatar.mockResolvedValue(prepared);
});
afterEach(() => {
  server.resetHandlers();
});
afterAll(() => {
  server.close();
});

const ME = '00000000-0000-4000-8000-000000000001';

describe('the profile picture', () => {
  it('is chosen, shown in Profile and the title bar, changed and removed (Phase 28)', async () => {
    let version = 0; // 0: none
    const sent: { method: string; type: string | null; client: string | null; bytes: number }[] = [];
    server.use(
      http.get(`${API}/pictures`, () => HttpResponse.json({ pictures: version ? [{ userId: ME, version }] : [] })),
      http.put(`${API}/me/picture`, async ({ request }) => {
        const body = await request.arrayBuffer();
        sent.push({
          method: 'PUT',
          type: request.headers.get('Content-Type'),
          client: request.headers.get('X-Finuance-Client'),
          bytes: body.byteLength,
        });
        version += 1;
        return HttpResponse.json({ userId: ME, version });
      }),
      http.delete(`${API}/me/picture`, () => {
        sent.push({ method: 'DELETE', type: null, client: null, bytes: 0 });
        version = 0;
        return new HttpResponse(null, { status: 204 });
      }),
    );
    const user = userEvent.setup();
    renderApp('/settings/profile');
    const card = async () => (await screen.findByText('Picture')).closest('.set-card') as HTMLElement;
    // no picture: initials, and nothing to remove
    expect(within(await card()).getByRole('button', { name: 'Choose a picture' })).toBeTruthy();
    expect(within(await card()).queryByRole('button', { name: 'Remove picture' })).toBeNull();
    expect((await card()).querySelector('.avatar.face')?.textContent).toBe('A');
    expect((await card()).textContent).toContain('Your friends and the members of your shared groups see it');

    // chosen: prepared in the browser, sent as a JPEG with the web app's header
    const file = new File([new Uint8Array(2048)], 'me.png', { type: 'image/png' });
    await user.upload(within(await card()).getByLabelText('Picture file'), file);
    await waitFor(() => {
      expect(sent).toEqual([{ method: 'PUT', type: 'image/jpeg', client: 'web', bytes: 4 }]);
    });
    expect(squareAvatar).toHaveBeenCalledWith(file);
    // shown from its address with the version, in the card and on the title bar's button
    await waitFor(async () => {
      expect((await card()).querySelector('.avatar.face img')?.getAttribute('src')).toBe(
        `/api/v1/users/${ME}/picture?v=1`,
      );
    });
    expect(screen.getByRole('button', { name: 'Account menu' }).querySelector('img')?.getAttribute('src')).toBe(
      `/api/v1/users/${ME}/picture?v=1`,
    );
    // changed: a new version, so a new address
    await user.upload(within(await card()).getByLabelText('Picture file'), file);
    await waitFor(async () => {
      expect((await card()).querySelector('.avatar.face img')?.getAttribute('src')).toContain('?v=2');
    });
    // removed: initials again
    await user.click(within(await card()).getByRole('button', { name: 'Remove picture' }));
    await waitFor(() => {
      expect(sent.at(-1)?.method).toBe('DELETE');
    });
    await waitFor(async () => {
      expect((await card()).querySelector('.avatar.face img')).toBeNull();
    });
    expect(within(await card()).getByRole('button', { name: 'Choose a picture' })).toBeTruthy();
  });

  it('says why a file was not taken, and sends nothing', async () => {
    let puts = 0;
    server.use(
      http.get(`${API}/pictures`, () => HttpResponse.json({ pictures: [] })),
      http.put(`${API}/me/picture`, () => {
        puts += 1;
        return HttpResponse.json({ userId: ME, version: 1 });
      }),
    );
    squareAvatar.mockRejectedValue(
      new Error('That file is not a picture this browser can read. Choose a JPEG or PNG.'),
    );
    const user = userEvent.setup();
    renderApp('/settings/profile');
    const card = (await screen.findByText('Picture')).closest('.set-card') as HTMLElement;
    await user.upload(within(card).getByLabelText('Picture file'), new File(['x'], 'notes.png', { type: 'image/png' }));
    expect((await within(card).findByRole('alert')).textContent).toContain('not a picture this browser can read');
    expect(puts).toBe(0);
  });

  it('is not offered to a demo user', async () => {
    db.user = { ...db.user, isDemo: true };
    renderApp('/settings/profile');
    await screen.findByRole('button', { name: 'Save name' });
    expect(screen.queryByRole('button', { name: 'Choose a picture' })).toBeNull();
  });
});
