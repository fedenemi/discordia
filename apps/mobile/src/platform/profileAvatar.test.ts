import { File } from 'expo-file-system';
import { expect, it, vi } from 'vitest';

import { appendNativeAvatar } from './profileAvatar';

vi.mock('expo-file-system', () => ({
  File: class {
    constructor(readonly uri: string) {}
    readonly name = 'cropped.png';
    readonly type = 'image/png';
    async bytes() {
      return new Uint8Array([137, 80, 78, 71]);
    }
  },
}));

it('attaches the picked photo as an Expo file with readable bytes and file metadata', async () => {
  const form = new FormData();
  const append = vi.spyOn(form, 'append').mockImplementation(() => {});
  const uri = 'file:///cache/ImagePicker/cropped.png';

  appendNativeAvatar(form, {
    uri,
    fileName: 'gallery-image.png',
    mimeType: 'image/png',
  });

  expect(append).toHaveBeenCalledExactlyOnceWith('avatar', expect.any(File));
  const file = append.mock.calls[0]?.[1] as File;
  expect(file).toMatchObject({ uri, name: 'cropped.png', type: 'image/png' });
  await expect(file.bytes()).resolves.toEqual(new Uint8Array([137, 80, 78, 71]));
});
