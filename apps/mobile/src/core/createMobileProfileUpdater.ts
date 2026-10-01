import {
  createGatewayProfileUpdater,
  getSessionState,
  setAuthenticatedUser,
  type ProfileUpdater,
} from '@discordia/shared';

import { createMobileNativeProfileUploader } from './mobileNativeProfileUploader';
import { mobileSessionStorage, type MobileSessionStorage } from './mobileSessionStorage';

type Options = Readonly<{
  nativeAvatarUpdater?: ProfileUpdater;
  updater?: ProfileUpdater;
  storage?: MobileSessionStorage;
}>;

export function createMobileProfileUpdater(
  apiBaseUrl: string,
  {
    nativeAvatarUpdater = createMobileNativeProfileUploader(apiBaseUrl),
    updater = createGatewayProfileUpdater(apiBaseUrl),
    storage = mobileSessionStorage,
  }: Options = {},
): ProfileUpdater {
  return async input => {
    const profile =
      input.avatar && !('data' in input.avatar)
        ? await nativeAvatarUpdater(input)
        : await updater(input);
    const currentUser = getSessionState().user;
    if (!currentUser) return profile;

    const updatedUser = {
      ...currentUser,
      displayName: profile.displayName,
    };
    setAuthenticatedUser(updatedUser);

    try {
      const storedSession = await storage.read();
      if (storedSession) {
        await storage.write({ ...storedSession, user: updatedUser });
      }
    } catch {
      // The authoritative save succeeded; a cosmetic persistence failure must not
      // turn it into a false server failure. The active session stays updated.
    }
    return profile;
  };
}
