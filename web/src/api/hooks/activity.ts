// The activity log (PLAN 17.6): GET /me/activity, newest first, a page at a time; and since Phase
// 28 the same log as days per kind of event (GET /me/activity/days), which Settings → Activity
// draws as bars.

import { useInfiniteQuery, useQuery } from '@tanstack/react-query';

import { api, data, type Schemas } from '../client';
import { keys } from '../keys';

export type ActivityEvent = Schemas['ActivityEvent'];
export type ActivityAction = ActivityEvent['action'];
export type ActivityDays = Schemas['ActivityDays'];
export type ActivityKind = ActivityDays['kinds'][number];
export type ActivityDay = ActivityKind['days'][number];
export type ActivitySpan = 7 | 30 | 90;

export const ACTIVITY_PAGE = 50;

/** The browser's time zone: days are counted where the person is. */
export const browserTimeZone = (): string => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
};

/** Every event, or with `only` the events of one kind on one day. */
export function useActivity(only?: { action: string; day: string }, enabled = true) {
  return useInfiniteQuery({
    queryKey: only ? [...keys.activity, only.action, only.day] : keys.activity,
    queryFn: async ({ pageParam }) =>
      data(
        await api.GET('/me/activity', {
          params: {
            query: {
              limit: ACTIVITY_PAGE,
              ...(pageParam ? { before: pageParam } : {}),
              ...(only ? { action: only.action, day: only.day, timeZone: browserTimeZone() } : {}),
            },
          },
        }),
      ),
    initialPageParam: 0,
    getNextPageParam: (last) => last.nextBefore,
    enabled,
  });
}

/** The last 7, 30 or 90 days: per kind of event the days it happened on. */
export function useActivityDays(days: ActivitySpan) {
  return useQuery({
    queryKey: [...keys.activity, 'days', days],
    queryFn: async () =>
      data(await api.GET('/me/activity/days', { params: { query: { days, timeZone: browserTimeZone() } } })),
  });
}
