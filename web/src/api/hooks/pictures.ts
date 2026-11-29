// Profile pictures (Phase 28). A person's picture is seen by them, their friends and the active
// members of their shared groups; the server decides, and `usePictures` says whose the signed-in
// person may see. A picture's address carries its version, so a changed picture is fetched again.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { api, ApiError, data, toProblem, type Schemas } from '../client';
import { keys } from '../keys';

export type PictureRef = Schemas['PictureRef'];

/** user id → the version of their picture, for everyone whose picture the user may see. */
export function usePictures(enabled = true) {
  return useQuery({
    queryKey: keys.pictures,
    queryFn: async () => {
      const { pictures } = data(await api.GET('/pictures'));
      return new Map(pictures.map((p) => [p.userId, p.version]));
    },
    enabled,
    staleTime: 60_000,
  });
}

/** Where a person's picture is shown from (same origin; the session cookie authorises it). */
export const pictureUrl = (userId: string, version: number): string =>
  `/api/v1/users/${encodeURIComponent(userId)}/picture?v=${String(version)}`;

/** Where a shared group's member's picture is shown from: a group names members, not users. */
export const memberPictureUrl = (groupId: string, memberId: string, version: number): string =>
  `/api/v1/shared-groups/${encodeURIComponent(groupId)}/members/${encodeURIComponent(memberId)}/picture?v=${String(version)}`;

/** PUT /me/picture: a square JPEG prepared by lib/avatar. */
export function useSetPicture() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (jpeg: Blob): Promise<PictureRef> => {
      const res = await globalThis.fetch(`${window.location.origin}/api/v1/me/picture`, {
        method: 'PUT',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'image/jpeg', 'X-Finuance-Client': 'web' },
        body: jpeg,
      });
      if (!res.ok) throw new ApiError(await toProblem(res));
      return (await res.json()) as PictureRef;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: keys.pictures }),
  });
}

export function useDeletePicture() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async () => {
      const res = await api.DELETE('/me/picture');
      if (res.error) throw new ApiError(res.error);
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: keys.pictures }),
  });
}
