import {
  createGatewayProfileUpdater,
  getSessionState,
  setAuthenticatedUser,
  type ProfileUpdater,
} from '@discordia/shared';

import type { MobileSessionStorage } from './mobileSessionStorage';

type Options = Readonly<{
  nativeAvatarUpdater?: ProfileUpdater;
  updater?: ProfileUpdater;
  storage?: MobileSessionStorage;
}>;

export function createMobileProfileUpdater(
  apiBaseUrl: string,
  options: Options = {},
): ProfileUpdater {
  const updater = options.updater ?? createGatewayProfileUpdater(apiBaseUrl);

  return async input => {
    const storage =
      options.storage ?? (await import('./mobileSessionStorage')).mobileSessionStorage;

    const profile =
      input.avatar && !('data' in input.avatar)
        ? await (
            options.nativeAvatarUpdater ??
            (
              await import('./mobileNativeProfileUploader')
            ).createMobileNativeProfileUploader(apiBaseUrl)
          )(input)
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
