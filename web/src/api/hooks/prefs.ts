import { useQuery } from '@tanstack/react-query';

import { api, data, type Schemas } from '../client';
import { keys } from '../keys';

export type Preferences = Schemas['Preferences'];

/**
 * GET /preferences, read once per sign-in: after that the preferences sync owns the document
 * (stores → debounced PUT), so the query never refetches on its own.
 */
export function usePrefs(enabled: boolean) {
  return useQuery({
    queryKey: keys.prefs,
    queryFn: async () => data(await api.GET('/preferences')),
    enabled,
    staleTime: Infinity,
    gcTime: Infinity,
    retry: false,
    refetchOnWindowFocus: false,
  });
}

/**
 * Browsers refuse a keepalive request whose body is over 64 KiB (all of a page's in flight
 * together); a larger document goes as an ordinary request.
 */
export const KEEPALIVE_MAX_BYTES = 60_000;

/**
 * PUT /preferences; a version mismatch throws ApiError stale_version carrying `current`.
 * `keepalive` lets the request finish after the page is gone (a reload, a closed tab).
 */
export async function putPrefs(
  version: number,
  prefs: Preferences['prefs'],
  opts?: { keepalive?: boolean },
): Promise<Preferences> {
  const body = { version, prefs };
  const keepalive =
    opts?.keepalive === true && new TextEncoder().encode(JSON.stringify(body)).length <= KEEPALIVE_MAX_BYTES;
  return data(await api.PUT('/preferences', { body, ...(keepalive ? { keepalive: true } : {}) }));
}
