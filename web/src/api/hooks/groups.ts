// Transaction groups (PLAN §4.7, task 10.12): the list with stats, create / rename / delete, and
// bulk labelling; the group window's report and budget (task 15.9). Every change refetches the
// groups, the grid windows and the open details.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { api, data, type Schemas } from '../client';
import { keys } from '../keys';

export type Group = Schemas['Group'];
export type GroupInput = Schemas['GroupInput'];
export type GroupReport = Schemas['GroupReport'];

export function useGroups() {
  return useQuery({ queryKey: keys.groups, queryFn: async () => data(await api.GET('/groups')) });
}

/**
 * GET /groups/{id}/report: the group window (span, per day, categories, top payees), in one
 * currency: the one given, else the one most of the group's transactions are in (ADR 0054).
 */
export function useGroupReport(id: string, currency?: string) {
  return useQuery({
    queryKey: keys.groupReport(id, currency),
    queryFn: async () =>
      data(
        await api.GET('/groups/{id}/report', {
          params: { path: { id }, ...(currency ? { query: { currency } } : {}) },
        }),
      ),
    placeholderData: (before) => before, // the window keeps its figures while another currency loads
  });
}

/** A group's money in one currency: nothing when it has no transaction in it. */
export function groupTotalIn(g: Group, currency: string): Schemas['GroupTotal'] {
  return (
    g.totals.find((t) => t.spent.currency === currency) ?? {
      count: 0,
      spent: { amountMinor: 0, currency },
      income: { amountMinor: 0, currency },
    }
  );
}

/** What a group's budget is compared with: its money out in the budget's own currency. */
export function groupBudget(g: Group): { budget: number; spent: number; currency: string } | null {
  if (g.budgetMinor === undefined) return null;
  const currency = g.budgetCurrency ?? g.spent.currency;
  return { budget: g.budgetMinor, spent: groupTotalIn(g, currency).spent.amountMinor, currency };
}

/** After any group change: the list, the rows (group column and filter) and dependent views. */
export function invalidateGroups(qc: ReturnType<typeof useQueryClient>) {
  // a linked group's transactions are copied into its shared group (ADR 0028)
  for (const k of [
    keys.groups,
    ['groupReport'],
    keys.tx,
    ['distinct'],
    ['transaction'],
    keys.insight,
    keys.overview,
    keys.shared,
  ]) {
    void qc.invalidateQueries({ queryKey: k });
  }
}

export function useCreateGroup() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (body: GroupInput) => data(await api.POST('/groups', { body })),
    onSuccess: () => {
      invalidateGroups(qc);
    },
  });
}

export function useUpdateGroup() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, ...body }: GroupInput & { id: string }) =>
      data(await api.PATCH('/groups/{id}', { params: { path: { id } }, body })),
    onSuccess: () => {
      invalidateGroups(qc);
    },
  });
}

export function useDeleteGroup() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      await api.DELETE('/groups/{id}', { params: { path: { id } } });
    },
    onSuccess: () => {
      invalidateGroups(qc);
    },
  });
}

/** POST /transactions/bulk: put the transactions in a group, or take them out (null). */
export function useAssignGroup() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ ids, groupId }: { ids: string[]; groupId: string | null }) =>
      data(await api.POST('/transactions/bulk', { body: { ids, set: { groupId } } })),
    onSuccess: () => {
      invalidateGroups(qc);
    },
  });
}
