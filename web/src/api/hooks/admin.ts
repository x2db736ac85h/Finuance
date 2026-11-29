// The admin panel's API (Phase 19, ADR 0025). Every route answers 404 for anyone but an
// administrator; the panel is only linked for them.

import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { api, data, type Schemas } from '../client';
import { keys } from '../keys';

export type AdminUser = Schemas['AdminUser'];
export type InstanceSettings = Schemas['InstanceSettingsDoc'];
export type AdminTheme = Schemas['Theme'];
export type LimitOverrides = Schemas['LimitOverrides'];
export type DeveloperInfo = Schemas['DeveloperInfo'];

/** A column the accounts list can be ordered by (Phase 28). */
export type UserSort = 'created' | 'account' | 'role' | 'status' | 'lastSignIn' | 'transactions' | 'files';

/** One page of accounts: `sort` undefined is the newest first; `desc` undefined the column's own direction. */
export function useAdminUsers(q: { search: string; sort?: UserSort; desc?: boolean; page: number }) {
  return useQuery({
    queryKey: [...keys.admin, 'users', q.search, q.sort ?? '', q.desc ?? null, q.page],
    queryFn: async () =>
      data(
        await api.GET('/admin/users', {
          params: {
            query: {
              ...(q.search ? { search: q.search } : {}),
              ...(q.sort ? { sort: q.sort } : {}),
              ...(q.desc === undefined ? {} : { dir: q.desc ? 'desc' : 'asc' }),
              page: q.page,
            },
          },
        }),
      ),
    // the rows of the page before stay up while the next one loads, so the table doesn't jump
    placeholderData: keepPreviousData,
  });
}

/**
 * The Developer section (FINUANCE_DEVELOPER_MODE): 404 while the mode is off, which hides the
 * section. Everything it shows comes from here, never from the bundle.
 */
export function useDeveloperInfo(enabled = true) {
  return useQuery({
    queryKey: [...keys.admin, 'developer'],
    queryFn: async () => data(await api.GET('/admin/developer')),
    retry: false,
    enabled,
  });
}

export function useAdminUser(id: string | null) {
  return useQuery({
    queryKey: [...keys.admin, 'user', id],
    queryFn: async () => data(await api.GET('/admin/users/{id}', { params: { path: { id: id ?? '' } } })),
    enabled: id !== null,
  });
}

function useAdminMutation<A, R>(fn: (a: A) => Promise<R>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: keys.admin });
    },
  });
}

export function useCreateUser() {
  return useAdminMutation(async (body: Schemas['AdminCreateUserRequest']) =>
    data(await api.POST('/admin/users', { body })),
  );
}

export function useUpdateUser() {
  return useAdminMutation(async ({ id, body }: { id: string; body: Schemas['AdminUpdateUserRequest'] }) =>
    data(await api.PATCH('/admin/users/{id}', { params: { path: { id } }, body })),
  );
}

export function useDeleteUser() {
  return useAdminMutation(async ({ id, confirmEmail }: { id: string; confirmEmail: string }) => {
    await api.DELETE('/admin/users/{id}', { params: { path: { id } }, body: { confirmEmail } });
  });
}

export function useResetPassword() {
  return useAdminMutation(async (id: string) =>
    data(await api.POST('/admin/users/{id}/reset-password', { params: { path: { id } } })),
  );
}

export function useRevokeUserSessions() {
  return useAdminMutation(async (id: string) =>
    data(await api.POST('/admin/users/{id}/revoke-sessions', { params: { path: { id } } })),
  );
}

/** Removes another account's two-step sign-in (a lost phone and lost recovery codes; ADR 0040). */
export function useRemoveSecondFactor() {
  return useAdminMutation(async (id: string) => {
    data(await api.DELETE('/admin/users/{id}/second-factor', { params: { path: { id } } }));
  });
}

export function useInstanceSettings() {
  return useQuery({
    queryKey: [...keys.admin, 'settings'],
    queryFn: async () => data(await api.GET('/admin/settings')),
  });
}

export function usePutInstanceSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (body: InstanceSettings) => data(await api.PUT('/admin/settings', { body })),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: keys.admin });
      await qc.invalidateQueries({ queryKey: keys.meta });
    },
  });
}

export function useInstanceUsage(days: number) {
  return useQuery({
    queryKey: [...keys.admin, 'usage', days],
    queryFn: async () => data(await api.GET('/admin/usage', { params: { query: { days } } })),
  });
}

export type UsageHistoryDay = Schemas['UsageHistoryDay'];

/** The instance's counts day by day (Phase 28); the job behind it writes today's every hour. */
export function useUsageHistory(days: number) {
  return useQuery({
    queryKey: [...keys.admin, 'usage', 'history', days],
    queryFn: async () => data(await api.GET('/admin/usage/history', { params: { query: { days } } })),
    placeholderData: keepPreviousData,
  });
}

export function useAdminThemes() {
  return useQuery({ queryKey: [...keys.admin, 'themes'], queryFn: async () => data(await api.GET('/admin/themes')) });
}

function useThemeMutation<A, R>(fn: (a: A) => Promise<R>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: keys.admin });
      await qc.invalidateQueries({ queryKey: keys.meta });
    },
  });
}

export function useCreateTheme() {
  return useThemeMutation(async (body: Schemas['ThemeCreateRequest']) =>
    data(await api.POST('/admin/themes', { body })),
  );
}

export function useUpdateTheme() {
  return useThemeMutation(async ({ id, body }: { id: string; body: Schemas['ThemeUpdateRequest'] }) =>
    data(await api.PUT('/admin/themes/{id}', { params: { path: { id } }, body })),
  );
}

export function useSetThemeStatus() {
  return useThemeMutation(async ({ id, body }: { id: string; body: Schemas['ThemeStatusRequest'] }) =>
    data(await api.PUT('/admin/themes/{id}/status', { params: { path: { id } }, body })),
  );
}

export function useDeleteTheme() {
  return useThemeMutation(async (id: string) => {
    await api.DELETE('/admin/themes/{id}', { params: { path: { id } } });
  });
}

// The advice library (ADR 0034): articles the assistant searches.
export type AdviceArticle = Schemas['AdviceArticle'];
export type AdviceInput = Schemas['AdviceInput'];

export function useAdviceList() {
  return useQuery({ queryKey: [...keys.admin, 'advice'], queryFn: async () => data(await api.GET('/admin/advice')) });
}

export function useAdviceArticle(id: string | null) {
  return useQuery({
    queryKey: [...keys.admin, 'advice', id],
    queryFn: async () => data(await api.GET('/admin/advice/{id}', { params: { path: { id: id ?? '' } } })),
    enabled: !!id,
  });
}

export function useCreateAdvice() {
  return useAdminMutation(async (body: AdviceInput) => data(await api.POST('/admin/advice', { body })));
}

export function useUpdateAdvice() {
  return useAdminMutation(async ({ id, ...body }: Schemas['AdviceUpdate'] & { id: string }) =>
    data(await api.PUT('/admin/advice/{id}', { params: { path: { id } }, body })),
  );
}

export function useDeleteAdvice() {
  return useAdminMutation(async (id: string) => {
    data(await api.DELETE('/admin/advice/{id}', { params: { path: { id } } }));
  });
}

export function useAddStarterAdvice() {
  return useAdminMutation(async () => data(await api.POST('/admin/advice/starter')));
}

// The assistant's connections and per-model tuning (ADR 0035). Keys go in, never come out.
export type AdminConnection = Schemas['AdminConnection'];
export type ModelTuning = Schemas['ModelTuning'];

export function useConnections() {
  return useQuery({
    queryKey: [...keys.admin, 'connections'],
    queryFn: async () => data(await api.GET('/admin/assistant/connections')),
  });
}

/** A connection changes what users can pick: their status is read again too. */
function useConnectionMutation<A, R>(fn: (a: A) => Promise<R>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: keys.admin });
      await qc.invalidateQueries({ queryKey: keys.assistantStatus });
    },
  });
}

export function useCreateConnection() {
  return useConnectionMutation(async (body: Schemas['AdminConnectionInput']) =>
    data(await api.POST('/admin/assistant/connections', { body })),
  );
}

export function useUpdateConnection() {
  return useConnectionMutation(async ({ name, ...body }: Schemas['AdminConnectionUpdate'] & { name: string }) =>
    data(await api.PUT('/admin/assistant/connections/{name}', { params: { path: { name } }, body })),
  );
}

export function useDeleteConnection() {
  return useConnectionMutation(async (name: string) => {
    data(await api.DELETE('/admin/assistant/connections/{name}', { params: { path: { name } } }));
  });
}

export function useTuning() {
  return useQuery({
    queryKey: [...keys.admin, 'tuning'],
    queryFn: async () => data(await api.GET('/admin/assistant/tuning')),
  });
}

export function usePutTuning() {
  return useAdminMutation(async (body: ModelTuning) => data(await api.PUT('/admin/assistant/tuning', { body })));
}

// A connection's controls, its server and models (Phase 20 follow-ups): on or off, the idle time,
// the default model and the one for photos, which models are loaded, and loading or unloading one.
export type ConnectionControls = Schemas['AdminConnectionControls'];
export type ModelServer = Schemas['AdminModelServer'];

export function usePutConnectionControls() {
  return useConnectionMutation(async ({ name, ...body }: Schemas['AdminConnectionControlsInput'] & { name: string }) =>
    data(await api.PUT('/admin/assistant/connections/{name}/controls', { params: { path: { name } }, body })),
  );
}

const serverKey = (name: string) => [...keys.admin, 'connections', name, 'models'];

/** The server behind a connection: its kind, models and which are loaded (cached up to 60 s). */
export function useModelServer(name: string, enabled = true) {
  return useQuery({
    queryKey: serverKey(name),
    queryFn: async () =>
      data(await api.GET('/admin/assistant/connections/{name}/models', { params: { path: { name } } })),
    enabled,
  });
}

/** Checks the server again, ignoring the state cached on the server (60 s). */
export function useTestModelServer(name: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async () =>
      data(
        await api.GET('/admin/assistant/connections/{name}/models', {
          params: { path: { name }, query: { refresh: true } },
        }),
      ),
    onSuccess: (s) => {
      qc.setQueryData(serverKey(name), s);
    },
  });
}

export function useModelAction(name: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ action, model }: { action: 'load' | 'unload'; model: string }) =>
      action === 'load'
        ? data(
            await api.POST('/admin/assistant/connections/{name}/load', { params: { path: { name } }, body: { model } }),
          )
        : data(
            await api.POST('/admin/assistant/connections/{name}/unload', {
              params: { path: { name } },
              body: { model },
            }),
          ),
    onSuccess: async (s) => {
      qc.setQueryData(serverKey(name), s);
      await qc.invalidateQueries({ queryKey: keys.assistantStatus });
    },
  });
}
