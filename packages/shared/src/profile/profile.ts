import type { AuthenticatedUser } from '../auth/types';

/** Stable presentation model used by mock and Gateway-backed readers. */
export type OwnProfile = Readonly<{
  displayName: string;
  avatarUrl: string | null;
  description: string | null;
  registeredAt: string | null;
}>;

export type ProfileReader = (user: AuthenticatedUser) => Promise<OwnProfile>;

export type ProfileAvatarUpload = Readonly<{
  data: Blob;
  fileName: string;
}>;

export type ProfileUpdateInput = Readonly<{
  displayName?: string;
  description?: string;
  avatar?: ProfileAvatarUpload;
}>;

export type ProfileUpdater = (input: ProfileUpdateInput) => Promise<OwnProfile>;

/** Stateless fixture retained for isolated component and native UI work. */
export const readMockProfile: ProfileReader = async (user) => {
  await new Promise<void>((resolve) => globalThis.setTimeout(resolve, 250));
  return {
    displayName: user.displayName,
    avatarUrl: null,
    description:
      'Siempre listo para una campaña de rol o una charla en la comunidad.',
    registeredAt: '2026-09-01',
  };
};
