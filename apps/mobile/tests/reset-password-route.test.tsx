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
  screen: vi.fn(() => null),
  url: 'discordia://reset-password#reset_id=reset-1&token=secret-token' as string | null,
}));

vi.mock('expo-router', () => ({ router: { replace: mocks.replace } }));
vi.mock('expo-linking', () => ({
  useURL: () => mocks.url,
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
  await act(async () => view.unmount());

  // React Navigation can remount the route after replacing the deep link.
  mocks.url = null;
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
  await act(async () => sanitizedView.unmount());
});
