import {
  resolveProfileUser,
  type AuthenticatedUser,
  type ProfileReader,
} from '@discordia/shared';

import { rememberSessionUser } from './sessionUserStorage';

type SessionStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/**
 * Persist the authoritative profile name when it is available, without making
 * a successful browser session depend on a second profile request. The saved
 * presentation identity contains no credentials and remains only a label until
 * the normal refresh check validates the session again after a reload.
 */
export function createWebSessionIdentityResolver(
  reader: ProfileReader,
  storage: SessionStorage = globalThis.sessionStorage,
): (user: AuthenticatedUser) => Promise<AuthenticatedUser> {
  return async (user) => {
    let resolvedUser = user;
    try {
      resolvedUser = await resolveProfileUser(user, reader);
    } catch {
      // A profile outage must not prevent a valid session from entering the application.
    }
    rememberSessionUser(resolvedUser, storage);
    return resolvedUser;
  };
}
