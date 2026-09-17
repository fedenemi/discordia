import type { AuthenticatedUser } from '../auth/types';

/** Presentation data only; the Users HTTP contract is still pending. */
export type OwnProfile = Readonly<{
  displayName: string;
  avatarUrl: string | null;
  description: string | null;
  registeredAt: string | null;
}>;

export type ProfileReader = (user: AuthenticatedUser) => Promise<OwnProfile>;

/** Stateless fixture: identity comes from the current UI session, never a cache. */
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
