import type { ProfileAvatarUpload } from '@discordia/shared';
import { File } from 'expo-file-system';

/**
 * Expo fetch reads the picked file's bytes and metadata from its File object.
 * A React Native URI descriptor can preview correctly in the editor but Expo's
 * multipart serializer rejects it before the request reaches the Gateway.
 */
export function appendNativeAvatar(form: FormData, avatar: ProfileAvatarUpload): void {
  if (!('uri' in avatar)) throw new Error('Avatar must be a picked native file');
  form.append('avatar', new File(avatar.uri));
}
