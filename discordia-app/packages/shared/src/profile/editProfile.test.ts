import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { GatewayProfileError } from './gatewayProfile';
import {
  createProfileUpdate,
  PROFILE_AVATAR_MAX_BYTES,
  useProfileEditor,
  validateProfileEdit,
} from './editProfile';
import type { OwnProfile } from './profile';

const profile: OwnProfile = {
  displayName: 'Alex',
  avatarUrl: null,
  description: 'Bio actual',
  registeredAt: '2026-09-01T12:00:00Z',
};

describe('profile edit validation', () => {
  it('validates text and avatar constraints before transport', () => {
    expect(
      validateProfileEdit({
        displayName: ' ',
        description: 'x'.repeat(501),
        avatar: {
          data: new Blob(['not an image'], { type: 'text/plain' }),
          fileName: 'avatar.txt',
        },
      }),
    ).toEqual({
      displayName: 'Ingresá un nombre.',
      description: 'Usá hasta 500 caracteres.',
      avatar: 'Elegí una imagen JPG, PNG o WebP.',
    });

    expect(
      validateProfileEdit({
        displayName: 'Alex',
        description: '',
        avatar: {
          data: new Blob([new Uint8Array(PROFILE_AVATAR_MAX_BYTES + 1)], {
            type: 'image/png',
          }),
          fileName: 'large.png',
        },
      }).avatar,
    ).toBe('La imagen puede pesar hasta 5 MB.');
  });

  it('applies the size limit to a native image when the picker reports it', () => {
    const picked = {
      uri: 'file:///cache/avatar.jpg',
      fileName: 'avatar.jpg',
      mimeType: 'image/jpeg',
    };
    const check = (avatar: typeof picked & { fileSize?: number }) =>
      validateProfileEdit({ displayName: 'Alex', description: '', avatar })
        .avatar;

    expect(check({ ...picked, fileSize: PROFILE_AVATAR_MAX_BYTES + 1 })).toBe(
      'La imagen puede pesar hasta 5 MB.',
    );
    expect(
      check({ ...picked, fileSize: PROFILE_AVATAR_MAX_BYTES }),
    ).toBeUndefined();
    // Without a reported size the upload goes ahead; Users enforces the limit.
    expect(check(picked)).toBeUndefined();
    expect(check({ ...picked, mimeType: 'image/gif', fileSize: 10 })).toBe(
      'Elegí una imagen JPG, PNG o WebP.',
    );
  });

  it('builds a trimmed partial update and preserves an explicit empty bio', () => {
    expect(
      createProfileUpdate(profile, {
        displayName: '  Alex Updated  ',
        description: '',
      }),
    ).toEqual({ displayName: 'Alex Updated', description: '' });
    expect(
      createProfileUpdate(profile, {
        displayName: profile.displayName,
        description: profile.description!,
      }),
    ).toEqual({});
  });
});

describe('profile editor lifecycle', () => {
  it('blocks invalid input and publishes the authoritative saved profile', async () => {
    const updated = { ...profile, displayName: 'Alex Updated' };
    const updater = vi.fn().mockResolvedValue(updated);
    const onUpdated = vi.fn();
    const { result } = renderHook(() =>
      useProfileEditor(profile, updater, onUpdated),
    );

    act(() => result.current.setField('displayName', ' '));
    await act(result.current.submit);
    expect(result.current.errors.displayName).toBe('Ingresá un nombre.');
    expect(updater).not.toHaveBeenCalled();

    act(() => result.current.setField('displayName', ' Alex Updated '));
    await act(result.current.submit);
    await waitFor(() => expect(onUpdated).toHaveBeenCalledWith(updated));
    expect(updater).toHaveBeenCalledWith({ displayName: 'Alex Updated' });
  });

  it('retains edited data and exposes a safe retryable failure', async () => {
    const updater = vi
      .fn()
      .mockRejectedValueOnce(
        new GatewayProfileError('network_error', 'private detail'),
      )
      .mockResolvedValueOnce({ ...profile, description: 'Nueva bio' });
    const onUpdated = vi.fn();
    const { result } = renderHook(() =>
      useProfileEditor(profile, updater, onUpdated),
    );
    act(() => result.current.setField('description', 'Nueva bio'));

    await act(result.current.submit);
    expect(result.current.values.description).toBe('Nueva bio');
    expect(result.current.formError).toBe(
      'No pudimos guardar el perfil. Intentá nuevamente.',
    );

    await act(result.current.submit);
    await waitFor(() => expect(onUpdated).toHaveBeenCalledOnce());
  });
});

it('limits status by Unicode code points and distinguishes omitted, empty and unchanged text', () => {
  const values = {
    displayName: profile.displayName,
    description: profile.description!,
  };
  expect(
    validateProfileEdit({ ...values, customStatus: '😀'.repeat(64) }),
  ).toEqual({});
  expect(
    validateProfileEdit({ ...values, customStatus: '😀'.repeat(65) })
      .customStatus,
  ).toBeTruthy();
  expect(
    validateProfileEdit({ ...values, customStatus: 'bad\0text' }).customStatus,
  ).toBeTruthy();
  const configured = { ...profile, customStatus: 'Busy' };
  expect(createProfileUpdate(configured, values)).toEqual({});
  expect(
    createProfileUpdate(configured, { ...values, customStatus: '' }),
  ).toEqual({ customStatus: '' });
  expect(
    createProfileUpdate(configured, { ...values, customStatus: ' Busy ' }),
  ).toEqual({});
});
