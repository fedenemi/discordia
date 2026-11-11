import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearActiveSession, setActiveSession } from '@discordia/shared';

import { createMobileNativeProfileUploader } from './mobileNativeProfileUploader';

vi.mock('expo-file-system', () => ({
  File: class {},
  UploadType: { MULTIPART: 1 },
}));

afterEach(clearActiveSession);

function activateSession(): void {
  setActiveSession({
    accessToken: 'access-token',
    accessTokenExpiresAt: '2026-10-01T00:00:00Z',
    identity: { isStaff: false, sessionId: 'session-id', userId: 'user-id' },
    sessionExpiresAt: '2026-10-07T00:00:00Z',
    tokenType: 'Bearer',
  });
}

describe('Mobile native profile uploader', () => {
  it('uploads the picker file as native multipart data and reads the saved profile', async () => {
    activateSession();
    const profile = {
      avatarUrl: 'http://127.0.0.1:18009/avatars/new.jpeg',
      description: 'Bio actualizada',
      displayName: 'Alex Updated',
      registeredAt: '2026-09-01T12:00:00Z',
    };
    const upload = vi.fn().mockResolvedValue({ body: '{}', headers: {}, status: 200 });
    const reader = vi.fn().mockResolvedValue(profile);
    const update = createMobileNativeProfileUploader('http://127.0.0.1:18006/', {
      reader,
      upload,
    });

    await expect(
      update({
        avatar: {
          fileName: 'profile.jpeg',
          mimeType: 'image/jpeg',
          uri: 'file:///cache/profile.jpeg',
        },
        customStatus: '',
        activityPreference: 'invisible',
        description: 'Bio actualizada',
        displayName: 'Alex Updated',
      }),
    ).resolves.toBe(profile);

    expect(upload).toHaveBeenCalledWith(
      'file:///cache/profile.jpeg',
      'http://127.0.0.1:18006/api/v1/users/me/profile',
      expect.objectContaining({
        fieldName: 'avatar',
        headers: {
          Accept: 'application/json',
          Authorization: 'Bearer access-token',
        },
        httpMethod: 'PATCH',
        mimeType: 'image/jpeg',
        parameters: {
          description: 'Bio actualizada',
          name: 'Alex Updated',
          custom_status: '',
          activity_preference: 'invisible',
        },
        uploadType: 1,
      }),
    );
    expect(reader).toHaveBeenCalledOnce();
  });

  it.each([
    [401, 'unauthorized'],
    [422, 'invalid_profile'],
    [502, 'avatar_unavailable'],
    [500, 'unexpected_response'],
  ])('maps upload status %s to %s', async (status, code) => {
    activateSession();
    const update = createMobileNativeProfileUploader('https://gateway.test', {
      reader: vi.fn(),
      upload: vi.fn().mockResolvedValue({ body: '{}', headers: {}, status }),
    });

    await expect(
      update({
        avatar: {
          fileName: 'profile.png',
          mimeType: 'image/png',
          uri: 'file:///cache/profile.png',
        },
      }),
    ).rejects.toMatchObject({ code });
  });
});
