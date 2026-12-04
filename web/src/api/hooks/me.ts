import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { setCurrencies } from '../../lib/format';
import { api, data, type Schemas } from '../client';
import { keys } from '../keys';

export type User = Schemas['User'];
export type Meta = Schemas['Meta'];

/** Public instance information (signup enabled, demo mode). */
export function useMeta() {
  return useQuery({
    queryKey: keys.meta,
    queryFn: async () => {
      const meta = data(await api.GET('/meta'));
      // amounts are formatted outside components too, so the list goes where the formatters read it
      setCurrencies(meta.currencies);
      return meta;
    },
    staleTime: Infinity,
  });
}

/** The signed-in user; a 401 sends the browser to /login (client middleware). */
export function useMe() {
  return useQuery({
    queryKey: keys.me,
    queryFn: async () => data(await api.GET('/me')),
    retry: false,
    staleTime: 60_000,
  });
}

export function useLogin() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (body: Schemas['LoginRequest']) => data(await api.POST('/auth/login', { body })),
    onSuccess: (result) => {
      if ('challenge' in result) return; // two-step sign-in: no session yet (useLoginSecondStep)
      qc.clear();
      qc.setQueryData(keys.me, result);
    },
  });
}

/** Finishes a sign-in that answered with a challenge: a code from the app or a recovery code (ADR 0040). */
export function useLoginSecondStep() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (body: Schemas['SecondStepRequest']) => data(await api.POST('/auth/login/second-step', { body })),
    onSuccess: (user) => {
      qc.clear();
      qc.setQueryData(keys.me, user);
    },
  });
}

/** Starts a demo visitor's session (demo instances only, PLAN 19.1). */
export function useStartDemo() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async () => data(await api.POST('/auth/demo')),
    onSuccess: (user) => {
      qc.clear();
      qc.setQueryData(keys.me, user);
    },
  });
}

export function useSignup() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (body: Schemas['SignupRequest']) => data(await api.POST('/auth/signup', { body })),
    onSuccess: (user) => {
      qc.clear();
      qc.setQueryData(keys.me, user);
    },
  });
}

export function useLogout() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async () => {
      await api.POST('/auth/logout');
    },
    onSettled: () => {
      qc.clear();
    },
  });
}

export function useUpdateMe() {
  const qc = useQueryClient();
  return useMutation({
    // a field left out stays as it is; an empty language or main currency follows the defaults again
    mutationFn: async (change: { displayName?: string; language?: string; mainCurrency?: string }) =>
      data(await api.PATCH('/me', { body: change })),
    onSuccess: (user) => {
      qc.setQueryData(keys.me, user);
    },
  });
}

export function useChangePassword() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (body: Schemas['ChangePasswordRequest']) => {
      await api.POST('/me/password', { body });
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: keys.sessions }),
  });
}

export function useDeleteMe() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (password: string) => {
      await api.DELETE('/me', { body: { password } });
    },
    onSuccess: () => {
      qc.clear();
    },
  });
}
