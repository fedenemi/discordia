import { act, createElement, useEffect } from 'react';
import { createRoot } from 'test-renderer';
import { expect, it, vi } from 'vitest';
import LoginRoute from '../src/app/index';

const focus = vi.hoisted(() => ({ blur: undefined as (() => void) | undefined }));
vi.mock('expo-router', () => ({
  Redirect: () => null,
  useFocusEffect: (effect: () => () => void) => {
    useEffect(() => {
      focus.blur = effect();
      return () => focus.blur?.();
    }, [effect]);
  },
}));
vi.mock('@discordia/shared', () => ({ useAuthSession: () => ({ user: undefined }) }));
vi.mock('../src/core/mobileGoogleLogin', () => ({ mobileGoogleLogin: vi.fn() }));
vi.mock('../src/core/mobileGatewaySession', () => ({
  mobileGatewaySession: { login: vi.fn() },
}));
vi.mock('../src/features/auth/AuthScreen', () => ({
  AuthScreen: (props: { active: boolean }) => createElement('AuthScreen', props),
}));

it('passes route focus to the sign-in screen so background routes retire Google attempts', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const view = createRoot();
  await act(async () => view.render(<LoginRoute />));
  const screen = () => view.container.queryAll(node => node.type === 'AuthScreen')[0];
  expect(screen().props.active).toBe(true);
  await act(async () => focus.blur?.());
  expect(screen().props.active).toBe(false);
  await act(async () => view.unmount());
});
