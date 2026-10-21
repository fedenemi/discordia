import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { clearActiveSession, getSessionState } from './activeSession';
import { PinAccessError } from './pin';
import { usePinEnrollmentForm, usePinLoginForm } from './pinHooks';

const user = { email: 'pin@example.test', displayName: 'PIN user' };
const account = {
  userId: '00000000-0000-4000-8000-000000000001',
  user,
};

afterEach(() => {
  cleanup();
  clearActiveSession();
});

describe('shared PIN forms', () => {
  it('requires numeric matching PIN values before enrollment', async () => {
    const enroll = vi.fn().mockResolvedValue(account);
    const { result } = renderHook(() => usePinEnrollmentForm(enroll, vi.fn()));

    act(() => {
      result.current.setPin('12a45');
      result.current.setConfirmation('12a46');
    });
    await act(() => result.current.submit());

    expect(result.current.errors).toEqual({
      pin: 'El PIN debe contener solo números.',
      confirmation: 'Los PIN no coinciden.',
    });
    expect(enroll).not.toHaveBeenCalled();
  });

  it('blocks duplicate enrollment and clears PIN values after success', async () => {
    let finish!: () => void;
    const enroll = vi.fn(
      () =>
        new Promise<typeof account>((resolve) => {
          finish = () => resolve(account);
        }),
    );
    const completed = vi.fn();
    const { result } = renderHook(() =>
      usePinEnrollmentForm(enroll, completed),
    );
    act(() => {
      result.current.setPin('123456');
      result.current.setConfirmation('123456');
    });
    let pending!: Promise<void>;
    act(() => {
      pending = result.current.submit();
      void result.current.submit();
    });

    expect(enroll).toHaveBeenCalledOnce();
    expect(result.current.busy).toBe(true);
    await act(async () => {
      finish();
      await pending;
    });
    expect(result.current.pin).toBe('');
    expect(result.current.confirmation).toBe('');
    expect(result.current.complete).toBe(true);
    expect(completed).toHaveBeenCalledOnce();
  });

  it('keeps authoritative enrollment errors without claiming completion', async () => {
    const { result } = renderHook(() =>
      usePinEnrollmentForm(
        vi
          .fn()
          .mockRejectedValue(
            new PinAccessError('request_uncertain', 'No se pudo confirmar.'),
          ),
        vi.fn(),
      ),
    );
    act(() => {
      result.current.setPin('123456');
      result.current.setConfirmation('123456');
    });
    await act(() => result.current.submit());

    expect(result.current.complete).toBe(false);
    expect(result.current.formError).toBe('No se pudo confirmar.');
  });

  it('clears a rejected PIN value but retains the server-backed binding', async () => {
    const login = vi
      .fn()
      .mockRejectedValue(
        new PinAccessError('invalid_pin_credentials', 'PIN incorrecto.'),
      );
    const { result } = renderHook(() => usePinLoginForm(login, vi.fn()));
    act(() => result.current.setPin('000000'));
    await act(() => result.current.submit());

    expect(result.current.pin).toBe('');
    expect(result.current.formError).toBe('PIN incorrecto.');
    expect(login).toHaveBeenCalledOnce();
  });

  it('blocks duplicate PIN login submissions while the request is pending', async () => {
    let finish!: () => void;
    const login = vi.fn(
      () =>
        new Promise<typeof user>((resolve) => {
          finish = () => resolve(user);
        }),
    );
    const completed = vi.fn();
    const { result } = renderHook(() => usePinLoginForm(login, completed));
    act(() => result.current.setPin('123456'));
    let pending!: Promise<void>;
    act(() => {
      pending = result.current.submit();
      void result.current.submit();
    });

    expect(login).toHaveBeenCalledOnce();
    expect(result.current.busy).toBe(true);
    await act(async () => {
      finish();
      await pending;
    });
    expect(completed).toHaveBeenCalledOnce();
  });

  it('retains Users lock time and blocks more PIN requests in this screen', async () => {
    const retryAt = '2026-10-21T18:30:00Z';
    const login = vi
      .fn()
      .mockRejectedValue(
        new PinAccessError(
          'pin_temporarily_locked',
          'Acceso bloqueado.',
          retryAt,
        ),
      );
    const { result } = renderHook(() => usePinLoginForm(login, vi.fn()));
    act(() => result.current.setPin('000000'));
    await act(() => result.current.submit());
    await act(() => result.current.submit());

    expect(result.current.lockedUntil).toBe(retryAt);
    expect(login).toHaveBeenCalledOnce();
  });

  it('publishes the authenticated user only after a successful PIN session', async () => {
    const completed = vi.fn();
    const { result } = renderHook(() =>
      usePinLoginForm(vi.fn().mockResolvedValue(user), completed),
    );
    act(() => result.current.setPin('123456'));
    await act(() => result.current.submit());

    expect(getSessionState().user).toEqual(user);
    expect(result.current.pin).toBe('');
    expect(completed).toHaveBeenCalledOnce();
  });
});
