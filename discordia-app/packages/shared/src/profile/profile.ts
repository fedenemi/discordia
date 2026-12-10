import type { AuthenticatedUser } from '../auth/types';
import type { ActivityPreference } from '../presence/protocol';

/** Stable presentation model used by mock and Gateway-backed readers. */
export type OwnProfile = Readonly<{
  displayName: string;
  customStatus?: string;
  activityPreference?: ActivityPreference;
  avatarUrl: string | null;
  description: string | null;
  registeredAt: string | null;
}>;

export type ProfileReader = (user: AuthenticatedUser) => Promise<OwnProfile>;

export type ProfileAvatarUpload =
  | Readonly<{
      data: Blob;
      fileName: string;
    }>
  | Readonly<{
      uri: string;
      mimeType: string;
      fileName: string;
      /** Bytes reported by the native picker; absent when it does not say. */
      fileSize?: number;
    }>;

export type ProfileUpdateInput = Readonly<{
  displayName?: string;
  customStatus?: string;
  activityPreference?: ActivityPreference;
  description?: string;
  avatar?: ProfileAvatarUpload;
}>;

export type ProfileUpdater = (input: ProfileUpdateInput) => Promise<OwnProfile>;

/**
 * Replace a provisional session label with the profile name Users owns.
 * Login responses deliberately contain session credentials and identity claims,
 * not mutable profile fields. Clients can use a provisional label while they
 * establish a session, then call this function after the authenticated profile
 * read succeeds. Callers decide how to handle a failed read so that a temporary
 * profile outage does not silently change their session lifecycle.
 */
export async function resolveProfileUser(
  user: AuthenticatedUser,
  reader: ProfileReader,
): Promise<AuthenticatedUser> {
  const profile = await reader(user);
  return { ...user, displayName: profile.displayName };
}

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

/**
 * Registration date for the "Miembro desde" line of the own profile, for
 * example "1 de septiembre de 2026", or `null` when Users sent none or the
 * value is not a date. Users sends an instant, shown in the reader's own
 * timezone. A value without a time is parsed by JavaScript as UTC midnight, so
 * it is formatted in UTC: west of Greenwich it would otherwise show the day
 * before.
 */
export function formatRegistrationDate(
  registeredAt: string | null,
): string | null {
  if (!registeredAt) return null;
  const date = new Date(registeredAt);
  if (Number.isNaN(date.getTime())) return null;
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(registeredAt);
  return new Intl.DateTimeFormat('es-AR', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: dateOnly ? 'UTC' : undefined,
  }).format(date);
}

/** PostgreSQL/Python count code points; JS string.length would split emoji. */
export const PROFILE_STATUS_MAX_LENGTH = 64;
export const profileStatusLength = (text: string) => Array.from(text).length;
export function isValidProfileStatus(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    !value.includes('\0') &&
    profileStatusLength(value) <= PROFILE_STATUS_MAX_LENGTH
  );
}
