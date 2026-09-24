import * as ImagePicker from 'expo-image-picker';

import type { ProfileAvatarUpload } from '@discordia/shared';

export class ProfileImagePickerError extends Error {
  constructor(public readonly code: 'permission_denied' | 'unavailable') {
    super(
      code === 'permission_denied'
        ? 'Necesitamos permiso para elegir una foto.'
        : 'No pudimos preparar la imagen seleccionada.',
    );
    this.name = 'ProfileImagePickerError';
  }
}

type Picker = Pick<
  typeof ImagePicker,
  'requestMediaLibraryPermissionsAsync' | 'launchImageLibraryAsync'
>;

type Options = Readonly<{
  picker?: Picker;
  fetch?: typeof fetch;
}>;

function defaultFileName(mimeType: string): string {
  if (mimeType === 'image/jpeg') return 'profile-avatar.jpg';
  if (mimeType === 'image/webp') return 'profile-avatar.webp';
  return 'profile-avatar.png';
}

export async function pickMobileProfileAvatar({
  picker = ImagePicker,
  fetch: fetchImplementation = globalThis.fetch,
}: Options = {}): Promise<ProfileAvatarUpload | undefined> {
  const permission = await picker.requestMediaLibraryPermissionsAsync();
  if (!permission.granted) {
    throw new ProfileImagePickerError('permission_denied');
  }

  const result = await picker.launchImageLibraryAsync({
    mediaTypes: ['images'],
    allowsEditing: true,
    quality: 1,
  });
  if (result.canceled) return undefined;

  const asset = result.assets[0];
  if (!asset) throw new ProfileImagePickerError('unavailable');
  try {
    const response = await fetchImplementation(asset.uri);
    const source = await response.blob();
    const mimeType = asset.mimeType || source.type;
    const data =
      source.type === mimeType ? source : new Blob([source], { type: mimeType });
    return {
      data,
      fileName: asset.fileName || defaultFileName(mimeType),
    };
  } catch {
    throw new ProfileImagePickerError('unavailable');
  }
}
