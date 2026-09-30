import {
  createGatewayProfileUpdater,
  getSessionState,
  setAuthenticatedUser,
  type ProfileAvatarUpload,
  type ProfileUpdater,
} from '@discordia/shared';

import { mobileSessionStorage, type MobileSessionStorage } from './mobileSessionStorage';

type Options = Readonly<{
  updater?: ProfileUpdater;
  storage?: MobileSessionStorage;
}>;

function appendMobileAvatar(form: FormData, avatar: ProfileAvatarUpload): void {
  if ('data' in avatar) {
    form.append('avatar', avatar.data, avatar.fileName);
    return;
  }

  // React Native's FormData serializes this native file descriptor into a file
  // part. A Blob created from file:// does not reliably preserve that payload.
  form.append('avatar', {
    uri: avatar.uri,
    type: avatar.mimeType,
    name: avatar.fileName,
  } as never);
}

export function createMobileProfileUpdater(
  apiBaseUrl: string,
  {
    updater = createGatewayProfileUpdater(apiBaseUrl, {
      appendAvatar: appendMobileAvatar,
    }),
    storage = mobileSessionStorage,
  }: Options = {},
): ProfileUpdater {
  return async input => {
    const profile = await updater(input);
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
