import { describe, expect, it, vi } from 'vitest';

import {
  pickMobileProfileAvatar,
  ProfileImagePickerError,
} from './mobileProfileImagePicker';

vi.mock('expo-image-picker', () => ({}));

describe('Mobile profile image picker', () => {
  it('requests permission only when invoked and prepares the selected image', async () => {
    const picker = {
      requestMediaLibraryPermissionsAsync: vi.fn().mockResolvedValue({
        granted: true,
      }),
      launchImageLibraryAsync: vi.fn().mockResolvedValue({
        canceled: false,
        assets: [
          {
            uri: 'file:///avatar.png',
            fileName: 'avatar.png',
            mimeType: 'image/png',
          },
        ],
      }),
    };
    const avatar = await pickMobileProfileAvatar({
      picker: picker as never,
      fetch: vi
        .fn()
        .mockResolvedValue(new Response(new Blob(['image'], { type: 'image/png' }))),
    });

    expect(picker.requestMediaLibraryPermissionsAsync).toHaveBeenCalledOnce();
    expect(picker.launchImageLibraryAsync).toHaveBeenCalledWith({
      mediaTypes: ['images'],
      allowsEditing: true,
      quality: 1,
    });
    expect(avatar).toMatchObject({ fileName: 'avatar.png' });
    expect(avatar?.data.type).toBe('image/png');
  });

  it('returns nothing when selection is cancelled', async () => {
    await expect(
      pickMobileProfileAvatar({
        picker: {
          requestMediaLibraryPermissionsAsync: vi.fn().mockResolvedValue({
            granted: true,
          }),
          launchImageLibraryAsync: vi.fn().mockResolvedValue({ canceled: true }),
        } as never,
      }),
    ).resolves.toBeUndefined();
  });

  it('exposes a safe permission error', async () => {
    await expect(
      pickMobileProfileAvatar({
        picker: {
          requestMediaLibraryPermissionsAsync: vi.fn().mockResolvedValue({
            granted: false,
          }),
          launchImageLibraryAsync: vi.fn(),
        } as never,
      }),
    ).rejects.toEqual(new ProfileImagePickerError('permission_denied'));
  });
});
