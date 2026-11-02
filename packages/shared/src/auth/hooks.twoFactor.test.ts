import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { clearActiveSession, getSessionState } from './activeSession';
import { useLoginForm } from './hooks';
import { TwoFactorError } from './twoFactor';
import type { AuthenticatedUser, TwoFactorLoginChallenge } from './types';

const user: AuthenticatedUser = {
  email: 'person@example.test',
  displayName: 'Person',
};

afterEach(() => {
  cleanup();
  clearActiveSession();
});

function enterPassword(form: {
  result: { current: ReturnType<typeof useLoginForm> };
}) {
  act(() => {
    form.result.current.setField('email', user.email);
    form.result.current.setField('password', 'correct-password');
  });
}

describe('shared two-factor login state', () => {
  it('does not publish identity until the final TOTP response succeeds', async () => {
    const complete = vi.fn().mockResolvedValue(user);
    const login = vi.fn().mockResolvedValue({
      kind: 'two_factor_required',
      expiresAt: '2026-10-22T21:05:00Z',
      complete,
    } satisfies TwoFactorLoginChallenge);
    const onSuccess = vi.fn();
    const form = renderHook(() => useLoginForm(login, onSuccess));
    enterPassword(form);

    await act(() => form.result.current.submit());
    expect(getSessionState().user).toBeUndefined();
    expect(form.result.current.values.password).toBe('');
    expect(form.result.current.twoFactor?.method).toBe('totp');

    act(() => form.result.current.twoFactor?.setCode('123456'));
    await act(() => form.result.current.twoFactor?.submit());
    expect(complete).toHaveBeenCalledWith({ method: 'totp', code: '123456' });
    expect(getSessionState().user).toEqual(user);
    expect(onSuccess).toHaveBeenCalledOnce();
  });

  it('keeps an ordinary invalid code retryable on the same challenge', async () => {
    const complete = vi
      .fn()
      .mockRejectedValueOnce(
        new TwoFactorError('invalid_code', 'Código incorrecto'),
      )
      .mockResolvedValue(user);
    const form = renderHook(() =>
      useLoginForm(
        vi.fn().mockResolvedValue({
          kind: 'two_factor_required',
          expiresAt: '2026-10-22T21:05:00Z',
          complete,
        }),
        vi.fn(),
      ),
    );
    enterPassword(form);
    await act(() => form.result.current.submit());
    act(() => form.result.current.twoFactor?.setCode('000000'));
    await act(() => form.result.current.twoFactor?.submit());
    expect(form.result.current.twoFactor?.error).toBe('Código incorrecto');
    expect(getSessionState().user).toBeUndefined();

    act(() => form.result.current.twoFactor?.setCode('123456'));
    await act(() => form.result.current.twoFactor?.submit());
    expect(complete).toHaveBeenCalledTimes(2);
  });

  it('discards an expired challenge and requires a fresh password login', async () => {
    const complete = vi
      .fn()
      .mockRejectedValue(
        new TwoFactorError('invalid_challenge', 'El desafío venció.'),
      );
    const form = renderHook(() =>
      useLoginForm(
        vi.fn().mockResolvedValue({
          kind: 'two_factor_required',
          expiresAt: '2026-10-22T21:05:00Z',
          complete,
        }),
        vi.fn(),
      ),
    );
    enterPassword(form);
    await act(() => form.result.current.submit());
    act(() => form.result.current.twoFactor?.setCode('123456'));
    await act(() => form.result.current.twoFactor?.submit());
    expect(form.result.current.twoFactor).toBeUndefined();
    expect(form.result.current.formError).toBe('El desafío venció.');
  });

  it('shows recovery-code advice before leaving the login screen', async () => {
    const onSuccess = vi.fn();
    const form = renderHook(() =>
      useLoginForm(
        vi.fn().mockResolvedValue({
          kind: 'two_factor_required',
          expiresAt: '2026-10-22T21:05:00Z',
          complete: vi.fn().mockResolvedValue(user),
        }),
        onSuccess,
      ),
    );
    enterPassword(form);
    await act(() => form.result.current.submit());
    act(() => {
      form.result.current.twoFactor?.setMethod('recovery');
      form.result.current.twoFactor?.setCode('abcd-efgh');
    });
    await act(() => form.result.current.twoFactor?.submit());
    expect(form.result.current.twoFactor?.recoveryAdvice).toBe(true);
    expect(onSuccess).not.toHaveBeenCalled();
    act(() => form.result.current.twoFactor?.continueAfterRecovery());
    expect(onSuccess).toHaveBeenCalledOnce();
  });

  it('cancels and forgets the in-memory challenge', async () => {
    const complete = vi.fn();
    const form = renderHook(() =>
      useLoginForm(
        vi.fn().mockResolvedValue({
          kind: 'two_factor_required',
          expiresAt: '2026-10-22T21:05:00Z',
          complete,
        }),
        vi.fn(),
      ),
    );
    enterPassword(form);
    await act(() => form.result.current.submit());
    act(() => form.result.current.twoFactor?.cancel());
    expect(form.result.current.twoFactor).toBeUndefined();
    expect(complete).not.toHaveBeenCalled();
  });
});
