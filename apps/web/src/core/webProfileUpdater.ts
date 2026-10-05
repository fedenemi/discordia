// apps/web/src/core/webProfileUpdater.ts

import {
  createGatewayProfileUpdater,
  getSessionState,
  setAuthenticatedUser,
  type ProfileUpdater,
} from '@discordia/shared';

import { rememberSessionUser } from './sessionUserStorage';

type SessionStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

type Options = Readonly<{
  updater?: ProfileUpdater;
  storage?: SessionStorage;
}>;

/** Keep Web presentation identity aligned with the authoritative saved profile. */
export function createWebProfileUpdater(
  apiBaseUrl: string,
  {
    updater = createGatewayProfileUpdater(apiBaseUrl),
    storage = globalThis.sessionStorage,
  }: Options = {},
): ProfileUpdater {
  return async (input) => {
    const profile = await updater(input);
    const currentUser = getSessionState().user;
    if (currentUser) {
      const updatedUser = {
        ...currentUser,
        displayName: profile.displayName,
      };
      setAuthenticatedUser(updatedUser);
      rememberSessionUser(updatedUser, storage);
    }
    return profile;
  };
}
