import { act } from 'react';
import { createRoot } from 'test-renderer';
import { afterEach, expect, it, vi } from 'vitest';

import ResetPasswordRoute from '../src/app/reset-password';
import { clearNativeRecoveryProof } from '../src/core/nativeRecoveryProof';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const mocks = vi.hoisted(() => ({
  adapter: {
    requestPasswordRecovery: vi.fn(),
    resetPassword: vi.fn(),
  },
  replace: vi.fn(),
  clearInitialURL: vi.fn(() => {
    mocks.url = null;
  }),
  screen: vi.fn(() => null),
  url: 'discordia://reset-password#reset_id=reset-1&token=secret-token' as string | null,
}));

vi.mock('expo-router', () => ({ router: { replace: mocks.replace } }));
vi.mock('expo-linking', () => ({
  useLinkingURL: () => mocks.url,
  clearInitialURL: mocks.clearInitialURL,
}));
vi.mock('../src/core/mobilePasswordRecovery', () => ({
  mobilePasswordRecovery: mocks.adapter,
}));
vi.mock('../src/features/auth/PasswordRecoveryScreen', () => ({
  ResetPasswordScreen: mocks.screen,
}));

afterEach(() => {
  clearNativeRecoveryProof();
  mocks.url = 'discordia://reset-password#reset_id=reset-1&token=secret-token';
  vi.clearAllMocks();
});

it('keeps native recovery proof in memory and clears the visible fragment', async () => {
  const view = createRoot();
  await act(async () => view.render(<ResetPasswordRoute />));

  expect(mocks.screen).toHaveBeenLastCalledWith(
    {
      adapter: mocks.adapter,
      credentials: { resetId: 'reset-1', token: 'secret-token' },
      onComplete: expect.any(Function),
    },
    undefined,
  );
  expect(mocks.replace).toHaveBeenCalledWith('/reset-password');
  expect(mocks.clearInitialURL).toHaveBeenCalledOnce();
  await act(async () => view.unmount());

  // The router remounts after replacement; Expo must no longer return the old URL.
  const sanitizedView = createRoot();
  await act(async () => sanitizedView.render(<ResetPasswordRoute />));
  expect(mocks.screen).toHaveBeenLastCalledWith(
    {
      adapter: mocks.adapter,
      credentials: { resetId: 'reset-1', token: 'secret-token' },
      onComplete: expect.any(Function),
    },
    undefined,
  );
  expect(mocks.replace).toHaveBeenCalledTimes(1);
  await act(async () => sanitizedView.unmount());
});

it('accepts a fresh link after the previous proof was cleared', async () => {
  const first = createRoot();
  await act(async () => first.render(<ResetPasswordRoute />));
  await act(async () => first.unmount());
  clearNativeRecoveryProof();

  mocks.url = 'discordia://reset-password#reset_id=reset-2&token=fresh-token';
  const second = createRoot();
  await act(async () => second.render(<ResetPasswordRoute />));

  expect(mocks.screen).toHaveBeenLastCalledWith(
    {
      adapter: mocks.adapter,
      credentials: { resetId: 'reset-2', token: 'fresh-token' },
      onComplete: expect.any(Function),
    },
    undefined,
  );
  expect(mocks.replace).toHaveBeenCalledTimes(2);
  await act(async () => second.unmount());
});
