import { http, HttpResponse } from 'msw';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';

import { KEEPALIVE_MAX_BYTES } from '../api/hooks/prefs';
import { API, db, resetDb, server } from '../test/server';
import { resetSession, startPrefsSync } from './persist';
import { useUi } from './uiStore';

/** The page is hidden: the tab is left, or the page is being reloaded or closed. */
function hide() {
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
  document.dispatchEvent(new Event('visibilitychange'));
}

/**
 * `keepalive` of every PUT /preferences, read where the app hands the request to fetch: MSW rebuilds
 * a request without it (its handler sees false for a request made with true; 2026-12-07).
 */
function keepalives(spy: MockInstance<typeof fetch>): boolean[] {
  return spy.mock.calls
    .map(([r]) => r)
    .filter((r): r is Request => r instanceof Request && r.method === 'PUT' && r.url.endsWith('/preferences'))
    .map((r) => r.keepalive);
}

let fetchSpy: MockInstance<typeof fetch>;

beforeAll(() => {
  server.listen({ onUnhandledFrame: 'error' });
});
beforeEach(() => {
  resetDb();
  // after MSW's own patch, so the request still goes to the handler below
  fetchSpy = vi.spyOn(globalThis, 'fetch');
  server.use(
    http.put(`${API}/preferences`, async ({ request }) => {
      const body = (await request.json()) as { version: number; prefs: Record<string, unknown> };
      db.prefs = { version: body.version + 1, prefs: body.prefs };
      return HttpResponse.json(db.prefs);
    }),
  );
});
afterEach(() => {
  fetchSpy.mockRestore();
  resetSession();
  server.resetHandlers();
  // back to jsdom's own, on the prototype
  Reflect.deleteProperty(document, 'visibilityState');
});
afterAll(() => {
  server.close();
});

describe('leaving the page', () => {
  it('saves a change at once, as a request that outlives the page (keepalive)', async () => {
    const stop = startPrefsSync('user-alex', { version: 1, prefs: {} });
    useUi.getState().setTheme('light');
    hide();
    await vi.waitFor(() => {
      expect(db.prefs.prefs).toMatchObject({ theme: 'light' });
    });
    expect(keepalives(fetchSpy)).toEqual([true]);
    stop();
  });

  it('sends a document too large for keepalive as an ordinary request', async () => {
    // a key this build doesn't know is kept in every save, so it makes the document large
    const big = { version: 1, prefs: { later: 'x'.repeat(KEEPALIVE_MAX_BYTES) } };
    const stop = startPrefsSync('user-alex', big);
    useUi.getState().setTheme('light');
    hide();
    await vi.waitFor(() => {
      expect(db.prefs.prefs).toMatchObject({ theme: 'light' });
    });
    expect(keepalives(fetchSpy)).toEqual([false]);
    stop();
  });
});
