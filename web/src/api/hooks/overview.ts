// The overview's data (PLAN §6.2, POST /overview, budgets, opening balance). One
// request per screen: every card reads the same cached document (keys.overview), so the cards
// and the KPIs cost one round trip. Saving a budget or the opening balance refreshes it.

import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { api, data, type Schemas } from '../client';
import { withoutTransfers } from '../../table/context';
import { keys } from '../keys';
import type { Account } from './accounts';

export type Overview = Schemas['Overview'];
export type OverviewData = Schemas['OverviewData'];
export type OverviewMonths = Schemas['OverviewRequest']['months'];

/** The months settings the API accepts; anything else stored in the preferences reads as 12. */
const MONTHS = [6, 12, 24, 36] as const;
export const overviewMonths = (n: number): OverviewMonths => MONTHS.find((m) => m === n) ?? 12;

export function useOverview(
  context: Schemas['QueryContext'],
  ctxKey: string,
  month: string | null,
  months: number,
  enabled = true,
) {
  const n = overviewMonths(months);
  return useQuery({
    queryKey: [...keys.overview, ctxKey, month, n],
    queryFn: async () =>
      data(
        await api.POST('/overview', {
          body: { context: withoutTransfers(context), months: n, ...(month ? { month } : {}) },
        }),
      ),
    placeholderData: keepPreviousData,
    staleTime: 30_000,
    enabled,
  });
}

/**
 * PUT /budgets/{categoryId}: a monthly limit in minor units, or null for the default budget. A
 * category has a budget per currency (ADR 0054): `currency` is that of the view it was typed in,
 * and the category's budgets in other currencies stay as they are.
 */
export function useSetBudget() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({
      categoryId,
      amountMinor,
      currency,
    }: {
      categoryId: string;
      amountMinor: number | null;
      currency: string;
    }) => {
      data(
        await api.PUT('/budgets/{categoryId}', {
          params: { path: { categoryId } },
          body: { amountMinor, ...(currency ? { currency } : {}) },
        }),
      );
    },
    onSettled: () => qc.invalidateQueries({ queryKey: keys.overview }),
  });
}

/** PATCH /accounts/{id} with a new opening balance; the other fields are sent as they are. */
export function useSetOpening() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ account, minor }: { account: Account; minor: number }) =>
      data(
        await api.PATCH('/accounts/{id}', {
          params: { path: { id: account.id } },
          body: {
            name: account.name,
            currency: account.currency,
            ...(account.numberHint ? { numberHint: account.numberHint } : {}),
            archived: account.archived,
            openingBalanceMinor: minor,
          },
        }),
      ),
    onSettled: async () => {
      await qc.invalidateQueries({ queryKey: keys.accounts });
      await qc.invalidateQueries({ queryKey: keys.overview });
    },
  });
}
