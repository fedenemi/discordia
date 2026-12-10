import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthError } from './authError';
import { clearActiveSession, getSessionState } from './activeSession';
import {
  useAuthSession,
  useLoginForm,
  useRecoveryForm,
  useRegisterForm,
  useResetPasswordForm,
} from './hooks';
import type { AuthAdapter } from './types';

const user = { email: 'user@example.test', displayName: 'User' };
function adapter(): AuthAdapter {
  return {
    login: vi.fn().mockResolvedValue(user),
    register: vi.fn().mockResolvedValue(user),
    requestPasswordRecovery: vi.fn().mockResolvedValue(undefined),
    resetPassword: vi.fn().mockResolvedValue(undefined),
  };
}

beforeEach(clearActiveSession);
afterEach(cleanup);

describe('shared authentication forms', () => {
  it('starts login empty and rejects an untouched submission', async () => {
    const service = adapter();
    const { result } = renderHook(() => useLoginForm(service.login, vi.fn()));

    expect(result.current.values.email === '').toBe(true);
    expect(result.current.values.password === '').toBe(true);
    await act(() => result.current.submit());

    expect(result.current.errors).toEqual({
      email: 'Ingresá tu correo electrónico.',
      password: 'Ingresá tu contraseña.',
    });
    expect(service.login).not.toHaveBeenCalled();
  });

  it('validates login without sending invalid fields', async () => {
    const service = adapter();
    const { result } = renderHook(() => useLoginForm(service.login, vi.fn()));
    act(() => {
      result.current.setField('email', 'invalid');
      result.current.setField('password', '');
    });
    await act(() => result.current.submit());
    expect(service.login).not.toHaveBeenCalled();
    expect(result.current.errors.email).toBeTruthy();
    expect(result.current.errors.password).toBeTruthy();
  });

  it('blocks simultaneous submits and publishes the authenticated user', async () => {
    let finish!: (value: typeof user) => void;
    const login = vi.fn(
      () =>
        new Promise<typeof user>((resolve) => {
          finish = resolve;
        }),
    );
    const onSuccess = vi.fn();
    const { result } = renderHook(() => useLoginForm(login, onSuccess));
    act(() => {
      result.current.setField('email', user.email);
      result.current.setField('password', 'entered-password');
    });
    let pending!: Promise<void>;
    act(() => {
      pending = result.current.submit();
      void result.current.submit();
    });
    expect(result.current.busy).toBe(true);
    expect(login).toHaveBeenCalledTimes(1);
    await act(async () => {
      finish(user);
      await pending;
    });
    expect(result.current.busy).toBe(false);
    expect(getSessionState().user).toEqual(user);
    expect(onSuccess).toHaveBeenCalledTimes(1);
  });

  it('retains input after a failure and allows retry', async () => {
    const login = vi
      .fn()
      .mockRejectedValueOnce(
        new AuthError('invalid_credentials', 'Credenciales incorrectas'),
      )
      .mockResolvedValue(user);
    const { result } = renderHook(() => useLoginForm(login, vi.fn()));
    act(() => {
      result.current.setField('email', user.email);
      result.current.setField('password', 'first-password');
    });
    await act(() => result.current.submit());
    expect(result.current.formError).toBe('Credenciales incorrectas');
    expect(result.current.values.email).toBe(user.email);
    expect(result.current.values.password === 'first-password').toBe(true);
    expect(result.current.busy).toBe(false);
    expect(getSessionState().user).toBeUndefined();
    act(() => result.current.setField('password', 'corrected-password'));
    await act(() => result.current.submit());
    expect(result.current.formError).toBe('');
    expect(login).toHaveBeenCalledTimes(2);
    expect(login.mock.calls[1]?.[0]?.email === user.email).toBe(true);
    expect(login.mock.calls[1]?.[0]?.password === 'corrected-password').toBe(
      true,
    );
    expect(getSessionState().user).toEqual(user);
  });

  it('shows a safe fallback for unexpected login failures', async () => {
    const { result } = renderHook(() =>
      useLoginForm(vi.fn().mockRejectedValue(new Error('offline')), vi.fn()),
    );
    act(() => {
      result.current.setField('email', user.email);
      result.current.setField('password', 'entered-password');
    });
    await act(() => result.current.submit());
    expect(result.current.formError).toBe(
      'No pudimos iniciar sesión. Intentá nuevamente.',
    );
  });

  it('validates registration and sends only account fields', async () => {
    const service = adapter();
    const onSuccess = vi.fn();
    const { result } = renderHook(() =>
      useRegisterForm(service.register, onSuccess),
    );
    await act(() => result.current.submit());
    expect(service.register).not.toHaveBeenCalled();
    act(() => {
      result.current.setField('username', 'User');
      result.current.setField('email', user.email);
      result.current.setField('password', 'Password1');
      result.current.setField('confirmation', 'different');
    });
    await act(() => result.current.submit());
    expect(result.current.errors.confirmation).toBeTruthy();
    act(() => result.current.setField('confirmation', 'Password1'));
    await act(() => result.current.submit());
    expect(service.register).toHaveBeenCalledWith({
      username: 'User',
      email: user.email,
      password: 'Password1',
    });
    expect(getSessionState().user).toEqual(user);
    expect(onSuccess).toHaveBeenCalledOnce();
  });

  it('locks unchanged failed registration attempts and ignores edits while submitting', async () => {
    let reject!: (error: Error) => void;
    const register = vi.fn().mockImplementation(
      () =>
        new Promise((_resolve, fail) => {
          reject = fail;
        }),
    );
    const { result } = renderHook(() => useRegisterForm(register, vi.fn()));
    expect(result.current.progress).toBe(0);
    act(() => {
      result.current.setField('username', 'New Person');
      result.current.setField('email', user.email);
      result.current.setField('password', 'Password1');
      result.current.setField('confirmation', 'Password1');
    });
    expect(result.current.ready).toBe(true);
    expect(result.current.progress).toBe(1);
    let pending!: Promise<void>;
    act(() => {
      pending = result.current.submit();
    });
    act(() => result.current.setField('username', 'Ignored pending edit'));
    await act(async () => {
      await result.current.submit();
      reject(new Error('offline'));
      await pending;
    });
    expect(result.current.values.username).toBe('New Person');
    expect(result.current.retryBlocked).toBe(true);
    await act(() => result.current.submit());
    expect(register).toHaveBeenCalledOnce();
    act(() => result.current.setField('username', 'New Person'));
    expect(result.current.retryBlocked).toBe(true);
    act(() => result.current.setField('username', 'Edited Person'));
    expect(result.current.retryBlocked).toBe(false);
  });

  it('validates recovery, handles errors, and completes only after success', async () => {
    const service = adapter();
    vi.mocked(service.requestPasswordRecovery).mockRejectedValueOnce(
      new Error('offline'),
    );
    const { result } = renderHook(() => useRecoveryForm(service));
    await act(() => result.current.submit());
    expect(result.current.errors.email).toBeTruthy();
    act(() => result.current.setField('email', user.email));
    await act(() => result.current.submit());
    expect(result.current.complete).toBe(false);
    expect(result.current.formError).toBeTruthy();
    await act(() => result.current.submit());
    expect(result.current.complete).toBe(true);
    expect(service.requestPasswordRecovery).toHaveBeenCalledWith(user.email);
  });

  it('validates reset and handles a retry after failure', async () => {
    const service = adapter();
    vi.mocked(service.resetPassword).mockRejectedValueOnce(
      new Error('offline'),
    );
    const credentials = { resetId: 'reset-id', token: 'recovery-token' };
    const { result } = renderHook(() =>
      useResetPasswordForm(service, credentials),
    );
    await act(() => result.current.submit());
    expect(service.resetPassword).not.toHaveBeenCalled();
    act(() => {
      result.current.setField('password', 'Password1');
      result.current.setField('confirmation', 'Password1');
    });
    await act(() => result.current.submit());
    expect(result.current.complete).toBe(false);
    expect(result.current.formError).toBeTruthy();
    await act(() => result.current.submit());
    expect(result.current.complete).toBe(true);
    expect(service.resetPassword).toHaveBeenCalledWith({
      ...credentials,
      newPassword: 'Password1',
      newPasswordConfirmation: 'Password1',
    });
  });

  it('notifies all session consumers and clears identity on logout', async () => {
    const session = renderHook(useAuthSession);
    const form = renderHook(() => useLoginForm(adapter().login, vi.fn()));
    act(() => {
      form.result.current.setField('email', user.email);
      form.result.current.setField('password', 'entered-password');
    });
    await act(() => form.result.current.submit());
    expect(session.result.current.user).toEqual(user);
    act(() => session.result.current.logOut());
    expect(session.result.current.user).toBeUndefined();
  });
});
